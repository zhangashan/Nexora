/* eslint-env jest */
import React from 'react';
import {act} from 'react-dom/test-utils';
import {mount} from 'enzyme';
import {dispatchPatch, host, setBlocksSnapshot} from '../core';
import {loadBlocks} from '../core/vm-sync';
import CodeModeView from './CodeModeView.jsx';

jest.mock('../core/vm-sync', () => ({
    loadBlocks: jest.fn(() => Promise.resolve([]))
}));

jest.mock('../core', () => {
    const msgs = require('./messages').default['zh-cn'];
    const initialVmProject = {
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {var_counter: ['计数', 0]},
            lists: {},
            broadcasts: {},
            blocks: {
                blk_boot_orig: {
                    opcode: 'event_whenflagclicked',
                    next: null,
                    parent: null,
                    inputs: {},
                    fields: {},
                    shadow: false,
                    topLevel: true,
                    x: 20,
                    y: 20
                }
            },
            comments: {},
            currentCostume: 0,
            costumes: [],
            sounds: [],
            volume: 100,
            layerOrder: 0
        }],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: 'Nexora'}
    };
    const mockProject = {
        meta: {id: 'proj_test', name: 'Test Project'},
        ui: {pages: []},
        hardware: {pins: [], peripherals: [], buses: [], display: {}},
        logic: {
            variables: [{
                id: 'var_counter',
                name: '计数',
                cSymbol: 'g_counter',
                type: 'int32',
                scope: 'global',
                initialValue: 0,
                persistent: false,
                debugWatch: true
            }],
            events: [{
                id: 'evt_boot',
                name: '启动',
                sourceKind: 'system',
                eventType: 'onBoot',
                irHandlerNodeId: 'ir_boot'
            }],
            blocks: {format: 'scratch3', vmProject: initialVmProject},
            ir: {
                version: '1.0.0',
                nodes: [{
                    id: 'ir_boot',
                    kind: 'event_handler',
                    op: 'event.on_boot',
                    label: '当设备启动时',
                    params: {},
                    children: []
                }],
                edges: [],
                sourceMap: []
            }
        },
        user: {
            customNodes: [
                {
                    id: 'node_user_main',
                    filePath: 'src/user_main.c',
                    content: 'void nexora_user_on_boot(void) { /* init */ }'
                }
            ]
        }
    };
    return {
        useT: () => k => msgs[k] || k,
        useProject: selector => selector({project: mockProject, revision: 1}),
        flushBlocks: jest.fn(() => Promise.resolve()),
        setBlocksSnapshot: jest.fn(),
        dispatchPatch: jest.fn(() => ({applied: true})),
        navigateTo: jest.fn(),
        toggleCodeMode: jest.fn(),
        getCurrentView: () => 'code',
        bus: {on: () => () => {}},
        host: {
            toolchain: {
                generate: jest.fn(() => Promise.resolve({
                    ok: true,
                    diagnostics: [],
                    files: [
                        {path: 'firmware/main/app_main.c', content: 'void app_main(void) { nexora_logic_init(); }'},
                        {
                            path: 'firmware/components/nexora_logic/nexora_logic.c',
                            content: [
                                '/* real generated */',
                                'void nexora_on_evt_boot(lv_event_t *e) {',
                                '    (void)e;',
                                '    nexora_rt_print("hello");',
                                '}',
                                'void nexora_logic_init(void) {',
                                '    nexora_on_evt_boot(NULL);',
                                '}'
                            ].join('\n')
                        }
                    ]
                }))
            }
        }
    };
});

const tick = () => new Promise(r => setTimeout(r, 20));

beforeEach(() => {
    jest.clearAllMocks();
});

test('展示真实生成的 ESP-IDF 文件列表与只读源码，并支持切换文件', async () => {
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();

    expect(host.toolchain.generate).toHaveBeenCalledTimes(1);
    const genFiles = w.find('[data-testid="code-mode-group-generated"] [data-testid="code-mode-file"]');
    expect(genFiles.length).toBe(2);
    expect(w.find('[data-testid="code-mode-source"]').text()).toContain('void app_main(void)');

    act(() => {
        genFiles.at(1).simulate('click');
    });
    w.update();
    expect(w.find('[data-testid="code-mode-source"]').text()).toContain('real generated');
});

test('支持编辑并保存 user/ 目录代码，重新生成不丢失编辑', async () => {
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();

    const userFile = w.find('[data-testid="code-mode-group-user"] [data-testid="code-mode-file"]').at(0);
    act(() => {
        userFile.simulate('click');
    });
    w.update();

    const editor = w.find('[data-testid="code-mode-editor"]');
    expect(editor.length).toBe(1);
    expect(editor.prop('value')).toContain('nexora_user_on_boot');

    act(() => {
        editor.simulate('change', {target: {value: 'void nexora_user_on_boot(void) { /* edited */ }'}});
    });
    w.update();

    // 重新生成 generated/ 后，user/ 草稿应保留
    await act(async () => {
        w.find('[data-testid="code-mode-regenerate"]').simulate('click');
        await tick();
    });
    w.update();
    expect(w.find('[data-testid="code-mode-editor"]').prop('value')).toContain('/* edited */');

    // 点击保存应调用 dispatchPatch 写入 user.upsert_custom_code_node
    act(() => {
        w.find('[data-testid="code-mode-save"]').simulate('click');
    });
    expect(dispatchPatch).toHaveBeenCalledWith(expect.objectContaining({
        actions: [expect.objectContaining({
            type: 'user.upsert_custom_code_node',
            node: expect.objectContaining({
                filePath: 'src/user_main.c',
                content: 'void nexora_user_on_boot(void) { /* edited */ }'
            })
        })]
    }));
});

test('代码生成失败时给出明确错误提示', async () => {
    host.toolchain.generate.mockImplementationOnce(() => Promise.reject(new Error('IDF missing')));
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();
    expect(w.find('[data-testid="code-mode-notice"]').text()).toContain('IDF missing');
});

test('编辑 logic/nx_logic.c 后可「同步回积木」、查看变更摘要并「撤销本次同步」', async () => {
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();

    // 选中 logic/nx_logic.c
    const logicFile = w.find('[data-testid="code-mode-group-logic"] [data-testid="code-mode-file"]').at(0);
    act(() => {
        logicFile.simulate('click');
    });
    w.update();

    const editor = w.find('[data-testid="code-mode-editor"]');
    expect(editor.length).toBe(1);

    const editedC = [
        'void nexora_on_evt_boot(lv_event_t *e) {',
        '    (void)e;',
        '    g_counter += 5;',
        '    nexora_rt_print("synced from C");',
        '}'
    ].join('\n');

    act(() => {
        editor.simulate('change', {target: {value: editedC}});
    });
    w.update();

    // 点击同步回积木
    act(() => {
        w.find('[data-testid="code-mode-sync-to-blocks"]').simulate('click');
    });
    w.update();

    expect(setBlocksSnapshot).toHaveBeenCalledTimes(1);
    expect(loadBlocks).toHaveBeenCalledTimes(1);
    const syncedVm = setBlocksSnapshot.mock.calls[0][0];
    const opcodes = Object.values(syncedVm.targets[0].blocks).map(b => b.opcode);
    expect(opcodes).toContain('event_whenflagclicked');
    expect(opcodes).toContain('data_changevariableby');
    expect(opcodes).toContain('nxserial_print');

    expect(w.find('[data-testid="code-mode-sync-summary"]').text()).toContain('标准积木: 2');
    expect(w.find('[data-testid="code-mode-undo-sync"]').length).toBe(1);

    // 点击撤销本次同步 -> 恢复原积木快照
    act(() => {
        w.find('[data-testid="code-mode-undo-sync"]').simulate('click');
    });
    w.update();

    expect(setBlocksSnapshot).toHaveBeenCalledTimes(2);
    const restoredVm = setBlocksSnapshot.mock.calls[1][0];
    expect(Object.keys(restoredVm.targets[0].blocks)).toContain('blk_boot_orig');
    expect(w.find('[data-testid="code-mode-undo-sync"]').length).toBe(0);
    expect(w.find('[data-testid="code-mode-sync-panel"]').text()).toContain('已撤销本次同步');
});

test('手写不可转换 C 语句降级为 nxfunc_rawC 并显示降级提示；区域标记损坏时提供冲突确认与强制同步', async () => {
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();

    act(() => {
        w.find('[data-testid="code-mode-group-logic"] [data-testid="code-mode-file"]')
            .at(0)
            .simulate('click');
    });
    w.update();

    const conflictAndRawC = [
        '/* NEXORA:BEGIN broken_marker */',
        'void nexora_on_evt_boot(lv_event_t *e) {',
        '    (void)e;',
        '    volatile uint32_t *reg = (volatile uint32_t *)0x3FF44004;',
        '}'
    ].join('\n');

    act(() => {
        w.find('[data-testid="code-mode-editor"]').simulate('change', {target: {value: conflictAndRawC}});
    });
    w.update();

    // 首次同步应先弹出冲突确认面板，不写入积木
    act(() => {
        w.find('[data-testid="code-mode-sync-to-blocks"]').simulate('click');
    });
    w.update();

    expect(setBlocksSnapshot).not.toHaveBeenCalled();
    expect(w.find('[data-testid="code-mode-conflict-item"]').length).toBeGreaterThan(0);
    expect(w.find('[data-testid="code-mode-force-sync"]').length).toBe(1);

    // 点击强制同步回积木
    act(() => {
        w.find('[data-testid="code-mode-force-sync"]').simulate('click');
    });
    w.update();

    expect(setBlocksSnapshot).toHaveBeenCalledTimes(1);
    const syncedVm = setBlocksSnapshot.mock.calls[0][0];
    const rawBlocks = Object.values(syncedVm.targets[0].blocks).filter(b => b.opcode === 'nxfunc_rawC');
    expect(rawBlocks.length).toBe(1);
    expect(w.find('[data-testid="code-mode-rawc-notice"]').text()).toContain('0x3FF44004');
});

test('存在 C 语法错误时阻塞同步并给出错误提示', async () => {
    const w = mount(<CodeModeView vm={{}} />);
    await act(async () => {
        await tick();
    });
    w.update();

    act(() => {
        w.find('[data-testid="code-mode-group-logic"] [data-testid="code-mode-file"]')
            .at(0)
            .simulate('click');
    });
    w.update();

    act(() => {
        w.find('[data-testid="code-mode-editor"]').simulate('change', {
            target: {value: 'void nexora_on_evt_boot(lv_event_t *e) {\n    nexora_rt_print("unclosed");\n'}
        });
    });
    w.update();

    act(() => {
        w.find('[data-testid="code-mode-sync-to-blocks"]').simulate('click');
    });
    w.update();

    expect(setBlocksSnapshot).not.toHaveBeenCalled();
    expect(w.find('[data-testid="code-mode-sync-panel"]').text()).toContain('语法错误');
    expect(w.find('[data-testid="code-mode-force-sync"]').length).toBe(0);
});

/* eslint-env jest */
import React from 'react';
import {act} from 'react-dom/test-utils';
import {mount} from 'enzyme';
import {dispatchPatch, host} from '../core';
import CodeModeView from './CodeModeView.jsx';

jest.mock('../core', () => {
    const msgs = require('./messages').default['zh-cn'];
    const mockProject = {
        meta: {id: 'proj_test', name: 'Test Project'},
        ui: {pages: []},
        logic: {variables: [], events: [], ir: {nodes: [], edges: []}},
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
                            content: 'void nexora_logic_init(void) { /* real generated */ }'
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

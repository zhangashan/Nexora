/* eslint-env jest */
import React from 'react';
import {act} from 'react-dom/test-utils';
import {mount} from 'enzyme';
import {navigateTo} from '../core';
import BuildButtons from './BuildButtons.jsx';
import ToolchainSettings from './ToolchainSettings.jsx';
import {createBuildController} from './buildMachine';
import {setBuildControllerForTest} from './controller';

jest.mock('../core', () => {
    const msgs = require('./messages').default['zh-cn'];
    return {
        useT: () => k => msgs[k] || k,
        navigateTo: jest.fn(),
        host: {
            simulated: false,
            toolchain: {
                detect: jest.fn(() => Promise.resolve({
                    available: true,
                    supported: true,
                    esptoolAvailable: true,
                    espIdfVersion: '5.5.7',
                    location: '/workspace/esp/esp-idf',
                    simulated: false
                }))
            }
        }
    };
});

const tick = () => new Promise(r => setTimeout(r, 25));

const setup = (hostOpts = {}) => {
    const ls = {};
    let n = 0;
    const host = {
        simulated: Boolean(hostOpts.simulated),
        on: (e, f) => {
            ls[e] = f;
            return () => {};
        },
        toolchain: hostOpts.noToolchain ? null : {
            build: jest.fn(() => Promise.resolve({jobId: `j${++n}`})),
            cancel: jest.fn(() => Promise.resolve({cancelled: true})),
            flash: jest.fn(() => Promise.resolve({jobId: `j${++n}`}))
        },
        device: {
            list: jest.fn(() => Promise.resolve([{port: '/dev/ttyACM0', isEsp32S3Likely: true}]))
        }
    };
    setBuildControllerForTest(createBuildController({host, getProject: () => ({})}));
    const w = mount(<BuildButtons vm={{}} />);
    const q = id => w.find(`[data-testid="build-${id}"]`);
    const emit = (e, p) => {
        act(() => ls[e](Object.assign({jobId: `j${n}`, diagnostics: [], durationMs: 1, simulated: false}, p)));
        w.update();
    };
    const click = async id => {
        act(() => {
            q(id).simulate('click');
        });
        await tick();
        w.update();
    };
    return {w, q, emit, click, host};
};

test('默认走真实工具链：空闲 → 进行中 → 成功 → 烧录失败', async () => {
    const {q, emit, click, host} = setup({simulated: false});
    expect(q('status').prop('data-state')).toBe('idle');
    expect(q('simulated').length).toBe(0);
    expect(q('flash').prop('disabled')).toBe(true);

    await click('compile');
    emit('toolchain.progress', {kind: 'build', percent: 40, message: 'x'});
    expect(q('status').prop('data-state')).toBe('running');
    expect(q('status').text()).toContain('40%');
    expect(q('flash').prop('disabled')).toBe(true);
    await click('cancel');
    expect(host.toolchain.cancel).toHaveBeenCalledWith({jobId: 'j1'});

    emit('toolchain.done', {kind: 'build', status: 'success', flashUsedBytes: 2048});
    expect(q('status').text()).toBe('编译成功');
    await click('flash');
    expect(host.toolchain.flash).toHaveBeenCalledWith({buildJobId: 'j1', port: '/dev/ttyACM0'});
    emit('toolchain.done', {kind: 'flash', status: 'failed', diagnostics: [{severity: 'error', message: 'boom'}]});
    expect(q('status').prop('data-state')).toBe('failed');
    expect(q('status').text()).toContain('boom');
    await click('status');
    expect(navigateTo).toHaveBeenCalledWith({view: 'console', tab: 'flash'});
});

test('缺少本地服务或仅模拟主机时默认模式明确报错，绝不静默假装成功', async () => {
    const {q, click, host} = setup({simulated: true});
    await click('compile');
    expect(host.toolchain.build).not.toHaveBeenCalled();
    expect(q('status').prop('data-state')).toBe('failed');
    expect(q('status').text()).toContain('编译失败');

    // 显式开启「模拟」开关后才允许走模拟编译
    await click('sim-toggle');
    expect(q('simulated').text()).toBe('模拟');
    await click('compile');
    expect(host.toolchain.build).toHaveBeenCalledTimes(1);
});

test('工具链设置展示真实 ESP-IDF 5.5.7 探测信息', async () => {
    const w = mount(<ToolchainSettings />);
    await tick();
    w.update();
    expect(w.find('[data-testid="build-settings-status"]').text()).toContain('5.5.7');
    expect(w.text()).toContain('/workspace/esp/esp-idf');
});

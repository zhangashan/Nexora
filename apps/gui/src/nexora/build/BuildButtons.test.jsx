/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {act} from 'react-dom/test-utils';

jest.mock('../core', () => {
    const messages = require('./messages').default['zh-cn'];
    return {
        host: {simulated: true, toolchain: {detect: () => Promise.resolve({available: true, espIdfVersion: '5.5.7'})}},
        bus: {on: () => () => null},
        useT: () => id => messages[id],
        navigateTo: jest.fn(),
        openModal: jest.fn(),
        getService: () => null,
        flushBlocks: () => Promise.resolve(),
        getProjectState: () => ({project: {}})
    };
});

import {navigateTo} from '../core';
import BuildButtons from './BuildButtons.jsx';
import ToolchainSettings from './ToolchainSettings.jsx';
import {createBuildController} from './buildMachine';
import {setBuildControllerForTest} from './controller';

const tick = () => act(() => new Promise(r => setTimeout(r, 0)));

const setup = () => {
    const ls = {};
    let n = 0;
    const host = {
        simulated: true,
        on: (e, fn) => {
            ls[e] = fn;
            return () => null;
        },
        device: {list: () => Promise.resolve([{port: 'MOCK0'}])},
        toolchain: {
            build: jest.fn(() => Promise.resolve({jobId: `j${++n}`})),
            flash: jest.fn(() => Promise.resolve({jobId: `j${++n}`})),
            cancel: jest.fn(() => Promise.resolve({cancelled: true}))
        }
    };
    setBuildControllerForTest(createBuildController({host, getProject: () => ({})}));
    const w = mount(<BuildButtons vm={{}} />);
    const q = id => w.find(`[data-testid="build-${id}"]`);
    const emit = (e, p) => {
        act(() => ls[e](Object.assign({jobId: `j${n}`, diagnostics: [], durationMs: 1}, p)));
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

test('空闲 → 进行中 → 成功 → 烧录失败', async () => {
    const {q, emit, click, host} = setup();
    expect(q('status').prop('data-state')).toBe('idle');
    expect(q('simulated').text()).toBe('模拟');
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
    expect(host.toolchain.flash).toHaveBeenCalledWith({buildJobId: 'j1', port: 'MOCK0'});
    emit('toolchain.done', {kind: 'flash', status: 'failed', diagnostics: [{severity: 'error', message: 'boom'}]});
    expect(q('status').prop('data-state')).toBe('failed');
    expect(q('status').text()).toContain('boom');
    await click('status');
    expect(navigateTo).toHaveBeenCalledWith({view: 'console', tab: 'flash'});
});

test('工具链设置占位', async () => {
    const w = mount(<ToolchainSettings />);
    await tick();
    w.update();
    expect(w.find('[data-testid="build-settings-status"]').text()).toContain('5.5.7');
});

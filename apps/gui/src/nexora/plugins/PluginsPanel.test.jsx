/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {act} from 'react-dom/test-utils';

jest.mock('../core', () => {
    const messages = require('./messages').default['zh-cn'];
    return {
        host: {
            simulated: false,
            plugins: {
                list: jest.fn(),
                install: jest.fn(),
                enable: jest.fn(),
                disable: jest.fn(),
                remove: jest.fn()
            }
        },
        useT: () => id => messages[id] || id
    };
});

import {host as mockHost} from '../core';
import PluginsPanel from './PluginsPanel.jsx';

const flush = async () => {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
};

const tid = (w, id) => {
    const f = w.find(`[data-testid="${id}"]`);
    const h = f.hostNodes();
    return h.length ? h : f;
};

const SAMPLE_PLUGIN = {
    id: 'nexora.sample.dht-relay',
    name: 'DHT22 温湿度与继电器联动扩展',
    version: '1.0.0',
    enabled: true,
    author: 'Nexora Ecosystem',
    description: '温湿度采集与继电器联动控制',
    permissions: ['gpio', 'peripheral', 'blocks', 'codegen'],
    contributions: {
        peripherals: [{id: 'dht22', name: 'DHT22'}, {id: 'relay-1ch', name: 'Relay'}],
        blocks: [{opcode: 'dhtRelay_readTemp', text: 'Read Temp'}]
    }
};

describe('PluginsPanel', () => {
    let wrapper;

    beforeEach(() => {
        jest.clearAllMocks();
        mockHost.simulated = false;
        mockHost.plugins.list.mockImplementation(() => Promise.resolve([]));
    });

    afterEach(() => {
        if (wrapper) wrapper.unmount();
        wrapper = null;
    });

    test('renders empty state when no plugins are installed', async () => {
        wrapper = mount(<PluginsPanel />);
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'plugins-empty').exists()).toBe(true);
        expect(tid(wrapper, 'plugins-empty').text()).toContain('暂无已安装的扩展');
    });

    test('renders installed plugin metadata, permissions, and toggles enabled state', async () => {
        mockHost.plugins.list.mockImplementation(() => Promise.resolve([SAMPLE_PLUGIN]));
        mockHost.plugins.disable.mockImplementation(() => Promise.resolve({...SAMPLE_PLUGIN, enabled: false}));
        mockHost.plugins.enable.mockImplementation(() => Promise.resolve({...SAMPLE_PLUGIN, enabled: true}));

        wrapper = mount(<PluginsPanel />);
        await flush();
        wrapper.update();

        const item = tid(wrapper, 'plugins-item-nexora.sample.dht-relay');
        expect(item.exists()).toBe(true);
        expect(item.text()).toContain('DHT22 温湿度与继电器联动扩展');
        expect(item.text()).toContain('v1.0.0');
        expect(item.text()).toContain('gpio');
        expect(item.text()).toContain('codegen');
        expect(tid(wrapper, 'plugins-status-nexora.sample.dht-relay').text()).toBe('已启用');

        tid(wrapper, 'plugins-toggle-nexora.sample.dht-relay').simulate('click');
        await flush();
        wrapper.update();
        expect(mockHost.plugins.disable).toHaveBeenCalledWith({id: 'nexora.sample.dht-relay'});
        expect(tid(wrapper, 'plugins-status-nexora.sample.dht-relay').text()).toBe('已禁用');

        tid(wrapper, 'plugins-toggle-nexora.sample.dht-relay').simulate('click');
        await flush();
        wrapper.update();
        expect(mockHost.plugins.enable).toHaveBeenCalledWith({id: 'nexora.sample.dht-relay'});
        expect(tid(wrapper, 'plugins-status-nexora.sample.dht-relay').text()).toBe('已启用');
    });

    test('imports local plugin using sample path and refreshes list', async () => {
        mockHost.plugins.list
            .mockImplementationOnce(() => Promise.resolve([]))
            .mockImplementationOnce(() => Promise.resolve([SAMPLE_PLUGIN]));
        mockHost.plugins.install.mockImplementation(() => Promise.resolve(SAMPLE_PLUGIN));

        wrapper = mount(<PluginsPanel />);
        await flush();
        wrapper.update();

        tid(wrapper, 'plugins-import-sample').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'plugins-import-path').prop('value')).toBe('plugins/sample-dht-relay');

        wrapper.find('form').simulate('submit', {preventDefault: () => {}});
        await flush();
        wrapper.update();

        expect(mockHost.plugins.install).toHaveBeenCalledWith({
            source: 'local',
            path: 'plugins/sample-dht-relay'
        });
        expect(tid(wrapper, 'plugins-notice').text()).toContain('插件导入成功');
        expect(tid(wrapper, 'plugins-item-nexora.sample.dht-relay').exists()).toBe(true);
    });

    test('shows validation error on empty path or failed install', async () => {
        mockHost.plugins.install.mockImplementation(() => Promise.reject(new Error('插件目录缺少 nexora-plugin.json 清单文件')));

        wrapper = mount(<PluginsPanel />);
        await flush();
        wrapper.update();

        wrapper.find('form').simulate('submit', {preventDefault: () => {}});
        wrapper.update();
        expect(tid(wrapper, 'plugins-error').text()).toContain('请输入本地插件目录路径');

        tid(wrapper, 'plugins-import-path').simulate('change', {target: {value: '/tmp/bad-plugin'}});
        wrapper.find('form').simulate('submit', {preventDefault: () => {}});
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'plugins-error').text()).toContain('缺少 nexora-plugin.json');
    });

    test('uninstalls a plugin after confirmation', async () => {
        mockHost.plugins.list
            .mockImplementationOnce(() => Promise.resolve([SAMPLE_PLUGIN]))
            .mockImplementationOnce(() => Promise.resolve([]));
        mockHost.plugins.remove.mockImplementation(() => Promise.resolve());

        wrapper = mount(<PluginsPanel />);
        await flush();
        wrapper.update();

        tid(wrapper, 'plugins-remove-nexora.sample.dht-relay').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'plugins-confirm-remove-nexora.sample.dht-relay').exists()).toBe(true);

        tid(wrapper, 'plugins-confirm-remove-nexora.sample.dht-relay').simulate('click');
        await flush();
        wrapper.update();

        expect(mockHost.plugins.remove).toHaveBeenCalledWith({id: 'nexora.sample.dht-relay'});
        expect(tid(wrapper, 'plugins-notice').text()).toContain('插件已卸载');
        expect(tid(wrapper, 'plugins-empty').exists()).toBe(true);
    });
});

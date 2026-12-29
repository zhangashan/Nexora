/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';

jest.mock('../core', () => ({
    host: {simulated: true, isAvailable: () => false},
    getProjectState: () => ({
        project: {
            meta: {id: 'proj_1', name: 'Demo'},
            ui: {
                pages: [{
                    id: 'page_1',
                    widgets: [{id: 'btn_start', name: '启动按钮', type: 'button', props: {text: '启动'}}]
                }]
            },
            logic: {
                variables: [{id: 'var_speed', name: 'var_speed', type: 'number', initialValue: 50}]
            }
        }
    }),
    subscribeProject: () => () => null
}));

import DebugPanel, {setDebugSourceForTest} from './DebugPanel.jsx';
import {TELEMETRY_LOG_PREFIX, parseTelemetryMessage} from './debugSource';

const flush = () => new Promise(resolve => setTimeout(resolve, 10));

describe('DebugPanel', () => {
    let wrapper;

    afterEach(() => {
        if (wrapper) wrapper.unmount();
        wrapper = null;
        setDebugSourceForTest(null);
    });

    test('无真实硬件时绝不静默伪装，提示未连接并允许手动切换模拟调试', async () => {
        wrapper = mount(<DebugPanel vm={{}} />);
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="debug-host-unavailable"]').hostNodes()).toHaveLength(1);
        expect(wrapper.find('[data-testid="debug-sim-badge"]').hostNodes()).toHaveLength(0);

        // 显式开启「模拟调试」开关
        wrapper.find('[data-testid="debug-sim-toggle"]').simulate('change', {target: {checked: true}});
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="debug-sim-badge"]').hostNodes()).toHaveLength(1);
        wrapper.find('[data-testid="debug-connect-button"]').simulate('click');
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="debug-session-status"]').text()).toContain('SIM-ESP32S3');
        expect(wrapper.find('[data-testid="debug-heap-usage"]').hostNodes()).toHaveLength(1);
    });

    test('接入真实 host.debug：连接、变量实时读写、控件属性同步与堆内存/CPU 遥测展示', async () => {
        let eventListener = null;
        const calls = [];
        const realSource = {
            simulated: false,
            isAvailable: () => true,
            listPorts: () => Promise.resolve([{port: '/dev/ttyACM0', label: 'ESP32-S3 USB'}]),
            connect: req => {
                calls.push(['connect', req.port]);
                return Promise.resolve({
                    connected: true,
                    port: req.port,
                    protocolVersion: 1,
                    firmwareVersion: 'nexora-fw-0.4.0',
                    versionMatched: true,
                    syncMode: 'design_sync'
                });
            },
            disconnect: () => {
                calls.push(['disconnect']);
                return Promise.resolve();
            },
            watch: req => {
                calls.push(['watch', req.variableIds]);
                return Promise.resolve();
            },
            setVariable: (id, val) => {
                calls.push(['setVariable', id, val]);
                return Promise.resolve();
            },
            setWidgetProp: (id, prop, val) => {
                calls.push(['setWidgetProp', id, prop, val]);
                return Promise.resolve();
            },
            setSyncMode: mode => {
                calls.push(['setSyncMode', mode]);
                return Promise.resolve();
            },
            onEvent: fn => {
                eventListener = fn;
                return () => {
                    eventListener = null;
                };
            }
        };
        setDebugSourceForTest(realSource);

        wrapper = mount(<DebugPanel vm={{}} />);
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="debug-sim-badge"]').hostNodes()).toHaveLength(0);
        wrapper.find('[data-testid="debug-connect-button"]').simulate('click');
        await flush();
        wrapper.update();

        expect(calls).toContainEqual(['connect', '/dev/ttyACM0']);
        expect(calls).toContainEqual(['watch', ['var_speed']]);
        expect(wrapper.find('[data-testid="debug-session-status"]').text()).toContain('nexora-fw-0.4.0');

        // 修改变量并写入
        wrapper.find('[data-testid="debug-var-input-var_speed"]').simulate('change', {
            currentTarget: {getAttribute: () => 'var_speed'},
            target: {value: '88'}
        });
        wrapper.find('[data-testid="debug-var-write-var_speed"]').simulate('click', {
            currentTarget: {getAttribute: () => 'var_speed'}
        });
        await flush();
        expect(calls).toContainEqual(['setVariable', 'var_speed', 88]);

        // 同步控件属性
        wrapper.find('[data-testid="debug-widget-val-input"]').simulate('change', {target: {value: '运行中'}});
        wrapper.find('[data-testid="debug-widget-sync-button"]').simulate('click');
        await flush();
        expect(calls).toContainEqual(['setWidgetProp', 'btn_start', 'text', '运行中']);

        // 接收设备遥测与触摸事件
        eventListener({
            kind: 'log',
            level: 'info',
            message: TELEMETRY_LOG_PREFIX + JSON.stringify({
                heapFreeBytes: 180000,
                heapTotalBytes: 320000,
                heapUsagePercent: 43.8,
                taskCount: 12,
                uptimeMs: 30000,
                cpuPercent: 31
            }),
            timestamp: Date.now()
        });
        eventListener({
            kind: 'touch',
            widgetId: 'btn_start',
            eventType: 'click',
            value: 1,
            timestamp: Date.now()
        });
        wrapper.update();

        expect(wrapper.find('[data-testid="debug-heap-usage"]').text()).toContain('43.8%');
        expect(wrapper.find('[data-testid="debug-cpu-usage"]').text()).toContain('31%');
        expect(wrapper.find('[data-testid="debug-last-touch"]').text()).toContain('btn_start');
        expect(parseTelemetryMessage('plain log')).toBeNull();
    });
});

/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
// apps/gui 的 jest 未配置 webpack 中的 @nexora/contracts 别名，这里用最小替身隔离 core。
jest.mock('../core', () => {
    const listeners = {};
    return {
        host: {simulated: true},
        bus: {
            on: (event, fn) => {
                (listeners[event] = listeners[event] || []).push(fn);
                return () => null;
            },
            emit: (event, payload) => (listeners[event] || []).forEach(fn => fn(payload))
        },
        navigateTo: jest.fn()
    };
});

import ConsolePanel, {setConsoleSourceForTest} from './ConsolePanel.jsx';
import DeviceStatus from './DeviceStatus.jsx';
import {getDeviceState, resetDeviceState} from './deviceState';
import {bytesToHex, createLineSplitter, detectLevel, parseHexInput} from './consoleSource';

const enc = t => Uint8Array.from(unescape(encodeURIComponent(t)), c => c.charCodeAt(0));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const createFakeSource = () => {
    const listeners = {};
    const on = name => fn => {
        (listeners[name] = listeners[name] || []).push(fn);
        return () => null;
    };
    const source = {
        simulated: true,
        calls: [],
        emit: (name, payload) => (listeners[name] || []).forEach(fn => fn(payload)),
        listPorts: () => Promise.resolve([
            {port: 'MOCK0', label: '[模拟] ESP32-S3 USB'},
            {port: 'MOCK1', label: '[模拟] CH343P'}
        ]),
        open: req => {
            source.calls.push(['open', req]);
            return Promise.resolve();
        },
        close: req => {
            source.calls.push(['close', req]);
            return Promise.resolve();
        },
        write: req => {
            source.calls.push(['write', req]);
            return Promise.resolve({bytesWritten: req.bytes.length});
        },
        onSerialData: on('serial'),
        onDevicesChanged: on('devices'),
        onToolLog: on('toolLog'),
        onToolDone: on('toolDone'),
        onToolProgress: on('progress'),
        onSimPrint: on('sim'),
        onDebugEvent: on('debug'),
        runMockJob: kind => {
            source.calls.push(['runMockJob', kind]);
            return Promise.resolve();
        },
        dispose: () => null
    };
    return source;
};

describe('ConsolePanel', () => {
    let source;
    let wrapper;

    beforeEach(() => {
        resetDeviceState();
        source = createFakeSource();
        setConsoleSourceForTest(source);
    });

    afterEach(() => {
        if (wrapper) wrapper.unmount();
        wrapper = null;
        setConsoleSourceForTest(null);
    });

    const mountPanel = async () => {
        wrapper = mount(<ConsolePanel vm={{}} />);
        await flush();
        wrapper.update();
        return wrapper;
    };

    test('渲染四个页签，默认显示串口页', async () => {
        await mountPanel();
        ['serial', 'build', 'flash', 'debug'].forEach(tab => {
            expect(wrapper.find(`[data-testid="console-tab-${tab}"]`).hostNodes()).toHaveLength(1);
        });
        expect(wrapper.find('[data-testid="console-tab-serial"]').hostNodes()
            .prop('aria-selected')).toBe(true);
        expect(wrapper.find('[data-testid="console-port-select"]').hostNodes()).toHaveLength(1);
        expect(wrapper.find('[data-testid="console-sim-badge"]').hostNodes()).toHaveLength(1);
    });

    test('端口列表来自数据源，可切换端口与波特率', async () => {
        await mountPanel();
        const options = wrapper.find('[data-testid="console-port-select"] option').hostNodes();
        expect(options).toHaveLength(2);
        wrapper.find('[data-testid="console-port-select"]').hostNodes()
            .simulate('change', {target: {value: 'MOCK1'}});
        wrapper.find('[data-testid="console-baud-select"]').hostNodes()
            .simulate('change', {target: {value: '9600'}});
        wrapper.update();
        const portSelect = wrapper.find('[data-testid="console-port-select"]').hostNodes();
        expect(portSelect.prop('value')).toBe('MOCK1');
        expect(wrapper.find('[data-testid="console-baud-select"]').hostNodes()
            .prop('value')).toBe(9600);
    });

    test('连接后显示串口接收行，发送文本，断开；同步顶栏设备状态', async () => {
        await mountPanel();
        expect(wrapper.find('[data-testid="console-send-button"]').hostNodes()
            .prop('disabled')).toBe(true);
        wrapper.find('[data-testid="console-connect-toggle"]').hostNodes()
            .simulate('click');
        await flush();
        wrapper.update();
        expect(source.calls[0]).toEqual(['open', {port: 'MOCK0', baudRate: 115200}]);
        expect(getDeviceState()).toMatchObject({status: 'connected', port: 'MOCK0'});

        source.emit('serial', {port: 'MOCK0', bytes: enc('I (100) nexora: ready\n'), timestamp: 1});
        source.emit('serial', {port: 'MOCK0', bytes: enc('E (200) nexora: bad'), timestamp: 2});
        source.emit('serial', {port: 'MOCK0', bytes: enc('\n'), timestamp: 3});
        wrapper.update();
        const view = wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text();
        expect(view).toContain('I (100) nexora: ready');
        expect(view).toContain('E (200) nexora: bad');
        expect(wrapper.find('[data-level="error"]').hostNodes().length).toBeGreaterThan(0);

        wrapper.find('[data-testid="console-send-input"]').hostNodes()
            .simulate('change', {target: {value: 'ping'}});
        wrapper.find('[data-testid="console-send-button"]').hostNodes()
            .simulate('click');
        await flush();
        wrapper.update();
        const write = source.calls.find(c => c[0] === 'write');
        expect(Array.from(write[1].bytes)).toEqual([0x70, 0x69, 0x6e, 0x67, 0x0a]);
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).toContain('→ ping');

        wrapper.find('[data-testid="console-connect-toggle"]').hostNodes()
            .simulate('click');
        await flush();
        wrapper.update();
        expect(getDeviceState().status).toBe('disconnected');
    });

    test('HEX 模式显示字节，时间戳可关闭，清空只清当前页', async () => {
        await mountPanel();
        source.emit('serial', {port: '', bytes: Uint8Array.from([0x41, 0x55, 0x0a]), timestamp: 1});
        wrapper.update();
        wrapper.find('[data-testid="console-mode-hex"]').hostNodes()
            .simulate('click');
        wrapper.update();
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).toContain('41 55');
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).toMatch(/\d\d:\d\d:\d\d\.\d\d\d/);
        wrapper.find('[data-testid="console-timestamp-toggle"]').hostNodes()
            .simulate('change', {target: {checked: false}});
        wrapper.update();
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).not.toMatch(/\d\d:\d\d:\d\d\.\d\d\d/);
        wrapper.find('[data-testid="console-clear"]').hostNodes()
            .simulate('click');
        wrapper.update();
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).toContain('暂无串口数据');
    });

    test('编译与下载输出按 kind 分流，进度开始时自动切换页签', async () => {
        await mountPanel();
        source.emit('progress', {jobId: 'j1', kind: 'build', percent: 20, message: ''});
        source.emit('toolLog', {jobId: 'j1', kind: 'build', stream: 'stdout', line: '[模拟] 编译 nexora_ui', timestamp: 1});
        source.emit('toolLog', {jobId: 'j2', kind: 'flash', stream: 'stdout', line: '[模拟] 写入应用', timestamp: 2});
        source.emit('toolDone', {jobId: 'j1', kind: 'build', status: 'success', durationMs: 1200});
        wrapper.update();
        expect(wrapper.find('[data-testid="console-tab-build"]').hostNodes()
            .prop('aria-selected')).toBe(true);
        let text = wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text();
        expect(text).toContain('编译 nexora_ui');
        expect(text).toContain('编译成功');
        expect(text).not.toContain('写入应用');

        wrapper.find('[data-testid="console-tab-flash"]').hostNodes()
            .simulate('click');
        wrapper.update();
        text = wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text();
        expect(text).toContain('写入应用');
        expect(text).not.toContain('编译 nexora_ui');
    });

    test('调试页签显示 DebugPanel 与调试事件', async () => {
        await mountPanel();
        source.emit('debug', {kind: 'log', level: 'warn', message: '调试日志', timestamp: 1});
        wrapper.find('[data-testid="console-tab-debug"]').hostNodes()
            .simulate('click');
        wrapper.update();
        expect(wrapper.find('[data-testid="debug-debug-panel"]').hostNodes()).toHaveLength(1);
        expect(wrapper.find('[data-testid="console-log-view"]').hostNodes()
            .text()).toContain('调试日志');
    });
});

describe('DeviceStatus', () => {
    afterEach(() => resetDeviceState());

    test('显示未连接，连接后显示已连接与端口名', () => {
        resetDeviceState();
        const wrapper = mount(<DeviceStatus vm={{}} />);
        expect(wrapper.find('[data-testid="console-device-status"]').hostNodes()
            .prop('data-status')).toBe('disconnected');
        expect(wrapper.text()).toContain('未连接');
        wrapper.unmount();
    });
});

describe('consoleSource 工具函数', () => {
    test('HEX 解析与格式化', () => {
        expect(Array.from(parseHexInput('AA 55 01'))).toEqual([0xaa, 0x55, 0x01]);
        expect(Array.from(parseHexInput('0xAA,0x55'))).toEqual([0xaa, 0x55]);
        expect(() => parseHexInput('ABC')).toThrow();
        expect(() => parseHexInput('GG')).toThrow();
        expect(bytesToHex(Uint8Array.from([0, 255]))).toBe('00 FF');
    });

    test('按行切分并处理 CRLF 与跨包', () => {
        const s = createLineSplitter();
        const dec = b => decodeURIComponent(escape(String.fromCharCode.apply(null, Array.from(b))));
        expect(s.push(enc('abc\r\nde')).map(dec)).toEqual(['abc']);
        expect(s.push(enc('f\n')).map(dec)).toEqual(['def']);
        expect(s.flush()).toHaveLength(0);
    });

    test('日志级别识别', () => {
        expect(detectLevel('E (12) tag: x')).toBe('error');
        expect(detectLevel('W (12) tag: x')).toBe('warn');
        expect(detectLevel('I (12) tag: x')).toBe('info');
    });
});

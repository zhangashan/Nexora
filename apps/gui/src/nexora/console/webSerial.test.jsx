/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';

jest.mock('../core', () => ({
    host: {
        simulated: true,
        isAvailable: () => false,
        on: () => () => null
    },
    bus: {
        on: () => () => null,
        emit: () => null
    },
    navigateTo: jest.fn()
}));

import ConsolePanel, {setConsoleSourceForTest} from './ConsolePanel.jsx';
import {createWebSerialConsoleSource, formatWebSerialLabel, isWebSerialSupported} from './webSerial';
import {resetDeviceState} from './deviceState';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const createFakeWebSerialPort = () => {
    const written = [];
    const rxQueue = [];
    let pendingResolve = null;
    let closed = false;
    let openedWith = null;

    const nativePort = {
        getInfo: () => ({usbVendorId: 0x303a, usbProductId: 0x1001}),
        open: jest.fn(opts => {
            openedWith = opts;
            closed = false;
            return Promise.resolve();
        }),
        close: jest.fn(() => {
            closed = true;
            if (pendingResolve) {
                const r = pendingResolve;
                pendingResolve = null;
                r({value: null, done: true});
            }
            return Promise.resolve();
        }),
        readable: {
            getReader: () => ({
                read: () => {
                    if (rxQueue.length) return Promise.resolve({value: rxQueue.shift(), done: false});
                    if (closed) return Promise.resolve({value: null, done: true});
                    return new Promise(resolve => {
                        pendingResolve = resolve;
                    });
                },
                cancel: () => {
                    closed = true;
                    if (pendingResolve) {
                        const r = pendingResolve;
                        pendingResolve = null;
                        r({value: null, done: true});
                    }
                    return Promise.resolve();
                },
                releaseLock: () => null
            })
        },
        writable: {
            getWriter: () => ({
                write: chunk => {
                    written.push(new Uint8Array(chunk));
                    return Promise.resolve();
                },
                releaseLock: () => null
            })
        },
        pushRx: bytes => {
            if (pendingResolve) {
                const r = pendingResolve;
                pendingResolve = null;
                r({value: bytes, done: false});
            } else {
                rxQueue.push(bytes);
            }
        },
        getWritten: () => written,
        getOpenedWith: () => openedWith
    };
    return nativePort;
};

describe('WebSerial adapter & explicit simulation toggle', () => {
    afterEach(() => {
        setConsoleSourceForTest(null);
        resetDeviceState();
    });

    test('isWebSerialSupported & formatWebSerialLabel identify Espressif USB', () => {
        expect(isWebSerialSupported({serial: {requestPort: () => null}})).toBe(true);
        expect(isWebSerialSupported({})).toBe(false);
        const label = formatWebSerialLabel({getInfo: () => ({usbVendorId: 0x303a, usbProductId: 0x1001})}, 1);
        expect(label).toContain('ESP32-S3 USB');
    });

    test('createWebSerialConsoleSource supports requestPort, open, RX stream, TX write, and close', async () => {
        const fakePort = createFakeWebSerialPort();
        const serialApi = {
            getPorts: jest.fn(() => Promise.resolve([])),
            requestPort: jest.fn(() => Promise.resolve(fakePort)),
            addEventListener: jest.fn(),
            removeEventListener: jest.fn()
        };
        const source = createWebSerialConsoleSource({serial: serialApi});
        expect(source.simulated).toBe(false);
        expect(source.mode).toBe('webserial');

        const requested = await source.requestPort();
        expect(requested.port).toBe('webserial:1');
        expect(requested.label).toContain('ESP32-S3 USB');

        const received = [];
        source.onSerialData(ev => received.push(ev));

        await source.open({port: requested.port, baudRate: 115200});
        expect(fakePort.getOpenedWith()).toEqual({baudRate: 115200});

        fakePort.pushRx(Uint8Array.from([72, 73, 10]));
        await flush();
        expect(received).toHaveLength(1);
        expect(Array.from(received[0].bytes)).toEqual([72, 73, 10]);

        const wr = await source.write({port: requested.port, text: 'PING\n'});
        expect(wr.bytesWritten).toBe(5);
        expect(fakePort.getWritten()).toHaveLength(1);

        await source.close({port: requested.port});
        expect(fakePort.close).toHaveBeenCalled();
        source.dispose();
    });

    test('ConsolePanel defaults to non-simulated mode and switches explicitly to simulation mode', async () => {
        const wrapper = mount(<ConsolePanel vm={{}} />);
        await flush();
        wrapper.update();

        // 默认不静默启用模拟模式
        expect(wrapper.find('[data-testid="console-serial-mode"]').hostNodes()
            .prop('value')).toBe('host');
        expect(wrapper.find('[data-testid="console-sim-badge"]').hostNodes()).toHaveLength(0);

        // 用户显式切换到模拟模式后，显示模拟模式徽标与模拟端口
        wrapper.find('[data-testid="console-serial-mode"]').hostNodes()
            .simulate('change', {target: {value: 'simulation'}});
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="console-sim-badge"]').hostNodes()).toHaveLength(1);
        const options = wrapper.find('[data-testid="console-port-select"] option').hostNodes();
        expect(options.length).toBeGreaterThanOrEqual(2);
        wrapper.unmount();
    });
});

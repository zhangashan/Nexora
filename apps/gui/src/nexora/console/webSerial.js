import {encodeText} from './consoleSource';

const KNOWN_USB_VENDORS = {
    0x303a: 'ESP32-S3 USB',
    0x1a86: 'WCH CH343/CH340',
    0x10c4: 'Silicon Labs CP210x',
    0x0403: 'FTDI USB-UART'
};

/**
 * 检测当前浏览器环境是否支持原生 WebSerial API（navigator.serial）。
 * @param {object|null} [nav] 可选 navigator 对象（便于单测注入）
 * @returns {boolean} 是否支持
 */
export const isWebSerialSupported = nav => {
    const target = typeof nav === 'undefined' ?
        (typeof navigator === 'undefined' ? null : navigator) :
        nav;
    return Boolean(
        target &&
        target.serial &&
        typeof target.serial.requestPort === 'function'
    );
};

/**
 * 根据 WebSerial Port 的 USB VID/PID 生成可读名称。
 * @param {object} nativePort SerialPort 实例
 * @param {number} index 序号
 * @returns {string} 显示名称
 */
export const formatWebSerialLabel = (nativePort, index) => {
    try {
        const info = typeof nativePort.getInfo === 'function' ? nativePort.getInfo() : {};
        const vid = info && typeof info.usbVendorId === 'number' ? info.usbVendorId : null;
        const pid = info && typeof info.usbProductId === 'number' ? info.usbProductId : null;
        if (vid !== null) {
            const vendorName = KNOWN_USB_VENDORS[vid] || `VID:0x${vid.toString(16).toUpperCase()}`;
            const pidText = pid === null ? '' : ` (0x${pid.toString(16).toUpperCase()})`;
            return `WebSerial · ${vendorName}${pidText}`;
        }
    } catch (e) {
        // 忽略部分浏览器未实现 getInfo 的情况
    }
    return `WebSerial 端口 #${index}`;
};

/**
 * 基于浏览器原生 navigator.serial 创建 ConsoleSource。
 * 支持授权选择端口、打开/关闭、ReadableStream 接收监控与 WritableStream 发送。
 * @param {object} [options] 配置项
 * @param {object} [options.serial] navigator.serial 实现（默认取全局）
 * @param {object} [options.host] 可选 HostClient（用于透传构建/调试事件）
 * @param {object} [options.bus] 可选核心事件总线
 * @returns {object} ConsoleSource
 */
export const createWebSerialConsoleSource = (options = {}) => {
    const serial = options.serial || (typeof navigator === 'undefined' ? null : navigator.serial);
    const host = options.host || null;
    const bus = options.bus || null;

    const portById = new Map();
    const idByPort = new Map();
    const dataListeners = new Set();
    const deviceListeners = new Set();
    const offs = [];
    let portSeq = 0;
    let active = null;
    let disposed = false;

    const track = off => {
        if (typeof off === 'function') offs.push(off);
        return off;
    };

    const registerNativePort = nativePort => {
        if (idByPort.has(nativePort)) return idByPort.get(nativePort);
        portSeq += 1;
        const id = `webserial:${portSeq}`;
        const entry = {
            port: id,
            label: formatWebSerialLabel(nativePort, portSeq),
            connectionKind: 'webserial',
            leasedBy: null,
            nativePort
        };
        idByPort.set(nativePort, entry);
        portById.set(id, entry);
        return entry;
    };

    const snapshotPorts = () => Array.from(portById.values()).map(({port, label, connectionKind, leasedBy}) => ({
        port,
        label,
        connectionKind,
        leasedBy
    }));

    const notifyDevices = () => {
        const list = snapshotPorts();
        deviceListeners.forEach(fn => fn(list));
    };

    const emitData = (portId, bytes) => {
        const payload = {port: portId, bytes, timestamp: Date.now()};
        dataListeners.forEach(fn => fn(payload));
    };

    const closeActive = async () => {
        const current = active;
        if (!current) return;
        active = null;
        current.closing = true;
        if (current.reader) {
            try {
                await current.reader.cancel();
            } catch (e) {
                // 忽略已取消或断开的 reader
            }
            try {
                current.reader.releaseLock();
            } catch (e) {
                // ignore
            }
        }
        try {
            await current.readLoop;
        } catch (e) {
            // ignore
        }
        try {
            await current.nativePort.close();
        } catch (e) {
            // ignore
        }
    };

    const handleDisconnect = ev => {
        const nativePort = ev && ev.target;
        if (nativePort && idByPort.has(nativePort)) {
            const entry = idByPort.get(nativePort);
            idByPort.delete(nativePort);
            portById.delete(entry.port);
            if (active && active.port === entry.port) {
                closeActive();
            }
            notifyDevices();
        }
    };

    if (serial && typeof serial.addEventListener === 'function') {
        serial.addEventListener('disconnect', handleDisconnect);
        offs.push(() => serial.removeEventListener('disconnect', handleDisconnect));
    }

    const startReadLoop = session => {
        const readable = session.nativePort.readable;
        if (!readable || typeof readable.getReader !== 'function') {
            return Promise.resolve();
        }
        const reader = readable.getReader();
        session.reader = reader;
        return (async () => {
            try {
                while (!session.closing) {
                    const chunk = await reader.read();
                    if (!chunk || chunk.done) break;
                    if (chunk.value && chunk.value.length) {
                        emitData(session.port, new Uint8Array(chunk.value));
                    }
                }
            } catch (e) {
                // 设备拔出或取消读取时退出循环
            } finally {
                try {
                    reader.releaseLock();
                } catch (e) {
                    // ignore
                }
            }
        })();
    };

    return {
        simulated: false,
        mode: 'webserial',
        canRequestPort: true,

        async listPorts () {
            if (!serial) return [];
            if (typeof serial.getPorts === 'function') {
                const granted = await serial.getPorts();
                (granted || []).forEach(p => registerNativePort(p));
            }
            return snapshotPorts();
        },

        async requestPort () {
            if (!serial || typeof serial.requestPort !== 'function') {
                throw new Error('当前浏览器不支持 WebSerial API，请使用 Chrome / Edge 桌面版或切换本地代理模式');
            }
            const nativePort = await serial.requestPort();
            const entry = registerNativePort(nativePort);
            notifyDevices();
            return {port: entry.port, label: entry.label};
        },

        async open ({port, baudRate}) {
            const entry = portById.get(port);
            if (!entry) {
                throw new Error('请先点击“授权串口”选择 WebSerial 设备');
            }
            if (active) await closeActive();
            await entry.nativePort.open({baudRate: Number(baudRate) || 115200});
            const session = {
                port: entry.port,
                nativePort: entry.nativePort,
                reader: null,
                readLoop: null,
                closing: disposed
            };
            const setActive = next => {
                active = next;
            };
            setActive(session);
            session.readLoop = startReadLoop(session);
        },

        async close ({port}) {
            if (!active || (port && active.port !== port)) return;
            await closeActive();
        },

        async write ({port, text, bytes}) {
            if (!active || (port && active.port !== port)) {
                throw new Error('WebSerial 串口未连接');
            }
            const payload = bytes ? new Uint8Array(bytes) : encodeText(text || '');
            const writable = active.nativePort.writable;
            if (!writable || typeof writable.getWriter !== 'function') {
                throw new Error('当前 WebSerial 端口不支持写入');
            }
            const writer = writable.getWriter();
            try {
                await writer.write(payload);
                return {bytesWritten: payload.length};
            } finally {
                try {
                    writer.releaseLock();
                } catch (e) {
                    // ignore
                }
            }
        },

        onSerialData: fn => {
            dataListeners.add(fn);
            return () => dataListeners.delete(fn);
        },

        onDevicesChanged: fn => {
            deviceListeners.add(fn);
            return () => deviceListeners.delete(fn);
        },

        onToolLog: fn => (host && host.on ? track(host.on('toolchain.log', fn)) : () => null),
        onToolDone: fn => (host && host.on ? track(host.on('toolchain.done', fn)) : () => null),
        onToolProgress: fn => (host && host.on ? track(host.on('toolchain.progress', fn)) : () => null),
        onDebugEvent: fn => (host && host.on ? track(host.on('debug.event', fn)) : () => null),
        onSimPrint: fn => (bus ? track(bus.on('console.print', payload => fn({
            text: typeof payload === 'string' ? payload : (payload && payload.text) || '',
            timestamp: (payload && payload.timestamp) || Date.now()
        }))) : () => null),

        dispose () {
            disposed = true;
            closeActive();
            dataListeners.clear();
            deviceListeners.clear();
            offs.splice(0).forEach(off => off());
        }
    };
};

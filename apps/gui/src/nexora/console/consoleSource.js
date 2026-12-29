/**
 * 串口/日志面板数据源抽象。
 *
 * 支持三种显式模式：
 *   - host：通过 host.device 连接真实本地串口（Electron IPC 或本地 Agent）
 *   - webserial：浏览器原生 WebSerial API（navigator.serial）
 *   - simulation：显式模拟模式（用于无硬件演示，界面明确标注“模拟模式”）
 */

export const CONSOLE_TABS = ['serial', 'build', 'flash', 'debug'];

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

export const MAX_LOG_LINES = 5000;

let lineSeq = 0;
export const nextLineId = () => ++lineSeq;

export const bytesToHex = bytes => Array.from(bytes || [])
    .map(b => b.toString(16).toUpperCase()
        .padStart(2, '0'))
    .join(' ');

export const parseHexInput = text => {
    const cleaned = String(text || '').replace(/0x/gi, '')
        .replace(/[\s,]+/g, '');
    if (cleaned.length === 0) return new Uint8Array(0);
    if (!/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0) {
        throw new Error('HEX 格式错误：请输入成对的十六进制字节，例如 AA 55 01');
    }
    const out = new Uint8Array(cleaned.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(cleaned.substr(i * 2, 2), 16);
    return out;
};

export const decodeText = bytes => {
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    try {
        return decodeURIComponent(Array.from(bytes || [])
            .map(b => `%${b.toString(16).padStart(2, '0')}`)
            .join(''));
    } catch (e) {
        return String.fromCharCode.apply(null, Array.from(bytes || []));
    }
};

export const encodeText = text => {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
    return Uint8Array.from(unescape(encodeURIComponent(text)), c => c.charCodeAt(0));
};

export const bytesToBase64 = bytes => {
    let bin = '';
    Array.from(bytes).forEach(b => {
        bin += String.fromCharCode(b);
    });
    return btoa(bin);
};

export const base64ToBytes = b64 => {
    if (!b64) return new Uint8Array(0);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};

export const formatTimestamp = ts => {
    const d = new Date(ts);
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
};

/**
 * 依据 ESP-IDF 日志前缀判断级别。
 * @param {string} text 日志文本
 * @returns {string} error|warn|info|debug
 */
export const detectLevel = text => {
    const m = /^\s*([EWIDV])\s*\(\d+\)/.exec(text || '');
    if (m) return {E: 'error', W: 'warn', I: 'info', D: 'debug', V: 'debug'}[m[1]];
    if (/error|failed|失败|错误/i.test(text || '')) return 'error';
    if (/warn|警告/i.test(text || '')) return 'warn';
    return 'info';
};

export const pushCapped = (list, items, max = MAX_LOG_LINES) => {
    const next = list.concat(items);
    return next.length > max ? next.slice(next.length - max) : next;
};

const LINE_ENDINGS = {none: '', lf: '\n', crlf: '\r\n', cr: '\r'};
export const lineEndingBytes = key => encodeText(LINE_ENDINGS[key] || '');

/**
 * 把串口收到的字节流按行切分。
 * @returns {{push: function(Uint8Array): Uint8Array[], flush: function(): Uint8Array[]}} 切分器
 */
export const createLineSplitter = () => {
    let pending = [];
    return {
        push (bytes) {
            const lines = [];
            Array.from(bytes).forEach(b => {
                if (b === 0x0a) {
                    const line = pending[pending.length - 1] === 0x0d ? pending.slice(0, -1) : pending;
                    lines.push(Uint8Array.from(line));
                    pending = [];
                } else {
                    pending.push(b);
                }
            });
            return lines;
        },
        flush () {
            if (!pending.length) return [];
            const out = [Uint8Array.from(pending)];
            pending = [];
            return out;
        }
    };
};

export const concatBytes = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
};

const hasRealHostDevice = host => Boolean(
    host &&
    host.device &&
    typeof host.device.list === 'function' &&
    host.simulated !== true &&
    (typeof host.isAvailable !== 'function' || host.isAvailable())
);

/**
 * 基于真实 host.device 创建串口数据源（绝不静默伪装成模拟端口）。
 * @param {object} host HostClient
 * @param {object} bus core 事件总线
 * @returns {object} ConsoleSource
 */
export const createRealHostConsoleSource = (host, bus) => {
    const offs = [];
    const track = off => {
        if (typeof off === 'function') offs.push(off);
        return off;
    };
    const real = hasRealHostDevice(host);

    return {
        simulated: false,
        mode: 'host',
        available: real,
        listPorts: () => (real ? Promise.resolve(host.device.list()) : Promise.resolve([])),
        open: ({port, baudRate}) => {
            if (!real) {
                return Promise.reject(new Error('未连接本地串口服务，请启动本地 Agent、使用 WebSerial 或显式切换模拟模式'));
            }
            return host.device.open({port, baudRate});
        },
        close: ({port}) => (real ? host.device.close({port}) : Promise.resolve()),
        write: ({port, text, bytes}) => {
            if (!real) return Promise.reject(new Error('未连接本地串口服务'));
            if (bytes) return host.device.write({port, base64: bytesToBase64(bytes)});
            return host.device.write({port, text: text || ''});
        },
        onSerialData: fn => (real && host.on ? track(host.on('device.data', payload => {
            const bytes = payload.base64 ? base64ToBytes(payload.base64) : encodeText(payload.text || '');
            fn({port: payload.port, bytes, timestamp: payload.timestamp || Date.now()});
        })) : () => null),
        onDevicesChanged: fn => (real && host.on ?
            track(host.on('device.changed', payload => fn(payload.devices || []))) : () => null),
        onToolLog: fn => (host && host.on ? track(host.on('toolchain.log', fn)) : () => null),
        onToolDone: fn => (host && host.on ? track(host.on('toolchain.done', fn)) : () => null),
        onToolProgress: fn => (host && host.on ? track(host.on('toolchain.progress', fn)) : () => null),
        onDebugEvent: fn => (host && host.on ? track(host.on('debug.event', fn)) : () => null),
        onSimPrint: fn => (bus ? track(bus.on('console.print', payload => fn({
            text: typeof payload === 'string' ? payload : (payload && payload.text) || '',
            timestamp: (payload && payload.timestamp) || Date.now()
        }))) : () => null),
        dispose: () => {
            offs.splice(0).forEach(off => off());
        }
    };
};

/**
 * 显式模拟串口数据源：仅在用户主动切换“模拟模式”时启用。
 * @param {object} host HostClient
 * @param {object} bus core 事件总线
 * @returns {object} ConsoleSource
 */
export const createSimulationConsoleSource = (host, bus) => {
    const offs = [];
    const dataListeners = new Set();
    const track = off => {
        if (typeof off === 'function') offs.push(off);
        return off;
    };
    const useHostMock = Boolean(
        host && host.simulated === true && host.device && typeof host.device.list === 'function'
    );
    let mockTimer = null;
    let tick = 0;

    const emitLocal = (port, text) => {
        const bytes = encodeText(text);
        const payload = {port, bytes, timestamp: Date.now()};
        dataListeners.forEach(fn => fn(payload));
    };

    const source = {
        simulated: true,
        mode: 'simulation',
        listPorts: () => (useHostMock ? Promise.resolve(host.device.list()) : Promise.resolve([
            {port: 'SIM0', label: '[模拟] ESP32-S3 USB', connectionKind: 'esp32s3_native_usb', leasedBy: null},
            {port: 'SIM1', label: '[模拟] CH343P UART', connectionKind: 'ch343p_uart', leasedBy: null}
        ])),
        open: ({port, baudRate}) => (
            useHostMock ? host.device.open({port, baudRate}) : Promise.resolve({port, baudRate})
        ),
        close: ({port}) => {
            source.stopMockPrints();
            return useHostMock ? host.device.close({port}) : Promise.resolve();
        },
        write: ({port, text, bytes}) => {
            if (useHostMock) {
                if (bytes) return host.device.write({port, base64: bytesToBase64(bytes)});
                return host.device.write({port, text: text || ''});
            }
            const raw = bytes ? new Uint8Array(bytes) : encodeText(text || '');
            const echo = decodeText(raw).replace(/\r?\n$/, '');
            setTimeout(() => emitLocal(port, `I (sim) echo: ${echo}\n`), 10);
            return Promise.resolve({bytesWritten: raw.length});
        },
        onSerialData: fn => {
            dataListeners.add(fn);
            const offHost = useHostMock && host.on ? track(host.on('device.data', payload => {
                const bytes = payload.base64 ? base64ToBytes(payload.base64) : encodeText(payload.text || '');
                fn({port: payload.port, bytes, timestamp: payload.timestamp || Date.now()});
            })) : () => null;
            return () => {
                dataListeners.delete(fn);
                offHost();
            };
        },
        onDevicesChanged: fn => (useHostMock && host.on ?
            track(host.on('device.changed', payload => fn(payload.devices || []))) : () => null),
        onToolLog: fn => (host && host.on ? track(host.on('toolchain.log', fn)) : () => null),
        onToolDone: fn => (host && host.on ? track(host.on('toolchain.done', fn)) : () => null),
        onToolProgress: fn => (host && host.on ? track(host.on('toolchain.progress', fn)) : () => null),
        onDebugEvent: fn => (host && host.on ? track(host.on('debug.event', fn)) : () => null),
        onSimPrint: fn => (bus ? track(bus.on('console.print', payload => fn({
            text: typeof payload === 'string' ? payload : (payload && payload.text) || '',
            timestamp: (payload && payload.timestamp) || Date.now()
        }))) : () => null),
        startMockPrints: port => {
            source.stopMockPrints();
            tick = 0;
            mockTimer = setInterval(() => {
                tick += 1;
                const line = `I (${tick * 1000}) nexora_sim: heartbeat #${tick}\n`;
                emitLocal(port, line);
            }, 3000);
        },
        stopMockPrints: () => {
            if (mockTimer) {
                clearInterval(mockTimer);
                mockTimer = null;
            }
        },
        runMockJob: (kind, {port} = {}) => {
            if (host && host.toolchain) {
                if (kind === 'flash' && typeof host.toolchain.flash === 'function') {
                    return host.toolchain.flash({port: port || 'SIM0'});
                }
                if (kind === 'build' && typeof host.toolchain.build === 'function') {
                    return host.toolchain.build({});
                }
            }
            return Promise.resolve();
        },
        dispose: () => {
            source.stopMockPrints();
            dataListeners.clear();
            offs.splice(0).forEach(off => off());
        }
    };
    return source;
};

/**
 * 兼容旧入口：根据 host 是否为真实服务返回对应数据源。
 * @param {object} host HostClient
 * @param {object} bus core 事件总线
 * @returns {object} ConsoleSource
 */
export const createHostConsoleSource = (host, bus) => (
    hasRealHostDevice(host) ? createRealHostConsoleSource(host, bus) : createSimulationConsoleSource(host, bus)
);

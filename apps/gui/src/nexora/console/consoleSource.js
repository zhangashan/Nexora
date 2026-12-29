/**
 * 串口/日志面板数据源抽象。
 *
 * ConsolePanel 只依赖这里定义的接口，不直接依赖 host。P1 使用 mock host
 * （src/nexora/core 的 host，simulated === true）；P3 接入真实 device-service /
 * 构建服务时，只需替换 createHostConsoleSource 内部实现或注入其他数据源。
 *
 * 数据源接口 ConsoleSource：
 *   simulated: boolean
 *   listPorts(): Promise<Array<{port, label, connectionKind?, leasedBy?}>>
 *   open({port, baudRate}): Promise<void>
 *   close({port}): Promise<void>
 *   write({port, text?, bytes?}): Promise<{bytesWritten}>
 *   onSerialData(fn({port, bytes: Uint8Array, timestamp})): unsubscribe
 *   onDevicesChanged(fn(ports)): unsubscribe
 *   onToolLog(fn({jobId, kind: 'build'|'flash'|'install'|'generate', stream, line, timestamp})): unsubscribe
 *   onToolDone(fn({jobId, kind, status, durationMs})): unsubscribe
 *   onToolProgress(fn({jobId, kind, percent, message})): unsubscribe
 *   onSimPrint(fn({text, timestamp, source})): unsubscribe
 *   onDebugEvent(fn(DebugEvent)): unsubscribe
 *   runMockJob('build'|'flash', {port}): Promise<void>   // 仅模拟数据源提供
 *   dispose(): void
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
    // 无 TextDecoder 的环境（旧测试运行器）退回手工 UTF-8 解码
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

const concatBytes = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
};

/**
 * 基于 core 提供的 HostClient 创建数据源。
 * @param {object} host HostClient
 * @param {object} bus core 事件总线（可选，用于接收模拟运行打印 console.print）
 * @returns {object} ConsoleSource
 */
export const createHostConsoleSource = (host, bus) => {
    const offs = [];
    const track = off => {
        if (typeof off === 'function') offs.push(off);
        return off;
    };
    const simulated = !host || host.simulated === true;
    let mockTimer = null;

    const source = {
        simulated,
        listPorts: () => Promise.resolve(host ? host.device.list() : []),
        open: ({port, baudRate}) => host.device.open({port, baudRate}),
        close: ({port}) => host.device.close({port}),
        write: ({port, text, bytes}) => {
            if (bytes) return host.device.write({port, base64: bytesToBase64(bytes)});
            return host.device.write({port, text: text || ''});
        },
        onSerialData: fn => track(host.on('device.data', payload => {
            const bytes = payload.base64 ? base64ToBytes(payload.base64) : encodeText(payload.text || '');
            fn({port: payload.port, bytes, timestamp: payload.timestamp || Date.now()});
        })),
        onDevicesChanged: fn => track(host.on('device.changed', payload => fn(payload.devices || []))),
        onToolLog: fn => track(host.on('toolchain.log', fn)),
        onToolDone: fn => track(host.on('toolchain.done', fn)),
        onToolProgress: fn => track(host.on('toolchain.progress', fn)),
        onDebugEvent: fn => track(host.on('debug.event', fn)),
        onSimPrint: fn => (bus ? track(bus.on('console.print', payload => fn({
            text: typeof payload === 'string' ? payload : (payload && payload.text) || '',
            timestamp: (payload && payload.timestamp) || Date.now(),
            source: (payload && payload.source) || 'sim'
        }))) : () => null),

        /**
         * P1 演示：触发 mock 编译 / 下载任务，输出经 toolchain.* 事件回到面板。
         * 真实构建由顶栏“编译 / 烧录”按钮发起，面板只订阅事件。
         */
        /**
         * @param {string} kind build|flash
         * @param {object} options {port}
         * @returns {Promise<void>} 任务结束
         */
        runMockJob: async (kind, {port} = {}) => {
            if (!simulated) throw new Error('仅模拟数据源支持演示任务');
            if (kind === 'build') {
                await host.toolchain.build({});
                return;
            }
            const started = await host.toolchain.build({});
            // 等 mock 编译结束后再烧录
            await new Promise(resolve => {
                const off = host.on('toolchain.done', payload => {
                    if (payload.jobId === started.jobId) {
                        off();
                        resolve();
                    }
                });
            });
            await host.toolchain.flash({buildJobId: started.jobId, port: port || 'MOCK0'});
        },

        /** 模拟设备周期性打印，便于在没有硬件时观察串口页。 */
        /**
         * @param {string} port 端口
         * @param {number} intervalMs 间隔
         * @returns {void}
         */
        startMockPrints: (port, intervalMs = 2000) => {
            if (!simulated || mockTimer) return;
            let n = 0;
            const samples = [
                'I (%t) nexora: ui ready, page=home',
                'I (%t) nexora: touch x=120 y=86',
                'D (%t) lv_timer: handler tick',
                'W (%t) nexora: frame late 3 ms',
                'I (%t) sensor: temp=25.4C'
            ];
            mockTimer = setInterval(() => {
                const text = `${samples[n % samples.length].replace('%t', String(1000 + (n * 250)))}\n`;
                n++;
                host.device.write({port, text}).catch(() => null);
            }, intervalMs);
        },
        stopMockPrints: () => {
            if (mockTimer) clearInterval(mockTimer);
            mockTimer = null;
        },
        dispose: () => {
            if (mockTimer) clearInterval(mockTimer);
            mockTimer = null;
            offs.splice(0).forEach(off => off());
        }
    };
    return source;
};

export {concatBytes};

/* eslint-disable no-bitwise, no-plusplus, no-continue */
/**
 * 浏览器原生 WebSerial ESP32-S3 直接烧录器：
 * - SLIP 帧编解码（0xC0 / 0xDB 0xDC / 0xDB 0xDD）
 * - ESP32-S3 ROM Bootloader 命令封装与响应解析
 * - DTR/RTS 自动进入下载模式、SYNC 握手、SPI_ATTACH/SPI_SET_PARAMS、
 *   FLASH_BEGIN / FLASH_DATA / SPI_FLASH_MD5 / FLASH_END
 * - 纯 JS RFC 1321 MD5 校验与烧录前串口监视器释放协调
 */

export const SLIP_END = 0xC0;
export const SLIP_ESC = 0xDB;
export const SLIP_ESC_END = 0xDC;
export const SLIP_ESC_ESC = 0xDD;

export const ESP_DIRECTION_REQ = 0x00;
export const ESP_DIRECTION_RESP = 0x01;
export const ESP_CHECKSUM_MAGIC = 0xEF;
export const DEFAULT_FLASH_BLOCK_SIZE = 0x400;

export const ESP_ROM_CMD = {
    FLASH_BEGIN: 0x02,
    FLASH_DATA: 0x03,
    FLASH_END: 0x04,
    SYNC: 0x08,
    SPI_SET_PARAMS: 0x0B,
    SPI_ATTACH: 0x0D,
    CHANGE_BAUDRATE: 0x0F,
    SPI_FLASH_MD5: 0x13
};

export const DEFAULT_ESP32S3_PARTITIONS = [
    {id: 'bootloader', name: 'bootloader', address: 0x0, addressHex: '0x0'},
    {id: 'partition_table', name: 'partition_table', address: 0x8000, addressHex: '0x8000'},
    {id: 'app', name: 'app', address: 0x10000, addressHex: '0x10000'}
];

export const FLASH_PHASES = [
    'idle',
    'releasing_port',
    'connecting',
    'syncing',
    'erasing',
    'flashing',
    'verifying',
    'rebooting',
    'done',
    'error',
    'cancelled'
];

export const slipEncode = payload => {
    const src = payload instanceof Uint8Array ? payload : new Uint8Array(payload || []);
    const out = [SLIP_END];
    for (let i = 0; i < src.length; i++) {
        const b = src[i];
        if (b === SLIP_END) {
            out.push(SLIP_ESC, SLIP_ESC_END);
        } else if (b === SLIP_ESC) {
            out.push(SLIP_ESC, SLIP_ESC_ESC);
        } else {
            out.push(b);
        }
    }
    out.push(SLIP_END);
    return new Uint8Array(out);
};

export const slipDecode = frameBytes => {
    const src = frameBytes instanceof Uint8Array ? frameBytes : new Uint8Array(frameBytes || []);
    const out = [];
    let escaping = false;
    for (let i = 0; i < src.length; i++) {
        const b = src[i];
        if (b === SLIP_END) {
            if (escaping) {
                throw new Error('SLIP 帧转义序列未完整结束');
            }
            continue;
        }
        if (escaping) {
            if (b === SLIP_ESC_END) {
                out.push(SLIP_END);
            } else if (b === SLIP_ESC_ESC) {
                out.push(SLIP_ESC);
            } else {
                throw new Error(`非法 SLIP 转义字节: 0x${b.toString(16)}`);
            }
            escaping = false;
        } else if (b === SLIP_ESC) {
            escaping = true;
        } else {
            out.push(b);
        }
    }
    if (escaping) {
        throw new Error('SLIP 帧尾存在未完成的转义符');
    }
    return new Uint8Array(out);
};

export class SlipFrameDecoder {
    constructor () {
        this.inFrame = false;
        this.escaping = false;
        this.current = [];
    }

    reset () {
        this.inFrame = false;
        this.escaping = false;
        this.current = [];
    }

    feed (chunk) {
        const src = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk || []);
        const frames = [];
        for (let i = 0; i < src.length; i++) {
            const b = src[i];
            if (b === SLIP_END) {
                if (this.inFrame && this.current.length > 0 && !this.escaping) {
                    frames.push(new Uint8Array(this.current));
                }
                this.inFrame = true;
                this.escaping = false;
                this.current = [];
                continue;
            }
            if (!this.inFrame) continue;
            if (this.escaping) {
                if (b === SLIP_ESC_END) {
                    this.current.push(SLIP_END);
                } else if (b === SLIP_ESC_ESC) {
                    this.current.push(SLIP_ESC);
                } else {
                    // 损坏转义：丢弃当前帧并等待下一个 SLIP_END
                    this.inFrame = false;
                    this.current = [];
                }
                this.escaping = false;
            } else if (b === SLIP_ESC) {
                this.escaping = true;
            } else {
                this.current.push(b);
            }
        }
        return frames;
    }
}

export const espChecksum = data => {
    const src = data instanceof Uint8Array ? data : new Uint8Array(data || []);
    let chk = ESP_CHECKSUM_MAGIC;
    for (let i = 0; i < src.length; i++) {
        chk ^= src[i];
    }
    return chk & 0xFF;
};

export const writeLe32 = values => {
    const buf = new Uint8Array(values.length * 4);
    const view = new DataView(buf.buffer);
    for (let i = 0; i < values.length; i++) {
        view.setUint32(i * 4, values[i] >>> 0, true);
    }
    return buf;
};

export const buildCommandPacket = (command, data, checksum = 0) => {
    const payload = data instanceof Uint8Array ? data : new Uint8Array(data || []);
    const packet = new Uint8Array(8 + payload.length);
    const view = new DataView(packet.buffer);
    packet[0] = ESP_DIRECTION_REQ;
    packet[1] = command & 0xFF;
    view.setUint16(2, payload.length, true);
    view.setUint32(4, checksum >>> 0, true);
    if (payload.length > 0) {
        packet.set(payload, 8);
    }
    return packet;
};

export const parseResponsePacket = bytes => {
    const src = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (src.length < 10) {
        throw new Error(`ESP ROM 响应帧过短: ${src.length} 字节`);
    }
    const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
    const direction = src[0];
    const command = src[1];
    const size = view.getUint16(2, true);
    const value = view.getUint32(4, true);
    const body = src.subarray(8, Math.min(src.length, 8 + size));
    // ESP32-S3 ROM 在响应尾附带 4 字节状态 [status, error, 0, 0]；兼容 2 字节 stub 状态 [status, error]
    const statusLen = body.length >= 4 && body[body.length - 1] === 0 && body[body.length - 2] === 0 ? 4 : 2;
    const statusOffset = Math.max(0, body.length - statusLen);
    const status = body.length >= 2 ? body[statusOffset] : 1;
    const error = body.length >= 2 ? body[statusOffset + 1] : 0;
    const data = body.subarray(0, statusOffset);
    return {
        direction,
        command,
        size,
        value,
        data,
        status,
        error,
        ok: direction === ESP_DIRECTION_RESP && status === 0
    };
};

// RFC 1321 纯 JS MD5（不依赖 Node crypto，浏览器与测试环境通用）
const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];

const MD5_K = Array.from({length: 64}, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

const leftRotate = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;

export const md5Hex = input => {
    const src = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    const origLenBits = src.length * 8;
    const padLen = ((56 - ((src.length + 1) % 64)) + 64) % 64;
    const totalLen = src.length + 1 + padLen + 8;
    const msg = new Uint8Array(totalLen);
    msg.set(src, 0);
    msg[src.length] = 0x80;
    const view = new DataView(msg.buffer);
    view.setUint32(totalLen - 8, origLenBits >>> 0, true);
    view.setUint32(totalLen - 4, Math.floor(origLenBits / 0x100000000) >>> 0, true);

    let a0 = 0x67452301;
    let b0 = 0xEFCDAB89;
    let c0 = 0x98BADCFE;
    let d0 = 0x10325476;

    const M = new Uint32Array(16);
    for (let offset = 0; offset < totalLen; offset += 64) {
        for (let j = 0; j < 16; j++) {
            M[j] = view.getUint32(offset + (j * 4), true);
        }
        let A = a0;
        let B = b0;
        let C = c0;
        let D = d0;
        for (let i = 0; i < 64; i++) {
            let F;
            let g;
            if (i < 16) {
                F = (B & C) | ((~B) & D);
                g = i;
            } else if (i < 32) {
                F = (D & B) | ((~D) & C);
                g = ((5 * i) + 1) % 16;
            } else if (i < 48) {
                F = B ^ C ^ D;
                g = ((3 * i) + 5) % 16;
            } else {
                F = C ^ (B | (~D));
                g = (7 * i) % 16;
            }
            F = (F + A + MD5_K[i] + M[g]) >>> 0;
            A = D;
            D = C;
            C = B;
            B = (B + leftRotate(F, MD5_S[i])) >>> 0;
        }
        a0 = (a0 + A) >>> 0;
        b0 = (b0 + B) >>> 0;
        c0 = (c0 + C) >>> 0;
        d0 = (d0 + D) >>> 0;
    }

    const digest = new Uint8Array(16);
    const dv = new DataView(digest.buffer);
    dv.setUint32(0, a0, true);
    dv.setUint32(4, b0, true);
    dv.setUint32(8, c0, true);
    dv.setUint32(12, d0, true);
    return Array.from(digest)
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
};

export const parseHexAddress = input => {
    if (typeof input === 'number' && Number.isInteger(input) && input >= 0) {
        return input;
    }
    const text = String(input || '').trim();
    if (!text) {
        throw new Error('分区地址不能为空');
    }
    const normalized = text.toLowerCase().startsWith('0x') ? text.slice(2) : text;
    if (!/^[0-9a-f]+$/i.test(normalized)) {
        throw new Error(`非法十六进制地址: ${text}`);
    }
    const val = parseInt(normalized, 16);
    if (!Number.isSafeInteger(val) || val < 0) {
        throw new Error(`分区地址超出范围: ${text}`);
    }
    return val;
};

export const parseFlasherArgsManifest = manifestInput => {
    const obj = typeof manifestInput === 'string' ? JSON.parse(manifestInput) : manifestInput;
    if (!obj || typeof obj !== 'object') {
        throw new Error('无效的 flasher_args.json 清单');
    }
    const flashFiles = obj.flash_files && typeof obj.flash_files === 'object' ? obj.flash_files : {};
    const entries = Object.keys(flashFiles).map(addrHex => {
        const fileName = String(flashFiles[addrHex]);
        const address = parseHexAddress(addrHex);
        let name = fileName.split('/').pop() || addrHex;
        if (address === 0x0 || fileName.includes('bootloader')) name = 'bootloader';
        else if (address === 0x8000 || fileName.includes('partition')) name = 'partition_table';
        else if (address === 0x10000) name = 'app';
        return {
            id: name,
            name,
            address,
            addressHex: `0x${address.toString(16)}`,
            fileName
        };
    });
    entries.sort((a, b) => a.address - b.address);
    return entries;
};

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const extractMd5FromResponse = respData => {
    if (!respData || respData.length === 0) return '';
    if (respData.length >= 32) {
        const ascii = Array.from(respData.subarray(0, 32))
            .map(b => String.fromCharCode(b))
            .join('');
        if (/^[0-9a-fA-F]{32}$/.test(ascii)) {
            return ascii.toLowerCase();
        }
    }
    if (respData.length >= 16) {
        return Array.from(respData.subarray(0, 16))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    }
    return '';
};

/**
 * ESP32-S3 WebSerial 烧录状态机。
 */
export class Esp32WebSerialFlasher {
    constructor (options = {}) {
        this.sleep = options.sleep || defaultSleep;
        this.commandTimeoutMs = options.commandTimeoutMs || 5000;
        this.syncAttempts = options.syncAttempts || 5;
        this.phase = 'idle';
        this.cancelled = false;
        this.decoder = new SlipFrameDecoder();
        this.pendingFrames = [];
        this.frameWaiters = [];
        this.reader = null;
        this.readLoop = null;
        this.port = null;
    }

    cancel () {
        this.cancelled = true;
        this._rejectWaiters(new Error('烧录已取消'));
    }

    _checkCancelled () {
        if (this.cancelled) {
            const err = new Error('烧录已取消');
            err.cancelled = true;
            throw err;
        }
    }

    _emitProgress (onProgress, payload) {
        this.phase = payload.phase;
        if (typeof onProgress === 'function') {
            onProgress(payload);
        }
    }

    _emitLog (onLog, message, level = 'info') {
        if (typeof onLog === 'function') {
            onLog({level, message, timestamp: Date.now()});
        }
    }

    _pushFrame (frame) {
        if (this.frameWaiters.length > 0) {
            const waiter = this.frameWaiters.shift();
            clearTimeout(waiter.timer);
            waiter.resolve(frame);
        } else {
            this.pendingFrames.push(frame);
        }
    }

    _rejectWaiters (err) {
        while (this.frameWaiters.length > 0) {
            const waiter = this.frameWaiters.shift();
            clearTimeout(waiter.timer);
            waiter.reject(err);
        }
    }

    _nextFrame (timeoutMs) {
        if (this.pendingFrames.length > 0) {
            return Promise.resolve(this.pendingFrames.shift());
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const idx = this.frameWaiters.findIndex(w => w.resolve === resolve);
                if (idx >= 0) this.frameWaiters.splice(idx, 1);
                reject(new Error('等待 ESP32-S3 ROM 响应超时'));
            }, timeoutMs);
            this.frameWaiters.push({resolve, reject, timer});
        });
    }

    _startReading (port) {
        if (!port.readable || typeof port.readable.getReader !== 'function') {
            throw new Error('当前 WebSerial 端口不可读');
        }
        const reader = port.readable.getReader();
        this.reader = reader;
        this.readLoop = (async () => {
            try {
                while (!this.cancelled) {
                    const res = await reader.read();
                    if (!res || res.done) break;
                    if (res.value && res.value.length > 0) {
                        const frames = this.decoder.feed(new Uint8Array(res.value));
                        for (let i = 0; i < frames.length; i++) {
                            this._pushFrame(frames[i]);
                        }
                    }
                }
            } catch (e) {
                // 取消读取或串口关闭时退出
            } finally {
                try {
                    reader.releaseLock();
                } catch (e) {
                    // ignore
                }
            }
        })();
    }

    async _writeSlip (port, packet) {
        if (!port.writable || typeof port.writable.getWriter !== 'function') {
            throw new Error('当前 WebSerial 端口不可写');
        }
        const writer = port.writable.getWriter();
        try {
            await writer.write(slipEncode(packet));
        } finally {
            try {
                writer.releaseLock();
            } catch (e) {
                // ignore
            }
        }
    }

    async _sendCommand (port, command, data, checksum = 0, timeoutMs = this.commandTimeoutMs) {
        this._checkCancelled();
        const packet = buildCommandPacket(command, data, checksum);
        await this._writeSlip(port, packet);

        const deadline = Date.now() + timeoutMs;
        while (Date.now() <= deadline) {
            this._checkCancelled();
            const remaining = Math.max(10, deadline - Date.now());
            const raw = await this._nextFrame(remaining);
            const resp = parseResponsePacket(raw);
            if (resp.direction === ESP_DIRECTION_RESP && resp.command === command) {
                if (!resp.ok) {
                    throw new Error(
                        `ESP ROM 命令 0x${command.toString(16)} 失败 ` +
                        `(status=${resp.status}, error=0x${resp.error.toString(16)})`
                    );
                }
                return resp;
            }
        }
        throw new Error(`ESP ROM 命令 0x${command.toString(16)} 响应超时`);
    }

    async _enterBootloader (port) {
        if (typeof port.setSignals !== 'function') return;
        // ESP32-S3 自动下载模式时序：拉低 GPIO0 并触发 EN 复位
        await port.setSignals({dataTerminalReady: false, requestToSend: true});
        await this.sleep(80);
        await port.setSignals({dataTerminalReady: true, requestToSend: false});
        await this.sleep(50);
        await port.setSignals({dataTerminalReady: false, requestToSend: false});
        await this.sleep(50);
    }

    async _hardReset (port) {
        if (typeof port.setSignals !== 'function') return;
        await port.setSignals({dataTerminalReady: false, requestToSend: true});
        await this.sleep(60);
        await port.setSignals({dataTerminalReady: false, requestToSend: false});
    }

    async _cleanupPort (port) {
        if (this.reader) {
            try {
                await this.reader.cancel();
            } catch (e) {
                // ignore
            }
            this.reader = null;
        }
        if (this.readLoop) {
            try {
                await this.readLoop;
            } catch (e) {
                // ignore
            }
            this.readLoop = null;
        }
        if (port && typeof port.close === 'function') {
            try {
                await port.close();
            } catch (e) {
                // ignore
            }
        }
    }

    async flash ({
        port,
        partitions,
        baudRate = 115200,
        flashBaudRate = 115200,
        blockSize = DEFAULT_FLASH_BLOCK_SIZE,
        verifyMd5 = true,
        rebootAfter = true,
        releaseSerialPort,
        onProgress,
        onLog
    }) {
        this.cancelled = false;
        this.decoder.reset();
        this.pendingFrames = [];
        this.frameWaiters = [];
        this.port = port;

        const validPartitions = (partitions || [])
            .filter(p => p && p.data && p.data.length > 0)
            .map(p => ({
                name: p.name || `0x${parseHexAddress(p.address).toString(16)}`,
                address: parseHexAddress(p.address),
                data: p.data instanceof Uint8Array ? p.data : new Uint8Array(p.data)
            }));

        if (!port) {
            throw new Error('请先选择 WebSerial USB 串口设备');
        }
        if (validPartitions.length === 0) {
            throw new Error('请至少导入一个 .bin 固件分区文件');
        }

        const totalBytes = validPartitions.reduce((sum, p) => sum + p.data.length, 0);
        let writtenBytes = 0;

        try {
            // 1. 协调释放已打开的串口监视器
            this._emitProgress(onProgress, {
                phase: 'releasing_port',
                partitionName: '',
                writtenBytes: 0,
                totalBytes,
                percent: 0,
                message: '正在释放串口监视器占用...'
            });
            if (typeof releaseSerialPort === 'function') {
                await releaseSerialPort();
                this._emitLog(onLog, '已释放串口监视器，准备通过 WebSerial 打开设备');
            }
            this._checkCancelled();

            // 2. 打开串口并触发下载模式
            this._emitProgress(onProgress, {
                phase: 'connecting',
                partitionName: '',
                writtenBytes: 0,
                totalBytes,
                percent: 2,
                message: `正在以 ${baudRate} bps 打开 WebSerial 端口...`
            });
            if (typeof port.open === 'function') {
                await port.open({baudRate});
            }
            this._startReading(port);
            await this._enterBootloader(port);
            this._emitLog(onLog, '已发送 DTR/RTS 复位时序，尝试进入 ESP32-S3 ROM 下载模式');

            // 3. SYNC 握手
            this._emitProgress(onProgress, {
                phase: 'syncing',
                partitionName: '',
                writtenBytes: 0,
                totalBytes,
                percent: 5,
                message: '正在与 ESP32-S3 ROM Bootloader 握手...'
            });
            const syncPayload = new Uint8Array(36);
            syncPayload[0] = 0x07;
            syncPayload[1] = 0x07;
            syncPayload[2] = 0x12;
            syncPayload[3] = 0x20;
            syncPayload.fill(0x55, 4);

            let synced = false;
            let lastSyncErr = null;
            for (let attempt = 1; attempt <= this.syncAttempts; attempt++) {
                this._checkCancelled();
                try {
                    await this._sendCommand(
                        port,
                        ESP_ROM_CMD.SYNC,
                        syncPayload,
                        0,
                        Math.min(1000, this.commandTimeoutMs)
                    );
                    synced = true;
                    break;
                } catch (err) {
                    lastSyncErr = err;
                    this._emitLog(onLog, `SYNC 握手第 ${attempt}/${this.syncAttempts} 次重试...`, 'warn');
                    await this.sleep(80);
                }
            }
            if (!synced) {
                throw new Error(
                    `ESP32-S3 ROM SYNC 握手失败: ${lastSyncErr ? lastSyncErr.message : '设备无响应'}`
                );
            }
            // 清空 ROM 可能回发的冗余 SYNC 帧
            this.pendingFrames = [];
            this._emitLog(onLog, 'ESP32-S3 ROM Bootloader 握手成功');

            // 4. SPI_ATTACH & SPI_SET_PARAMS
            await this._sendCommand(port, ESP_ROM_CMD.SPI_ATTACH, writeLe32([0, 0]));
            await this._sendCommand(
                port,
                ESP_ROM_CMD.SPI_SET_PARAMS,
                writeLe32([0, 16 * 1024 * 1024, 64 * 1024, 4096, 256, 0xFFFF])
            );

            // 可选波特率提速
            if (flashBaudRate && flashBaudRate !== baudRate) {
                await this._sendCommand(port, ESP_ROM_CMD.CHANGE_BAUDRATE, writeLe32([flashBaudRate, baudRate]));
                this._emitLog(onLog, `已请求 ROM 切换烧录波特率至 ${flashBaudRate} bps`);
            }

            // 5. 逐分区擦除、写入、校验
            for (let pIdx = 0; pIdx < validPartitions.length; pIdx++) {
                const part = validPartitions[pIdx];
                this._checkCancelled();

                const numBlocks = Math.ceil(part.data.length / blockSize);
                const eraseSize = numBlocks * blockSize;
                const addrHex = `0x${part.address.toString(16)}`;

                this._emitProgress(onProgress, {
                    phase: 'erasing',
                    partitionName: part.name,
                    writtenBytes,
                    totalBytes,
                    percent: Math.min(95, Math.round(8 + ((writtenBytes / totalBytes) * 84))),
                    message: `正在擦除分区 ${part.name} (${addrHex}, ${part.data.length} 字节)...`
                });
                this._emitLog(onLog, `开始写入分区 ${part.name} @ ${addrHex} (${part.data.length} 字节, ${numBlocks} 块)`);

                await this._sendCommand(
                    port,
                    ESP_ROM_CMD.FLASH_BEGIN,
                    writeLe32([eraseSize, numBlocks, blockSize, part.address])
                );

                for (let seq = 0; seq < numBlocks; seq++) {
                    this._checkCancelled();
                    const start = seq * blockSize;
                    const end = Math.min(start + blockSize, part.data.length);
                    const block = new Uint8Array(blockSize);
                    block.fill(0xFF);
                    block.set(part.data.subarray(start, end), 0);

                    const header = writeLe32([blockSize, seq, 0, 0]);
                    const cmdData = new Uint8Array(16 + blockSize);
                    cmdData.set(header, 0);
                    cmdData.set(block, 16);

                    await this._sendCommand(
                        port,
                        ESP_ROM_CMD.FLASH_DATA,
                        cmdData,
                        espChecksum(block)
                    );

                    writtenBytes += end - start;
                    const pct = Math.min(95, Math.round(8 + ((writtenBytes / totalBytes) * 84)));
                    this._emitProgress(onProgress, {
                        phase: 'flashing',
                        partitionName: part.name,
                        writtenBytes,
                        totalBytes,
                        percent: pct,
                        message: `正在烧录 ${part.name} (${seq + 1}/${numBlocks})`
                    });
                }

                if (verifyMd5) {
                    this._emitProgress(onProgress, {
                        phase: 'verifying',
                        partitionName: part.name,
                        writtenBytes,
                        totalBytes,
                        percent: Math.min(97, Math.round(8 + ((writtenBytes / totalBytes) * 87))),
                        message: `正在 MD5 校验分区 ${part.name}...`
                    });
                    const md5Resp = await this._sendCommand(
                        port,
                        ESP_ROM_CMD.SPI_FLASH_MD5,
                        writeLe32([part.address, part.data.length, 0, 0])
                    );
                    const deviceMd5 = extractMd5FromResponse(md5Resp.data);
                    const expectedMd5 = md5Hex(part.data);
                    if (deviceMd5 !== expectedMd5) {
                        throw new Error(
                            `分区 ${part.name} MD5 校验不一致: 期望 ${expectedMd5}, 设备返回 ${deviceMd5 || '(空)'}`
                        );
                    }
                    this._emitLog(onLog, `分区 ${part.name} MD5 校验通过 (${expectedMd5.slice(0, 12)}...)`);
                }
            }

            // 6. FLASH_END 与硬复位重启
            if (rebootAfter) {
                this._emitProgress(onProgress, {
                    phase: 'rebooting',
                    partitionName: '',
                    writtenBytes: totalBytes,
                    totalBytes,
                    percent: 98,
                    message: '烧录完成，正在重启 ESP32-S3...'
                });
                await this._sendCommand(port, ESP_ROM_CMD.FLASH_END, writeLe32([0]));
                await this._hardReset(port);
                this._emitLog(onLog, '已触发设备重启，可重新连接串口监视器');
            }

            const result = {
                ok: true,
                partitionsFlashed: validPartitions.length,
                totalBytes
            };
            this._emitProgress(onProgress, {
                phase: 'done',
                partitionName: '',
                writtenBytes: totalBytes,
                totalBytes,
                percent: 100,
                message: `烧录完成（共 ${validPartitions.length} 个分区，${totalBytes} 字节）`
            });
            return result;
        } catch (err) {
            const isCancel = Boolean(this.cancelled || (err && err.cancelled));
            this._emitProgress(onProgress, {
                phase: isCancel ? 'cancelled' : 'error',
                partitionName: '',
                writtenBytes,
                totalBytes,
                percent: isCancel ? 0 : Math.min(99, Math.round((writtenBytes / Math.max(1, totalBytes)) * 100)),
                message: err && err.message ? err.message : 'WebSerial 烧录失败'
            });
            const errMsg = err && err.message ? err.message : 'WebSerial 烧录失败';
            this._emitLog(onLog, errMsg, isCancel ? 'warn' : 'error');
            throw err;
        } finally {
            await this._cleanupPort(port);
        }
    }
}

export const createEsp32WebSerialFlasher = options => new Esp32WebSerialFlasher(options);

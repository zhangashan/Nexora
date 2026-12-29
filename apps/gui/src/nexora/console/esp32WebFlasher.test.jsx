/* eslint-env jest */
/* eslint-disable no-bitwise, react/jsx-no-bind */
import {
    ESP_DIRECTION_RESP,
    ESP_ROM_CMD,
    Esp32WebSerialFlasher,
    SlipFrameDecoder,
    buildCommandPacket,
    espChecksum,
    md5Hex,
    parseFlasherArgsManifest,
    parseHexAddress,
    parseResponsePacket,
    slipDecode,
    slipEncode
} from './esp32WebFlasher';

const buildRomResponse = (command, data = new Uint8Array(0), status = 0, error = 0) => {
    const body = new Uint8Array(data.length + 4);
    body.set(data, 0);
    body[data.length] = status;
    body[data.length + 1] = error;
    body[data.length + 2] = 0;
    body[data.length + 3] = 0;

    const pkt = new Uint8Array(8 + body.length);
    const view = new DataView(pkt.buffer);
    pkt[0] = ESP_DIRECTION_RESP;
    pkt[1] = command;
    view.setUint16(2, body.length, true);
    view.setUint32(4, 0, true);
    pkt.set(body, 8);
    return slipEncode(pkt);
};

const createMockEsp32Port = (options = {}) => {
    const rxQueue = [];
    const rxWaiters = [];
    const txCommands = [];
    const signals = [];
    const writtenPartitions = new Map();
    const txDecoder = new SlipFrameDecoder();
    let currentFlash = null;
    let closed = false;

    const pushRx = bytes => {
        if (rxWaiters.length > 0) {
            rxWaiters.shift()({value: bytes, done: false});
        } else {
            rxQueue.push(bytes);
        }
    };

    const handlePacket = pkt => {
        const view = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
        const cmd = pkt[1];
        const size = view.getUint16(2, true);
        const checksum = view.getUint32(4, true);
        const data = pkt.subarray(8, 8 + size);
        txCommands.push({cmd, size, checksum, data: new Uint8Array(data)});

        if (cmd === ESP_ROM_CMD.SYNC) {
            pushRx(buildRomResponse(cmd));
            return;
        }
        if (
            cmd === ESP_ROM_CMD.SPI_ATTACH ||
            cmd === ESP_ROM_CMD.SPI_SET_PARAMS ||
            cmd === ESP_ROM_CMD.CHANGE_BAUDRATE
        ) {
            pushRx(buildRomResponse(cmd));
            return;
        }
        if (cmd === ESP_ROM_CMD.FLASH_BEGIN) {
            const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const eraseSize = dv.getUint32(0, true);
            const numBlocks = dv.getUint32(4, true);
            const blockSize = dv.getUint32(8, true);
            const address = dv.getUint32(12, true);
            currentFlash = {address, eraseSize, numBlocks, blockSize, blocks: []};
            pushRx(buildRomResponse(cmd));
            return;
        }
        if (cmd === ESP_ROM_CMD.FLASH_DATA) {
            const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const blockSize = dv.getUint32(0, true);
            const seq = dv.getUint32(4, true);
            const block = data.subarray(16, 16 + blockSize);
            if (espChecksum(block) !== checksum) {
                pushRx(buildRomResponse(cmd, new Uint8Array(0), 1, 0x05));
                return;
            }
            if (options.failAtSeq === seq) {
                pushRx(buildRomResponse(cmd, new Uint8Array(0), 1, 0x07));
                return;
            }
            currentFlash.blocks[seq] = new Uint8Array(block);
            if (typeof options.onFlashData === 'function') {
                options.onFlashData(seq);
            }
            pushRx(buildRomResponse(cmd));
            return;
        }
        if (cmd === ESP_ROM_CMD.SPI_FLASH_MD5) {
            const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const address = dv.getUint32(0, true);
            const length = dv.getUint32(4, true);
            let combined = new Uint8Array(0);
            if (currentFlash && currentFlash.address === address) {
                const total = currentFlash.blocks.reduce((s, b) => s + b.length, 0);
                const full = new Uint8Array(total);
                let off = 0;
                currentFlash.blocks.forEach(b => {
                    full.set(b, off);
                    off += b.length;
                });
                combined = full.subarray(0, length);
                writtenPartitions.set(address, combined);
            }
            const hex = options.corruptMd5 ? '00000000000000000000000000000000' : md5Hex(combined);
            const ascii = Uint8Array.from(hex, c => c.charCodeAt(0));
            pushRx(buildRomResponse(cmd, ascii));
            return;
        }
        if (cmd === ESP_ROM_CMD.FLASH_END) {
            pushRx(buildRomResponse(cmd));
        }
    };

    const port = {
        open: jest.fn(() => Promise.resolve()),
        close: jest.fn(() => {
            closed = true;
            while (rxWaiters.length > 0) {
                rxWaiters.shift()({value: null, done: true});
            }
            return Promise.resolve();
        }),
        setSignals: jest.fn(sig => {
            signals.push(sig);
            return Promise.resolve();
        }),
        readable: {
            getReader: () => ({
                read: () => {
                    if (rxQueue.length > 0) {
                        return Promise.resolve({value: rxQueue.shift(), done: false});
                    }
                    if (closed) {
                        return Promise.resolve({value: null, done: true});
                    }
                    return new Promise(resolve => rxWaiters.push(resolve));
                },
                cancel: () => {
                    closed = true;
                    while (rxWaiters.length > 0) {
                        rxWaiters.shift()({value: null, done: true});
                    }
                    return Promise.resolve();
                },
                releaseLock: () => null
            })
        },
        writable: {
            getWriter: () => ({
                write: bytes => {
                    const frames = txDecoder.feed(bytes);
                    frames.forEach(handlePacket);
                    return Promise.resolve();
                },
                releaseLock: () => null
            })
        }
    };

    return {port, txCommands, signals, writtenPartitions};
};

describe('esp32WebFlasher protocol helpers', () => {
    test('SLIP 编解码正确转义 0xC0 与 0xDB 并支持分片流式解码', () => {
        const raw = new Uint8Array([0x01, 0xC0, 0x02, 0xDB, 0x03]);
        const encoded = slipEncode(raw);
        expect(Array.from(encoded)).toEqual([0xC0, 0x01, 0xDB, 0xDC, 0x02, 0xDB, 0xDD, 0x03, 0xC0]);
        expect(Array.from(slipDecode(encoded))).toEqual(Array.from(raw));

        const decoder = new SlipFrameDecoder();
        const part1 = decoder.feed(encoded.subarray(0, 4));
        const part2 = decoder.feed(encoded.subarray(4));
        expect(part1).toHaveLength(0);
        expect(part2).toHaveLength(1);
        expect(Array.from(part2[0])).toEqual(Array.from(raw));
    });

    test('RFC 1321 MD5 与 ESP 命令/响应帧解析正确', () => {
        expect(md5Hex(new Uint8Array(0))).toBe('d41d8cd98f00b204e9800998ecf8427e');
        expect(md5Hex(Uint8Array.from('hello', c => c.charCodeAt(0)))).toBe('5d41402abc4b2a76b9719d911017c592');

        const cmd = buildCommandPacket(ESP_ROM_CMD.SYNC, new Uint8Array([0x07, 0x07]), 0x12345678);
        expect(cmd[0]).toBe(0x00);
        expect(cmd[1]).toBe(ESP_ROM_CMD.SYNC);
        expect(cmd[2]).toBe(2);

        const respRaw = slipDecode(buildRomResponse(ESP_ROM_CMD.SYNC, new Uint8Array([0xAA]), 0, 0));
        const parsed = parseResponsePacket(respRaw);
        expect(parsed.ok).toBe(true);
        expect(parsed.command).toBe(ESP_ROM_CMD.SYNC);
        expect(Array.from(parsed.data)).toEqual([0xAA]);
    });

    test('解析 flasher_args.json 与十六进制分区地址', () => {
        expect(parseHexAddress('0x10000')).toBe(0x10000);
        expect(parseHexAddress('8000')).toBe(0x8000);
        const list = parseFlasherArgsManifest({
            flash_files: {
                '0x10000': 'nexora_app.bin',
                '0x0': 'bootloader/bootloader.bin',
                '0x8000': 'partition_table/partition-table.bin'
            }
        });
        expect(list.map(x => [x.name, x.address])).toEqual([
            ['bootloader', 0x0],
            ['partition_table', 0x8000],
            ['app', 0x10000]
        ]);
    });
});

describe('Esp32WebSerialFlasher state machine', () => {
    test('完整执行释放串口 -> 握手 -> 多分区擦写 -> MD5 校验 -> 重启', async () => {
        const {port, txCommands, signals, writtenPartitions} = createMockEsp32Port();
        const releaseSerialPort = jest.fn(() => Promise.resolve());
        const phases = [];
        const logs = [];

        const bootloader = new Uint8Array(600).fill(0xA5);
        const app = new Uint8Array(1500);
        for (let i = 0; i < app.length; i++) app[i] = i & 0xFF;

        const flasher = new Esp32WebSerialFlasher({sleep: () => Promise.resolve()});
        const res = await flasher.flash({
            port,
            partitions: [
                {name: 'bootloader', address: 0x0, data: bootloader},
                {name: 'app', address: 0x10000, data: app}
            ],
            blockSize: 0x400,
            releaseSerialPort,
            onProgress: p => phases.push(p.phase),
            onLog: l => logs.push(l.message)
        });

        expect(res).toEqual({ok: true, partitionsFlashed: 2, totalBytes: 2100});
        expect(releaseSerialPort).toHaveBeenCalledTimes(1);
        expect(port.open).toHaveBeenCalledWith({baudRate: 115200});
        expect(signals.length).toBeGreaterThanOrEqual(4);
        expect(phases[0]).toBe('releasing_port');
        expect(phases).toContain('syncing');
        expect(phases).toContain('erasing');
        expect(phases).toContain('flashing');
        expect(phases).toContain('verifying');
        expect(phases).toContain('rebooting');
        expect(phases[phases.length - 1]).toBe('done');
        expect(txCommands.some(c => c.cmd === ESP_ROM_CMD.FLASH_END)).toBe(true);
        expect(md5Hex(writtenPartitions.get(0x10000))).toBe(md5Hex(app));
        expect(port.close).toHaveBeenCalled();
    });

    test('MD5 校验不一致时上报 error 并关闭串口', async () => {
        const {port} = createMockEsp32Port({corruptMd5: true});
        const phases = [];
        const flasher = new Esp32WebSerialFlasher({sleep: () => Promise.resolve()});
        let caught = null;
        try {
            await flasher.flash({
                port,
                partitions: [{name: 'app', address: 0x10000, data: new Uint8Array([1, 2, 3, 4])}],
                onProgress: p => phases.push(p.phase)
            });
        } catch (err) {
            caught = err;
        }
        expect(caught).not.toBeNull();
        expect(caught.message).toContain('MD5 校验不一致');
        expect(phases[phases.length - 1]).toBe('error');
        expect(port.close).toHaveBeenCalled();
    });

    test('烧录中途取消会立即中止并进入 cancelled 状态', async () => {
        let activeFlasher = null;
        const {port} = createMockEsp32Port({
            onFlashData: seq => {
                if (seq === 0 && activeFlasher) activeFlasher.cancel();
            }
        });
        const phases = [];
        const flasher = new Esp32WebSerialFlasher({sleep: () => Promise.resolve()});
        activeFlasher = flasher;
        let caught = null;
        try {
            await flasher.flash({
                port,
                partitions: [{name: 'app', address: 0x10000, data: new Uint8Array(2500).fill(0x33)}],
                blockSize: 0x400,
                onProgress: p => phases.push(p.phase)
            });
        } catch (err) {
            caught = err;
        }
        expect(caught).not.toBeNull();
        expect(caught.message).toContain('烧录已取消');
        expect(phases[phases.length - 1]).toBe('cancelled');
        expect(port.close).toHaveBeenCalled();
    });
});

describe('WebFlashPanel UI integration', () => {
    test('选择固件后点击烧录会协调释放串口并展示完成状态', async () => {
        const React = require('react');
        const {mount} = require('enzyme');
        const WebFlashPanel = require('./WebFlashPanel.jsx').default;
        const {port} = createMockEsp32Port();
        const serial = {requestPort: jest.fn(() => Promise.resolve(port))};
        const onBeforeFlash = jest.fn(() => Promise.resolve());
        const logs = [];

        const makeFlasher = function () {
            return new Esp32WebSerialFlasher({sleep: () => Promise.resolve()});
        };
        const handleLog = function (l) {
            logs.push(l.message);
        };
        const wrapper = mount(
            <WebFlashPanel
                serial={serial}
                createFlasher={makeFlasher}
                onBeforeFlash={onBeforeFlash}
                onLog={handleLog}
            />
        );

        const fakeFile = {
            name: 'nexora_app.bin',
            arrayBuffer: () => Promise.resolve(new Uint8Array([0xE9, 0x01, 0x02, 0x03]).buffer)
        };
        wrapper.find('[data-testid="webflash-file-app"]').simulate('change', {
            currentTarget: {getAttribute: () => 'app'},
            target: {files: [fakeFile]}
        });
        await new Promise(resolve => setTimeout(resolve, 10));
        wrapper.update();

        wrapper.find('[data-testid="webflash-start-button"]').simulate('click');
        await new Promise(resolve => setTimeout(resolve, 30));
        wrapper.update();

        expect(serial.requestPort).toHaveBeenCalledTimes(1);
        expect(onBeforeFlash).toHaveBeenCalledTimes(1);
        expect(wrapper.find('[data-testid="webflash-phase"]').text()).toBe('烧录完成');
        expect(logs.some(m => m.includes('MD5 校验通过'))).toBe(true);
        wrapper.unmount();
    });
});

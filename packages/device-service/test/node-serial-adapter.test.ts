import { describe, expect, it } from "vitest";
import {
  NodeSerialTransportAdapter,
  normalizeSerialPortPath,
  type NativeSerialPortInfo,
  type NativeSerialPortInstance,
  type NativeSerialPortModule,
} from "../src/index.js";

function createMockSerialPortModule(ports: NativeSerialPortInfo[]) {
  const createdInstances: Array<{
    options: { path: string; baudRate: number };
    written: Uint8Array[];
    signalsHistory: Array<{ dtr?: boolean; rts?: boolean }>;
    baudHistory: number[];
    emitData: (chunk: Uint8Array) => void;
    emitError: (err: Error) => void;
    emitClose: () => void;
  }> = [];

  class MockNativeSerialPort implements NativeSerialPortInstance {
    isOpen = false;
    private readonly dataCbs = new Set<(chunk: Uint8Array | Buffer) => void>();
    private readonly errCbs = new Set<(err: Error) => void>();
    private readonly closeCbs = new Set<() => void>();
    private readonly record;

    constructor(options: { path: string; baudRate: number }) {
      this.record = {
        options,
        written: [] as Uint8Array[],
        signalsHistory: [] as Array<{ dtr?: boolean; rts?: boolean }>,
        baudHistory: [options.baudRate],
        emitData: (chunk: Uint8Array) => {
          for (const cb of this.dataCbs) cb(chunk);
        },
        emitError: (err: Error) => {
          for (const cb of this.errCbs) cb(err);
        },
        emitClose: () => {
          this.isOpen = false;
          for (const cb of this.closeCbs) cb();
        },
      };
      createdInstances.push(this.record);
    }

    static async list(): Promise<NativeSerialPortInfo[]> {
      return ports;
    }

    open(cb?: (err?: Error | null) => void): void {
      this.isOpen = true;
      cb?.(null);
    }

    close(cb?: (err?: Error | null) => void): void {
      this.isOpen = false;
      for (const fn of this.closeCbs) fn();
      cb?.(null);
    }

    write(data: Uint8Array | Buffer, cb?: (err?: Error | null) => void): boolean {
      this.record.written.push(new Uint8Array(data));
      cb?.(null);
      return true;
    }

    update(options: { baudRate: number }, cb?: (err?: Error | null) => void): void {
      this.record.baudHistory.push(options.baudRate);
      cb?.(null);
    }

    set(options: { dtr?: boolean; rts?: boolean }, cb?: (err?: Error | null) => void): void {
      this.record.signalsHistory.push({ dtr: options.dtr, rts: options.rts });
      cb?.(null);
    }

    on(event: "data" | "error" | "close", listener: (...args: any[]) => void): this {
      if (event === "data") this.dataCbs.add(listener);
      else if (event === "error") this.errCbs.add(listener);
      else if (event === "close") this.closeCbs.add(listener);
      return this;
    }
  }

  const mod: NativeSerialPortModule = {
    SerialPort: MockNativeSerialPort,
    version: "12.0.0-mock",
  };

  return { mod, createdInstances };
}

describe("NodeSerialTransportAdapter 原生 serialport 适配层", () => {
  it("未安装 serialport 时 probeNativeSerialSupport 返回清晰安装指引，且 listPorts/openPort 优雅降级不崩溃", async () => {
    const failingLoader = async (): Promise<NativeSerialPortModule> => {
      throw new Error("Cannot find package 'serialport'");
    };

    const staticProbe = await NodeSerialTransportAdapter.probeNativeSerialSupport(
      failingLoader,
      "linux"
    );
    expect(staticProbe.available).toBe(false);
    expect(staticProbe.packageName).toBe("serialport");
    expect(staticProbe.supportedPortPatterns).toEqual(["/dev/ttyACM*", "/dev/ttyUSB*"]);
    expect(staticProbe.installGuide).toContain("pnpm add serialport");
    expect(staticProbe.installGuide).toContain("dialout");
    expect(staticProbe.reason).toContain("Cannot find package");

    const adapter = new NodeSerialTransportAdapter({
      serialportLoader: failingLoader,
      platform: "win32",
    });
    const instProbe = await adapter.probeNativeSerialSupport();
    expect(instProbe.available).toBe(false);
    expect(instProbe.supportedPortPatterns).toContain("COM<n>");

    expect(await adapter.listPorts()).toEqual([]);
    await expect(adapter.openPort("COM3", { baudRate: 115200 })).rejects.toThrow("pnpm add serialport");
    adapter.dispose();
  });

  it("支持多平台端口路径规范化与元数据枚举（Windows COMx、Linux /dev/ttyACM* & ttyUSB*、macOS /dev/cu.usb*）", async () => {
    expect(normalizeSerialPortPath("\\\\.\\com12", "win32")).toBe("COM12");
    expect(normalizeSerialPortPath("com3", "win32")).toBe("COM3");
    expect(normalizeSerialPortPath("/dev/ttyACM0", "linux")).toBe("/dev/ttyACM0");
    expect(normalizeSerialPortPath("/dev/cu.usbmodem1101", "darwin")).toBe("/dev/cu.usbmodem1101");

    const mockPorts: NativeSerialPortInfo[] = [
      {
        path: "\\\\.\\COM3",
        vendorId: "303A",
        productId: "1001",
        manufacturer: "Espressif",
        serialNumber: "ESP32S3-001",
        friendlyName: "USB JTAG/serial debug unit (COM3)",
      },
      {
        path: "/dev/ttyACM0",
        vendorId: "303a",
        productId: "1001",
        manufacturer: "Espressif",
      },
      {
        path: "/dev/ttyUSB0",
        vendorId: "1a86",
        productId: "55d3",
        manufacturer: "wch.cn",
      },
      {
        path: "/dev/cu.usbmodem1101",
        vendorId: "303a",
        productId: "1002",
        manufacturer: "Espressif",
      },
    ];

    const { mod } = createMockSerialPortModule(mockPorts);
    const adapter = new NodeSerialTransportAdapter({
      serialportLoader: async () => mod,
      platform: "linux",
    });

    const probe = await adapter.probeNativeSerialSupport();
    expect(probe.available).toBe(true);
    expect(probe.version).toBe("12.0.0-mock");
    expect(adapter.isDriverAvailable()).toBe(true);

    const listed = await adapter.listPorts();
    expect(listed.map((d) => d.port)).toEqual([
      "COM3",
      "/dev/ttyACM0",
      "/dev/ttyUSB0",
      "/dev/cu.usbmodem1101",
    ]);
    expect(listed[0].vendorId).toBe("303A");
    expect(listed[0].serialNumber).toBe("ESP32S3-001");
    adapter.dispose();
  });

  it("完整支持打开连接、读写数据、动态切换波特率、DTR/RTS 信号控制、错误与关闭事件转发", async () => {
    const { mod, createdInstances } = createMockSerialPortModule([
      { path: "/dev/ttyACM0", vendorId: "303a", productId: "1001" },
    ]);

    const adapter = new NodeSerialTransportAdapter({
      serialportLoader: async () => mod,
      platform: "linux",
    });

    const conn = await adapter.openPort("/dev/ttyACM0", { baudRate: 115200 });
    expect(conn.isOpen()).toBe(true);
    expect(conn.getBaudRate()).toBe(115200);

    const received: Uint8Array[] = [];
    const errors: string[] = [];
    const closes: string[] = [];
    conn.onData((chunk) => received.push(chunk));
    conn.onError((err) => errors.push(err.message));
    conn.onClose((reason) => closes.push(reason ?? ""));

    // 写入数据与接收回流
    await conn.write(new Uint8Array([0xaa, 0x55, 0x01]));
    expect(createdInstances[0].written[0]).toEqual(new Uint8Array([0xaa, 0x55, 0x01]));

    createdInstances[0].emitData(new Uint8Array([0x10, 0x20]));
    expect(received[0]).toEqual(new Uint8Array([0x10, 0x20]));

    // 动态切换波特率与 DTR/RTS 控制
    await conn.setBaudRate(921600);
    expect(conn.getBaudRate()).toBe(921600);
    expect(createdInstances[0].baudHistory).toEqual([115200, 921600]);

    await conn.setSignals({ dtr: false, rts: true });
    expect(createdInstances[0].signalsHistory).toEqual([{ dtr: false, rts: true }]);

    // 错误与关闭事件转发
    createdInstances[0].emitError(new Error("USB cable unplugged"));
    expect(errors).toEqual(["USB cable unplugged"]);

    await conn.close();
    expect(conn.isOpen()).toBe(false);
    expect(closes).toContain("closed");
    adapter.dispose();
  });
});

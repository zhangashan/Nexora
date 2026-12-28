import { describe, expect, it } from "vitest";
import { DebugFrameFlags, DebugMsgType, encodeDebugFrame } from "@nexora/core-model";
import {
  InMemorySerialTransport,
  MockSerialRegistry,
  NodeSerialTransportAdapter,
  PortLeaseConflictError,
  SerialMonitorService,
  UnifiedDeviceService,
  bytesToHex,
  detectLogLevel,
  identifyPortByMetadata,
  parseHexString,
} from "../src/index.js";

function createDebugAgentProbeResponder(info: {
  chip: string;
  transport: "usb_serial_jtag" | "usb_cdc" | "ch343p_uart";
  firmwareVersion: string;
  supportsJtag?: boolean;
}) {
  return (_tx: Uint8Array, ctx: { emitRx: (data: Uint8Array) => void }) => {
    const payload = new TextEncoder().encode(JSON.stringify(info));
    const resp = encodeDebugFrame({
      msgType: DebugMsgType.DEVICE_INFO_RESP,
      seq: 1,
      flags: DebugFrameFlags.IS_ACK,
      payload,
    });
    ctx.emitRx(resp);
  };
}

describe("@nexora/device-service", () => {
  describe("串口自动识别（ESP32-S3 原生 USB / USB CDC / CH343P + 主动探测）", () => {
    it("结合 VID/PID 与描述符特征识别 ESP32-S3 原生 USB Serial/JTAG、USB CDC 与 CH343P", () => {
      const nativeJtag = identifyPortByMetadata({
        port: "COM3",
        vendorId: "303A",
        productId: "1001",
        manufacturer: "Espressif",
        product: "USB JTAG/serial debug unit",
      });
      expect(nativeJtag.connectionKind).toBe("esp32s3_native_usb");
      expect(nativeJtag.subKind).toBe("esp32s3_usb_serial_jtag");
      expect(nativeJtag.isEsp32S3Likely).toBe(true);
      expect(nativeJtag.confidence).toBe("high");
      expect(nativeJtag.identifiedBy).toEqual(expect.arrayContaining(["vid_pid", "descriptor"]));

      const usbCdc = identifyPortByMetadata({
        port: "/dev/ttyACM0",
        vendorId: "0x303a",
        productId: "0x1002",
        manufacturer: "Espressif",
        interfaceDescription: "ESP32-S3 TinyUSB CDC ACM",
      });
      expect(usbCdc.connectionKind).toBe("esp32s3_native_usb");
      expect(usbCdc.subKind).toBe("esp32s3_usb_cdc");
      expect(usbCdc.isEsp32S3Likely).toBe(true);

      const ch343p = identifyPortByMetadata({
        port: "COM7",
        vendorId: "1a86",
        productId: "55d3",
        friendlyName: "USB-Enhanced-SERIAL CH343 (COM7)",
      });
      expect(ch343p.connectionKind).toBe("ch343p_uart");
      expect(ch343p.subKind).toBe("ch343p_uart");
      expect(ch343p.isEsp32S3Likely).toBe(true);
    });

    it("VID/PID 未知或为定制桥接时，可通过描述特征或主动通信探测识别设备", async () => {
      const registry = new MockSerialRegistry();
      const transport = new InMemorySerialTransport(registry);

      // 无 VID/PID，仅靠主动探测（Nexora 调试代理返回设备信息）
      registry.attachDevice({
        descriptor: {
          port: "/dev/ttyUSB9",
          manufacturer: "Generic OEM Bridge",
          product: "Custom Serial Port",
        },
        responder: createDebugAgentProbeResponder({
          chip: "esp32s3",
          transport: "ch343p_uart",
          firmwareVersion: "1.2.0",
          supportsJtag: false,
        }),
      });

      // 无 VID/PID，靠纯文本启动日志响应识别
      registry.attachDevice({
        descriptor: {
          port: "/dev/ttyACM9",
          friendlyName: "Unknown USB Serial",
        },
        responder: (_tx, ctx) => {
          ctx.emitRx(new TextEncoder().encode("ESP32-S3 usb_serial_jtag ready\r\n"));
        },
      });

      const svc = new UnifiedDeviceService({
        transport,
        enableActiveProbe: true,
        probeOptions: { timeoutMs: 60 },
      });

      const devices = await svc.listExtendedDevices();
      const usb9 = devices.find((d) => d.port === "/dev/ttyUSB9");
      const acm9 = devices.find((d) => d.port === "/dev/ttyACM9");

      expect(usb9?.subKind).toBe("ch343p_uart");
      expect(usb9?.isEsp32S3Likely).toBe(true);
      expect(usb9?.identifiedBy).toContain("probe");
      expect(usb9?.probe?.supportsDebugAgent).toBe(true);
      expect(usb9?.probe?.firmwareVersion).toBe("1.2.0");

      expect(acm9?.subKind).toBe("esp32s3_usb_serial_jtag");
      expect(acm9?.connectionKind).toBe("esp32s3_native_usb");
      expect(acm9?.probe?.supportsJtag).toBe(true);

      await svc.dispose();
    });

    it("USB 热插拔事件触发 onDevicesChanged 回调", async () => {
      const registry = new MockSerialRegistry();
      const transport = new InMemorySerialTransport(registry);
      const svc = new UnifiedDeviceService({ transport });

      const snapshots: number[] = [];
      const off = svc.onDevicesChanged((list) => {
        snapshots.push(list.length);
      });

      registry.attachDevice({
        descriptor: { port: "COM10", vendorId: "303A", productId: "1001" },
      });
      await new Promise((r) => setTimeout(r, 20));
      registry.detachDevice("COM10");
      await new Promise((r) => setTimeout(r, 20));

      expect(snapshots).toEqual([1, 0]);
      off();
      await svc.dispose();
    });

    it("NodeSerialTransportAdapter 无原生驱动时优雅降级", async () => {
      const adapter = new NodeSerialTransportAdapter({ driver: null });
      expect(adapter.isDriverAvailable()).toBe(false);
      expect(await adapter.listPorts()).toEqual([]);
      await expect(adapter.openPort("COM1", { baudRate: 115200 })).rejects.toThrow("原生串口驱动未加载");
      adapter.dispose();
    });
  });

  describe("端口互斥占用锁与协调释放", () => {
    it("同一端口禁止 flash / monitor / live_debug 并发占用，支持协调释放后接管", async () => {
      const registry = new MockSerialRegistry();
      registry.attachDevice({
        descriptor: { port: "COM4", vendorId: "303A", productId: "1001" },
      });
      const svc = new UnifiedDeviceService({ transport: new InMemorySerialTransport(registry) });

      await svc.acquirePort("COM4", "monitor", 115200);
      expect(svc.getPortLease("COM4")?.owner).toBe("monitor");

      // 直接抢占应报错
      await expect(svc.acquirePort("COM4", "flash", 460800)).rejects.toBeInstanceOf(
        PortLeaseConflictError
      );
      await expect(
        svc.writeBytes("COM4", "live_debug", new Uint8Array([1, 2, 3]))
      ).rejects.toBeInstanceOf(PortLeaseConflictError);

      // 同一角色重入可幂等修改波特率
      await svc.acquirePort("COM4", "monitor", 921600);
      expect(svc.getPortLease("COM4")?.baudRate).toBe(921600);

      // 注册协调释放回调：当 flash 请求释放时，monitor 主动释放端口
      const offReq = svc.onReleaseRequested(async (ev) => {
        if (ev.currentOwner === "monitor" && ev.requestedBy === "flash") {
          await svc.releasePort(ev.port, "monitor");
        }
      });

      await svc.acquirePortWithOptions("COM4", "flash", 460800, {
        requestCoordinateRelease: true,
        waitTimeoutMs: 200,
        reason: "开始烧录固件",
      });
      expect(svc.getPortLease("COM4")?.owner).toBe("flash");

      await svc.releasePort("COM4", "flash");
      expect(svc.getPortLease("COM4")).toBeNull();

      // 释放后 live_debug 可以正常接管
      await svc.acquirePort("COM4", "live_debug", 115200);
      expect(svc.getPortLease("COM4")?.owner).toBe("live_debug");

      offReq();
      await svc.dispose();
    });
  });

  describe("多开发板并发独立会话与断线自动重连", () => {
    it("多块开发板独立读写会话互不干扰", async () => {
      const registry = new MockSerialRegistry();
      registry.attachDevice({
        descriptor: { port: "COM11", vendorId: "303A", productId: "1001" },
        responder: (tx, ctx) => {
          const msg = new TextDecoder().decode(tx);
          ctx.emitRx(new TextEncoder().encode(`BOARD_A:${msg}`));
        },
      });
      registry.attachDevice({
        descriptor: { port: "COM12", vendorId: "1A86", productId: "55D3" },
        responder: (tx, ctx) => {
          const msg = new TextDecoder().decode(tx);
          ctx.emitRx(new TextEncoder().encode(`BOARD_B:${msg}`));
        },
      });

      const svc = new UnifiedDeviceService({ transport: new InMemorySerialTransport(registry) });
      await Promise.all([
        svc.acquirePort("COM11", "monitor", 115200),
        svc.acquirePort("COM12", "live_debug", 921600),
      ]);

      const rxA: string[] = [];
      const rxB: string[] = [];
      svc.onData("COM11", (c) => rxA.push(new TextDecoder().decode(c)));
      svc.onData("COM12", (c) => rxB.push(new TextDecoder().decode(c)));

      await Promise.all([
        svc.writeBytes("COM11", "monitor", new TextEncoder().encode("PING1")),
        svc.writeBytes("COM12", "live_debug", new TextEncoder().encode("PING2")),
      ]);

      expect(rxA).toEqual(["BOARD_A:PING1"]);
      expect(rxB).toEqual(["BOARD_B:PING2"]);
      expect(svc.getSessionSnapshot("COM11")?.txBytes).toBe(5);
      expect(svc.getSessionSnapshot("COM12")?.txBytes).toBe(5);

      await svc.dispose();
    });

    it("断线检测触发 reconnecting 状态，并在设备重新接入后自动恢复连接", async () => {
      const registry = new MockSerialRegistry();
      registry.attachDevice({
        descriptor: { port: "COM20", vendorId: "303A", productId: "1001" },
      });

      const svc = new UnifiedDeviceService({ transport: new InMemorySerialTransport(registry) });
      svc.configureAutoReconnect("COM20", {
        enabled: true,
        maxRetries: 5,
        initialDelayMs: 30,
        maxDelayMs: 120,
      });

      const states: string[] = [];
      svc.onSessionStateChanged((snap) => {
        if (snap.port === "COM20") {
          states.push(snap.status);
        }
      });

      await svc.acquirePort("COM20", "live_debug", 115200);
      expect(svc.getSessionSnapshot("COM20")?.status).toBe("connected");

      // 模拟链路意外断开
      registry.simulateDisconnect("COM20", false);
      expect(svc.getSessionSnapshot("COM20")?.status).toBe("reconnecting");

      // 短暂之后模拟设备恢复在线
      await new Promise((r) => setTimeout(r, 40));
      registry.simulateReconnect("COM20");
      await new Promise((r) => setTimeout(r, 80));

      expect(svc.getSessionSnapshot("COM20")?.status).toBe("connected");
      expect(svc.getPortLease("COM20")?.owner).toBe("live_debug");
      expect(states).toContain("reconnecting");
      expect(states[states.length - 1]).toBe("connected");

      await svc.dispose();
    });
  });

  describe("串口监视器服务（ASCII/HEX、级别筛选、搜索、导出）", () => {
    it("支持 ASCII/HEX 收发、日志级别解析筛选、关键字搜索与 TXT/CSV/JSON 导出", async () => {
      const registry = new MockSerialRegistry();
      registry.attachDevice({
        descriptor: { port: "COM30", vendorId: "1A86", productId: "55D3" },
      });
      const svc = new UnifiedDeviceService({ transport: new InMemorySerialTransport(registry) });
      const monitor = new SerialMonitorService(svc, {
        baudRate: 115200,
        displayMode: "ascii",
        showTimestamps: true,
      });

      await monitor.connect("COM30", 115200);

      // 注入混合级别的 ESP-IDF 日志
      registry.injectRx(
        "COM30",
        new TextEncoder().encode(
          [
            "I (102) nexora: system boot ok",
            "W (150) st7789: spi freq clamped to 40MHz",
            "E (210) motor: overcurrent detected on GPIO12",
            "D (220) lvgl: redraw 12ms",
            "",
          ].join("\r\n")
        )
      );

      expect(detectLogLevel("E (210) motor: fail")).toBe("ERROR");
      expect(detectLogLevel("W (150) spi: slow")).toBe("WARN");
      expect(detectLogLevel("I (102) boot: ok")).toBe("INFO");
      expect(detectLogLevel("D (220) lvgl: frame")).toBe("DEBUG");

      const errorsOnly = monitor.getEntries({ levels: ["ERROR"] });
      expect(errorsOnly).toHaveLength(1);
      expect(errorsOnly[0].text).toContain("overcurrent");

      const keywordMatches = monitor.getEntries({ keyword: "st7789" });
      expect(keywordMatches).toHaveLength(1);

      const regexMatches = monitor.getEntries({ keyword: "GPIO\\d+", useRegex: true });
      expect(regexMatches).toHaveLength(1);

      // 发送文本与 HEX
      await monitor.sendText("STATUS");
      await monitor.sendHex("AA 55 01 00");
      const txHistory = registry.getTxHistory("COM30");
      expect(new TextDecoder().decode(txHistory[0])).toBe("STATUS\r\n");
      expect(bytesToHex(txHistory[1])).toBe("AA 55 01 00");
      expect(parseHexString("0xAA, 0x55")).toEqual(new Uint8Array([0xaa, 0x55]));

      // 切换到 HEX 显示模式接收原始字节
      monitor.updateConfig({ displayMode: "hex" });
      registry.injectRx("COM30", new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
      const all = monitor.getEntries();
      expect(all[all.length - 1].hex).toBe("DE AD BE EF");

      // 导出验证
      const txt = monitor.exportLogs("txt");
      const csv = monitor.exportLogs("csv");
      const json = JSON.parse(monitor.exportLogs("json")) as Array<{ level: string }>;
      expect(txt).toContain("[ERROR]");
      expect(csv).toContain("id,timestamp,direction,level,text,hex");
      expect(json.length).toBeGreaterThanOrEqual(5);

      await monitor.disconnect();
      await svc.dispose();
    });
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DebugFrameFlags, DebugMsgType, encodeDebugFrame } from "@nexora/core-model";
import {
  InMemorySerialTransport,
  MockSerialRegistry,
  PortLeaseConflictError,
  SerialMonitorService,
  UnifiedDeviceService,
  identifyPortByMetadata,
} from "../../packages/device-service/src/index.js";
import { createToolchainService } from "../../packages/toolchain-service/src/index.js";

function makeProbeResponder(chip: string, transport: "usb_serial_jtag" | "usb_cdc" | "ch343p_uart") {
  return (_tx: Uint8Array, ctx: { emitRx: (data: Uint8Array) => void }) => {
    const payload = new TextEncoder().encode(JSON.stringify({ chip, transport, firmwareVersion: "1.0.0" }));
    ctx.emitRx(
      encodeDebugFrame({
        msgType: DebugMsgType.DEVICE_INFO_RESP,
        seq: 1,
        flags: DebugFrameFlags.IS_ACK,
        payload,
      })
    );
  };
}

describe("⑥ 串口热插拔、设备自动识别、多设备会话、端口互斥与断线重连仿真", () => {
  it("自动识别 ESP32-S3 原生 USB Serial/JTAG、USB CDC 与 CH343P，并支持热插拔通知与手动选口", async () => {
    const nativeJtag = identifyPortByMetadata({
      port: "COM3",
      vendorId: "303A",
      productId: "1001",
      manufacturer: "Espressif",
      product: "USB JTAG/serial debug unit",
    });
    expect(nativeJtag.connectionKind).toBe("esp32s3_native_usb");
    expect(nativeJtag.isEsp32S3Likely).toBe(true);

    const ch343p = identifyPortByMetadata({
      port: "COM7",
      vendorId: "1a86",
      productId: "55d3",
      friendlyName: "USB-Enhanced-SERIAL CH343 (COM7)",
    });
    expect(ch343p.connectionKind).toBe("ch343p_uart");
    expect(ch343p.isEsp32S3Likely).toBe(true);

    const registry = new MockSerialRegistry();
    const transport = new InMemorySerialTransport(registry);
    const deviceService = new UnifiedDeviceService({ transport, probeUnknownDevices: true });

    const snapshots: number[] = [];
    const unsub = deviceService.onDevicesChanged((devices) => snapshots.push(devices.length));

    registry.attachDevice({
      descriptor: { port: "COM3", vendorId: "303a", productId: "1001", manufacturer: "Espressif" },
      responder: makeProbeResponder("esp32s3", "usb_serial_jtag"),
    });
    registry.attachDevice({
      descriptor: { port: "COM7", vendorId: "1a86", productId: "55d3", friendlyName: "CH343 (COM7)" },
      responder: makeProbeResponder("esp32s3", "ch343p_uart"),
    });

    const list = await deviceService.listDevices();
    expect(list.map((d) => d.port).sort()).toEqual(["COM3", "COM7"]);
    expect(snapshots.length).toBeGreaterThanOrEqual(2);

    // 拔出 COM7 后列表立即更新
    registry.detachDevice("COM7");
    const afterDetach = await deviceService.listDevices();
    expect(afterDetach.map((d) => d.port)).toEqual(["COM3"]);
    unsub();
  });

  it("多开发板独立会话互不干扰，且同一端口严格执行 flash / monitor / live_debug 互斥锁与协调释放", async () => {
    const registry = new MockSerialRegistry();
    const transport = new InMemorySerialTransport(registry);
    const deviceService = new UnifiedDeviceService({ transport });

    registry.attachDevice({
      descriptor: { port: "COM11", vendorId: "303a", productId: "1001" },
      responder: (tx, ctx) => ctx.emitRx(tx), // echo board A
    });
    registry.attachDevice({
      descriptor: { port: "COM12", vendorId: "1a86", productId: "55d3" },
      responder: (tx, ctx) => ctx.emitRx(new TextEncoder().encode("B:" + new TextDecoder().decode(tx))),
    });

    // 两块板卡同时打开独立会话
    await deviceService.acquirePort("COM11", "monitor", 115200);
    await deviceService.acquirePort("COM12", "live_debug", 115200);

    const rxA: string[] = [];
    const rxB: string[] = [];
    const unsubA = deviceService.onData("COM11", (c) => rxA.push(new TextDecoder().decode(c)));
    const unsubB = deviceService.onData("COM12", (c) => rxB.push(new TextDecoder().decode(c)));

    await deviceService.writeBytes("COM11", "monitor", new TextEncoder().encode("pingA"));
    await deviceService.writeBytes("COM12", "live_debug", new TextEncoder().encode("pingB"));
    expect(rxA.join("")).toBe("pingA");
    expect(rxB.join("")).toBe("B:pingB");

    // 同一端口 COM11 已被 monitor 占用，flash 直接抢占必须抛出 PortLeaseConflictError
    await expect(deviceService.acquirePort("COM11", "flash", 460800)).rejects.toThrow(PortLeaseConflictError);

    // 释放 monitor 后，ToolchainService 可安全独占端口完成仿真烧录并在结束后自动归还租约
    await deviceService.releasePort("COM11", "monitor");
    const toolchain = createToolchainService({ mode: "simulated", deviceService });
    const flashDir = await mkdtemp(path.join(tmpdir(), "nexora-flash-"));
    const flashRes = await toolchain.flashFirmware({
      projectDir: flashDir,
      chip: "esp32s3",
      port: "COM11",
      baudRate: 460800,
    });
    await rm(flashDir, { recursive: true, force: true });
    expect(flashRes.success).toBe(true);

    // 烧录完成后端口已释放，live_debug 可立即接管
    await deviceService.acquirePort("COM11", "live_debug", 115200);
    await deviceService.releasePort("COM11", "live_debug");
    await deviceService.releasePort("COM12", "live_debug");
    unsubA();
    unsubB();
  });

  it("断线重连仿真：USB 拔出进入 reconnecting，重新插入后自动恢复会话与监视器日志", async () => {
    const registry = new MockSerialRegistry();
    const transport = new InMemorySerialTransport(registry);
    const deviceService = new UnifiedDeviceService({ transport });
    deviceService.configureAutoReconnect("COM20", { enabled: true, initialDelayMs: 15, maxDelayMs: 40, maxRetries: 10 });

    registry.attachDevice({
      descriptor: { port: "COM20", vendorId: "303a", productId: "1001" },
      responder: (tx, ctx) => ctx.emitRx(tx),
    });

    const monitor = new SerialMonitorService(deviceService);
    await monitor.connect("COM20", 115200);

    // 模拟 USB 拔出触发断线
    registry.detachDevice("COM20");
    await new Promise((r) => setTimeout(r, 20));
    const snapDisconnected = deviceService.getSessionSnapshot("COM20");
    expect(["reconnecting", "disconnected"]).toContain(snapDisconnected?.status);

    // 重新插入设备，等待自动重连恢复
    registry.attachDevice({
      descriptor: { port: "COM20", vendorId: "303a", productId: "1001" },
      responder: (tx, ctx) => ctx.emitRx(tx),
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(deviceService.getSessionSnapshot("COM20")?.status).toBe("connected");

    await monitor.sendText("I (100) nexora: back online\n");
    expect(monitor.getEntries().some((e) => e.text.includes("back online"))).toBe(true);
    await monitor.disconnect();
  });
});

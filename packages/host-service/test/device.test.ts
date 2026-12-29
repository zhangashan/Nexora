import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { InMemorySerialTransport, MockSerialRegistry, SerialPortLock } from "@nexora/device-service";
import { createHostService } from "../src/index.js";
import { createDeviceHostService } from "../src/device/index.js";

async function makeTempPaths() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nexora-host-dev-"));
  return {
    dir,
    paths: { dataDir: path.join(dir, "data"), buildCacheDir: path.join(dir, "cache") },
  };
}

describe("host-service device domain", () => {
  it("lists devices, opens/writes/receives/sets signals and closes cleanly", async () => {
    const { dir, paths } = await makeTempPaths();
    const registry = new MockSerialRegistry();
    registry.attachDevice({
      descriptor: {
        port: "/dev/ttyACM0",
        vendorId: "303a",
        productId: "1001",
        manufacturer: "Espressif",
        product: "USB JTAG/serial debug unit",
      },
    });
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();
    const events: Array<{ event: string; payload: any }> = [];

    const host = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", {
          acquire: async () => async () => {},
          ownerOf: () => null,
          lock,
        });
        registrar.provide("device", createDeviceHostService(registrar, { transport }));
      },
    ]);
    const unsub = host.subscribe((event, payload) => events.push({ event, payload }));

    try {
      const listRes = await host.invoke("device", "list");
      expect(listRes.ok).toBe(true);
      const devices = (listRes as { ok: true; result: any[] }).result;
      expect(devices).toHaveLength(1);
      expect(devices[0].port).toBe("/dev/ttyACM0");
      expect(devices[0].isEsp32S3Likely).toBe(true);
      expect(devices[0].leasedBy).toBeNull();

      const openRes = await host.invoke("device", "open", { port: "/dev/ttyACM0", baudRate: 115200 });
      expect(openRes).toEqual({ ok: true, result: { port: "/dev/ttyACM0", baudRate: 115200 } });
      expect(lock.ownerOf("/dev/ttyACM0")?.purpose).toBe("monitor");

      // 设备上行数据 -> 推送 device.data 事件
      registry.injectRx("/dev/ttyACM0", new TextEncoder().encode("I (10) boot: ready\n"));
      const dataEv = events.find((e) => e.event === "device.data");
      expect(dataEv).toBeDefined();
      expect(dataEv?.payload.port).toBe("/dev/ttyACM0");
      expect(dataEv?.payload.text).toBe("I (10) boot: ready\n");
      expect(Buffer.from(dataEv?.payload.base64, "base64").toString("utf8")).toBe("I (10) boot: ready\n");

      // 文本写入与 base64 写入
      const writeText = await host.invoke("device", "write", { port: "/dev/ttyACM0", text: "AT\r\n" });
      expect(writeText).toEqual({ ok: true, result: { bytesWritten: 4 } });
      const writeB64 = await host.invoke("device", "write", {
        port: "/dev/ttyACM0",
        base64: Buffer.from([0xaa, 0x55]).toString("base64"),
      });
      expect(writeB64).toEqual({ ok: true, result: { bytesWritten: 2 } });

      // DTR/RTS 信号控制
      const sigRes = await host.invoke("device", "setSignals", { port: "/dev/ttyACM0", dtr: false, rts: true });
      expect(sigRes.ok).toBe(true);

      // 关闭释放锁
      const closeRes = await host.invoke("device", "close", { port: "/dev/ttyACM0" });
      expect(closeRes.ok).toBe(true);
      expect(lock.ownerOf("/dev/ttyACM0")).toBeNull();
    } finally {
      unsub();
      await host.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("coordinates portLease: flash preempts active monitor and blocks concurrent monitor open", async () => {
    const { dir, paths } = await makeTempPaths();
    const registry = new MockSerialRegistry();
    registry.attachDevice({
      descriptor: {
        port: "/dev/ttyUSB0",
        vendorId: "1a86",
        productId: "55d3",
        manufacturer: "WCH",
      },
    });
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();
    let capturedPortLease: any = null;

    const host = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", {
          acquire: async () => async () => {},
          ownerOf: () => null,
          lock,
        });
        registrar.provide("device", createDeviceHostService(registrar, { transport, preemptTimeoutMs: 1000 }));
        capturedPortLease = registrar.getInternal("portLease");
      },
    ]);

    try {
      // 1. 监视器打开串口
      const opened = await host.invoke("device", "open", { port: "/dev/ttyUSB0", baudRate: 115200 });
      expect(opened.ok).toBe(true);
      expect(capturedPortLease.ownerOf("/dev/ttyUSB0")).toBe("monitor");

      // 2. 烧录通过 portLease.acquire 抢占串口：监视器自动关闭并让出锁
      const releaseFlash = await capturedPortLease.acquire("/dev/ttyUSB0", "flash");
      expect(capturedPortLease.ownerOf("/dev/ttyUSB0")).toBe("flash");

      // 监视器写入应因串口已被抢占关闭而报错
      const writeWhileFlashing = await host.invoke("device", "write", { port: "/dev/ttyUSB0", text: "hi" });
      expect(writeWhileFlashing.ok).toBe(false);

      // 3. 烧录占用期间，监视器尝试再次打开应返回 PORT_BUSY
      const blocked = await host.invoke("device", "open", { port: "/dev/ttyUSB0", baudRate: 115200 });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.error.code).toBe("PORT_BUSY");

      // 4. 烧录释放后，监视器可重新打开
      await releaseFlash();
      expect(capturedPortLease.ownerOf("/dev/ttyUSB0")).toBeNull();
      const reopened = await host.invoke("device", "open", { port: "/dev/ttyUSB0", baudRate: 115200 });
      expect(reopened.ok).toBe(true);
    } finally {
      await host.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("emits device.changed on hotplug attach/detach", async () => {
    const { dir, paths } = await makeTempPaths();
    const registry = new MockSerialRegistry();
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();
    const changed: any[] = [];

    const host = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", {
          acquire: async () => async () => {},
          ownerOf: () => null,
          lock,
        });
        registrar.provide("device", createDeviceHostService(registrar, { transport }));
      },
    ]);
    const unsub = host.subscribe((event, payload) => {
      if (event === "device.changed") changed.push(payload);
    });

    try {
      registry.attachDevice({ descriptor: { port: "/dev/ttyACM9", vendorId: "303a", productId: "1001" } });
      await new Promise((r) => setTimeout(r, 20));
      expect(changed.length).toBeGreaterThanOrEqual(1);
      expect(changed[changed.length - 1].devices.some((d: any) => d.port === "/dev/ttyACM9")).toBe(true);
    } finally {
      unsub();
      await host.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import { expect, it } from "vitest";
import { createPortLeaseServiceAdapter, SerialPortLock } from "../../device-service/src/serialLock.js";
import { orchestrateFirmwareFlash, portLeaseFromHost, type FlashOrchestratorOptions } from "../src/index.js";

const req = { projectDir: "/tmp/nx", port: "COM7", baudRate: 115200, chip: "esp32s3" } as any;
const flash = (o: FlashOrchestratorOptions) => orchestrateFirmwareFlash(req, undefined, { mode: "simulated", jobId: "j1", ...o });

it("以 flash:<jobId> 申请串口锁，成功和失败都释放", async () => {
  const lock = new SerialPortLock();
  for (const simulateFailureAt of [undefined, "flashing_partitions"] as const) {
    let holder: string | undefined;
    const r = await flash({ serialLock: lock, simulateFailureAt, onStage: (e) => { if (e.stage === "verifying_chip") holder = lock.ownerOf("COM7")?.sessionId; } });
    expect(holder).toBe("flash:j1");
    expect(r.success).toBe(!simulateFailureAt);
    expect(lock.isLocked("COM7")).toBe(false);
  }
});

it("抢占监视器；被调试占用时映射为 PORT_BUSY", async () => {
  const lock = new SerialPortLock();
  const mon = await lock.acquire({ port: "COM7", sessionId: "monitor:1", purpose: "monitor" });
  lock.onPreemptRequested(async () => { await mon.release(); });
  expect((await flash({ serialLock: lock })).success).toBe(true);

  await lock.acquire({ port: "COM7", sessionId: "debug:1", purpose: "debug" });
  const r = await flash({ portLease: portLeaseFromHost({ getInternal: () => createPortLeaseServiceAdapter(lock) }) });
  expect(r).toMatchObject({ success: false, errorCode: "PORT_BUSY", lockErrorCode: "PORT_BUSY" });
  expect(lock.ownerOf("COM7")?.sessionId).toBe("debug:1");
});

it("通过注入的 PortLeaseService 占用并释放", async () => {
  const lock = new SerialPortLock();
  const svc = createPortLeaseServiceAdapter(lock);
  let owner: string | null = null;
  const r = await flash({ portLease: svc, onStage: (e) => { if (e.stage === "verifying_chip") owner = svc.ownerOf("COM7"); } });
  expect(r.success).toBe(true);
  expect(owner).toBe("flash");
  expect(svc.ownerOf("COM7")).toBeNull();
});

it("租约被强制收回时中止烧录", async () => {
  const lock = new SerialPortLock();
  const r = await flash({ serialLock: lock, onStage: (e) => { if (e.stage === "verifying_chip") lock.forceRelease("COM7"); } });
  expect(r).toMatchObject({ success: false, errorCode: "PORT_BUSY" });
});

it("PortLeaseService 带 lock 时使用完整锁接口", async () => {
  const lock = new SerialPortLock();
  const svc = { ...createPortLeaseServiceAdapter(lock), lock };
  let holder: string | undefined;
  await flash({ portLease: portLeaseFromHost({ getInternal: () => svc }), onStage: (e) => { if (e.stage === "verifying_chip") holder = lock.ownerOf("COM7")?.sessionId; } });
  expect(holder).toBe("flash:j1");
});

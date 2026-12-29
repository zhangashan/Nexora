import { describe, expect, it, vi } from "vitest";
import {
  SerialLockError,
  SerialPortLock,
  createPortLeaseServiceAdapter,
  normalizeLockPortKey,
} from "../src/index.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("SerialPortLock 串口独占锁", () => {
  it("空闲端口可获取，查询占用者，释放后为空", async () => {
    const lock = new SerialPortLock();
    expect(lock.ownerOf("/dev/ttyACM0")).toBeNull();
    const lease = await lock.acquire({ port: "/dev/ttyACM0", sessionId: "mon-1", purpose: "monitor" });
    expect(lease.isHeld()).toBe(true);
    expect(lock.ownerOf("/dev/ttyACM0")).toMatchObject({ sessionId: "mon-1", purpose: "monitor", refCount: 1 });
    expect(lock.isHeldBy("/dev/ttyACM0", "mon-1")).toBe(true);
    expect(await lease.release()).toBe(true);
    expect(lease.isHeld()).toBe(false);
    expect(await lease.release()).toBe(false);
    expect(lock.ownerOf("/dev/ttyACM0")).toBeNull();
  });

  it("其他会话默认立即失败并返回 PORT_BUSY 与当前占用者", async () => {
    const lock = new SerialPortLock();
    await lock.acquire({ port: "COM3", sessionId: "mon-1", purpose: "monitor" });
    const err = await lock.acquire({ port: "com3", sessionId: "flash-1", purpose: "flash" }).catch((e) => e);
    expect(err).toBeInstanceOf(SerialLockError);
    expect(err.code).toBe("PORT_BUSY");
    expect(err.holder).toMatchObject({ sessionId: "mon-1", purpose: "monitor" });
  });

  it("同一会话重复申请幂等，引用计数归零才释放", async () => {
    const lock = new SerialPortLock();
    const a = await lock.acquire({ port: "COM5", sessionId: "dbg", purpose: "debug" });
    const b = await lock.acquire({ port: "COM5", sessionId: "dbg", purpose: "live_debug" });
    expect(b.leaseId).toBe(a.leaseId);
    expect(lock.ownerOf("COM5")?.refCount).toBe(2);
    expect(await a.release()).toBe(false);
    expect(lock.isLocked("COM5")).toBe(true);
    expect(await b.release()).toBe(true);
    expect(lock.isLocked("COM5")).toBe(false);
  });

  it("非持有会话不能释放", async () => {
    const lock = new SerialPortLock();
    await lock.acquire({ port: "COM7", sessionId: "mon", purpose: "monitor" });
    await expect(lock.release("COM7", "other")).rejects.toMatchObject({ code: "PORT_BUSY" });
    expect(lock.isLocked("COM7")).toBe(true);
  });

  it("wait 策略：释放后按 FIFO 交给等待者", async () => {
    const lock = new SerialPortLock();
    const mon = await lock.acquire({ port: "COM4", sessionId: "mon", purpose: "monitor" });
    const order: string[] = [];
    const p1 = lock.acquire({ port: "COM4", sessionId: "flash", purpose: "flash", strategy: "wait", timeoutMs: 1000 })
      .then((l) => (order.push("flash"), l));
    await sleep(5);
    const p2 = lock.acquire({ port: "COM4", sessionId: "build", purpose: "build", strategy: "wait", timeoutMs: 1000 })
      .then((l) => (order.push("build"), l));
    await sleep(5);
    expect(lock.waitingCount("COM4")).toBe(2);
    await mon.release();
    const l1 = await p1;
    expect(order).toEqual(["flash"]);
    expect(lock.ownerOf("COM4")?.sessionId).toBe("flash");
    await l1.release();
    const l2 = await p2;
    expect(order).toEqual(["flash", "build"]);
    await l2.release();
  });

  it("wait 策略：超时返回 LOCK_TIMEOUT", async () => {
    const lock = new SerialPortLock();
    await lock.acquire({ port: "COM4", sessionId: "mon", purpose: "monitor" });
    await expect(
      lock.acquire({ port: "COM4", sessionId: "flash", purpose: "flash", strategy: "wait", timeoutMs: 30 })
    ).rejects.toMatchObject({ code: "LOCK_TIMEOUT" });
    expect(lock.waitingCount("COM4")).toBe(0);
  });

  it("preempt 策略：通知监视器让出，监视器主动释放后烧录获得锁", async () => {
    const lock = new SerialPortLock();
    const mon = await lock.acquire({ port: "COM6", sessionId: "mon", purpose: "monitor" });
    const revoked = vi.fn();
    mon.onRevoked(revoked);
    lock.onPreemptRequested((ev) => {
      expect(ev.holder.sessionId).toBe("mon");
      expect(ev.requestedBy).toEqual({ sessionId: "flash", purpose: "flash" });
      setTimeout(() => void mon.release(), 5);
    });
    const flash = await lock.acquire({ port: "COM6", sessionId: "flash", purpose: "flash", strategy: "preempt", timeoutMs: 500 });
    expect(flash.purpose).toBe("flash");
    expect(mon.isHeld()).toBe(false);
    expect(revoked).not.toHaveBeenCalled();
  });

  it("preempt 策略：监视器不让出时超时后强制收回并通知 onRevoked", async () => {
    const lock = new SerialPortLock();
    const mon = await lock.acquire({ port: "COM6", sessionId: "mon", purpose: "monitor" });
    const revoked = vi.fn();
    mon.onRevoked(revoked);
    const flash = await lock.acquire({ port: "COM6", sessionId: "flash", purpose: "flash", strategy: "preempt", timeoutMs: 30 });
    expect(revoked).toHaveBeenCalledWith(expect.objectContaining({ reason: "preempted", sessionId: "mon" }));
    expect(mon.isHeld()).toBe(false);
    expect(await mon.release()).toBe(false);
    expect(lock.ownerOf("COM6")?.sessionId).toBe("flash");
    await flash.release();
  });

  it("preempt 策略：烧录进行中不可被强制抢占", async () => {
    const lock = new SerialPortLock();
    await lock.acquire({ port: "COM6", sessionId: "flash", purpose: "flash" });
    await expect(
      lock.acquire({ port: "COM6", sessionId: "mon", purpose: "monitor", strategy: "preempt", timeoutMs: 20 })
    ).rejects.toMatchObject({ code: "PREEMPT_DENIED" });
    expect(lock.ownerOf("COM6")?.sessionId).toBe("flash");
  });

  it("参数校验与端口名归一", async () => {
    const lock = new SerialPortLock();
    await expect(lock.acquire({ port: "", sessionId: "a", purpose: "monitor" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(lock.acquire({ port: "COM1", sessionId: " ", purpose: "monitor" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      lock.acquire({ port: "COM1", sessionId: "a", purpose: "upload" as never })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(
      lock.acquire({ port: "COM1", sessionId: "a", purpose: "monitor", timeoutMs: -1 })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(normalizeLockPortKey(" com9 ")).toBe("COM9");
    expect(normalizeLockPortKey("/dev/ttyUSB0")).toBe("/dev/ttyUSB0");
  });

  it("多端口互不影响，变更事件可订阅", async () => {
    const lock = new SerialPortLock();
    const events: string[] = [];
    lock.onChanged((e) => events.push(`${e.port}:${e.reason}`));
    const a = await lock.acquire({ port: "COM1", sessionId: "a", purpose: "monitor" });
    await lock.acquire({ port: "COM2", sessionId: "b", purpose: "debug" });
    expect(lock.snapshot()).toHaveLength(2);
    await a.release();
    expect(events).toEqual(["COM1:acquired", "COM2:acquired", "COM1:released"]);
  });

  it("兼容 contracts PortLeaseService 适配器", async () => {
    const lock = new SerialPortLock();
    const svc = createPortLeaseServiceAdapter(lock);
    const release = await svc.acquire("COM8", "monitor");
    expect(svc.ownerOf("COM8")).toBe("monitor");
    await expect(svc.acquire("COM8", "flash")).rejects.toMatchObject({ code: "PORT_BUSY" });
    await release();
    const releaseDbg = await svc.acquire("COM8", "live_debug");
    expect(svc.ownerOf("com8")).toBe("live_debug");
    await releaseDbg();
    expect(svc.ownerOf("COM8")).toBeNull();
  });
});

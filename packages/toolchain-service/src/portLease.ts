/**
 * 烧录用串口独占锁的接入层。按结构类型注入，不直接依赖 @nexora/device-service。
 * 见 packages/device-service/SERIAL_LOCK_CONTRACT.md。
 */
type LeaseOwner = "monitor" | "flash" | "live_debug";

/** 与 packages/contracts 的 PortLeaseService 同构。 */
export interface PortLeaseServiceLike {
  acquire(port: string, owner: LeaseOwner): Promise<() => Promise<void>>;
  ownerOf(port: string): LeaseOwner | null;
  /** 存在时优先使用，以带上 sessionId 和抢占策略 */
  readonly lock?: SerialPortLockLike;
}

/** 与 device-service SerialPortLock 同构的子集。 */
export interface SerialPortLockLike {
  acquire(req: { port: string; sessionId: string; purpose: "flash"; strategy: "preempt"; timeoutMs: number }): Promise<{
    release(): Promise<boolean>;
    isHeld(): boolean;
    onRevoked(listener: (e: { reason: string }) => void): () => void;
  }>;
}

export interface PortLeaseHost {
  getInternal(key: "portLease"): PortLeaseServiceLike;
}

export const FLASH_LOCK_TIMEOUT_MS = 3000;

export interface FlashPortLease {
  release(): Promise<void>;
}

export class FlashPortLeaseError extends Error {
  /** 对外的契约错误码 */
  readonly code: "PORT_BUSY" | "INVALID_ARGUMENT";
  constructor(readonly lockCode: string, message: string) {
    super(message);
    this.name = "FlashPortLeaseError";
    this.code = lockCode === "INVALID_ARGUMENT" ? "INVALID_ARGUMENT" : "PORT_BUSY";
  }
}

export async function acquireFlashPortLease(
  src: { serialLock?: SerialPortLockLike; portLease?: PortLeaseServiceLike | (() => PortLeaseServiceLike) },
  port: string,
  jobId: string,
  onRevoked?: () => void
): Promise<FlashPortLease | null> {
  let raw: () => Promise<unknown>;
  let off: (() => void) | undefined;
  try {
    // 延迟获取：device 域可能晚于 toolchain 域注册
    const svc = src.serialLock ? undefined : typeof src.portLease === "function" ? src.portLease() : src.portLease;
    const lock = src.serialLock ?? svc?.lock;
    if (lock) {
      const lease = await lock.acquire({ port, sessionId: `flash:${jobId}`, purpose: "flash", strategy: "preempt", timeoutMs: FLASH_LOCK_TIMEOUT_MS });
      if (onRevoked) off = lease.onRevoked(() => onRevoked());
      raw = () => lease.release();
    } else if (svc) {
      raw = await svc.acquire(port, "flash");
    } else return null;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    throw new FlashPortLeaseError(err?.code ?? "PORT_BUSY", err?.message ?? `无法占用串口 ${port}`);
  }
  let done = false;
  return {
    async release() {
      if (done) return;
      done = true;
      off?.();
      await raw();
    },
  };
}

export function portLeaseFromHost(host: PortLeaseHost): () => PortLeaseServiceLike {
  return () => host.getInternal("portLease");
}

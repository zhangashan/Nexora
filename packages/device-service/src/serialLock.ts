/**
 * 串口独占锁（port lease）。
 *
 * 供串口监视（monitor）、烧录（flash）、在线调试（debug）与构建流程（build）
 * 按端口互斥占用同一串口。与 UnifiedDeviceService 内部的会话租约不同，本锁是
 * 纯协调层：不打开串口，只记录“谁在用哪个端口”，因此 esptool 等外部进程
 * 打开串口前也可以先在这里申请。
 *
 * 负责人：Nexora-设备通信与在线调试工程师
 */

/** 占用用途。live_debug 为旧契约 SerialPortLeaseOwner 的别名，内部归一为 debug。 */
export type SerialLockPurpose = "monitor" | "flash" | "debug" | "build" | "live_debug";

export type NormalizedSerialLockPurpose = "monitor" | "flash" | "debug" | "build";

/**
 * 被占用时的处理策略：
 * - fail：立即失败（默认）
 * - wait：排队等待，直到释放或超时
 * - preempt：请求当前占用者主动让出；超时后若该用途允许被抢占则强制收回，否则失败
 */
export type SerialLockStrategy = "fail" | "wait" | "preempt";

export interface SerialLockAcquireRequest {
  port: string;
  /** 调用方会话标识，同一会话重复申请同一端口视为幂等并增加引用计数 */
  sessionId: string;
  purpose: SerialLockPurpose;
  strategy?: SerialLockStrategy;
  /** wait / preempt 的最长等待毫秒数，默认 5000；0 表示不等待 */
  timeoutMs?: number;
  /** 仅用于展示与日志 */
  label?: string;
}

export interface SerialLockHolder {
  port: string;
  sessionId: string;
  purpose: NormalizedSerialLockPurpose;
  acquiredAt: number;
  label?: string;
  /** 同一会话重复申请的次数 */
  refCount: number;
}

export interface SerialLockLease {
  readonly leaseId: string;
  readonly port: string;
  readonly sessionId: string;
  readonly purpose: NormalizedSerialLockPurpose;
  readonly acquiredAt: number;
  /** 释放本租约。幂等；若租约已被抢占则为空操作并返回 false。 */
  release(): Promise<boolean>;
  isHeld(): boolean;
  /** 租约被抢占或强制释放时触发（只触发一次） */
  onRevoked(listener: (event: SerialLockRevokedEvent) => void): () => void;
}

export interface SerialLockRevokedEvent {
  port: string;
  leaseId: string;
  sessionId: string;
  purpose: NormalizedSerialLockPurpose;
  reason: "preempted" | "forced";
  requestedBy?: { sessionId: string; purpose: NormalizedSerialLockPurpose };
}

/** 抢占请求：当前占用者收到后应尽快停止使用串口并调用 lease.release()。 */
export interface SerialLockPreemptRequestEvent {
  port: string;
  holder: SerialLockHolder;
  requestedBy: { sessionId: string; purpose: NormalizedSerialLockPurpose };
  /** 占用者主动让出的截止时间（epoch ms） */
  deadline: number;
}

export interface SerialLockChangedEvent {
  port: string;
  holder: SerialLockHolder | null;
  reason: "acquired" | "released" | "preempted" | "forced";
}

export type SerialLockErrorCode =
  | "PORT_BUSY"
  | "LOCK_TIMEOUT"
  | "PREEMPT_DENIED"
  | "INVALID_ARGUMENT"
  | "ABORTED";

export class SerialLockError extends Error {
  readonly code: SerialLockErrorCode;
  readonly port: string;
  readonly holder: SerialLockHolder | null;

  constructor(code: SerialLockErrorCode, message: string, port: string, holder: SerialLockHolder | null) {
    super(message);
    this.name = "SerialLockError";
    this.code = code;
    this.port = port;
    this.holder = holder;
  }
}

export interface SerialPortLockOptions {
  now?: () => number;
  defaultTimeoutMs?: number;
  /**
   * 允许被强制抢占的用途。默认只有 monitor 可被强制收回；
   * flash / build / debug 进行中不会被强制打断，只能等其主动释放。
   */
  preemptiblePurposes?: NormalizedSerialLockPurpose[];
}

interface LeaseRecord {
  leaseId: string;
  port: string;
  key: string;
  sessionId: string;
  purpose: NormalizedSerialLockPurpose;
  acquiredAt: number;
  label?: string;
  refCount: number;
  revoked: boolean;
  revokedListeners: Set<(event: SerialLockRevokedEvent) => void>;
}

interface Waiter {
  sessionId: string;
  purpose: NormalizedSerialLockPurpose;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const PURPOSES: readonly string[] = ["monitor", "flash", "debug", "build", "live_debug"];
const STRATEGIES: readonly string[] = ["fail", "wait", "preempt"];

export function normalizeLockPurpose(purpose: SerialLockPurpose): NormalizedSerialLockPurpose {
  return purpose === "live_debug" ? "debug" : purpose;
}

/** 端口键：去空白；Windows COM 口大小写不敏感。 */
export function normalizeLockPortKey(port: string): string {
  const trimmed = port.trim();
  return /^(?:\\\\.\\)?com\d+$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed;
}

let leaseSeq = 0;

export class SerialPortLock {
  private readonly leases = new Map<string, LeaseRecord>();
  private readonly waiters = new Map<string, Waiter[]>();
  private readonly preemptListeners = new Set<(event: SerialLockPreemptRequestEvent) => void | Promise<void>>();
  private readonly changedListeners = new Set<(event: SerialLockChangedEvent) => void>();
  private readonly now: () => number;
  private readonly defaultTimeoutMs: number;
  private readonly preemptible: Set<NormalizedSerialLockPurpose>;

  constructor(options: SerialPortLockOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 5000;
    this.preemptible = new Set(options.preemptiblePurposes ?? ["monitor"]);
  }

  async acquire(request: SerialLockAcquireRequest): Promise<SerialLockLease> {
    const { port, key, sessionId, purpose } = this.validate(request);
    const strategy = request.strategy ?? "fail";
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;

    const current = this.leases.get(key);
    if (current && current.sessionId === sessionId) {
      current.refCount += 1;
      return this.wrap(current);
    }

    if (current) {
      if (strategy === "fail") {
        throw this.busy(port, current, purpose);
      }
      if (strategy === "wait") {
        await this.waitForFree(key, port, sessionId, purpose, timeoutMs);
      } else {
        await this.preempt(key, port, sessionId, purpose, timeoutMs);
      }
      // 等待期间可能被同一会话的另一次申请抢先持有
      const again = this.leases.get(key);
      if (again && again.sessionId === sessionId) {
        again.refCount += 1;
        return this.wrap(again);
      }
      if (again) {
        throw this.busy(port, again, purpose);
      }
    }

    const record: LeaseRecord = {
      leaseId: `lease-${++leaseSeq}`,
      port,
      key,
      sessionId,
      purpose,
      acquiredAt: this.now(),
      refCount: 1,
      revoked: false,
      revokedListeners: new Set(),
      ...(request.label !== undefined ? { label: request.label } : {}),
    };
    this.leases.set(key, record);
    this.emitChanged(record.port, this.toHolder(record), "acquired");
    return this.wrap(record);
  }

  /**
   * 释放端口。必须由持有会话调用；传入 leaseId 时只释放对应租约。
   * 引用计数归零后才真正释放并唤醒等待者。返回是否发生了释放。
   */
  async release(port: string, sessionId: string, leaseId?: string): Promise<boolean> {
    const key = normalizeLockPortKey(this.requirePort(port));
    const record = this.leases.get(key);
    if (!record) return false;
    if (record.sessionId !== sessionId) {
      throw new SerialLockError(
        "PORT_BUSY",
        `端口 ${record.port} 由会话 "${record.sessionId}" 持有，会话 "${sessionId}" 不能释放`,
        record.port,
        this.toHolder(record)
      );
    }
    if (leaseId !== undefined && leaseId !== record.leaseId) return false;
    record.refCount -= 1;
    if (record.refCount > 0) return false;
    this.drop(record, "released");
    return true;
  }

  /** 强制释放（例如设备拔出、进程退出清理）。 */
  forceRelease(port: string): boolean {
    const key = normalizeLockPortKey(this.requirePort(port));
    const record = this.leases.get(key);
    if (!record) return false;
    this.revoke(record, "forced");
    this.drop(record, "forced");
    return true;
  }

  ownerOf(port: string): SerialLockHolder | null {
    const record = this.leases.get(normalizeLockPortKey(this.requirePort(port)));
    return record ? this.toHolder(record) : null;
  }

  isLocked(port: string): boolean {
    return this.ownerOf(port) !== null;
  }

  /** 某会话是否持有该端口。 */
  isHeldBy(port: string, sessionId: string): boolean {
    const holder = this.ownerOf(port);
    return holder !== null && holder.sessionId === sessionId;
  }

  snapshot(): SerialLockHolder[] {
    return [...this.leases.values()].map((r) => this.toHolder(r));
  }

  waitingCount(port: string): number {
    return this.waiters.get(normalizeLockPortKey(this.requirePort(port)))?.length ?? 0;
  }

  onPreemptRequested(listener: (event: SerialLockPreemptRequestEvent) => void | Promise<void>): () => void {
    this.preemptListeners.add(listener);
    return () => this.preemptListeners.delete(listener);
  }

  onChanged(listener: (event: SerialLockChangedEvent) => void): () => void {
    this.changedListeners.add(listener);
    return () => this.changedListeners.delete(listener);
  }

  // ---------------------------------------------------------------- internal

  private validate(request: SerialLockAcquireRequest) {
    if (!request || typeof request !== "object") {
      throw new SerialLockError("INVALID_ARGUMENT", "缺少申请参数", "", null);
    }
    const port = this.requirePort(request.port);
    if (typeof request.sessionId !== "string" || request.sessionId.trim() === "") {
      throw new SerialLockError("INVALID_ARGUMENT", "sessionId 不能为空", port, null);
    }
    if (!PURPOSES.includes(request.purpose)) {
      throw new SerialLockError("INVALID_ARGUMENT", `未知的占用用途：${String(request.purpose)}`, port, null);
    }
    if (request.strategy !== undefined && !STRATEGIES.includes(request.strategy)) {
      throw new SerialLockError("INVALID_ARGUMENT", `未知的策略：${String(request.strategy)}`, port, null);
    }
    if (request.timeoutMs !== undefined && (!Number.isFinite(request.timeoutMs) || request.timeoutMs < 0)) {
      throw new SerialLockError("INVALID_ARGUMENT", "timeoutMs 必须是非负有限数", port, null);
    }
    return {
      port: port.trim(),
      key: normalizeLockPortKey(port),
      sessionId: request.sessionId,
      purpose: normalizeLockPurpose(request.purpose),
    };
  }

  private requirePort(port: string): string {
    if (typeof port !== "string" || port.trim() === "" || /[\r\n\0]/.test(port) || port.length > 512) {
      throw new SerialLockError("INVALID_ARGUMENT", "端口名无效", typeof port === "string" ? port : "", null);
    }
    return port;
  }

  private busy(port: string, holder: LeaseRecord, purpose: NormalizedSerialLockPurpose): SerialLockError {
    return new SerialLockError(
      "PORT_BUSY",
      `端口 ${holder.port} 已被 ${holder.purpose}（会话 ${holder.sessionId}）占用，${purpose} 无法获取`,
      holder.port || port,
      this.toHolder(holder)
    );
  }

  private waitForFree(
    key: string,
    port: string,
    sessionId: string,
    purpose: NormalizedSerialLockPurpose,
    timeoutMs: number
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const queue = this.waiters.get(key) ?? [];
      const waiter: Waiter = { sessionId, purpose, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const q = this.waiters.get(key) ?? [];
        const idx = q.indexOf(waiter);
        if (idx >= 0) q.splice(idx, 1);
        const holder = this.leases.get(key);
        reject(
          new SerialLockError(
            "LOCK_TIMEOUT",
            `等待端口 ${port} 释放超时（${timeoutMs} ms）`,
            port,
            holder ? this.toHolder(holder) : null
          )
        );
      }, timeoutMs);
      queue.push(waiter);
      this.waiters.set(key, queue);
    });
  }

  private async preempt(
    key: string,
    port: string,
    sessionId: string,
    purpose: NormalizedSerialLockPurpose,
    timeoutMs: number
  ): Promise<void> {
    const holder = this.leases.get(key);
    if (!holder) return;
    const deadline = this.now() + timeoutMs;
    const event: SerialLockPreemptRequestEvent = {
      port: holder.port,
      holder: this.toHolder(holder),
      requestedBy: { sessionId, purpose },
      deadline,
    };
    // 先挂等待，再通知，避免占用者同步释放时丢失唤醒
    const released = this.leases.get(key) === holder ? this.waitForFree(key, port, sessionId, purpose, timeoutMs) : Promise.resolve();
    for (const listener of [...this.preemptListeners]) {
      try {
        await listener(event);
      } catch {
        // 监听器异常不影响抢占流程
      }
    }
    try {
      await released;
      return;
    } catch (err) {
      const still = this.leases.get(key);
      if (!still) return;
      if (still !== holder) {
        // 已被其他会话接手
        throw err;
      }
      if (this.preemptible.has(still.purpose)) {
        this.revoke(still, "preempted", { sessionId, purpose });
        this.drop(still, "preempted", false);
        return;
      }
      throw new SerialLockError(
        "PREEMPT_DENIED",
        `端口 ${still.port} 正被 ${still.purpose} 使用，且未在 ${timeoutMs} ms 内主动让出，不能强制抢占`,
        still.port,
        this.toHolder(still)
      );
    }
  }

  private revoke(
    record: LeaseRecord,
    reason: SerialLockRevokedEvent["reason"],
    requestedBy?: SerialLockRevokedEvent["requestedBy"]
  ): void {
    if (record.revoked) return;
    record.revoked = true;
    const event: SerialLockRevokedEvent = {
      port: record.port,
      leaseId: record.leaseId,
      sessionId: record.sessionId,
      purpose: record.purpose,
      reason,
      ...(requestedBy ? { requestedBy } : {}),
    };
    for (const listener of [...record.revokedListeners]) {
      try {
        listener(event);
      } catch {
        // ignore
      }
    }
  }

  private drop(record: LeaseRecord, reason: SerialLockChangedEvent["reason"], wake = true): void {
    if (this.leases.get(record.key) !== record) return;
    this.leases.delete(record.key);
    this.emitChanged(record.port, null, reason);
    if (!wake) return;
    const queue = this.waiters.get(record.key);
    if (queue && queue.length) {
      // 只唤醒队首，由它获取；其余继续等待下一次释放
      const next = queue.shift()!;
      if (next.timer) clearTimeout(next.timer);
      next.resolve();
    }
  }

  private wrap(record: LeaseRecord): SerialLockLease {
    const lock = this;
    return {
      leaseId: record.leaseId,
      port: record.port,
      sessionId: record.sessionId,
      purpose: record.purpose,
      acquiredAt: record.acquiredAt,
      release: async () => {
        if (record.revoked || lock.leases.get(record.key) !== record) return false;
        return lock.release(record.port, record.sessionId, record.leaseId);
      },
      isHeld: () => !record.revoked && lock.leases.get(record.key) === record,
      onRevoked: (listener) => {
        record.revokedListeners.add(listener);
        return () => record.revokedListeners.delete(listener);
      },
    };
  }

  private toHolder(record: LeaseRecord): SerialLockHolder {
    return {
      port: record.port,
      sessionId: record.sessionId,
      purpose: record.purpose,
      acquiredAt: record.acquiredAt,
      refCount: record.refCount,
      ...(record.label !== undefined ? { label: record.label } : {}),
    };
  }

  private emitChanged(port: string, holder: SerialLockHolder | null, reason: SerialLockChangedEvent["reason"]): void {
    for (const listener of [...this.changedListeners]) {
      try {
        listener({ port, holder, reason });
      } catch {
        // ignore
      }
    }
  }
}

/** 进程内共享实例，host-service 各域通过它协调同一串口。 */
let sharedLock: SerialPortLock | null = null;
export function getSharedSerialPortLock(): SerialPortLock {
  if (!sharedLock) sharedLock = new SerialPortLock();
  return sharedLock;
}

/**
 * 适配 packages/contracts 的 PortLeaseService（host-service 内部服务 portLease）：
 * acquire(port, owner) 返回释放函数；ownerOf(port) 返回占用用途。
 * 旧契约没有 sessionId，这里用用途名作为会话标识。
 */
export function createPortLeaseServiceAdapter(
  lock: SerialPortLock = getSharedSerialPortLock(),
  options: { strategy?: SerialLockStrategy; timeoutMs?: number } = {}
): {
  acquire(port: string, owner: "monitor" | "flash" | "live_debug"): Promise<() => Promise<void>>;
  ownerOf(port: string): "monitor" | "flash" | "live_debug" | null;
} {
  return {
    async acquire(port, owner) {
      const lease = await lock.acquire({
        port,
        sessionId: `legacy:${owner}`,
        purpose: owner,
        strategy: options.strategy ?? "fail",
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
      return async () => {
        await lease.release();
      };
    },
    ownerOf(port) {
      const holder = lock.ownerOf(port);
      if (!holder) return null;
      return holder.purpose === "debug" ? "live_debug" : holder.purpose === "build" ? "flash" : holder.purpose;
    },
  };
}

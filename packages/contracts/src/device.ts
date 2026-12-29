import type { DeviceDescriptor, SerialPortLeaseOwner } from "@nexora/core-model";
import type { Base64 } from "./common.js";

export type DeviceInfo = DeviceDescriptor;

export interface SerialOpenRequest {
  port: string;
  baudRate: number;
  dataBits?: 5 | 6 | 7 | 8;
  stopBits?: 1 | 1.5 | 2;
  parity?: "none" | "even" | "odd";
}

/** 二选一：text 按 UTF-8 发送，base64 发送原始字节。 */
export interface SerialWriteRequest {
  port: string;
  text?: string;
  base64?: Base64;
}

export interface DeviceHostService {
  list(): Promise<DeviceInfo[]>;
  open(req: SerialOpenRequest): Promise<{ port: string; baudRate: number }>;
  close(req: { port: string }): Promise<void>;
  write(req: SerialWriteRequest): Promise<{ bytesWritten: number }>;
  setSignals(req: { port: string; dtr?: boolean; rts?: boolean }): Promise<void>;
}

export interface DeviceEvents {
  "device.data": { port: string; base64: Base64; text: string; timestamp: number };
  "device.changed": { devices: DeviceInfo[] };
}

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

/** 完整的串口独占锁，由 @nexora/device-service 的 SerialPortLock 实现。失败时抛出带 code（SerialLockErrorCode）和 holder 的 Error。 */
export interface SerialLockService {
  acquire(req: SerialLockAcquireRequest): Promise<SerialLockLease>;
  release(port: string, sessionId: string, leaseId?: string): Promise<boolean>;
  forceRelease(port: string): boolean;
  ownerOf(port: string): SerialLockHolder | null;
  isLocked(port: string): boolean;
  isHeldBy(port: string, sessionId: string): boolean;
  snapshot(): SerialLockHolder[];
  waitingCount(port: string): number;
  onPreemptRequested(listener: (e: SerialLockPreemptRequestEvent) => void | Promise<void>): () => void;
  onChanged(listener: (e: SerialLockChangedEvent) => void): () => void;
}

/**
 * host-service 内部接口 portLease。保留旧的两参数形式；
 * 需要 sessionId / 策略时用 lock.acquire({port, sessionId, purpose, strategy, timeoutMs})。
 * 从 host.getInternal("portLease") 取到的实例总是带 lock。
 */
export interface PortLeaseService {
  acquire(port: string, owner: SerialPortLeaseOwner): Promise<() => Promise<void>>;
  ownerOf(port: string): SerialPortLeaseOwner | null;
  readonly lock?: SerialLockService;
}

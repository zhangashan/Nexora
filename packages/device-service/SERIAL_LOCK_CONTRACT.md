# 串口独占锁契约（portLease）v0.1

负责人：Nexora-设备通信与在线调试工程师
实现：`packages/device-service/src/serialLock.ts`（从 `@nexora/device-service` 导出）
状态：待架构负责人合入 `packages/contracts` / `docs/CONTRACTS.md`（`docs/` 归架构所有，本文件不改动它们）。

## 1. 目的

串口监视（monitor）、烧录（flash）、在线调试（debug）和构建流程（build）共用同一个物理串口，
同一时刻只允许一个会话占用。锁是纯协调层，不打开串口；esptool 等外部进程打开串口前先申请锁，结束后释放。

## 2. 接口

```ts
type SerialLockPurpose = "monitor" | "flash" | "debug" | "build" | "live_debug"; // live_debug 归一为 debug
type SerialLockStrategy = "fail" | "wait" | "preempt";

interface SerialLockAcquireRequest {
  port: string;          // 端口名；Windows COMx 大小写不敏感
  sessionId: string;     // 调用方会话标识，非空
  purpose: SerialLockPurpose;
  strategy?: SerialLockStrategy; // 默认 "fail"
  timeoutMs?: number;    // wait / preempt 最长等待，默认 5000，0 表示不等待
  label?: string;        // 仅展示
}

interface SerialLockHolder {
  port: string;
  sessionId: string;
  purpose: "monitor" | "flash" | "debug" | "build";
  acquiredAt: number;
  label?: string;
  refCount: number;
}

interface SerialLockLease {
  readonly leaseId: string;
  readonly port: string;
  readonly sessionId: string;
  readonly purpose: "monitor" | "flash" | "debug" | "build";
  readonly acquiredAt: number;
  release(): Promise<boolean>;  // 幂等；已被抢占时返回 false
  isHeld(): boolean;
  onRevoked(listener: (e: SerialLockRevokedEvent) => void): () => void;
}

class SerialPortLock {
  acquire(req: SerialLockAcquireRequest): Promise<SerialLockLease>;
  release(port: string, sessionId: string, leaseId?: string): Promise<boolean>;
  forceRelease(port: string): boolean;          // 设备拔出 / 进程退出清理
  ownerOf(port: string): SerialLockHolder | null;
  isLocked(port: string): boolean;
  isHeldBy(port: string, sessionId: string): boolean;
  snapshot(): SerialLockHolder[];
  waitingCount(port: string): number;
  onPreemptRequested(l: (e: SerialLockPreemptRequestEvent) => void | Promise<void>): () => void;
  onChanged(l: (e: SerialLockChangedEvent) => void): () => void;
}

function getSharedSerialPortLock(): SerialPortLock; // 进程内共享单例

// 兼容 packages/contracts 现有 PortLeaseService（host.provideInternal("portLease", ...)）
function createPortLeaseServiceAdapter(lock?, options?: { strategy?: SerialLockStrategy; timeoutMs?: number }): {
  acquire(port: string, owner: "monitor" | "flash" | "live_debug"): Promise<() => Promise<void>>;
  ownerOf(port: string): "monitor" | "flash" | "live_debug" | null; // build 映射为 flash
};
```

错误：抛出 `SerialLockError`，`code` 取值：
`PORT_BUSY`（被占用 / 非持有者释放）、`LOCK_TIMEOUT`（等待超时）、`PREEMPT_DENIED`（占用者不可被强制抢占且未主动让出）、`INVALID_ARGUMENT`。
`err.holder` 为当前占用者（可能为 null）。host 层对外映射为契约错误码 `PORT_BUSY`。

## 3. 规则

1. 同一 `sessionId` 重复申请同一端口是幂等的，`refCount` 加一；引用计数归零才真正释放。
2. `fail`：被其他会话占用时立即抛 `PORT_BUSY`。
3. `wait`：按 FIFO 排队，前一个释放后交给队首；超时抛 `LOCK_TIMEOUT`。
4. `preempt`：先通过 `onPreemptRequested` 通知当前占用者主动让出（事件含 `deadline`）。占用者应停止使用串口、关闭句柄并 `release()`。
   超时后，若占用者用途在 `preemptiblePurposes`（默认仅 `monitor`）内，则强制收回，占用者收到 `onRevoked({reason: "preempted"})`；否则抛 `PREEMPT_DENIED`。
   烧录、构建、调试进行中不会被强制打断。
5. 只有持有会话可以 `release`；被抢占后旧租约的 `release()` 是空操作，不会误释放新占用者。
6. 推荐用法：
   - 监视器：`acquire({port, sessionId: "monitor:<id>", purpose: "monitor"})`，并订阅 `onPreemptRequested`，收到后关闭串口并释放。
   - 烧录：`acquire({port, sessionId: "flash:<jobId>", purpose: "flash", strategy: "preempt", timeoutMs: 3000})`，结束后 `lease.release()`，监视器据此自动重连。
   - 构建本身不打开串口；仅当构建步骤需要访问串口时用 `purpose: "build"`。

## 4. 构建/烧录侧接入示例

```ts
import { getSharedSerialPortLock } from "@nexora/device-service";

const lock = getSharedSerialPortLock();
const lease = await lock.acquire({
  port, sessionId: `flash:${jobId}`, purpose: "flash", strategy: "preempt", timeoutMs: 3000,
});
try {
  // 调用 esptool 烧录
} finally {
  await lease.release();
}
```

注意：`@nexora/device-service` 目前不是 `@nexora/host-service` / `@nexora/toolchain-service` 的依赖；
在 host-service 内推荐由 device 域 `host.provideInternal("portLease", createPortLeaseServiceAdapter())` 提供，
构建域用 `host.getInternal("portLease")` 获取。若构建域需要 sessionId / 策略参数，需要架构在 `packages/contracts/src/device.ts`
把 `PortLeaseService` 扩展为本文件第 2 节的签名。添加 workspace 依赖需架构负责人修改 package.json 与锁文件。

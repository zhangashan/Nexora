import {
  HostError,
  type DeviceHostService,
  type DeviceInfo,
  type HostRegistrar,
  type PortLeaseService,
  type SerialLockLease,
  type SerialLockService,
  type SerialOpenRequest,
  type SerialWriteRequest,
} from "@nexora/contracts";
import type { SerialPortLeaseOwner } from "@nexora/core-model";
import {
  NodeSerialTransportAdapter,
  SerialPortLock,
  getSharedSerialPortLock,
  identifyPortByMetadata,
  normalizeSerialPortPath,
  type SerialPortConnection,
  type SerialTransportProvider,
} from "@nexora/device-service";

export interface DeviceHostServiceOptions {
  transport?: SerialTransportProvider;
  monitorSessionId?: string;
  /** 烧录/调试通过旧式 portLease.acquire 抢占监视器时的等待超时（毫秒） */
  preemptTimeoutMs?: number;
}

interface ActiveSerialSession {
  port: string;
  normalizedKey: string;
  baudRate: number;
  connection: SerialPortConnection;
  lease: SerialLockLease | null;
  releaseLegacy: (() => Promise<void>) | null;
  offData: () => void;
  offClose: () => void;
  offError: () => void;
  offRevoked: () => void;
  decoder: TextDecoder;
  closing: boolean;
}

function portKey(port: string): string {
  const normalized = normalizeSerialPortPath(port);
  return process.platform === "win32" ? normalized.toUpperCase() : normalized;
}

function mapLockPurposeToOwner(purpose: string | undefined): SerialPortLeaseOwner | null {
  if (!purpose) return null;
  if (purpose === "monitor") return "monitor";
  if (purpose === "debug" || purpose === "live_debug") return "live_debug";
  if (purpose === "flash" || purpose === "build") return "flash";
  return null;
}

function createCoordinatedPortLease(lock: SerialLockService, preemptTimeoutMs: number): PortLeaseService {
  return {
    lock,
    async acquire(port: string, owner: SerialPortLeaseOwner): Promise<() => Promise<void>> {
      const normalized = normalizeSerialPortPath(port);
      const shouldPreempt = owner === "flash" || owner === "live_debug";
      try {
        const lease = await lock.acquire({
          port: normalized,
          sessionId: `host-lease:${owner}`,
          purpose: owner,
          strategy: shouldPreempt ? "preempt" : "fail",
          timeoutMs: shouldPreempt ? preemptTimeoutMs : 0,
          label: `host-${owner}`,
        });
        return async () => {
          await lease.release();
        };
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        if (code === "PORT_BUSY" || code === "LOCK_TIMEOUT" || code === "PREEMPT_DENIED") {
          throw new HostError("PORT_BUSY", err instanceof Error ? err.message : `串口 ${normalized} 已被占用`);
        }
        throw new HostError("INVALID_ARGUMENT", err instanceof Error ? err.message : "串口锁申请失败");
      }
    },
    ownerOf(port: string): SerialPortLeaseOwner | null {
      const holder = lock.ownerOf(normalizeSerialPortPath(port));
      return mapLockPurposeToOwner(holder?.purpose);
    },
  };
}

/**
 * 创建 host-service 的 device 域实现：
 * - 接入 @nexora/device-service 的真实串口传输（默认 NodeSerialTransportAdapter，测试可注入 InMemorySerialTransport）
 * - 通过 host 内部服务 portLease / SerialPortLock 与烧录、在线调试协同抢占与释放串口
 */
export function createDeviceHostService(
  host: HostRegistrar,
  options: DeviceHostServiceOptions = {}
): DeviceHostService {
  const transport: SerialTransportProvider =
    options.transport ?? new NodeSerialTransportAdapter({ pollIntervalMs: 1500 });
  const monitorSessionId = options.monitorSessionId ?? "host-device:monitor";
  const preemptTimeoutMs = options.preemptTimeoutMs ?? 3000;

  let portLease: PortLeaseService;
  try {
    portLease = host.getInternal("portLease");
  } catch {
    const fallbackLock: SerialLockService = getSharedSerialPortLock();
    portLease = createCoordinatedPortLease(fallbackLock, preemptTimeoutMs);
    host.provideInternal("portLease", portLease);
  }

  // 若 portLease 持有底层 SerialLockService，则用支持烧录/调试自动抢占监视器的协调适配器包装并回写
  const lock: SerialLockService = portLease.lock ?? new SerialPortLock();
  const coordinatedLease = createCoordinatedPortLease(lock, preemptTimeoutMs);
  host.provideInternal("portLease", coordinatedLease);
  portLease = coordinatedLease;

  const sessions = new Map<string, ActiveSerialSession>();
  let disposed = false;

  const listDevicesInternal = async (): Promise<DeviceInfo[]> => {
    const rawPorts = await transport.listPorts();
    return rawPorts.map((raw) => {
      const desc = identifyPortByMetadata(raw);
      return {
        ...desc,
        leasedBy: portLease.ownerOf(desc.port),
      };
    });
  };

  let emitChangedQueued = false;
  const scheduleDevicesChanged = (): void => {
    if (disposed || emitChangedQueued) return;
    emitChangedQueued = true;
    queueMicrotask(() => {
      emitChangedQueued = false;
      if (disposed) return;
      void listDevicesInternal()
        .then((devices) => {
          if (!disposed) host.emit("device.changed", { devices });
        })
        .catch(() => {
          // 热插拔刷新失败时静默忽略，避免未捕获异常
        });
    });
  };

  const cleanupSession = async (
    key: string,
    opts: { closeConnection?: boolean; releaseLease?: boolean } = {}
  ): Promise<void> => {
    const session = sessions.get(key);
    if (!session || session.closing) return;
    session.closing = true;
    sessions.delete(key);

    session.offData();
    session.offClose();
    session.offError();
    session.offRevoked();

    if (opts.closeConnection !== false) {
      try {
        if (session.connection.isOpen()) {
          await session.connection.close();
        }
      } catch {
        // 连接已关闭或硬件拔出时忽略关闭异常
      }
    }

    if (opts.releaseLease !== false) {
      try {
        if (session.lease) {
          await session.lease.release();
        } else if (session.releaseLegacy) {
          await session.releaseLegacy();
        }
      } catch {
        // 租约可能已被抢占释放
      }
    }
  };

  // 当烧录/调试请求抢占正在监视的串口时，立即关闭串口连接并主动释放租约
  const offPreempt = lock.onPreemptRequested(async (ev) => {
    const key = portKey(ev.port);
    const session = sessions.get(key);
    if (!session) return;
    if (ev.holder.sessionId !== monitorSessionId) return;
    await cleanupSession(key, { closeConnection: true, releaseLease: true });
  });

  const offLockChanged = lock.onChanged(() => {
    scheduleDevicesChanged();
  });

  const offHotplug = transport.onHotplug(() => {
    scheduleDevicesChanged();
  });

  host.onDispose?.(async () => {
    disposed = true;
    offPreempt();
    offLockChanged();
    offHotplug();
    const keys = [...sessions.keys()];
    for (const key of keys) {
      await cleanupSession(key, { closeConnection: true, releaseLease: true });
    }
    transport.dispose?.();
  });

  const service: DeviceHostService = {
    async list(): Promise<DeviceInfo[]> {
      return listDevicesInternal();
    },

    async open(req: SerialOpenRequest): Promise<{ port: string; baudRate: number }> {
      if (!req || typeof req.port !== "string" || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "串口路径不能为空");
      }
      if (!Number.isFinite(req.baudRate) || req.baudRate <= 0) {
        throw new HostError("INVALID_ARGUMENT", `无效波特率：${String(req.baudRate)}`);
      }

      const port = normalizeSerialPortPath(req.port);
      const key = portKey(port);

      // 若同一端口已由本监视器打开，先优雅关闭旧连接再以新参数打开
      if (sessions.has(key)) {
        await cleanupSession(key, { closeConnection: true, releaseLease: true });
      }

      let lease: SerialLockLease;
      try {
        lease = await lock.acquire({
          port,
          sessionId: monitorSessionId,
          purpose: "monitor",
          strategy: "fail",
          label: "串口监视器",
        });
      } catch (err) {
        const holder = lock.ownerOf(port);
        const ownerDesc = holder ? `（当前占用：${holder.purpose}）` : "";
        throw new HostError(
          "PORT_BUSY",
          err instanceof Error ? err.message : `串口 ${port} 已被占用${ownerDesc}`
        );
      }

      const stopBits = req.stopBits === 2 ? 2 : 1;
      let connection: SerialPortConnection;
      try {
        connection = await transport.openPort(port, {
          baudRate: req.baudRate,
          dataBits: req.dataBits ?? 8,
          stopBits,
          parity: req.parity ?? "none",
        });
      } catch (err) {
        await lease.release().catch(() => undefined);
        const message = err instanceof Error ? err.message : String(err);
        const isMissing = /not found|no such file|ENOENT|不存在/i.test(message);
        throw new HostError(isMissing ? "DEVICE_MISSING" : "INTERNAL", `打开串口 ${port} 失败：${message}`);
      }

      const decoder = new TextDecoder("utf-8");
      const session: ActiveSerialSession = {
        port,
        normalizedKey: key,
        baudRate: req.baudRate,
        connection,
        lease,
        releaseLegacy: null,
        offData: () => {},
        offClose: () => {},
        offError: () => {},
        offRevoked: () => {},
        decoder,
        closing: false,
      };

      session.offData = connection.onData((chunk) => {
        if (disposed || session.closing) return;
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        const base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
        const text = session.decoder.decode(bytes, { stream: true });
        host.emit("device.data", {
          port,
          base64,
          text,
          timestamp: Date.now(),
        });
      });

      session.offClose = connection.onClose(() => {
        void cleanupSession(key, { closeConnection: false, releaseLease: true });
      });

      session.offError = connection.onError(() => {
        // 底层错误事件不应导致进程崩溃；若连接已断开则清理租约
        if (!connection.isOpen()) {
          void cleanupSession(key, { closeConnection: false, releaseLease: true });
        }
      });

      session.offRevoked = lease.onRevoked(() => {
        void cleanupSession(key, { closeConnection: true, releaseLease: false });
      });

      sessions.set(key, session);
      return { port, baudRate: req.baudRate };
    },

    async close(req: { port: string }): Promise<void> {
      if (!req || typeof req.port !== "string" || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "串口路径不能为空");
      }
      const key = portKey(req.port);
      await cleanupSession(key, { closeConnection: true, releaseLease: true });
    },

    async write(req: SerialWriteRequest): Promise<{ bytesWritten: number }> {
      if (!req || typeof req.port !== "string" || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "串口路径不能为空");
      }
      const key = portKey(req.port);
      const session = sessions.get(key);
      if (!session || !session.connection.isOpen()) {
        throw new HostError("DEVICE_MISSING", `串口 ${normalizeSerialPortPath(req.port)} 未打开`);
      }

      let bytes: Uint8Array;
      if (typeof req.base64 === "string") {
        bytes = new Uint8Array(Buffer.from(req.base64, "base64"));
      } else if (typeof req.text === "string") {
        bytes = new Uint8Array(Buffer.from(req.text, "utf8"));
      } else {
        throw new HostError("INVALID_ARGUMENT", "write 请求必须提供 text 或 base64");
      }

      try {
        await session.connection.write(bytes);
      } catch (err) {
        throw new HostError(
          "INTERNAL",
          `写入串口 ${session.port} 失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
      return { bytesWritten: bytes.byteLength };
    },

    async setSignals(req: { port: string; dtr?: boolean; rts?: boolean }): Promise<void> {
      if (!req || typeof req.port !== "string" || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "串口路径不能为空");
      }
      const key = portKey(req.port);
      const session = sessions.get(key);
      if (!session || !session.connection.isOpen()) {
        throw new HostError("DEVICE_MISSING", `串口 ${normalizeSerialPortPath(req.port)} 未打开`);
      }
      try {
        await session.connection.setSignals({
          ...(req.dtr !== undefined ? { dtr: req.dtr } : {}),
          ...(req.rts !== undefined ? { rts: req.rts } : {}),
        });
      } catch (err) {
        throw new HostError(
          "INTERNAL",
          `设置串口信号失败：${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
  };

  return service;
}

/** device 域注册入口。负责人：Nexora-设备通信与在线调试工程师。 */
export function register(host: HostRegistrar): void {
  host.provide("device", createDeviceHostService(host));
}

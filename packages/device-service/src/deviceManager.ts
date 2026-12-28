import type {
  DeviceDescriptor,
  DeviceService,
  SerialPortLeaseOwner,
} from "@nexora/core-model";
import {
  identifyPortByMetadata,
  mergeProbeIntoDescriptor,
  probeSerialPort,
  type ExtendedDeviceDescriptor,
  type ProbeOptions,
} from "./identifier.js";
import type {
  HotplugEvent,
  RawPortDescriptor,
  SerialPortConnection,
  SerialTransportProvider,
} from "./transport.js";

export interface PortLeaseInfo {
  port: string;
  owner: SerialPortLeaseOwner;
  baudRate: number;
  acquiredAt: number;
}

export interface AcquirePortOptions {
  /** 若端口被其他角色占用，等待释放的超时时间（毫秒）；0 表示立即失败 */
  waitTimeoutMs?: number;
  /** 是否允许在通知当前占用者释放后接管 */
  requestCoordinateRelease?: boolean;
  reason?: string;
}

export interface AutoReconnectOptions {
  enabled: boolean;
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  backoffFactor?: number;
}

export type BoardSessionStatus =
  | "disconnected"
  | "connected"
  | "reconnecting"
  | "error";

export interface BoardSessionSnapshot {
  port: string;
  status: BoardSessionStatus;
  owner: SerialPortLeaseOwner | null;
  baudRate: number | null;
  txBytes: number;
  rxBytes: number;
  reconnectAttempt: number;
  lastError?: string;
  connectedAt?: number;
  lastActivityAt?: number;
}

export interface ReleaseRequestEvent {
  port: string;
  currentOwner: SerialPortLeaseOwner;
  requestedBy: SerialPortLeaseOwner;
  reason?: string;
}

interface InternalBoardSession {
  port: string;
  status: BoardSessionStatus;
  owner: SerialPortLeaseOwner | null;
  baudRate: number | null;
  connection: SerialPortConnection | null;
  offData: (() => void) | null;
  offError: (() => void) | null;
  offClose: (() => void) | null;
  writeChain: Promise<void>;
  txBytes: number;
  rxBytes: number;
  acquiredAt: number;
  connectedAt?: number;
  lastActivityAt?: number;
  lastError?: string;
  reconnectConfig: Required<AutoReconnectOptions>;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  manualRelease: boolean;
}

export class PortLeaseConflictError extends Error {
  readonly port: string;
  readonly currentOwner: SerialPortLeaseOwner;
  readonly requestedBy: SerialPortLeaseOwner;

  constructor(port: string, currentOwner: SerialPortLeaseOwner, requestedBy: SerialPortLeaseOwner) {
    super(
      `端口 ${port} 已被 "${currentOwner}" 占用，"${requestedBy}" 无法并发打开同一串口，请先释放现有占用`
    );
    this.name = "PortLeaseConflictError";
    this.port = port;
    this.currentOwner = currentOwner;
    this.requestedBy = requestedBy;
  }
}

export interface UnifiedDeviceServiceOptions {
  transport: SerialTransportProvider;
  /** listDevices 时是否对未占用端口执行主动通信探测 */
  enableActiveProbe?: boolean;
  probeOptions?: ProbeOptions;
  defaultReconnect?: Partial<AutoReconnectOptions>;
}

/**
 * Nexora 统一串口与多开发板设备管理服务。
 * 严格实现 @nexora/core-model 的 DeviceService 契约，并扩展多板卡会话、互斥租约协调与断线自动重连。
 */
export class UnifiedDeviceService implements DeviceService {
  private readonly transport: SerialTransportProvider;
  private readonly enableActiveProbe: boolean;
  private readonly probeOptions?: ProbeOptions;
  private readonly defaultReconnect: Required<AutoReconnectOptions>;

  private readonly sessions = new Map<string, InternalBoardSession>();
  private readonly dataListeners = new Map<string, Set<(chunk: Uint8Array) => void>>();
  private readonly devicesChangedListeners = new Set<(devices: DeviceDescriptor[]) => void>();
  private readonly sessionStateListeners = new Set<(snapshot: BoardSessionSnapshot) => void>();
  private readonly releaseRequestListeners = new Set<
    (ev: ReleaseRequestEvent) => void | Promise<void>
  >();
  private readonly releaseWaiters = new Map<string, Set<() => void>>();
  private readonly cachedProbes = new Map<string, ExtendedDeviceDescriptor>();

  private unsubHotplug: (() => void) | null = null;

  constructor(options: UnifiedDeviceServiceOptions) {
    this.transport = options.transport;
    this.enableActiveProbe = options.enableActiveProbe ?? false;
    this.probeOptions = options.probeOptions;
    this.defaultReconnect = {
      enabled: options.defaultReconnect?.enabled ?? false,
      maxRetries: options.defaultReconnect?.maxRetries ?? 5,
      initialDelayMs: options.defaultReconnect?.initialDelayMs ?? 150,
      maxDelayMs: options.defaultReconnect?.maxDelayMs ?? 3000,
      backoffFactor: options.defaultReconnect?.backoffFactor ?? 2,
    };

    this.unsubHotplug = this.transport.onHotplug((ev) => {
      void this.handleHotplugEvent(ev);
    });
  }

  async listDevices(): Promise<DeviceDescriptor[]> {
    const detailed = await this.listExtendedDevices();
    return detailed.map((d) => ({
      port: d.port,
      label: d.label,
      vendorId: d.vendorId,
      productId: d.productId,
      manufacturer: d.manufacturer,
      serialNumber: d.serialNumber,
      connectionKind: d.connectionKind,
      isEsp32S3Likely: d.isEsp32S3Likely,
      leasedBy: d.leasedBy,
    }));
  }

  async listExtendedDevices(forceProbe = false): Promise<ExtendedDeviceDescriptor[]> {
    const rawPorts = await this.transport.listPorts();
    const results: ExtendedDeviceDescriptor[] = [];

    for (const raw of rawPorts) {
      const lease = this.getPortLease(raw.port);
      const leasedBy = lease?.owner ?? null;
      let desc = identifyPortByMetadata(raw, leasedBy);

      const shouldProbe =
        leasedBy === null &&
        (forceProbe || (this.enableActiveProbe && !this.cachedProbes.has(raw.port)));

      if (shouldProbe) {
        const probeRes = await probeSerialPort(this.transport, raw, this.probeOptions);
        desc = mergeProbeIntoDescriptor(desc, probeRes);
        this.cachedProbes.set(raw.port, desc);
      } else {
        const cached = this.cachedProbes.get(raw.port);
        if (cached?.probe) {
          desc = mergeProbeIntoDescriptor(desc, cached.probe);
        }
      }

      results.push({ ...desc, leasedBy });
    }

    return results;
  }

  async probeDevice(port: string, options?: ProbeOptions): Promise<ExtendedDeviceDescriptor> {
    const lease = this.getPortLease(port);
    if (lease) {
      throw new PortLeaseConflictError(port, lease.owner, "monitor");
    }
    const rawPorts = await this.transport.listPorts();
    const raw = rawPorts.find((p) => p.port === port);
    if (!raw) {
      throw new Error(`未找到端口 ${port}`);
    }
    const base = identifyPortByMetadata(raw, null);
    const probe = await probeSerialPort(this.transport, raw, options ?? this.probeOptions);
    const merged = mergeProbeIntoDescriptor(base, probe);
    this.cachedProbes.set(port, merged);
    return merged;
  }

  onDevicesChanged(listener: (devices: DeviceDescriptor[]) => void): () => void {
    this.devicesChangedListeners.add(listener);
    return () => this.devicesChangedListeners.delete(listener);
  }

  onSessionStateChanged(listener: (snapshot: BoardSessionSnapshot) => void): () => void {
    this.sessionStateListeners.add(listener);
    return () => this.sessionStateListeners.delete(listener);
  }

  onReleaseRequested(listener: (ev: ReleaseRequestEvent) => void | Promise<void>): () => void {
    this.releaseRequestListeners.add(listener);
    return () => this.releaseRequestListeners.delete(listener);
  }

  getPortLease(port: string): PortLeaseInfo | null {
    const session = this.sessions.get(port);
    if (!session || !session.owner || session.status === "disconnected") {
      return null;
    }
    return {
      port,
      owner: session.owner,
      baudRate: session.baudRate ?? 115200,
      acquiredAt: session.acquiredAt,
    };
  }

  getSessionSnapshot(port: string): BoardSessionSnapshot | null {
    const session = this.sessions.get(port);
    return session ? this.toSnapshot(session) : null;
  }

  listSessionSnapshots(): BoardSessionSnapshot[] {
    return [...this.sessions.values()].map((s) => this.toSnapshot(s));
  }

  configureAutoReconnect(port: string, config: AutoReconnectOptions): void {
    const session = this.getOrCreateSession(port);
    session.reconnectConfig = {
      enabled: config.enabled,
      maxRetries: config.maxRetries ?? this.defaultReconnect.maxRetries,
      initialDelayMs: config.initialDelayMs ?? this.defaultReconnect.initialDelayMs,
      maxDelayMs: config.maxDelayMs ?? this.defaultReconnect.maxDelayMs,
      backoffFactor: config.backoffFactor ?? this.defaultReconnect.backoffFactor,
    };
    if (!config.enabled) {
      this.cancelReconnect(port);
    }
  }

  cancelReconnect(port: string): void {
    const session = this.sessions.get(port);
    if (!session) return;
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    if (session.status === "reconnecting") {
      session.status = "disconnected";
      session.owner = null;
      this.emitSessionState(session);
      this.notifyReleaseWaiters(port);
    }
  }

  async acquirePort(
    port: string,
    owner: SerialPortLeaseOwner,
    baudRate: number
  ): Promise<void> {
    await this.acquirePortWithOptions(port, owner, baudRate);
  }

  async acquirePortWithOptions(
    port: string,
    owner: SerialPortLeaseOwner,
    baudRate: number,
    options?: AcquirePortOptions
  ): Promise<void> {
    const session = this.getOrCreateSession(port);

    // 同一占用者重入：允许幂等更新波特率
    if (session.owner === owner && session.connection?.isOpen()) {
      if (session.baudRate !== baudRate) {
        await session.connection.setBaudRate(baudRate);
        session.baudRate = baudRate;
        this.emitSessionState(session);
      }
      return;
    }

    // 端口被其他角色占用时的互斥保护与协调释放
    if (this.isOccupiedByOther(session, owner)) {
      if (options?.requestCoordinateRelease && session.owner !== null) {
        const currentOwner = session.owner;
        await Promise.all(
          [...this.releaseRequestListeners].map((cb) =>
            cb({
              port,
              currentOwner,
              requestedBy: owner,
              reason: options.reason,
            })
          )
        );
      }

      if (this.isOccupiedByOther(session, owner)) {
        const waitMs = options?.waitTimeoutMs ?? 0;
        if (waitMs > 0) {
          const released = await this.waitForPortRelease(port, waitMs);
          if (!released || this.isOccupiedByOther(session, owner)) {
            throw new PortLeaseConflictError(port, session.owner ?? owner, owner);
          }
        } else {
          throw new PortLeaseConflictError(port, session.owner!, owner);
        }
      }
    }

    this.clearReconnectTimer(session);
    session.manualRelease = false;
    session.owner = owner;
    session.baudRate = baudRate;
    session.acquiredAt = Date.now();
    session.reconnectAttempt = 0;

    try {
      await this.openSessionConnection(session, baudRate);
    } catch (err) {
      session.owner = null;
      session.status = "error";
      session.lastError = err instanceof Error ? err.message : String(err);
      this.emitSessionState(session);
      throw err;
    }

    await this.notifyDevicesChanged();
  }

  async releasePort(port: string, owner: SerialPortLeaseOwner): Promise<void> {
    const session = this.sessions.get(port);
    if (!session || session.owner === null) {
      return;
    }
    if (session.owner !== owner) {
      throw new PortLeaseConflictError(port, session.owner, owner);
    }

    session.manualRelease = true;
    this.clearReconnectTimer(session);
    await this.teardownConnection(session);

    session.owner = null;
    session.status = "disconnected";
    session.reconnectAttempt = 0;
    this.emitSessionState(session);
    this.notifyReleaseWaiters(port);
    await this.notifyDevicesChanged();
  }

  async setBaudRate(
    port: string,
    owner: SerialPortLeaseOwner,
    baudRate: number
  ): Promise<void> {
    const session = this.sessions.get(port);
    if (!session || session.owner !== owner || !session.connection?.isOpen()) {
      throw new Error(`端口 ${port} 未由 "${owner}" 打开，无法修改波特率`);
    }
    await session.connection.setBaudRate(baudRate);
    session.baudRate = baudRate;
    this.emitSessionState(session);
  }

  async writeBytes(
    port: string,
    owner: SerialPortLeaseOwner,
    data: Uint8Array
  ): Promise<void> {
    const session = this.sessions.get(port);
    if (!session || session.owner === null) {
      throw new Error(`端口 ${port} 未打开`);
    }
    if (session.owner !== owner) {
      throw new PortLeaseConflictError(port, session.owner, owner);
    }
    if (!session.connection || !session.connection.isOpen()) {
      throw new Error(`端口 ${port} 连接未就绪（当前状态: ${session.status}）`);
    }

    const payload = new Uint8Array(data);
    // 串行化单端口写队列，避免并发写入交错破坏帧边界
    const nextWrite = session.writeChain.then(async () => {
      if (!session.connection || !session.connection.isOpen()) {
        throw new Error(`端口 ${port} 在写入前已断开`);
      }
      await session.connection.write(payload);
      session.txBytes += payload.byteLength;
      session.lastActivityAt = Date.now();
    });

    session.writeChain = nextWrite.catch(() => undefined);
    await nextWrite;
  }

  onData(port: string, listener: (chunk: Uint8Array) => void): () => void {
    let set = this.dataListeners.get(port);
    if (!set) {
      set = new Set();
      this.dataListeners.set(port, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.dataListeners.delete(port);
      }
    };
  }

  async dispose(): Promise<void> {
    if (this.unsubHotplug) {
      this.unsubHotplug();
      this.unsubHotplug = null;
    }
    for (const session of this.sessions.values()) {
      session.manualRelease = true;
      this.clearReconnectTimer(session);
      await this.teardownConnection(session);
      session.owner = null;
      session.status = "disconnected";
    }
    this.sessions.clear();
    this.dataListeners.clear();
    this.devicesChangedListeners.clear();
    this.sessionStateListeners.clear();
    this.releaseRequestListeners.clear();
    this.transport.dispose?.();
  }

  private isOccupiedByOther(
    session: InternalBoardSession,
    owner: SerialPortLeaseOwner
  ): boolean {
    return (
      session.owner !== null &&
      session.owner !== owner &&
      session.status !== "disconnected"
    );
  }

  private getOrCreateSession(port: string): InternalBoardSession {
    let session = this.sessions.get(port);
    if (!session) {
      session = {
        port,
        status: "disconnected",
        owner: null,
        baudRate: null,
        connection: null,
        offData: null,
        offError: null,
        offClose: null,
        writeChain: Promise.resolve(),
        txBytes: 0,
        rxBytes: 0,
        acquiredAt: 0,
        reconnectConfig: { ...this.defaultReconnect },
        reconnectAttempt: 0,
        reconnectTimer: null,
        manualRelease: false,
      };
      this.sessions.set(port, session);
    }
    return session;
  }

  private async openSessionConnection(
    session: InternalBoardSession,
    baudRate: number
  ): Promise<void> {
    const conn = await this.transport.openPort(session.port, { baudRate });
    session.connection = conn;
    session.status = "connected";
    session.connectedAt = Date.now();
    session.lastActivityAt = session.connectedAt;
    session.lastError = undefined;
    session.reconnectAttempt = 0;

    session.offData = conn.onData((chunk) => {
      session.rxBytes += chunk.byteLength;
      session.lastActivityAt = Date.now();
      const listeners = this.dataListeners.get(session.port);
      if (listeners) {
        for (const cb of listeners) {
          cb(chunk);
        }
      }
    });

    session.offError = conn.onError((err) => {
      session.lastError = err.message;
      this.emitSessionState(session);
    });

    session.offClose = conn.onClose((reason) => {
      if (session.connection !== conn) return;
      this.detachConnectionListeners(session);
      session.connection = null;

      if (session.manualRelease) {
        return;
      }

      session.lastError = reason ?? "unexpected_close";
      if (session.reconnectConfig.enabled && session.owner !== null) {
        this.scheduleReconnect(session);
      } else {
        session.status = "disconnected";
        session.owner = null;
        this.emitSessionState(session);
        this.notifyReleaseWaiters(session.port);
        void this.notifyDevicesChanged();
      }
    });

    this.emitSessionState(session);
  }

  private scheduleReconnect(session: InternalBoardSession): void {
    if (session.reconnectAttempt >= session.reconnectConfig.maxRetries) {
      session.status = "error";
      session.owner = null;
      session.lastError = `端口 ${session.port} 重连失败（已达到最大重试次数 ${session.reconnectConfig.maxRetries}）`;
      this.emitSessionState(session);
      this.notifyReleaseWaiters(session.port);
      void this.notifyDevicesChanged();
      return;
    }

    session.status = "reconnecting";
    const delay = Math.min(
      session.reconnectConfig.maxDelayMs,
      Math.round(
        session.reconnectConfig.initialDelayMs *
          Math.pow(session.reconnectConfig.backoffFactor, session.reconnectAttempt)
      )
    );
    session.reconnectAttempt += 1;
    this.emitSessionState(session);

    this.clearReconnectTimer(session);
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      if (session.manualRelease || !session.owner || !session.baudRate) return;
      void this.attemptReconnect(session);
    }, delay);
  }

  private async attemptReconnect(session: InternalBoardSession): Promise<void> {
    if (session.manualRelease || !session.owner || !session.baudRate) return;
    try {
      await this.openSessionConnection(session, session.baudRate);
      await this.notifyDevicesChanged();
    } catch (err) {
      session.lastError = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect(session);
    }
  }

  private async handleHotplugEvent(event: HotplugEvent): Promise<void> {
    if (event.type === "detach") {
      this.cachedProbes.delete(event.port);
    } else if (event.type === "attach") {
      // 如果端口正处于重连等待中，设备重新接入后立即尝试加速重连
      const session = this.sessions.get(event.port.port);
      if (session && session.status === "reconnecting" && session.owner && session.baudRate) {
        this.clearReconnectTimer(session);
        void this.attemptReconnect(session);
      }
    }
    await this.notifyDevicesChanged();
  }

  private async teardownConnection(session: InternalBoardSession): Promise<void> {
    const conn = session.connection;
    this.detachConnectionListeners(session);
    session.connection = null;
    if (conn && conn.isOpen()) {
      await conn.close().catch(() => undefined);
    }
  }

  private detachConnectionListeners(session: InternalBoardSession): void {
    session.offData?.();
    session.offData = null;
    session.offError?.();
    session.offError = null;
    session.offClose?.();
    session.offClose = null;
  }

  private clearReconnectTimer(session: InternalBoardSession): void {
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
  }

  private waitForPortRelease(port: string, timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let waiters = this.releaseWaiters.get(port);
      if (!waiters) {
        waiters = new Set();
        this.releaseWaiters.set(port, waiters);
      }
      const onReleased = (): void => {
        clearTimeout(timer);
        waiters?.delete(onReleased);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiters?.delete(onReleased);
        resolve(false);
      }, timeoutMs);
      waiters.add(onReleased);
    });
  }

  private notifyReleaseWaiters(port: string): void {
    const waiters = this.releaseWaiters.get(port);
    if (!waiters) return;
    for (const cb of [...waiters]) {
      cb();
    }
  }

  private toSnapshot(session: InternalBoardSession): BoardSessionSnapshot {
    return {
      port: session.port,
      status: session.status,
      owner: session.owner,
      baudRate: session.baudRate,
      txBytes: session.txBytes,
      rxBytes: session.rxBytes,
      reconnectAttempt: session.reconnectAttempt,
      lastError: session.lastError,
      connectedAt: session.connectedAt,
      lastActivityAt: session.lastActivityAt,
    };
  }

  private emitSessionState(session: InternalBoardSession): void {
    const snap = this.toSnapshot(session);
    for (const listener of this.sessionStateListeners) {
      listener(snap);
    }
  }

  private async notifyDevicesChanged(): Promise<void> {
    if (this.devicesChangedListeners.size === 0) return;
    const devices = await this.listDevices();
    for (const listener of this.devicesChangedListeners) {
      listener(devices);
    }
  }
}

export type { RawPortDescriptor };

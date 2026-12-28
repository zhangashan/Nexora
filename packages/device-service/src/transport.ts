/**
 * 底层串口传输抽象、真实串口适配器封装与内存仿真传输层。
 * 供 UnifiedDeviceService 在真实硬件（Electron/Node）与无硬件自动化测试环境下无缝切换。
 */

export interface RawPortDescriptor {
  port: string;
  vendorId?: string;
  productId?: string;
  manufacturer?: string;
  product?: string;
  friendlyName?: string;
  interfaceDescription?: string;
  serialNumber?: string;
  locationId?: string;
  pnpId?: string;
}

export interface SerialOpenOptions {
  baudRate: number;
  dataBits?: 5 | 6 | 7 | 8;
  stopBits?: 1 | 2;
  parity?: "none" | "even" | "odd";
}

export interface SerialControlSignals {
  dtr?: boolean;
  rts?: boolean;
}

export type HotplugEvent =
  | { type: "attach"; port: RawPortDescriptor }
  | { type: "detach"; port: string }
  | { type: "change"; port: RawPortDescriptor };

export interface SerialPortConnection {
  readonly port: string;
  isOpen(): boolean;
  getBaudRate(): number;
  open(options: SerialOpenOptions): Promise<void>;
  close(): Promise<void>;
  setBaudRate(baudRate: number): Promise<void>;
  setSignals(signals: SerialControlSignals): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  onData(listener: (chunk: Uint8Array) => void): () => void;
  onError(listener: (err: Error) => void): () => void;
  onClose(listener: (reason?: string) => void): () => void;
}

export interface SerialTransportProvider {
  listPorts(): Promise<RawPortDescriptor[]>;
  openPort(port: string, options: SerialOpenOptions): Promise<SerialPortConnection>;
  onHotplug(listener: (event: HotplugEvent) => void): () => void;
  dispose?(): void;
}

// ============================================================================
// 真实串口适配器封装（支持注入 Node serialport 驱动，无驱动时优雅降级）
// ============================================================================

export interface ExternalSerialDriver {
  list(): Promise<RawPortDescriptor[]>;
  createConnection(port: string): SerialPortConnection;
  watchHotplug?(listener: (event: HotplugEvent) => void): () => void;
}

export class NodeSerialTransportAdapter implements SerialTransportProvider {
  private readonly driver: ExternalSerialDriver | null;
  private readonly hotplugListeners = new Set<(event: HotplugEvent) => void>();
  private unwatchDriver: (() => void) | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private knownPorts = new Map<string, RawPortDescriptor>();
  private readonly pollIntervalMs: number;

  constructor(options?: { driver?: ExternalSerialDriver | null; pollIntervalMs?: number }) {
    this.driver = options?.driver ?? null;
    this.pollIntervalMs = options?.pollIntervalMs ?? 1500;
  }

  isDriverAvailable(): boolean {
    return this.driver !== null;
  }

  async listPorts(): Promise<RawPortDescriptor[]> {
    if (!this.driver) {
      return [];
    }
    const list = await this.driver.list();
    return list.map((item) => ({ ...item }));
  }

  async openPort(port: string, options: SerialOpenOptions): Promise<SerialPortConnection> {
    if (!this.driver) {
      throw new Error(
        `原生串口驱动未加载，无法打开端口 ${port}（请在桌面端注入 serialport 驱动或使用 InMemorySerialTransport）`
      );
    }
    const conn = this.driver.createConnection(port);
    await conn.open(options);
    return conn;
  }

  onHotplug(listener: (event: HotplugEvent) => void): () => void {
    this.hotplugListeners.add(listener);
    if (this.driver?.watchHotplug && !this.unwatchDriver) {
      this.unwatchDriver = this.driver.watchHotplug((ev) => this.emitHotplug(ev));
    } else if (this.driver && !this.driver.watchHotplug && !this.pollTimer) {
      this.startPolling();
    }
    return () => {
      this.hotplugListeners.delete(listener);
      if (this.hotplugListeners.size === 0) {
        this.stopWatching();
      }
    };
  }

  dispose(): void {
    this.hotplugListeners.clear();
    this.stopWatching();
  }

  private emitHotplug(event: HotplugEvent): void {
    for (const listener of this.hotplugListeners) {
      listener(event);
    }
  }

  private startPolling(): void {
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
  }

  private async pollOnce(): Promise<void> {
    if (!this.driver) return;
    const current = await this.driver.list();
    const nextMap = new Map<string, RawPortDescriptor>();
    for (const desc of current) {
      nextMap.set(desc.port, desc);
      const prev = this.knownPorts.get(desc.port);
      if (!prev) {
        this.emitHotplug({ type: "attach", port: desc });
      } else if (JSON.stringify(prev) !== JSON.stringify(desc)) {
        this.emitHotplug({ type: "change", port: desc });
      }
    }
    for (const [portName] of this.knownPorts) {
      if (!nextMap.has(portName)) {
        this.emitHotplug({ type: "detach", port: portName });
      }
    }
    this.knownPorts = nextMap;
  }

  private stopWatching(): void {
    if (this.unwatchDriver) {
      this.unwatchDriver();
      this.unwatchDriver = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

// ============================================================================
// 内存仿真串口传输层（支持多板卡、热插拔、探测响应、丢包/断线/恢复）
// ============================================================================

export type MockDeviceResponder = (
  txData: Uint8Array,
  context: {
    port: string;
    baudRate: number;
    signals: SerialControlSignals;
    emitRx: (rxData: Uint8Array) => void;
  }
) => void | Promise<void>;

export interface MockVirtualDevice {
  descriptor: RawPortDescriptor;
  responder?: MockDeviceResponder;
  /** 模拟写失败或断线 */
  disconnected?: boolean;
  /** 模拟延迟（毫秒） */
  latencyMs?: number;
  /** 模拟丢包率（0~1） */
  dropRate?: number;
}

class InMemorySerialConnection implements SerialPortConnection {
  readonly port: string;
  private opened = false;
  private baudRate = 115200;
  private signals: SerialControlSignals = { dtr: false, rts: false };
  private readonly dataListeners = new Set<(chunk: Uint8Array) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();
  private readonly registry: MockSerialRegistry;

  constructor(port: string, registry: MockSerialRegistry) {
    this.port = port;
    this.registry = registry;
  }

  isOpen(): boolean {
    return this.opened;
  }

  getBaudRate(): number {
    return this.baudRate;
  }

  async open(options: SerialOpenOptions): Promise<void> {
    const dev = this.registry.getDevice(this.port);
    if (!dev || dev.disconnected) {
      throw new Error(`端口 ${this.port} 不存在或已断开`);
    }
    this.baudRate = options.baudRate;
    this.opened = true;
    this.registry.registerConnection(this.port, this);
  }

  async close(): Promise<void> {
    if (!this.opened) return;
    this.opened = false;
    this.registry.unregisterConnection(this.port, this);
    for (const cb of this.closeListeners) {
      cb("closed");
    }
  }

  async setBaudRate(baudRate: number): Promise<void> {
    if (!this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    this.baudRate = baudRate;
  }

  async setSignals(signals: SerialControlSignals): Promise<void> {
    if (!this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    this.signals = { ...this.signals, ...signals };
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    const dev = this.registry.getDevice(this.port);
    if (!dev || dev.disconnected) {
      const err = new Error(`端口 ${this.port} 写入失败：设备已断开`);
      this.notifyError(err);
      this.forceClose("device_disconnected");
      throw err;
    }

    const copy = new Uint8Array(data);
    this.registry.recordTx(this.port, copy);

    if (dev.dropRate && dev.dropRate > 0 && Math.random() < dev.dropRate) {
      return;
    }

    if (dev.responder) {
      const invoke = async (): Promise<void> => {
        if (!this.opened || dev.disconnected) return;
        await dev.responder!(copy, {
          port: this.port,
          baudRate: this.baudRate,
          signals: { ...this.signals },
          emitRx: (rx) => this.pushRx(rx),
        });
      };
      if (dev.latencyMs && dev.latencyMs > 0) {
        setTimeout(() => {
          void invoke();
        }, dev.latencyMs);
      } else {
        await invoke();
      }
    }
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  /** @internal */
  pushRx(chunk: Uint8Array): void {
    if (!this.opened) return;
    const copy = new Uint8Array(chunk);
    for (const cb of this.dataListeners) {
      cb(copy);
    }
  }

  /** @internal */
  notifyError(err: Error): void {
    for (const cb of this.errorListeners) {
      cb(err);
    }
  }

  /** @internal */
  forceClose(reason: string): void {
    if (!this.opened) return;
    this.opened = false;
    this.registry.unregisterConnection(this.port, this);
    for (const cb of this.closeListeners) {
      cb(reason);
    }
  }
}

export class MockSerialRegistry {
  private readonly devices = new Map<string, MockVirtualDevice>();
  private readonly connections = new Map<string, Set<InMemorySerialConnection>>();
  private readonly hotplugListeners = new Set<(event: HotplugEvent) => void>();
  private readonly txHistory = new Map<string, Uint8Array[]>();

  attachDevice(device: MockVirtualDevice): void {
    const port = device.descriptor.port;
    const existed = this.devices.has(port);
    this.devices.set(port, {
      ...device,
      descriptor: { ...device.descriptor },
      disconnected: device.disconnected ?? false,
    });
    this.emitHotplug({
      type: existed ? "change" : "attach",
      port: { ...device.descriptor },
    });
  }

  detachDevice(port: string): void {
    if (!this.devices.has(port)) return;
    this.devices.delete(port);
    const conns = this.connections.get(port);
    if (conns) {
      for (const conn of [...conns]) {
        conn.forceClose("usb_detached");
      }
    }
    this.emitHotplug({ type: "detach", port });
  }

  /** 模拟物理断线（保持端口或拔出） */
  simulateDisconnect(port: string, removePort = false): void {
    const dev = this.devices.get(port);
    if (!dev) return;
    dev.disconnected = true;
    const conns = this.connections.get(port);
    if (conns) {
      for (const conn of [...conns]) {
        conn.notifyError(new Error(`端口 ${port} 链路意外断开`));
        conn.forceClose("link_lost");
      }
    }
    if (removePort) {
      this.devices.delete(port);
      this.emitHotplug({ type: "detach", port });
    }
  }

  /** 模拟设备重新接入或链路恢复 */
  simulateReconnect(deviceOrPort: string | MockVirtualDevice): void {
    if (typeof deviceOrPort === "string") {
      const dev = this.devices.get(deviceOrPort);
      if (dev) {
        dev.disconnected = false;
        this.emitHotplug({ type: "attach", port: { ...dev.descriptor } });
      }
    } else {
      this.attachDevice({ ...deviceOrPort, disconnected: false });
    }
  }

  setResponder(port: string, responder: MockDeviceResponder | undefined): void {
    const dev = this.devices.get(port);
    if (dev) {
      dev.responder = responder;
    }
  }

  injectRx(port: string, data: Uint8Array): void {
    const conns = this.connections.get(port);
    if (!conns) return;
    for (const conn of conns) {
      conn.pushRx(data);
    }
  }

  getDevice(port: string): MockVirtualDevice | undefined {
    return this.devices.get(port);
  }

  listDescriptors(): RawPortDescriptor[] {
    return [...this.devices.values()]
      .filter((d) => !d.disconnected)
      .map((d) => ({ ...d.descriptor }));
  }

  getTxHistory(port: string): Uint8Array[] {
    return this.txHistory.get(port) ?? [];
  }

  clearTxHistory(port?: string): void {
    if (port) {
      this.txHistory.delete(port);
    } else {
      this.txHistory.clear();
    }
  }

  onHotplug(listener: (event: HotplugEvent) => void): () => void {
    this.hotplugListeners.add(listener);
    return () => this.hotplugListeners.delete(listener);
  }

  /** @internal */
  registerConnection(port: string, conn: InMemorySerialConnection): void {
    let set = this.connections.get(port);
    if (!set) {
      set = new Set();
      this.connections.set(port, set);
    }
    set.add(conn);
  }

  /** @internal */
  unregisterConnection(port: string, conn: InMemorySerialConnection): void {
    this.connections.get(port)?.delete(conn);
  }

  /** @internal */
  recordTx(port: string, data: Uint8Array): void {
    let list = this.txHistory.get(port);
    if (!list) {
      list = [];
      this.txHistory.set(port, list);
    }
    list.push(data);
  }

  private emitHotplug(event: HotplugEvent): void {
    for (const listener of this.hotplugListeners) {
      listener(event);
    }
  }
}

export class InMemorySerialTransport implements SerialTransportProvider {
  readonly registry: MockSerialRegistry;

  constructor(registry?: MockSerialRegistry) {
    this.registry = registry ?? new MockSerialRegistry();
  }

  async listPorts(): Promise<RawPortDescriptor[]> {
    return this.registry.listDescriptors();
  }

  async openPort(port: string, options: SerialOpenOptions): Promise<SerialPortConnection> {
    const conn = new InMemorySerialConnection(port, this.registry);
    await conn.open(options);
    return conn;
  }

  onHotplug(listener: (event: HotplugEvent) => void): () => void {
    return this.registry.onHotplug(listener);
  }
}

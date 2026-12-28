/**
 * 底层串口传输抽象、真实串口适配器封装（支持可选动态加载 serialport）与内存仿真传输层。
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
// 跨平台端口路径规范化与原生 serialport 动态加载适配层
// ============================================================================

export interface NativeSerialPortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  pnpId?: string;
  locationId?: string;
  productId?: string;
  vendorId?: string;
  friendlyName?: string;
}

export interface NativeSerialPortInstance {
  readonly isOpen?: boolean;
  open(callback?: (err?: Error | null) => void): void;
  close(callback?: (err?: Error | null) => void): void;
  write(data: Uint8Array | Buffer, callback?: (err?: Error | null) => void): boolean | void;
  update(options: { baudRate: number }, callback?: (err?: Error | null) => void): void;
  set(
    options: { dtr?: boolean; rts?: boolean; brk?: boolean; cts?: boolean; dsr?: boolean },
    callback?: (err?: Error | null) => void
  ): void;
  on(event: "data", listener: (chunk: Uint8Array | Buffer) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  on(event: "close", listener: () => void): this;
  off?(event: string, listener: (...args: unknown[]) => void): this;
  removeListener?(event: string, listener: (...args: unknown[]) => void): this;
}

export interface NativeSerialPortConstructor {
  new (options: {
    path: string;
    baudRate: number;
    dataBits?: 5 | 6 | 7 | 8;
    stopBits?: 1 | 2;
    parity?: "none" | "even" | "odd";
    autoOpen?: boolean;
  }): NativeSerialPortInstance;
  list(): Promise<NativeSerialPortInfo[]>;
}

export interface NativeSerialPortModule {
  SerialPort: NativeSerialPortConstructor;
  version?: string;
}

export type NativeSerialPortLoader = () => Promise<NativeSerialPortModule>;

export interface NativeSerialSupportInfo {
  available: boolean;
  packageName: "serialport";
  version?: string;
  platform: NodeJS.Platform;
  supportedPortPatterns: string[];
  installGuide: string;
  reason?: string;
}

export function getSupportedPortPatterns(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") {
    return ["COM<n>", "\\\\.\\COM<n>"];
  }
  if (platform === "darwin") {
    return ["/dev/cu.usb*", "/dev/tty.usb*"];
  }
  return ["/dev/ttyACM*", "/dev/ttyUSB*"];
}

export function buildNativeSerialInstallGuide(
  platform: NodeJS.Platform = process.platform
): string {
  const base = "请安装可选原生依赖: pnpm add serialport（或在桌面端 apps/desktop 中安装并执行 electron-rebuild）";
  if (platform === "linux") {
    return `${base}。Linux 下请确保当前用户已加入 dialout 组（sudo usermod -aG dialout $USER）并配置 /dev/ttyACM* / /dev/ttyUSB* 访问权限。`;
  }
  if (platform === "win32") {
    return `${base}。Windows 下使用 CH343P 时请确认已安装 WCH CH343 驱动，端口显示为 COMx。`;
  }
  if (platform === "darwin") {
    return `${base}。macOS 下推荐使用 /dev/cu.usb* 设备节点。`;
  }
  return base;
}

/**
 * 规范化多平台串口路径：
 * - Windows: 将 \\.\COM10 规范化为 COM10，统一大写 COM 前缀
 * - Linux / macOS: 去除首尾空白，保留 /dev/ttyACM*、/dev/ttyUSB*、/dev/cu.usb*
 */
export function normalizeSerialPortPath(
  rawPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = rawPath.trim();
  if (platform === "win32" || /^\\\\\.\\COM\d+$/i.test(trimmed) || /^COM\d+$/i.test(trimmed)) {
    const stripped = trimmed.replace(/^\\\\\.\\/, "");
    return stripped.toUpperCase();
  }
  return trimmed;
}

export function mapNativePortInfoToRawDescriptor(
  info: NativeSerialPortInfo,
  platform: NodeJS.Platform = process.platform
): RawPortDescriptor {
  const normalizedPort = normalizeSerialPortPath(info.path, platform);
  return {
    port: normalizedPort,
    vendorId: info.vendorId,
    productId: info.productId,
    manufacturer: info.manufacturer,
    friendlyName: info.friendlyName,
    serialNumber: info.serialNumber,
    locationId: info.locationId,
    pnpId: info.pnpId,
  };
}

export async function defaultSerialPortLoader(): Promise<NativeSerialPortModule> {
  // 使用动态变量名避免未安装可选依赖时 TypeScript 静态模块解析失败
  const moduleName = "serialport";
  const mod = (await import(moduleName)) as Partial<NativeSerialPortModule> & {
    default?: Partial<NativeSerialPortModule>;
  };
  const resolved = mod.SerialPort ? mod : mod.default;
  if (!resolved || typeof resolved.SerialPort !== "function") {
    throw new Error('已加载 "serialport" 模块，但未找到有效的 SerialPort 导出');
  }
  return {
    SerialPort: resolved.SerialPort,
    version: resolved.version,
  };
}

class NativeSerialPortConnection implements SerialPortConnection {
  readonly port: string;
  private readonly rawPath: string;
  private readonly SerialPortCtor: NativeSerialPortConstructor;
  private instance: NativeSerialPortInstance | null = null;
  private opened = false;
  private baudRate = 115200;
  private readonly dataListeners = new Set<(chunk: Uint8Array) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();

  constructor(
    normalizedPort: string,
    SerialPortCtor: NativeSerialPortConstructor,
    platform: NodeJS.Platform
  ) {
    this.port = normalizedPort;
    // Windows COM10 及以上需要 \\.\COMx 路径打开
    this.rawPath =
      platform === "win32" && /^COM\d{2,}$/i.test(normalizedPort)
        ? `\\\\.\\${normalizedPort}`
        : normalizedPort;
    this.SerialPortCtor = SerialPortCtor;
  }

  isOpen(): boolean {
    return this.opened && Boolean(this.instance?.isOpen ?? this.opened);
  }

  getBaudRate(): number {
    return this.baudRate;
  }

  async open(options: SerialOpenOptions): Promise<void> {
    this.baudRate = options.baudRate;
    const sp = new this.SerialPortCtor({
      path: this.rawPath,
      baudRate: options.baudRate,
      dataBits: options.dataBits ?? 8,
      stopBits: options.stopBits ?? 1,
      parity: options.parity ?? "none",
      autoOpen: false,
    });

    sp.on("data", (chunk) => {
      const bytes =
        chunk instanceof Uint8Array
          ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
          : new Uint8Array(chunk);
      for (const cb of this.dataListeners) cb(new Uint8Array(bytes));
    });

    sp.on("error", (err) => {
      for (const cb of this.errorListeners) cb(err);
    });

    sp.on("close", () => {
      const wasOpen = this.opened;
      this.opened = false;
      if (wasOpen) {
        for (const cb of this.closeListeners) cb("closed");
      }
    });

    await new Promise<void>((resolve, reject) => {
      sp.open((err) => {
        if (err) {
          reject(err);
          return;
        }
        this.instance = sp;
        this.opened = true;
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (!this.instance || !this.opened) {
      this.opened = false;
      return;
    }
    const sp = this.instance;
    await new Promise<void>((resolve, reject) => {
      sp.close((err) => {
        this.opened = false;
        this.instance = null;
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  async setBaudRate(baudRate: number): Promise<void> {
    if (!this.instance || !this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    const sp = this.instance;
    await new Promise<void>((resolve, reject) => {
      sp.update({ baudRate }, (err) => {
        if (err) {
          reject(err);
          return;
        }
        this.baudRate = baudRate;
        resolve();
      });
    });
  }

  async setSignals(signals: SerialControlSignals): Promise<void> {
    if (!this.instance || !this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    const sp = this.instance;
    await new Promise<void>((resolve, reject) => {
      sp.set({ dtr: signals.dtr, rts: signals.rts }, (err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.instance || !this.opened) {
      throw new Error(`端口 ${this.port} 未打开`);
    }
    const sp = this.instance;
    const copy = new Uint8Array(data);
    await new Promise<void>((resolve, reject) => {
      sp.write(copy, (err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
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
}

export interface ExternalSerialDriver {
  list(): Promise<RawPortDescriptor[]>;
  createConnection(port: string): SerialPortConnection;
  watchHotplug?(listener: (event: HotplugEvent) => void): () => void;
}

export interface NodeSerialTransportAdapterOptions {
  /** 显式注入自定义外部驱动；传入 null 表示禁用原生加载（降级模式） */
  driver?: ExternalSerialDriver | null;
  /** 注入自定义 serialport 动态加载器（默认动态 import("serialport")） */
  serialportLoader?: NativeSerialPortLoader;
  platform?: NodeJS.Platform;
  pollIntervalMs?: number;
}

/**
 * 真实 Node / Electron 串口传输适配器：
 * - 优先使用显式注入的 ExternalSerialDriver
 * - 否则按需动态加载可选依赖 serialport（兼容 Windows COMx、Linux /dev/ttyACM* / /dev/ttyUSB*、macOS /dev/cu.usb*）
 * - 未安装 serialport 时通过 probeNativeSerialSupport() 提供明确安装指引并优雅降级不崩溃
 */
export class NodeSerialTransportAdapter implements SerialTransportProvider {
  private readonly explicitDriver: ExternalSerialDriver | null | undefined;
  private readonly serialportLoader: NativeSerialPortLoader;
  private readonly platform: NodeJS.Platform;
  private readonly pollIntervalMs: number;

  private loadedNativeModule: NativeSerialPortModule | null = null;
  private nativeLoadAttempted = false;
  private nativeLoadError: string | null = null;

  private readonly hotplugListeners = new Set<(event: HotplugEvent) => void>();
  private unwatchDriver: (() => void) | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private knownPorts = new Map<string, RawPortDescriptor>();

  constructor(options?: NodeSerialTransportAdapterOptions) {
    this.explicitDriver = options?.driver;
    this.serialportLoader = options?.serialportLoader ?? defaultSerialPortLoader;
    this.platform = options?.platform ?? process.platform;
    this.pollIntervalMs = options?.pollIntervalMs ?? 1500;
  }

  static async probeNativeSerialSupport(
    loader: NativeSerialPortLoader = defaultSerialPortLoader,
    platform: NodeJS.Platform = process.platform
  ): Promise<NativeSerialSupportInfo> {
    const supportedPortPatterns = getSupportedPortPatterns(platform);
    const installGuide = buildNativeSerialInstallGuide(platform);
    try {
      const mod = await loader();
      return {
        available: true,
        packageName: "serialport",
        version: mod.version,
        platform,
        supportedPortPatterns,
        installGuide,
      };
    } catch (err) {
      return {
        available: false,
        packageName: "serialport",
        platform,
        supportedPortPatterns,
        installGuide,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async probeNativeSerialSupport(): Promise<NativeSerialSupportInfo> {
    if (this.explicitDriver === null) {
      return {
        available: false,
        packageName: "serialport",
        platform: this.platform,
        supportedPortPatterns: getSupportedPortPatterns(this.platform),
        installGuide: buildNativeSerialInstallGuide(this.platform),
        reason: "适配器已显式禁用原生串口驱动 (driver: null)",
      };
    }
    const info = await NodeSerialTransportAdapter.probeNativeSerialSupport(
      this.serialportLoader,
      this.platform
    );
    if (info.available) {
      await this.ensureNativeModule();
    }
    return info;
  }

  isDriverAvailable(): boolean {
    if (this.explicitDriver !== undefined) {
      return this.explicitDriver !== null;
    }
    return this.loadedNativeModule !== null;
  }

  async listPorts(): Promise<RawPortDescriptor[]> {
    if (this.explicitDriver === null) {
      return [];
    }
    if (this.explicitDriver) {
      const list = await this.explicitDriver.list();
      return list.map((item) => ({
        ...item,
        port: normalizeSerialPortPath(item.port, this.platform),
      }));
    }

    const nativeMod = await this.ensureNativeModule();
    if (!nativeMod) {
      return [];
    }
    const ports = await nativeMod.SerialPort.list();
    return ports.map((p) => mapNativePortInfoToRawDescriptor(p, this.platform));
  }

  async openPort(port: string, options: SerialOpenOptions): Promise<SerialPortConnection> {
    const normalizedPort = normalizeSerialPortPath(port, this.platform);

    if (this.explicitDriver === null) {
      throw new Error(
        `原生串口驱动未加载，无法打开端口 ${normalizedPort}（请在桌面端注入 serialport 驱动或使用 InMemorySerialTransport）`
      );
    }

    if (this.explicitDriver) {
      const conn = this.explicitDriver.createConnection(normalizedPort);
      await conn.open(options);
      return conn;
    }

    const nativeMod = await this.ensureNativeModule();
    if (!nativeMod) {
      const guide = buildNativeSerialInstallGuide(this.platform);
      throw new Error(
        `原生串口驱动未加载（${this.nativeLoadError ?? "未安装 serialport"}），无法打开端口 ${normalizedPort}。${guide}`
      );
    }

    const conn = new NativeSerialPortConnection(
      normalizedPort,
      nativeMod.SerialPort,
      this.platform
    );
    await conn.open(options);
    return conn;
  }

  onHotplug(listener: (event: HotplugEvent) => void): () => void {
    this.hotplugListeners.add(listener);
    if (this.explicitDriver?.watchHotplug && !this.unwatchDriver) {
      this.unwatchDriver = this.explicitDriver.watchHotplug((ev) => this.emitHotplug(ev));
    } else if (this.explicitDriver !== null && !this.pollTimer) {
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

  private async ensureNativeModule(): Promise<NativeSerialPortModule | null> {
    if (this.loadedNativeModule) {
      return this.loadedNativeModule;
    }
    if (this.nativeLoadAttempted && !this.loadedNativeModule) {
      return null;
    }
    this.nativeLoadAttempted = true;
    try {
      this.loadedNativeModule = await this.serialportLoader();
      this.nativeLoadError = null;
      return this.loadedNativeModule;
    } catch (err) {
      this.loadedNativeModule = null;
      this.nativeLoadError = err instanceof Error ? err.message : String(err);
      return null;
    }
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
    const current = await this.listPorts();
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

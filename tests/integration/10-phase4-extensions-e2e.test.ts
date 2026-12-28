import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PluginPackageError,
  PluginPackageManager,
  createEsp32S3MotorDemoProject,
  createPluginRegistry,
  type HardwareModel,
  type PluginPackageManifest,
  type UiWidgetPlugin,
} from "@nexora/core-model";
import {
  LocalAgentClient,
  LocalAgentServer,
  type LocalAgentEvent,
} from "../../packages/local-agent/src/index.js";
import {
  GdbMiError,
  InMemoryGdbMiServer,
  RealOpenOcdAdapter,
  type GdbStoppedEvent,
  type ProcessSpawner,
  type SpawnedProcess,
} from "../../packages/live-debug/src/index.js";
import {
  NodeSerialTransportAdapter,
  normalizeSerialPortPath,
  type NativeSerialPortInfo,
  type NativeSerialPortInstance,
  type NativeSerialPortModule,
} from "../../packages/device-service/src/index.js";
import {
  createHardwareConfigService,
  formatStm32PortPin,
  parseStm32PortPin,
} from "../../packages/hardware-config/src/index.js";
import {
  createEspIdfCodeGenerator,
  planEspIdfProjectFiles,
} from "../../packages/codegen-espidf/src/index.js";
import { runLiveProviderRegression } from "../../packages/ai-assistant/src/index.js";

const tempDirs: string[] = [];
const activeAgentServers: LocalAgentServer[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeAgentServers.length > 0) {
    const srv = activeAgentServers.pop();
    if (srv) {
      await srv.stop();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

// ============================================================================
// 辅助桩：OpenOCD 子进程桩 & 原生 serialport 模块桩
// ============================================================================

class MockSpawnedProcess implements SpawnedProcess {
  readonly pid: number;
  private readonly stdoutListeners = new Set<(chunk: string) => void>();
  private readonly stderrListeners = new Set<(chunk: string) => void>();
  private readonly exitListeners = new Set<(code: number | null, signal: string | null) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  killed = false;

  constructor(pid: number) {
    this.pid = pid;
  }

  emitStderr(chunk: string): void {
    for (const cb of this.stderrListeners) cb(chunk);
  }

  emitExit(code: number | null, signal: string | null = null): void {
    for (const cb of this.exitListeners) cb(code, signal);
  }

  onStdout(listener: (chunk: string) => void): () => void {
    this.stdoutListeners.add(listener);
    return () => this.stdoutListeners.delete(listener);
  }

  onStderr(listener: (chunk: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => this.stderrListeners.delete(listener);
  }

  onExit(listener: (code: number | null, signal: string | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  kill(): void {
    this.killed = true;
  }
}

function createMockSerialPortModule(ports: NativeSerialPortInfo[]) {
  const createdInstances: Array<{
    options: { path: string; baudRate: number };
    written: Uint8Array[];
    signalsHistory: Array<{ dtr?: boolean; rts?: boolean }>;
    baudHistory: number[];
    emitData: (chunk: Uint8Array) => void;
    emitError: (err: Error) => void;
    emitClose: () => void;
  }> = [];

  class MockNativeSerialPort implements NativeSerialPortInstance {
    isOpen = false;
    private readonly dataCbs = new Set<(chunk: Uint8Array | Buffer) => void>();
    private readonly errCbs = new Set<(err: Error) => void>();
    private readonly closeCbs = new Set<() => void>();
    private readonly record;

    constructor(options: { path: string; baudRate: number }) {
      this.record = {
        options,
        written: [] as Uint8Array[],
        signalsHistory: [] as Array<{ dtr?: boolean; rts?: boolean }>,
        baudHistory: [options.baudRate],
        emitData: (chunk: Uint8Array) => {
          for (const cb of this.dataCbs) cb(chunk);
        },
        emitError: (err: Error) => {
          for (const cb of this.errCbs) cb(err);
        },
        emitClose: () => {
          this.isOpen = false;
          for (const cb of this.closeCbs) cb();
        },
      };
      createdInstances.push(this.record);
    }

    static async list(): Promise<NativeSerialPortInfo[]> {
      return ports;
    }

    open(cb?: (err?: Error | null) => void): void {
      this.isOpen = true;
      cb?.(null);
    }

    close(cb?: (err?: Error | null) => void): void {
      this.isOpen = false;
      for (const fn of this.closeCbs) fn();
      cb?.(null);
    }

    write(data: Uint8Array | Buffer, cb?: (err?: Error | null) => void): boolean {
      this.record.written.push(new Uint8Array(data));
      cb?.(null);
      return true;
    }

    update(options: { baudRate: number }, cb?: (err?: Error | null) => void): void {
      this.record.baudHistory.push(options.baudRate);
      cb?.(null);
    }

    set(options: { dtr?: boolean; rts?: boolean }, cb?: (err?: Error | null) => void): void {
      this.record.signalsHistory.push({ dtr: options.dtr, rts: options.rts });
      cb?.(null);
    }

    on(event: "data" | "error" | "close", listener: (...args: unknown[]) => void): this {
      if (event === "data") this.dataCbs.add(listener as (chunk: Uint8Array | Buffer) => void);
      if (event === "error") this.errCbs.add(listener as (err: Error) => void);
      if (event === "close") this.closeCbs.add(listener as () => void);
      return this;
    }

    off(event: "data" | "error" | "close", listener: (...args: unknown[]) => void): this {
      if (event === "data") this.dataCbs.delete(listener as (chunk: Uint8Array | Buffer) => void);
      if (event === "error") this.errCbs.delete(listener as (err: Error) => void);
      if (event === "close") this.closeCbs.delete(listener as () => void);
      return this;
    }
  }

  const mod: NativeSerialPortModule = {
    SerialPort: MockNativeSerialPort,
    version: "12.0.0-e2e-mock",
  };
  return { mod, createdInstances };
}

function makeGaugeWidget(id: `plugin_${string}` = "plugin_widget_e2e_gauge"): UiWidgetPlugin {
  return {
    id,
    kind: "ui_widget",
    name: "E2E 电机仪表盘",
    version: "1.1.0",
    description: "LVGL 仪表盘扩展控件",
    widgetType: "gauge",
    lvglSymbol: "lv_meter_create",
    defaultProps: { min: 0, max: 3000, value: 0 },
  };
}

function makeManifest(overrides: Partial<PluginPackageManifest> = {}): PluginPackageManifest {
  return {
    id: "pkg.nexora.e2e.gauge",
    name: "Nexora E2E Gauge Pack",
    version: "1.1.0",
    description: "Phase 4C 集成验收测试插件包",
    author: "Nexora QA",
    nexoraVersion: "^1.0.0",
    supportedPlatforms: ["linux", "win32", "darwin"],
    supportedMcus: ["esp32s3", "esp32c3"],
    permissions: ["ui:register", "codegen:register"],
    contributions: [makeGaugeWidget()],
    ...overrides,
  };
}

describe("Phase 4C 跨模块扩展能力全链路集成验收", () => {
  // --------------------------------------------------------------------------
  // 1. 插件包管理器闭环
  // --------------------------------------------------------------------------
  it("1. PluginPackageManager：非法清单/越权拦截 + 权限审核通过 → 安装 → 启用 → 注册表联动 → 禁用 → 卸载", async () => {
    const baseDir = await makeTempDir("nexora-p4c-plugin-");
    const storageDir = path.join(baseDir, "插件存储");
    const localPluginDir = path.join(baseDir, "本地插件包");
    await mkdir(localPluginDir, { recursive: true });

    const registry = createPluginRegistry();
    const strictMgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.2.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
      allowedPermissions: ["ui:register", "codegen:register"],
    });

    // 非法清单（空 ID / 非法版本）拦截
    await expect(
      strictMgr.installFromManifest(makeManifest({ id: "", version: "not-semver" }))
    ).rejects.toMatchObject({ code: "MANIFEST_INVALID" });

    // 宿主版本、平台、MCU 不兼容拦截
    await expect(
      strictMgr.installFromManifest(makeManifest({ nexoraVersion: "^2.0.0" }))
    ).rejects.toMatchObject({ code: "VERSION_INCOMPATIBLE" });
    await expect(
      strictMgr.installFromManifest(makeManifest({ supportedPlatforms: ["win32"] }))
    ).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    await expect(
      strictMgr.installFromManifest(makeManifest({ supportedMcus: ["stm32f407"] }))
    ).rejects.toMatchObject({ code: "MCU_UNSUPPORTED" });

    // 越权权限（shell:exec 不在白名单内）拦截
    await expect(
      strictMgr.installFromManifest(
        makeManifest({ permissions: ["ui:register", "shell:exec"] })
      )
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // 权限审批回调拒绝拦截
    const denyMgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.2.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
      approvePermissions: async () => false,
    });
    await expect(denyMgr.installFromManifest(makeManifest())).rejects.toBeInstanceOf(
      PluginPackageError
    );
    expect(registry.list()).toHaveLength(0);

    // 审批回调放行 → 本地目录安装 → 注册表联动
    const approvedLog: string[] = [];
    const mgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.2.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
      allowedPermissions: ["ui:register", "codegen:register"],
      approvePermissions: async (manifest, requested) => {
        approvedLog.push(`${manifest.id}:${requested.join(",")}`);
        return true;
      },
    });

    const validManifest = makeManifest();
    await writeFile(
      path.join(localPluginDir, "nexora-plugin.json"),
      JSON.stringify(validManifest, null, 2),
      "utf8"
    );

    const installed = await mgr.installFromLocalDir(localPluginDir);
    expect(installed.enabled).toBe(true);
    expect(installed.source.type).toBe("local-dir");
    expect(installed.grantedPermissions).toEqual(["ui:register", "codegen:register"]);
    expect(approvedLog).toEqual(["pkg.nexora.e2e.gauge:ui:register,codegen:register"]);
    expect(registry.has("plugin_widget_e2e_gauge")).toBe(true);

    // 禁用 → 从注册表卸载但保留记录
    await mgr.disable("pkg.nexora.e2e.gauge");
    expect(mgr.getInstalled("pkg.nexora.e2e.gauge")?.enabled).toBe(false);
    expect(registry.has("plugin_widget_e2e_gauge")).toBe(false);

    // 重新启用 → 注册表恢复
    await mgr.enable("pkg.nexora.e2e.gauge");
    expect(mgr.getInstalled("pkg.nexora.e2e.gauge")?.enabled).toBe(true);
    expect(registry.has("plugin_widget_e2e_gauge")).toBe(true);

    // 持久化重载验证
    const reloadedRegistry = createPluginRegistry();
    const mgrReloaded = new PluginPackageManager({
      storageDir,
      registry: reloadedRegistry,
      hostVersion: "1.2.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
    });
    const reloadedList = await mgrReloaded.loadInstalled();
    expect(reloadedList).toHaveLength(1);
    expect(reloadedRegistry.has("plugin_widget_e2e_gauge")).toBe(true);

    // 卸载并确认注册表与存储均清理干净
    await mgrReloaded.uninstall("pkg.nexora.e2e.gauge");
    expect(reloadedRegistry.has("plugin_widget_e2e_gauge")).toBe(false);
    expect(mgrReloaded.listInstalled()).toHaveLength(0);
  });

  // --------------------------------------------------------------------------
  // 2. Web 版本地 Agent 真实本地 TCP HTTP 闭环
  // --------------------------------------------------------------------------
  it("2. LocalAgentServer + LocalAgentClient：真实本地 TCP HTTP 鉴权、CORS、转发与 SSE 事件流", async () => {
    const server = new LocalAgentServer({
      host: "127.0.0.1",
      port: 0,
      allowedOrigins: ["http://localhost:5173"],
      adapters: {
        listDevices: () => [
          {
            port: "/dev/ttyACM0",
            manufacturer: "Espressif",
            product: "ESP32-S3 USB JTAG/serial",
            vid: "303A",
            pid: "1001",
            chipGuess: "esp32-s3",
            connected: true,
          },
        ],
        buildProject: async (req, emit) => {
          emit("build:progress", { step: "cmake", percent: 60, projectDir: req.projectDir });
          return {
            buildId: "build_p4c_001",
            status: "succeeded",
            durationMs: 950,
            firmwarePath: "/tmp/nexora-p4c.bin",
            binarySizeBytes: 428000,
            warnings: [],
            errors: [],
            logs: ["idf.py build ok"],
          };
        },
        flashFirmware: async (req, emit) => {
          emit("flash:progress", { port: req.port, percent: 100 });
          return {
            flashId: "flash_p4c_001",
            port: req.port,
            status: "succeeded",
            durationMs: 620,
            bytesWritten: 428000,
            logs: ["esptool write_flash ok"],
          };
        },
        syncDebug: async (req, emit) => {
          emit("debug:telemetry", { operation: req.operation, ok: true });
          return {
            sessionId: req.sessionId ?? "sess_p4c_001",
            operation: req.operation,
            syncedAt: "2026-12-29T00:00:00Z",
            deviceAck: true,
            result: { applied: true, echo: req.payload },
          };
        },
      },
    });
    activeAgentServers.push(server);
    const { baseUrl, token } = await server.start();

    // 鉴权校验：/health 无需鉴权；/devices 无 token 或错误 token 返回 401
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);

    const noAuthRes = await fetch(`${baseUrl}/devices`);
    expect(noAuthRes.status).toBe(401);

    const badClient = new LocalAgentClient({ baseUrl, token: "invalid-token" });
    await expect(badClient.listDevices()).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });

    const headerAuthRes = await fetch(`${baseUrl}/devices`, {
      headers: { "X-Nexora-Token": token },
    });
    expect(headerAuthRes.status).toBe(200);

    // CORS 白名单放行与非法 Origin 拦截
    const preflightOk = await fetch(`${baseUrl}/build`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(preflightOk.status).toBe(204);
    expect(preflightOk.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

    const badOriginRes = await fetch(`${baseUrl}/devices`, {
      headers: {
        Origin: "https://evil.example.com",
        Authorization: `Bearer ${token}`,
      },
    });
    expect(badOriginRes.status).toBe(403);
    const badOriginBody = (await badOriginRes.json()) as { error: { code: string } };
    expect(badOriginBody.error.code).toBe("CORS_FORBIDDEN");

    // 正常客户端建立 SSE 订阅并全链路转发 devices / build / flash / debug/sync
    const client = new LocalAgentClient({ baseUrl, token });
    const events: LocalAgentEvent[] = [];
    let resolveConnected!: () => void;
    const connectedPromise = new Promise<void>((r) => {
      resolveConnected = r;
    });
    let resolveDebugTelemetry!: () => void;
    const debugTelemetryPromise = new Promise<void>((r) => {
      resolveDebugTelemetry = r;
    });

    const sub = client.subscribeEvents((evt) => {
      events.push(evt);
      if (evt.type === "connected") resolveConnected();
      if (evt.type === "debug:telemetry") resolveDebugTelemetry();
    });

    await connectedPromise;

    const devices = await client.listDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0].port).toBe("/dev/ttyACM0");

    const buildRes = await client.build({
      projectDir: "/workspace/demo-中文路径",
      targetChip: "esp32-s3",
    });
    expect(buildRes.status).toBe("succeeded");

    const flashRes = await client.flash({
      port: "/dev/ttyACM0",
      firmwarePath: buildRes.firmwarePath,
      baudRate: 460800,
    });
    expect(flashRes.status).toBe("succeeded");
    expect(flashRes.bytesWritten).toBe(428000);

    const debugRes = await client.syncDebug({
      port: "/dev/ttyACM0",
      operation: "patch_ui",
      payload: { widgetId: "widget_lbl_rpm", text: "1500 RPM" },
    });
    expect(debugRes.deviceAck).toBe(true);

    await debugTelemetryPromise;
    sub.close();
    await sub.done;

    const types = events.map((e) => e.type);
    expect(types).toContain("connected");
    expect(types).toContain("build:progress");
    expect(types).toContain("build:done");
    expect(types).toContain("flash:progress");
    expect(types).toContain("debug:telemetry");
  });

  // --------------------------------------------------------------------------
  // 3. OpenOCD / GDB-MI 源码级调试闭环
  // --------------------------------------------------------------------------
  it("3. OpenOCD/GDB-MI：断点增删、Continue/Step/Next、调用栈、寄存器、内存读取与异常退出恢复", async () => {
    const procs: MockSpawnedProcess[] = [];
    const spawner: ProcessSpawner = () => {
      const p = new MockSpawnedProcess(7000 + procs.length);
      procs.push(p);
      setTimeout(() => {
        p.emitStderr("Info : Listening on port 3333 for gdb connections\n");
      }, 5);
      return p;
    };

    const adapter = new RealOpenOcdAdapter({
      openOcdConfig: { interfaceKind: "esp32s3_builtin", gdbPort: 3333, readyTimeoutMs: 500 },
      spawner,
      streamFactory: () => {
        const srv = new InMemoryGdbMiServer();
        srv.setMemory(0x3fc90000, new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x12, 0x34]));
        return srv;
      },
    });

    // 能力探测：原生 USB 支持 JTAG，CH343P 串口不支持
    expect((await adapter.probeCapability("esp32s3_native_usb")).supported).toBe(true);
    expect((await adapter.probeCapability("ch343p_uart")).supported).toBe(false);

    const session = adapter.createSession();
    const stoppedEvents: GdbStoppedEvent[] = [];
    const stateHistory: string[] = [];
    session.onStopped((ev) => stoppedEvents.push(ev));
    session.onStateChanged((st) => stateHistory.push(st));

    await session.start({ chip: "esp32s3", elfPath: "/proj/build/app.elf", gdbPort: 3333 });
    expect(session.state).toBe("halted");

    // 断点增删查
    const bp1 = await session.setBreakpoint("main.c", 42, "rpm > 500");
    const bp2 = await session.setBreakpoint("motor.c", 88, undefined, { hardware: true });
    expect(await session.listBreakpoints()).toHaveLength(2);

    // Continue 命中断点、Next (stepOver)、Step (stepInto)
    await session.continueExecution();
    await new Promise((r) => setTimeout(r, 25));
    expect(stoppedEvents[0]?.reason).toBe("breakpoint-hit");
    expect(stoppedEvents[0]?.breakpointId).toBe(bp1.id);

    await session.stepOver();
    await new Promise((r) => setTimeout(r, 25));
    expect(stoppedEvents[1]?.reason).toBe("end-stepping-range");
    expect(stoppedEvents[1]?.frame?.line).toBe(43);

    await session.stepInto();
    await new Promise((r) => setTimeout(r, 25));
    expect(stoppedEvents[2]?.frame?.func).toBe("motor_set_speed");

    // 调用栈、寄存器、内存读取
    const frames = await session.getStackFrames();
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[0].func).toBe("motor_set_speed");

    const regs = await session.readRegisters();
    expect(regs.some((r) => r.name === "pc" && r.valueHex.startsWith("0x"))).toBe(true);
    expect(regs.some((r) => r.name === "sp" && r.valueHex.startsWith("0x"))).toBe(true);

    const mem = await session.readMemory(0x3fc90000, 6);
    expect(Array.from(mem.bytes)).toEqual([0xca, 0xfe, 0xba, 0xbe, 0x12, 0x34]);

    // 删除断点与非法断点 ID 错误传播
    await session.removeBreakpoint(bp2.id);
    expect(await session.listBreakpoints()).toHaveLength(1);
    await expect(session.removeBreakpoint("999")).rejects.toBeInstanceOf(GdbMiError);

    // 模拟 OpenOCD 进程异常退出 -> error 状态 -> reconnect 恢复
    procs[0].emitExit(1, null);
    expect(session.state).toBe("error");
    expect(stateHistory).toContain("error");

    await session.reconnect();
    expect(session.state).toBe("halted");
    expect(procs).toHaveLength(2);
    expect((await session.getStackFrames()).length).toBeGreaterThan(0);

    await session.stop();
    expect(session.state).toBe("disconnected");
  });

  // --------------------------------------------------------------------------
  // 4. 原生 serialport 适配层环境探测与 mock 生命周期
  // --------------------------------------------------------------------------
  it("4. NodeSerialTransportAdapter：原生 serialport 环境探测降级与 mock 读写/波特率/信号/拔出生命周期", async () => {
    const missingLoader = async (): Promise<NativeSerialPortModule> => {
      throw new Error("Cannot find package 'serialport'");
    };

    const probeLinux = await NodeSerialTransportAdapter.probeNativeSerialSupport(
      missingLoader,
      "linux"
    );
    expect(probeLinux.available).toBe(false);
    expect(probeLinux.installGuide).toContain("pnpm add serialport");
    expect(probeLinux.supportedPortPatterns).toEqual(["/dev/ttyACM*", "/dev/ttyUSB*"]);

    const degradedAdapter = new NodeSerialTransportAdapter({
      serialportLoader: missingLoader,
      platform: "win32",
    });
    expect(await degradedAdapter.listPorts()).toEqual([]);
    await expect(degradedAdapter.openPort("COM5", { baudRate: 115200 })).rejects.toThrow(
      "pnpm add serialport"
    );
    degradedAdapter.dispose();

    // Mock 原生驱动完整生命周期
    expect(normalizeSerialPortPath("\\\\.\\com9", "win32")).toBe("COM9");
    expect(normalizeSerialPortPath("/dev/ttyUSB0", "linux")).toBe("/dev/ttyUSB0");

    const { mod, createdInstances } = createMockSerialPortModule([
      {
        path: "/dev/ttyACM0",
        vendorId: "303A",
        productId: "1001",
        manufacturer: "Espressif",
        serialNumber: "ESP32S3-P4C",
      },
      {
        path: "/dev/ttyUSB0",
        vendorId: "1A86",
        productId: "55D3",
        manufacturer: "wch.cn",
      },
    ]);

    const adapter = new NodeSerialTransportAdapter({
      serialportLoader: async () => mod,
      platform: "linux",
    });

    const probeOk = await adapter.probeNativeSerialSupport();
    expect(probeOk.available).toBe(true);
    expect(probeOk.version).toBe("12.0.0-e2e-mock");
    expect(adapter.isDriverAvailable()).toBe(true);

    const listed = await adapter.listPorts();
    expect(listed.map((p) => p.port)).toEqual(["/dev/ttyACM0", "/dev/ttyUSB0"]);

    const conn = await adapter.openPort("/dev/ttyACM0", { baudRate: 115200 });
    expect(conn.isOpen()).toBe(true);

    const received: Uint8Array[] = [];
    const errors: string[] = [];
    const closes: string[] = [];
    conn.onData((chunk) => received.push(chunk));
    conn.onError((err) => errors.push(err.message));
    conn.onClose((reason) => closes.push(reason ?? ""));

    await conn.write(new Uint8Array([0x55, 0xaa, 0x03]));
    expect(createdInstances[0].written[0]).toEqual(new Uint8Array([0x55, 0xaa, 0x03]));

    createdInstances[0].emitData(new Uint8Array([0x01, 0x02, 0x03]));
    expect(received[0]).toEqual(new Uint8Array([0x01, 0x02, 0x03]));

    await conn.setBaudRate(460800);
    expect(conn.getBaudRate()).toBe(460800);
    await conn.setSignals({ dtr: false, rts: true });
    expect(createdInstances[0].signalsHistory).toEqual([{ dtr: false, rts: true }]);

    createdInstances[0].emitError(new Error("USB device disconnected"));
    expect(errors).toEqual(["USB device disconnected"]);

    await conn.close();
    expect(conn.isOpen()).toBe(false);
    expect(closes).toContain("closed");
    adapter.dispose();
  });

  // --------------------------------------------------------------------------
  // 5. 多屏幕（ILI9341 / ST7796 / SSD1306）与多 MCU（ESP32-C3 / ESP32 / STM32F407）
  // --------------------------------------------------------------------------
  it("5. 多屏幕（ILI9341/ST7796/SSD1306）与多 MCU（ESP32-C3/ESP32/STM32F407）引脚冲突路由与代码生成", async () => {
    const hwService = createHardwareConfigService();
    const generator = createEspIdfCodeGenerator();

    // 5a. ILI9341 2.8" 240×320 SPI
    const iliProj = hwService.applyDisplayProfile(
      createEsp32S3MotorDemoProject(),
      "disp_ili9341_240x320_spi_2_8in"
    );
    expect(hwService.analyzePinConflicts(iliProj.hardware).valid).toBe(true);
    const iliPlan = planEspIdfProjectFiles(iliProj);
    const iliBspH = iliPlan.files.find((f) => f.relativePath.endsWith("nexora_bsp.h"))!.content;
    const iliBspC = iliPlan.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!.content;
    expect(iliBspH).toContain("#define NEXORA_DISP_DRIVER_ILI9341    (1)");
    expect(iliBspC).toContain("esp_lcd_new_panel_ili9341(");

    // 5b. ST7796 3.5" 320×480 SPI
    const st7796Proj = hwService.applyDisplayProfile(
      createEsp32S3MotorDemoProject(),
      "disp_st7796_320x480_spi_3_5in"
    );
    expect(st7796Proj.ui.pages[0].width).toBe(320);
    expect(st7796Proj.ui.pages[0].height).toBe(480);
    const st7796Plan = planEspIdfProjectFiles(st7796Proj);
    const st7796BspC = st7796Plan.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!
      .content;
    expect(st7796BspC).toContain("esp_lcd_new_panel_st7796(");

    // 5c. SSD1306 0.96" 128×64 I2C OLED（含非法地址拦截与单色 LVGL 代码生成）
    const oledProj = hwService.applyDisplayProfile(
      createEsp32S3MotorDemoProject(),
      "disp_ssd1306_128x64_i2c_0_96in"
    );
    expect(hwService.analyzePinConflicts(oledProj.hardware).valid).toBe(true);
    const badAddrHw = hwService.updateDisplayI2c(oledProj.hardware, { address: 0x99 });
    expect(
      hwService
        .analyzePinConflicts(badAddrHw)
        .diagnostics.some((d) => d.code === "DISPLAY_I2C_ADDRESS_INVALID")
    ).toBe(true);
    const oledPlan = planEspIdfProjectFiles(oledProj);
    const oledBspC = oledPlan.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!.content;
    const oledSdk = oledPlan.files.find((f) => f.relativePath.endsWith("sdkconfig.defaults"))!
      .content;
    expect(oledBspC).toContain("esp_lcd_new_panel_ssd1306(");
    expect(oledBspC).toContain("LV_COLOR_FORMAT_I1");
    expect(oledSdk).toContain("CONFIG_LV_COLOR_DEPTH_1=y");

    // 5d. ESP32-C3 引脚冲突路由与 sdkconfig 生成（强制禁用 PSRAM）
    const c3Base = hwService.applyBoardTemplate(
      createEsp32S3MotorDemoProject(),
      "board_esp32c3_devkitm1_n4"
    );
    const c3ConflictHw: HardwareModel = {
      board: { ...c3Base.hardware.board, chip: "ESP32-C3", psramMode: "octal" },
      display: c3Base.hardware.display,
      buses: c3Base.hardware.buses,
      pins: [
        ...c3Base.hardware.pins.slice(0, 4),
        { id: "pin_c3_flash", gpio: 14, label: "FLASH14", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_c3_strap", gpio: 9, label: "STRAP9", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_c3_usb", gpio: 18, label: "USB18", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_c3_oor", gpio: 22, label: "OOR22", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };
    const c3Report = hwService.analyzePinConflicts(c3ConflictHw);
    expect(c3Report.resolvedChip).toBe("esp32c3");
    expect(c3Report.diagnostics.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM" && d.gpio === 14)).toBe(true);
    expect(c3Report.diagnostics.some((d) => d.code === "GPIO_STRAPPING_PIN" && d.gpio === 9)).toBe(true);
    expect(c3Report.diagnostics.some((d) => d.code === "GPIO_NATIVE_USB_CONFLICT" && d.gpio === 18)).toBe(true);
    expect(c3Report.diagnostics.some((d) => d.code === "GPIO_OUT_OF_RANGE" && d.gpio === 22)).toBe(true);

    const c3Sdk = planEspIdfProjectFiles({ ...c3Base, hardware: { ...c3Base.hardware, board: { ...c3Base.hardware.board, chip: "ESP32-C3", psramMode: "octal" } } })
      .files.find((f) => f.relativePath.endsWith("sdkconfig.defaults"))!.content;
    expect(c3Sdk).toContain('CONFIG_IDF_TARGET="esp32c3"');
    expect(c3Sdk).toContain("# CONFIG_SPIRAM is not set");

    // 5e. ESP32 Classic 引脚冲突路由与 sdkconfig 生成
    const esp32Base = hwService.applyBoardTemplate(
      createEsp32S3MotorDemoProject(),
      "board_esp32_devkitv1_wroom32"
    );
    const esp32ConflictHw: HardwareModel = {
      board: esp32Base.hardware.board,
      display: esp32Base.hardware.display,
      buses: esp32Base.hardware.buses,
      pins: [
        ...esp32Base.hardware.pins.slice(0, 4),
        { id: "pin_e32_in_out", gpio: 34, label: "IN34_OUT", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_e32_in_pu", gpio: 35, label: "IN35_PU", mode: "input", pull: "up", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_e32_flash", gpio: 7, label: "FLASH7", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_e32_unavail", gpio: 24, label: "NO24", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };
    const esp32Report = hwService.analyzePinConflicts(esp32ConflictHw);
    expect(esp32Report.resolvedChip).toBe("esp32");
    expect(esp32Report.hardConflicts.some((d) => d.code === "GPIO_INPUT_ONLY_CONFLICT" && d.gpio === 34)).toBe(true);
    expect(esp32Report.diagnostics.some((d) => d.code === "GPIO_INPUT_ONLY_NO_PULL" && d.gpio === 35)).toBe(true);
    expect(esp32Report.diagnostics.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM" && d.gpio === 7)).toBe(true);
    expect(esp32Report.diagnostics.some((d) => d.code === "GPIO_UNAVAILABLE_ON_CHIP" && d.gpio === 24)).toBe(true);

    const esp32Sdk = planEspIdfProjectFiles(esp32Base)
      .files.find((f) => f.relativePath.endsWith("sdkconfig.defaults"))!.content;
    expect(esp32Sdk).toContain('CONFIG_IDF_TARGET="esp32"');

    // 5f. STM32F407 端口引脚冲突路由 + STM32 HAL 骨架生成与 user/ 保护
    expect(parseStm32PortPin("PB13")?.gpio).toBe(29);
    expect(formatStm32PortPin(29)).toBe("PB13");
    const stmBase = hwService.applyBoardTemplate(
      createEsp32S3MotorDemoProject(),
      "board_stm32f407vg_discovery"
    );
    const stmConflictHw: HardwareModel = {
      board: stmBase.hardware.board,
      display: stmBase.hardware.display,
      buses: stmBase.hardware.buses,
      pins: [
        { id: "pin_pa7", gpio: 7, label: "PA7", mode: "spi", pull: "none", ownerId: "bus_spi1", ownerKind: "bus" },
        { id: "pin_swd", gpio: 13, label: "PA13", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_bad_port", gpio: 1, label: "PZ0", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };
    const stmReport = hwService.analyzePinConflicts(stmConflictHw);
    expect(stmReport.resolvedChip).toBe("stm32f407");
    expect(stmReport.diagnostics.some((d) => d.code === "GPIO_SWD_DEBUG_CONFLICT" && d.gpio === 13)).toBe(true);
    expect(stmReport.diagnostics.some((d) => d.code === "STM32_INVALID_PORT_PIN")).toBe(true);

    const stmOutDir = await makeTempDir("nexora-p4c-stm32-");
    const userHookPath = path.join(stmOutDir, "user", "include", "user_hooks.h");
    await mkdir(path.dirname(userHookPath), { recursive: true });
    const customHook = "#pragma once\n// PHASE 4C USER HOOK KEEP\nvoid nexora_user_on_boot(void);\n";
    await writeFile(userHookPath, customHook, "utf8");

    const stmGen = await generator.generateProject(stmBase, stmOutDir);
    expect(stmGen.diagnostics.some((d) => d.code === "CODEGEN_NON_ESPIDF_TARGET")).toBe(true);
    expect(stmGen.preservedUserFiles).toContain("user/include/user_hooks.h");
    expect(await readFile(userHookPath, "utf8")).toBe(customHook);
    const halH = await readFile(
      path.join(stmOutDir, "generated/firmware/stm32_hal_skeleton/include/nexora_hal_bsp.h"),
      "utf8"
    );
    expect(halH).toContain('#define NEXORA_TARGET_CHIP            "stm32f407"');
  });

  // --------------------------------------------------------------------------
  // 6. AI 真实本地 HTTP 回环流式回归（runLiveProviderRegression loopback 模式）
  // --------------------------------------------------------------------------
  it("6. runLiveProviderRegression(loopback)：三大协议真实本地 HTTP 流式回归、补丁闭环与安全关闭", async () => {
    const tokens: string[] = [];
    const chunks: string[] = [];

    const report = await runLiveProviderRegression({
      mode: "loopback",
      onToken: (token) => tokens.push(token),
      onChunk: (chunk) => chunks.push(chunk),
    });

    expect(report.mode).toBe("loopback");
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.loopbackOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(report.providers.map((p) => p.protocol).sort()).toEqual([
      "anthropic",
      "ollama",
      "openai_compatible",
    ]);

    for (const provider of report.providers) {
      expect(provider.ok).toBe(true);
      expect(provider.connectivity.ok).toBe(true);
      expect(provider.connectivity.latencyMs).toBeGreaterThanOrEqual(0);
      expect(provider.stream.ok).toBe(true);
      expect(provider.stream.chunkCount).toBeGreaterThanOrEqual(2);
      expect(provider.patch.parsed).toBe(true);
      expect(provider.patch.previewValid).toBe(true);
      expect(provider.patch.applied).toBe(true);
      expect(provider.patch.rolledBack).toBe(true);
      expect(provider.patch.restoredOriginal).toBe(true);
    }

    expect(tokens.length).toBeGreaterThanOrEqual(6);
    expect(chunks.length).toBe(tokens.length);
    // 确认报告不泄露回环密钥
    expect(JSON.stringify(report)).not.toContain("loopback-key");

    // 确认回环 HTTP 服务已关闭，无端口泄漏
    await expect(fetch(`${report.loopbackOrigin}/api/tags`)).rejects.toThrow();
  });
});

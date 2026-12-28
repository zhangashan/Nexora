import type {
  AiProviderConfigService,
  AiProviderProfile,
  BuildLogEvent,
  BuildResult,
  CodeEditorDocument,
  DeviceDescriptor,
  FlashRequest,
  FlashResult,
  NexoraElectronApi,
  NexoraProject,
  PatchApplyResult,
  ProjectDiagnostic,
  ProjectPatch,
  SyncStatus,
  ValidationReport,
} from "@nexora/core-model";
import {
  DefaultAiAssistantService,
  DefaultAiProviderConfigService,
  ElectronIpcAiProviderConfigService,
  ElectronIpcSecretStore,
  InMemoryProfileStorage,
  InMemorySecretStore,
} from "@nexora/ai-assistant";
import {
  DefaultIrSyncEngine,
  createIrSyncEngine,
  type ExtendedIrSyncResult,
} from "@nexora/ir-sync";
import {
  DefaultHardwareConfigService,
  type PinConflictReport,
} from "@nexora/hardware-config";
import {
  InMemorySerialTransport,
  MockSerialRegistry,
  SerialMonitorService,
  UnifiedDeviceService,
} from "@nexora/device-service";
import {
  NexoraLiveDebugService,
} from "@nexora/live-debug";

export type ElectronBridge = NexoraElectronApi & {
  isElectron?: boolean;
  invokeRaw?: (channel: string, payload?: unknown) => Promise<unknown>;
};

export function getElectronApi(): ElectronBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & {
    nexora?: ElectronBridge;
    nexoraElectron?: ElectronBridge;
  };
  return w.nexoraElectron ?? w.nexora ?? null;
}

export function isElectronRuntime(): boolean {
  return Boolean(getElectronApi());
}

// ---------------------------------------------------------------------------
// AI services (Electron IPC or in-memory browser fallback)
// ---------------------------------------------------------------------------

export function createDesktopAiConfigService(): AiProviderConfigService & {
  streamChat?: DefaultAiProviderConfigService["streamChat"];
} {
  const api = getElectronApi();
  if (api) {
    return new ElectronIpcAiProviderConfigService(api);
  }
  return new DefaultAiProviderConfigService({
    profileStorage: new InMemoryProfileStorage(),
    secretStore: new InMemorySecretStore(),
  });
}

export function createDesktopAiAssistant(
  configService?: ReturnType<typeof createDesktopAiConfigService>
): DefaultAiAssistantService {
  const cfg = configService ?? createDesktopAiConfigService();
  if (cfg instanceof DefaultAiProviderConfigService) {
    return new DefaultAiAssistantService(cfg);
  }
  const local = new DefaultAiProviderConfigService({
    profileStorage: new InMemoryProfileStorage(),
    secretStore: new InMemorySecretStore(),
  });
  return new DefaultAiAssistantService(local);
}

export function createDesktopSecretStore() {
  const api = getElectronApi();
  if (api) return new ElectronIpcSecretStore(api);
  return new InMemorySecretStore();
}

// ---------------------------------------------------------------------------
// Device / serial / live-debug (browser simulation stack)
// ---------------------------------------------------------------------------

export interface DesktopDeviceStack {
  mode: "electron" | "simulated";
  deviceService: UnifiedDeviceService;
  monitorService: SerialMonitorService;
  liveDebug: NexoraLiveDebugService;
  registry: MockSerialRegistry;
  defaultPort: string;
}

export function createDesktopDeviceStack(): DesktopDeviceStack {
  const registry = new MockSerialRegistry();
  const defaultPort = "COM_SIM_ESP32S3";
  registry.attachDevice({
    descriptor: {
      port: defaultPort,
      manufacturer: "Nexora",
      product: "ESP32-S3 Simulated Board",
      friendlyName: "Nexora ESP32-S3 Simulator",
      vendorId: "303A",
      productId: "1001",
      serialNumber: "SIM-0001",
    },
    responder: (_tx, ctx) => {
      const msg = `[sim] RX echo OK @ ${ctx.baudRate}\r\n`;
      ctx.emitRx(new TextEncoder().encode(msg));
    },
  });

  const transport = new InMemorySerialTransport(registry);
  const deviceService = new UnifiedDeviceService({ transport });
  const monitorService = new SerialMonitorService(deviceService);
  const liveDebug = new NexoraLiveDebugService({ deviceService });

  return {
    mode: isElectronRuntime() ? "electron" : "simulated",
    deviceService,
    monitorService,
    liveDebug,
    registry,
    defaultPort,
  };
}

// ---------------------------------------------------------------------------
// IR sync / hardware helpers (browser-safe). Toolchain/codegen stay in Electron main.
// ---------------------------------------------------------------------------

export function createDesktopIrSyncEngine(): DefaultIrSyncEngine {
  return createIrSyncEngine();
}

export function createDesktopHardwareService(): DefaultHardwareConfigService {
  return new DefaultHardwareConfigService();
}

export interface PreBuildCheckResult {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ProjectDiagnostic[];
}

export interface BrowserBuildResult extends BuildResult {
  simulated: true;
  generatedFileCount: number;
  precheck: PreBuildCheckResult;
}

export async function runBrowserSafeBuildPipeline(
  project: NexoraProject,
  onLog?: (ev: BuildLogEvent) => void
): Promise<BrowserBuildResult> {
  const hardware = createDesktopHardwareService();
  const hwReport = hardware.validateHardware(project.hardware);
  const pinReport = hardware.analyzePinConflicts(project.hardware);
  const diagnostics = [...hwReport.diagnostics, ...pinReport.diagnostics];
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
  const precheck: PreBuildCheckResult = {
    ok: errorCount === 0 && pinReport.hardConflicts.length === 0,
    errorCount: errorCount + pinReport.hardConflicts.length,
    warningCount,
    diagnostics,
  };

  const started = Date.now();
  const push = (line: string, stream: "stdout" | "stderr" = "stdout") => {
    onLog?.({ timestamp: new Date().toISOString(), stream, line });
  };

  push("[nexora] 浏览器仿真构建：执行硬件/引脚预检...");
  push(`[nexora] 预检结果: ${precheck.ok ? "通过" : "存在阻断项"} (errors=${precheck.errorCount}, warnings=${precheck.warningCount})`);

  // Browser-safe IR → C preview (no filesystem codegen)
  const irSync = createDesktopIrSyncEngine();
  const sync = irSync.syncGraphicalToIr(project);
  const generatedFiles = Object.keys(sync.generatedFiles ?? {});
  push(`[nexora] IR 同步完成，生成逻辑源文件 ${generatedFiles.length} 个（内存预览）`);
  for (const f of generatedFiles.slice(0, 12)) {
    const bytes = (sync.generatedFiles?.[f] ?? "").length;
    push(`  + ${f} (${bytes} bytes)`);
  }

  push("[nexora] 仿真编译 (idf.py build)...");
  await new Promise((r) => setTimeout(r, 80));
  const flashBytes = generatedFiles.reduce((n, f) => n + ((sync.generatedFiles?.[f] ?? "").length), 0) + 420_000;
  const ramBytes = 96_000 + project.ui.pages.reduce((n, p) => n + p.widgets.length * 512, 0);
  push(`[nexora] 仿真固件体积: Flash=${flashBytes} bytes, RAM=${ramBytes} bytes`);
  push(precheck.ok ? "[nexora] 构建成功 (simulated)" : "[nexora] 构建完成但预检存在错误 (simulated)");

  return {
    success: precheck.ok,
    exitCode: precheck.ok ? 0 : 1,
    durationMs: Date.now() - started,
    firmwareBinPath: "generated/firmware/build/nexora_app.bin",
    flashUsedBytes: flashBytes,
    ramUsedBytes: ramBytes,
    diagnostics,
    simulated: true,
    generatedFileCount: generatedFiles.length,
    precheck,
  };
}

export async function runBrowserSafeFlash(
  request: FlashRequest,
  onProgress?: (percent: number, message: string) => void
): Promise<FlashResult & { simulated: true }> {
  const stages = [
    [10, "连接串口"],
    [35, "擦除 Flash"],
    [70, "写入固件"],
    [90, "校验"],
    [100, "完成"],
  ] as const;
  for (const [percent, message] of stages) {
    onProgress?.(percent, message);
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    success: true,
    durationMs: 280,
    port: request.port,
    simulated: true,
  };
}

export function generateCodeDocuments(
  project: NexoraProject,
  irSync: DefaultIrSyncEngine
): { documents: CodeEditorDocument[]; sync: ExtendedIrSyncResult } {
  const sync = irSync.syncGraphicalToIr(project);
  const documents: CodeEditorDocument[] = [];

  for (const [filePath, content] of Object.entries(sync.generatedFiles ?? {})) {
    documents.push({
      filePath,
      language: filePath.endsWith(".h") ? "c" : filePath.endsWith("CMakeLists.txt") ? "cmake" : "c",
      content,
      readOnly: true,
      zone: "generated",
    });
  }

  if (!documents.some((d) => d.filePath.includes("user_hooks"))) {
    documents.push({
      filePath: "user/include/user_hooks.h",
      language: "c",
      content:
        "#pragma once\n// Nexora 用户自定义扩展钩子（user/ 区，代码生成器永不覆盖）\n#ifdef __cplusplus\nextern \"C\" {\n#endif\n\nvoid nexora_user_on_boot(void);\n\n#ifdef __cplusplus\n}\n#endif\n",
      readOnly: false,
      zone: "user",
    });
  }

  for (const node of project.user.customNodes) {
    if (node.content) {
      documents.push({
        filePath: node.filePath.startsWith("user/") ? node.filePath : `user/${node.filePath}`,
        language: node.language === "h" ? "c" : node.language === "cpp" ? "cpp" : "c",
        content: node.content,
        readOnly: false,
        zone: "user",
      });
    }
  }

  return { documents, sync };
}

export function mergeHardwareDiagnostics(
  modelReport: ValidationReport,
  pinReport: PinConflictReport | null
): ProjectDiagnostic[] {
  const list = [...modelReport.diagnostics];
  if (pinReport) {
    for (const d of pinReport.diagnostics) {
      list.push(d);
    }
  }
  return list;
}

export type { PinConflictReport, ExtendedIrSyncResult, AiProviderProfile, DeviceDescriptor, SyncStatus, PatchApplyResult, ProjectPatch };

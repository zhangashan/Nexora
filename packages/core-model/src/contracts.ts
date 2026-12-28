import type {
  AiConnectivityTestResult,
  AiProviderProfile,
} from "./ai.js";
import type {
  AiProfileId,
  AssetId,
  PageId,
  PeripheralId,
  VariableId,
  WidgetId,
} from "./ids.js";
import type { SyncConflict, SyncStatus, UnifiedIrGraph } from "./ir.js";
import type {
  PatchApplyResult,
  PatchPreviewResult,
  ProjectPatch,
} from "./patch.js";
import type { DecodedDebugFrame, DebugFrame } from "./protocol.js";
import type {
  AssetEntry,
  EditorMode,
  HardwareModel,
  NexoraProject,
  UiPage,
  UiWidget,
} from "./schema.js";
import type { ProjectDiagnostic, ValidationReport } from "./validation.js";

/**
 * Nexora 跨模块核心接口契约 (Phase 2 各专项工程师实现基线)
 */

// ============================================================================
// 1. 设计系统、UI 设计器与资源管理 (Track A)
// ============================================================================

export interface DesignSystemTokens {
  theme: "light" | "dark";
  colors: Record<string, string>;
  spacing: Record<string, number>;
  radii: Record<string, number>;
  typography: {
    sansFamily: string;
    monoFamily: string;
  };
}

export interface CanvasViewportState {
  zoom: number; // 0.5 | 0.75 | 1 | 1.5 | 2 等
  panX: number;
  panY: number;
  showGrid: boolean;
  snapToGrid: boolean;
  gridSize: number;
}

export interface UiDesignerController {
  getActivePage(): UiPage | null;
  selectPage(pageId: PageId): void;
  selectWidgets(widgetIds: WidgetId[]): void;
  getSelectedWidgetIds(): WidgetId[];
  addWidget(pageId: PageId, widget: UiWidget): void;
  updateWidget(widgetId: WidgetId, patch: Partial<UiWidget>): void;
  deleteWidgets(widgetIds: WidgetId[]): void;
  setViewport(patch: Partial<CanvasViewportState>): void;
  getViewport(): CanvasViewportState;
}

export interface ResourceBudgetEstimate {
  estimatedFlashBytes: number;
  estimatedRamBytes: number;
  estimatedPsramBytes: number;
  lvglBufferBytes: number;
  isEstimate: true;
  breakdown: Array<{ assetId: AssetId; name: string; bytes: number }>;
}

export interface AssetManagerService {
  listAssets(project: NexoraProject): AssetEntry[];
  importAsset(projectDir: string, sourceFilePath: string, kind: AssetEntry["kind"]): Promise<AssetEntry>;
  removeAsset(project: NexoraProject, assetId: AssetId): Promise<{ removed: boolean; blockedBy: string[] }>;
  findUnusedAssets(project: NexoraProject): AssetId[];
  estimateResourceBudget(project: NexoraProject): ResourceBudgetEstimate;
}

// ============================================================================
// 2. Blockly 编辑器、代码编辑器与双向 IR 同步 (Track B)
// ============================================================================

export interface BlocklyEditorController {
  loadFromProject(project: NexoraProject): void;
  serializeWorkspace(): NexoraProject["logic"]["blockly"];
  focusEventEntry(eventId: string): void;
  onWorkspaceChanged(listener: (state: NexoraProject["logic"]["blockly"]) => void): () => void;
}

export interface CodeEditorDocument {
  filePath: string;
  language: "c" | "cpp" | "cmake" | "json";
  content: string;
  readOnly: boolean;
  zone: "generated" | "user" | "framework";
}

export interface CodeEditorController {
  openDocument(doc: CodeEditorDocument): void;
  getActiveDocument(): CodeEditorDocument | null;
  revealLine(filePath: string, line: number, column?: number): void;
  setDiagnostics(filePath: string, diagnostics: ProjectDiagnostic[]): void;
}

export interface IrSyncResult {
  ir: UnifiedIrGraph;
  status: SyncStatus;
  conflicts: SyncConflict[];
}

export interface IrSyncEngine {
  syncGraphicalToIr(project: NexoraProject): IrSyncResult;
  syncCodeToIr(project: NexoraProject, modifiedFiles: Record<string, string>): IrSyncResult;
  resolveConflict(
    project: NexoraProject,
    conflictId: string,
    resolution: "keep_graphical" | "keep_code" | "manual_merge"
  ): IrSyncResult;
}

// ============================================================================
// 3. 硬件配置、ESP-IDF 代码生成与工具链构建烧录 (Track C)
// ============================================================================

export interface HardwareConfigService {
  validateHardware(hardware: HardwareModel): ValidationReport;
  suggestFreeGpio(hardware: HardwareModel): number | null;
  applyDisplayProfile(project: NexoraProject, profileId: string): NexoraProject;
}

export interface GeneratedCodeOutput {
  outputDir: string;
  filesWritten: string[];
  preservedUserFiles: string[];
  manifest: NexoraProject["generated"];
  diagnostics: ProjectDiagnostic[];
}

export interface EspIdfCodeGenerator {
  generateProject(project: NexoraProject, projectDir: string): Promise<GeneratedCodeOutput>;
}

export interface BuildLogEvent {
  timestamp: string;
  stream: "stdout" | "stderr";
  line: string;
}

export interface BuildResult {
  success: boolean;
  exitCode: number;
  durationMs: number;
  firmwareBinPath?: string;
  flashUsedBytes?: number;
  ramUsedBytes?: number;
  diagnostics: ProjectDiagnostic[];
}

export interface FlashRequest {
  projectDir: string;
  port: string;
  baudRate: number;
  chip: string;
  eraseAll?: boolean;
}

export interface FlashResult {
  success: boolean;
  durationMs: number;
  port: string;
  errorMessage?: string;
}

export interface ToolchainService {
  detectEnvironment(): Promise<{
    espIdfAvailable: boolean;
    espIdfVersion?: string;
    idfPath?: string;
    esptoolAvailable: boolean;
  }>;
  buildFirmware(
    projectDir: string,
    onLog?: (ev: BuildLogEvent) => void
  ): Promise<BuildResult>;
  flashFirmware(
    request: FlashRequest,
    onProgress?: (percent: number, message: string) => void
  ): Promise<FlashResult>;
}

// ============================================================================
// 4. 设备管理与在线调试 (Track D)
// ============================================================================

export type SerialPortLeaseOwner = "monitor" | "flash" | "live_debug";

export interface DeviceDescriptor {
  port: string;
  label: string;
  vendorId?: string;
  productId?: string;
  manufacturer?: string;
  serialNumber?: string;
  connectionKind: "esp32s3_native_usb" | "ch343p_uart" | "unknown_serial";
  isEsp32S3Likely: boolean;
  leasedBy: SerialPortLeaseOwner | null;
}

export interface DeviceService {
  listDevices(): Promise<DeviceDescriptor[]>;
  onDevicesChanged(listener: (devices: DeviceDescriptor[]) => void): () => void;
  acquirePort(port: string, owner: SerialPortLeaseOwner, baudRate: number): Promise<void>;
  releasePort(port: string, owner: SerialPortLeaseOwner): Promise<void>;
  writeBytes(port: string, owner: SerialPortLeaseOwner, data: Uint8Array): Promise<void>;
  onData(port: string, listener: (chunk: Uint8Array) => void): () => void;
}

export interface DebugSessionState {
  connected: boolean;
  port: string | null;
  protocolVersion: number;
  firmwareVersion?: string;
  projectModelHash?: string;
  versionMatched: boolean;
  syncMode: "design_sync" | "normal_run";
}

export interface LiveDebugService {
  connect(port: string, project: NexoraProject): Promise<DebugSessionState>;
  disconnect(): Promise<void>;
  getSessionState(): DebugSessionState;
  sendFrame(frame: DebugFrame): Promise<DecodedDebugFrame>;
  syncWidgetProperty(widgetId: WidgetId, property: string, value: unknown): Promise<void>;
  watchVariables(variableIds: VariableId[]): Promise<void>;
  setSyncMode(mode: "design_sync" | "normal_run"): Promise<void>;
  onTouchFeedback(
    listener: (ev: { widgetId: WidgetId; eventType: string; value?: number }) => void
  ): () => void;
  onVariableReport(
    listener: (ev: { variableId: VariableId; value: unknown; timestampMs: number }) => void
  ): () => void;
  onPeripheralReport(
    listener: (ev: { peripheralId: PeripheralId; state: Record<string, unknown> }) => void
  ): () => void;
}

// ============================================================================
// 5. AI 大模型对话式开发与自定义 API 配置 (packages/ai-assistant)
// ============================================================================

export interface AiChatMessage {
  id: string;
  role: "system" | "user" | "assistant";
  content: string;
  createdAt: string;
  proposedPatch?: ProjectPatch;
}

export interface AiProjectContextSummary {
  projectName: string;
  chip: string;
  display: string;
  pages: Array<{ id: PageId; name: string; widgetCount: number }>;
  gpioSummary: Array<{ gpio: number; label: string; ownerKind: string }>;
  variables: Array<{ id: VariableId; name: string; type: string }>;
  recentDiagnostics: ProjectDiagnostic[];
}

export interface AiProviderConfigService {
  listProfiles(): Promise<AiProviderProfile[]>;
  saveProfile(profile: AiProviderProfile): Promise<AiProviderProfile>;
  deleteProfile(profileId: AiProfileId): Promise<void>;
  setApiKey(profileId: AiProfileId, apiKey: string): Promise<void>;
  hasApiKey(profileId: AiProfileId): Promise<boolean>;
  deleteApiKey(profileId: AiProfileId): Promise<void>;
  testConnection(profileId: AiProfileId): Promise<AiConnectivityTestResult>;
}

export interface AiAssistantService {
  buildProjectContext(project: NexoraProject, recentDiagnostics?: ProjectDiagnostic[]): AiProjectContextSummary;
  previewPatch(project: NexoraProject, patch: ProjectPatch): PatchPreviewResult;
  applyPatch(project: NexoraProject, patch: ProjectPatch): PatchApplyResult;
}

// ============================================================================
// 6. Electron 主进程 <-> 渲染进程 IPC 通道契约
// ============================================================================

export interface NexoraIpcChannelMap {
  // 项目读写
  "project:open": { req: { dirPath: string }; res: { project: NexoraProject; migrated: boolean } };
  "project:save": { req: { dirPath: string; project: NexoraProject }; res: { ok: true } };
  "project:createFromTemplate": {
    req: { templateId: string; targetDir: string; projectName: string };
    res: { project: NexoraProject };
  };
  "project:setMode": { req: { mode: EditorMode }; res: { ok: true } };

  // 工具链构建与烧录
  "toolchain:detect": { req: void; res: Awaited<ReturnType<ToolchainService["detectEnvironment"]>> };
  "toolchain:build": { req: { projectDir: string }; res: BuildResult };
  "toolchain:flash": { req: FlashRequest; res: FlashResult };

  // 设备与调试
  "device:list": { req: void; res: DeviceDescriptor[] };
  "debug:connect": { req: { port: string; projectDir: string }; res: DebugSessionState };
  "debug:disconnect": { req: void; res: { ok: true } };

  // AI 模型配置与安全密钥存储（仅主进程 safeStorage 持有明文，严禁写入工程文件）
  "ai:getProfiles": { req: void; res: AiProviderProfile[] };
  "ai:saveProfile": { req: { profile: AiProviderProfile }; res: AiProviderProfile };
  "ai:deleteProfile": { req: { profileId: AiProfileId }; res: { ok: true } };
  "ai:setApiKey": { req: { profileId: AiProfileId; apiKey: string }; res: { ok: true } };
  "ai:hasApiKey": { req: { profileId: AiProfileId }; res: { hasKey: boolean } };
  "ai:deleteApiKey": { req: { profileId: AiProfileId }; res: { ok: true } };
  "ai:testConnection": { req: { profileId: AiProfileId }; res: AiConnectivityTestResult };
  "ai:chatRequest": {
    req: {
      profileId: AiProfileId;
      messages: AiChatMessage[];
      context?: AiProjectContextSummary;
    };
    res: { streamId: string };
  };
}

export type NexoraIpcChannel = keyof NexoraIpcChannelMap;

export interface NexoraElectronApi {
  invoke<C extends NexoraIpcChannel>(
    channel: C,
    payload: NexoraIpcChannelMap[C]["req"]
  ): Promise<NexoraIpcChannelMap[C]["res"]>;
  on(channel: string, listener: (...args: unknown[]) => void): () => void;
}

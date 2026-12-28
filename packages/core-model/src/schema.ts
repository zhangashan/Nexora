import type {
  AssetId,
  BusId,
  CodeNodeId,
  FunctionId,
  IrNodeId,
  PageId,
  PeripheralId,
  PinId,
  PluginId,
  StyleId,
  WidgetId,
} from "./ids.js";
import type { EventBinding } from "./events.js";
import type { UnifiedIrGraph } from "./ir.js";
import type { ProjectVariable, VariableBinding, VariableType } from "./variables.js";

/**
 * Nexora 版本化 JSON 统一项目模型
 * 对应需求文档第 14.2 节目录结构：
 * project.json / hardware/* / ui/* / logic/* / assets/* / user/* / generated/* / debug/*
 */

export const PROJECT_SCHEMA_VERSION = "1.0.0" as const;

export type EditorMode = "design" | "blockly" | "code";

export interface ToolchainCompatConfig {
  espIdfVersion: string;
  lvglVersion: string;
}

export interface ProjectSettings {
  autoSave: boolean;
  gridSize: number;
  snapToGrid: boolean;
  defaultTheme: "light" | "dark";
}

export interface ProjectMetadata {
  id: string;
  name: string;
  description: string;
  schemaVersion: string;
  createdAt: string;
  updatedAt: string;
  targetMcuId: string;
  displayProfileId: string;
  activeMode: EditorMode;
  toolchain: ToolchainCompatConfig;
  settings: ProjectSettings;
}

// ============================================================================
// 硬件模型 (hardware/*)
// ============================================================================

export type UsbConnectionKind = "native_usb" | "ch343p_uart" | "both";

export interface BoardConfig {
  mcuId: string;
  chip: "esp32s3" | string;
  boardName: string;
  flashSizeMB: number;
  psramMode: "none" | "quad" | "octal";
  cpuFreqMHz: number;
  usbConnection: UsbConnectionKind;
  sdkconfigOverrides: Record<string, string | number | boolean>;
}

export type DisplayInterface = "SPI" | "RGB" | "I8080";
export type DisplayRotation = 0 | 90 | 180 | 270;
export type DisplayColorFormat = "RGB565" | "RGB888";
export type DisplayColorOrder = "RGB" | "BGR";

export interface DisplaySpiPins {
  mosi: PinId;
  sclk: PinId;
  cs: PinId;
  dc: PinId;
  rst?: PinId;
  bl?: PinId;
}

export interface TouchConfig {
  enabled: boolean;
  controller: string;
  busId?: BusId;
  intPinId?: PinId;
  rstPinId?: PinId;
  swapXY?: boolean;
  mirrorX?: boolean;
  mirrorY?: boolean;
  maxTouchPoints?: number;
}

export interface DisplayConfig {
  profileId: string;
  vendor: string;
  model: string;
  sizeInch: number;
  width: number;
  height: number;
  driverIc: "ST7789" | "ILI9341" | string;
  interface: DisplayInterface;
  rotation: DisplayRotation;
  colorFormat: DisplayColorFormat;
  colorOrder: DisplayColorOrder;
  invertColors: boolean;
  spi?: {
    busId: BusId;
    freqHz: number;
    pins: DisplaySpiPins;
  };
  touch?: TouchConfig;
  bufferLines: number;
  doubleBuffer: boolean;
}

export type PinMode =
  | "input"
  | "output"
  | "input_output"
  | "spi"
  | "i2c"
  | "uart"
  | "pwm"
  | "adc"
  | "special";

export type PinPull = "none" | "up" | "down";

export interface PinAssignment {
  id: PinId;
  gpio: number;
  label: string;
  mode: PinMode;
  pull: PinPull;
  /** 占用该引脚的模块对象 ID（如 display profileId、busId 或 peripheralId） */
  ownerId: string;
  ownerKind: "display" | "bus" | "peripheral" | "system";
  /** 用户确认已知风险的特殊引脚例外标记（需求 8.5 节） */
  riskAcknowledged?: boolean;
  notes?: string;
}

export type BusKind = "SPI" | "I2C" | "UART" | "PWM" | "ADC";

export interface BusConfig {
  id: BusId;
  name: string;
  kind: BusKind;
  /** 如 "SPI2_HOST"、"I2C_NUM_0"、"UART_NUM_1" */
  host: string;
  pinIds: PinId[];
  params: Record<string, string | number | boolean>;
}

export type PeripheralKind =
  | "gpio_output"
  | "gpio_input"
  | "motor"
  | "led"
  | "buzzer"
  | "servo"
  | "sensor"
  | "pwm"
  | "adc"
  | "uart_device"
  | "i2c_device"
  | "custom";

export interface PeripheralConfig {
  id: PeripheralId;
  name: string;
  kind: PeripheralKind;
  driverPluginId?: PluginId;
  busId?: BusId;
  pinIds: PinId[];
  config: Record<string, string | number | boolean>;
}

export interface HardwareModel {
  board: BoardConfig;
  display: DisplayConfig;
  pins: PinAssignment[];
  buses: BusConfig[];
  peripherals: PeripheralConfig[];
}

// ============================================================================
// UI 模型 (ui/*)
// ============================================================================

export const UI_WIDGET_TYPES = [
  "label",
  "button",
  "image",
  "image_button",
  "container",
  "line",
  "rect",
  "circle",
  "led",
  "switch",
  "checkbox",
  "radio",
  "slider",
  "bar",
  "arc",
  "dropdown",
  "textarea",
  "spinbox",
  "list",
  "table",
  "chart",
  "gauge",
  "icon",
  "spinner",
  "custom",
] as const;

export type UiWidgetType = (typeof UI_WIDGET_TYPES)[number];

export type LayoutMode = "fixed" | "flex_row" | "flex_col" | "anchor";

export interface UiWidgetStyle {
  backgroundColor?: string;
  backgroundOpacity?: number;
  textColor?: string;
  fontSize?: number;
  fontWeight?: "normal" | "medium" | "bold";
  fontAssetId?: AssetId;
  textAlign?: "left" | "center" | "right";
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  padding?: number;
  shadow?: boolean;
}

export interface UiWidgetLayout {
  mode: LayoutMode;
  anchor?: "top_left" | "top_center" | "top_right" | "center" | "bottom_left" | "bottom_center" | "bottom_right";
  widthPercent?: number;
  heightPercent?: number;
  gap?: number;
}

export interface UiWidget {
  id: WidgetId;
  pageId: PageId;
  parentId?: WidgetId;
  name: string;
  type: UiWidgetType;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  visible: boolean;
  locked: boolean;
  disabled: boolean;
  layout?: UiWidgetLayout;
  styleId?: StyleId;
  style: UiWidgetStyle;
  props: Record<string, string | number | boolean | null>;
  bindings: VariableBinding[];
  assetRefs: AssetId[];
}

export interface UiPage {
  id: PageId;
  name: string;
  width: number;
  height: number;
  backgroundColor: string;
  layoutMode: LayoutMode;
  styleId?: StyleId;
  isEntryPage: boolean;
  order: number;
  widgets: UiWidget[];
}

export interface UiStyleToken {
  id: StyleId;
  name: string;
  style: UiWidgetStyle;
}

export interface UiThemeConfig {
  name: string;
  primaryColor: string;
  secondaryColor: string;
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  dangerColor: string;
  successColor: string;
  warningColor: string;
}

export interface UiModel {
  pages: UiPage[];
  styles: UiStyleToken[];
  theme: UiThemeConfig;
}

// ============================================================================
// 逻辑模型 (logic/*)
// ============================================================================

export interface FunctionParam {
  name: string;
  type: VariableType;
}

export interface ProjectFunction {
  id: FunctionId;
  name: string;
  cSymbol: string;
  params: FunctionParam[];
  returnType: VariableType | "void";
  implementationKind: "blockly" | "custom_c";
  codeNodeId?: CodeNodeId;
  irRootNodeId?: IrNodeId;
  description?: string;
}

export interface BlocklyWorkspaceState {
  version: string;
  /** Blockly 官方 JSON 序列化格式 */
  workspace: Record<string, unknown>;
}

export interface LogicModel {
  variables: ProjectVariable[];
  functions: ProjectFunction[];
  events: EventBinding[];
  blockly: BlocklyWorkspaceState;
  ir: UnifiedIrGraph;
}

// ============================================================================
// 资源、用户代码、生成清单与调试状态 (assets/*, user/*, generated/*, debug/*)
// ============================================================================

export type AssetKind = "image" | "font" | "icon" | "audio" | "binary";

export interface AssetEntry {
  id: AssetId;
  name: string;
  kind: AssetKind;
  /** 相对于 assets/ 目录的路径，使用正斜杠规范化存储 */
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  colorFormat?: "RGB565" | "ARGB8888" | "INDEXED_8";
  charset?: string;
  sha256?: string;
}

export interface AssetsModel {
  entries: AssetEntry[];
}

export interface CustomCodeNode {
  id: CodeNodeId;
  name: string;
  /** 相对于 user/ 目录的路径，如 "src/motor_driver.c" */
  filePath: string;
  language: "c" | "cpp" | "h";
  exportedSymbols: string[];
  /** 可选的内联源码内容（用于 Patch 原子应用与预览，落盘写入 user/<filePath>） */
  content?: string;
  preserveOnSync: boolean;
  description?: string;
}

export interface UserCodeModel {
  customNodes: CustomCodeNode[];
}

export interface GeneratedFileRecord {
  /** 相对于 generated/ 目录的路径 */
  path: string;
  sha256: string;
  sourceIrIds: IrNodeId[];
}

export interface GeneratedManifest {
  schemaVersion: string;
  generatedAt: string | null;
  projectModelHash: string | null;
  firmwareVersion: string;
  files: GeneratedFileRecord[];
}

export interface DebugWatchConfig {
  variableIds: string[];
  widgetIds: WidgetId[];
  peripheralIds: PeripheralId[];
}

export interface DebugSessionConfig {
  lastPort: string | null;
  baudRate: number;
  protocolVersion: number;
  syncMode: "design_sync" | "normal_run";
}

export interface DebugModel {
  watch: DebugWatchConfig;
  session: DebugSessionConfig;
}

// ============================================================================
// 统一项目模型根对象
// ============================================================================

export interface NexoraProject {
  meta: ProjectMetadata;
  hardware: HardwareModel;
  ui: UiModel;
  logic: LogicModel;
  assets: AssetsModel;
  user: UserCodeModel;
  generated: GeneratedManifest;
  debug: DebugModel;
}

import type {
  BusConfig, DisplayColorFormat, DisplayConfig, DisplayInterface, EventBinding, HardwareModel,
  LogicModel, NexoraProject, PinId, ProjectFunction, ProjectMetadata, SyncStatus, UiModel, UiPage,
  UiWidget, VariableBinding, VariableValue,
} from "@nexora/core-model";

/** schema 2.0 草案（方案 4.1/4.2）。core-model 当前仍为 1.0，正式迁移在后续步骤落地。 */
export const PROJECT_SCHEMA_V2 = "2.0.0";
export const NEXORA_FORMAT_VERSION = 1;
export const NEXORA_FILE_EXTENSION = ".nexora";

export type BlockId = string;

/** sb3 project.json 中的单个积木。 */
export interface VmBlock {
  opcode: string;
  next: BlockId | null;
  parent: BlockId | null;
  inputs: Record<string, unknown[]>;
  fields: Record<string, unknown[]>;
  shadow: boolean;
  topLevel: boolean;
  x?: number;
  y?: number;
  mutation?: Record<string, unknown>;
  comment?: string;
}

export interface VmTarget {
  isStage: boolean;
  name: string;
  /** 键 = ProjectVariable.id，值 = [名称, 初始值] */
  variables: Record<string, [string, string | number | boolean]>;
  lists: Record<string, unknown>;
  broadcasts: Record<string, string>;
  blocks: Record<BlockId, VmBlock>;
  comments?: Record<string, unknown>;
  [key: string]: unknown;
}

/** vm.toJSON() 的结构。Nexora 只使用一个 Stage 目标。 */
export interface VmProject {
  targets: VmTarget[];
  monitors: unknown[];
  extensions: string[];
  meta: { semver: string; vm: string; agent: string };
}

/** 一段脚本：以 rootId 为根的积木集合。 */
export interface BlockScript {
  rootId: BlockId;
  blocks: Record<BlockId, VmBlock>;
}

export interface BlocksState {
  format: "scratch3";
  vmProject: VmProject;
}

/** 由事件帽子积木派生，只读。 */
export interface DerivedEvent extends Omit<EventBinding, "handlerKind" | "blocklyEntryBlockId"> {
  blockId: BlockId;
  /** 无触摸屏时映射到实体按键 */
  fallbackPinId?: PinId;
  /** onTimer：nxtimer_once 为 true，延时放在 intervalMs */
  oneShot?: boolean;
  /** onGpioEdge 触发沿 */
  edge?: "rising" | "falling" | "both";
  /** onUartReceive 的 UART 总线 ID（sourceKind 为 system） */
  busId?: string;
}

export interface BindingTransform {
  scale?: number;
  offset?: number;
  invert?: boolean;
}

export interface VariableBindingV2 extends VariableBinding {
  transform?: BindingTransform;
  fallback?: VariableValue;
}

export interface UiWidgetV2 extends Omit<UiWidget, "bindings"> {
  bindings: VariableBindingV2[];
}
export interface UiPageV2 extends Omit<UiPage, "widgets"> {
  widgets: UiWidgetV2[];
}
export interface UiModelV2 extends Omit<UiModel, "pages"> {
  pages: UiPageV2[];
}

export type DisplayInterfaceV2 = DisplayInterface | "I2C";
export type DisplayColorFormatV2 = DisplayColorFormat | "MONO";
export interface DisplayConfigV2 extends Omit<DisplayConfig, "interface" | "colorFormat"> {
  interface: DisplayInterfaceV2;
  colorFormat: DisplayColorFormatV2;
}
export interface HardwareModelV2 extends Omit<HardwareModel, "display"> {
  display: DisplayConfigV2;
}

export interface ProjectFunctionV2 extends Omit<ProjectFunction, "implementationKind"> {
  implementationKind: "blocks" | "custom_c";
}

export interface LogicModelV2 extends Omit<LogicModel, "blockly" | "events" | "functions"> {
  functions: ProjectFunctionV2[];
  events: DerivedEvent[];
  blocks: BlocksState;
  /** logic/sync.json */
  sync: SyncStatus;
}

export interface ProjectMetadataV2 extends Omit<ProjectMetadata, "activeMode"> {
  activeMode: "design" | "blocks" | "code";
}

/**
 * 内存中的项目模型。generated 与 debug.session 仅存在于内存/本机缓存，不写入 .nexora。
 */
export interface NexoraProjectV2 extends Omit<NexoraProject, "meta" | "hardware" | "ui" | "logic"> {
  meta: ProjectMetadataV2;
  hardware: HardwareModelV2;
  ui: UiModelV2;
  logic: LogicModelV2;
  /** .nexora 中未被模型字段承载的文件（user/ 源码、assets/ 二进制等），键为相对路径，值为 base64。保存时原样写回。 */
  extraFiles?: Record<string, string>;
}

export interface NexoraManifest {
  formatVersion: number;
  appVersion: string;
  /** 相对路径 → sha256 十六进制 */
  files: Record<string, string>;
}

export const NEXORA_LAYOUT = {
  manifest: "manifest.json",
  project: "project.json",
  board: "hardware/board.json",
  display: "hardware/display.json",
  pins: "hardware/pins.json",
  buses: "hardware/buses.json",
  peripherals: "hardware/peripherals.json",
  pages: "ui/pages.json",
  pagesDir: "ui/pages/",
  styles: "ui/styles.json",
  theme: "ui/theme.json",
  variables: "logic/variables.json",
  functions: "logic/functions.json",
  scratch: "logic/scratch.json",
  ir: "logic/ir.json",
  sync: "logic/sync.json",
  assets: "assets/manifest.json",
  userSrc: "user/src/",
  userInclude: "user/include/",
  watch: "debug/watch.json",
  userNodes: "user/custom-nodes.json",
} as const;

export type { BusConfig };

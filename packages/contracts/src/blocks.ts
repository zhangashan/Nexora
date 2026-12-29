import type { EventType, IrNodeKind, PageId, UnifiedIrGraph, VariableType, VariableValue, WidgetId } from "@nexora/core-model";
import type { Diagnostic, Unsubscribe } from "./common.js";
import type { BlockId, BlockScript, NexoraProjectV2, VmProject } from "./model.js";
import type { RuntimeValues, WidgetOverrides } from "./patch.js";

/** 扩展 ID 不含下划线。 */
export const NX_EXTENSION_IDS = [
  "nxevent", "nxui", "nxdisp", "nxgpio", "nxsensor", "nxdev",
  "nxtimer", "nxserial", "nxbus", "nxnet", "nxctrl", "nxfunc",
] as const;
export type NxExtensionId = (typeof NX_EXTENSION_IDS)[number];

export interface BlockArgSpec {
  name: string;
  kind: "number" | "string" | "boolean" | "color" | "menu" | "widget" | "page" | "pin" | "peripheral" | "bus" | "variable" | "asset";
  default?: string | number | boolean;
  options?: Array<{ value: string; label: string }>;
  /** 对应 IR 参数名 */
  irParam?: string;
}

export interface BlockSpec {
  /** 完整 opcode，如 nxui_setText 或 control_wait */
  opcode: string;
  category: string;
  shape: "hat" | "command" | "reporter" | "boolean" | "conditional" | "loop";
  text: { "zh-cn": string; en: string };
  args: BlockArgSpec[];
  ir: { kind: IrNodeKind; op: string };
  returns?: VariableType;
  /** 省略表示全部支持 */
  chips?: string[];
  phase: "P2" | "P3" | "P4";
}

export interface BlockCatalog {
  list(): readonly BlockSpec[];
  get(opcode: string): BlockSpec | undefined;
}

export interface BlocksToIrResult {
  ok: boolean;
  ir: UnifiedIrGraph;
  diagnostics: Diagnostic[];
}
export interface IrToBlocksResult {
  ok: boolean;
  vmProject: VmProject;
  diagnostics: Diagnostic[];
}
export interface BlocksIrConverter {
  toIr(project: NexoraProjectV2): BlocksToIrResult;
  toBlocks(ir: UnifiedIrGraph, project: NexoraProjectV2): IrToBlocksResult;
}

/* ---------- 前端跨模块服务（由图形化负责人实现并注册） ---------- */

export interface VmBridge {
  /** 强制取积木快照并写入 ProjectStore */
  flush(): Promise<VmProject>;
  load(vmProject: VmProject): Promise<void>;
  createEventScript(req: { sourceId: WidgetId | PageId; eventType: EventType }): Promise<BlockId>;
  insertScript(script: BlockScript): Promise<void>;
  replaceScript(rootId: BlockId, script: BlockScript): Promise<void>;
  removeScript(rootId: BlockId): Promise<void>;
  focusBlock(blockId: BlockId): void;
}

export interface SimState {
  running: boolean;
  pageId: PageId | null;
  values: RuntimeValues;
  /** 未绑定控件属性的运行时覆盖；变化时同样触发 subscribe */
  widgetOverrides?: WidgetOverrides;
}

export interface SimRuntime {
  start(): Promise<void>;
  stop(): Promise<void>;
  getState(): SimState;
  subscribe(listener: (state: SimState) => void): Unsubscribe;
  setValue(variableId: string, value: VariableValue): void;
  triggerEvent(sourceId: WidgetId | PageId, eventType: EventType): void;
  setInput(sourceId: string, channel: string, value: VariableValue): void;
  injectSerial(text: string): void;
  /** 过渡接口：键为 "<widgetId>.<prop>"。SimState.widgetOverrides 缺省时由底座用 toWidgetOverrides 转换。 */
  getLocalValues?(): Record<string, VariableValue>;
}

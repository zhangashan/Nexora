import type { BusConfig, CustomCodeNode, ModelAction, ProjectPatch, VariableValue, WidgetId } from "@nexora/core-model";
import type { Diagnostic } from "./common.js";
import type { BlockId, BlockScript, DisplayConfigV2, NexoraProjectV2, UiPageV2, UiWidgetV2, VariableBindingV2 } from "./model.js";

/** 旧动作中被 2.0 取代的部分：blockly 状态、手工事件（改为派生）。 */
type LegacyAction = Exclude<
  ModelAction,
  { type: "logic.set_blockly_state" | "logic.add_event" | "logic.update_event" | "logic.remove_event"
    | "ui.add_page" | "ui.update_page" | "ui.add_widget" | "ui.update_widget" | "hardware.update_display" | "user.upsert_custom_code_node" }
>;

/**
 * 用户代码节点。filePath 相对 user/，如 "src/motor.c"；接受 "user/" 前缀并在应用时去掉。
 * 省略的 name / exportedSymbols / preserveOnSync 由引擎补默认值。
 */
export interface UserCodeNodeInput extends Omit<CustomCodeNode, "name" | "exportedSymbols" | "preserveOnSync"> {
  name?: string;
  exportedSymbols?: string[];
  preserveOnSync?: boolean;
}

export type ModelActionV2 =
  | LegacyAction
  | { type: "ui.add_page"; page: UiPageV2 }
  | { type: "ui.update_page"; pageId: UiPageV2["id"]; patch: Partial<Omit<UiPageV2, "id" | "widgets">> }
  | { type: "ui.add_widget"; pageId: UiPageV2["id"]; widget: UiWidgetV2 }
  | { type: "ui.update_widget"; widgetId: WidgetId; patch: Partial<Omit<UiWidgetV2, "id" | "pageId">> }
  | { type: "hardware.update_display"; patch: Partial<DisplayConfigV2> }
  // 方案 4.2 新增
  | { type: "logic.insert_script"; script: BlockScript }
  | { type: "logic.replace_script"; rootId: BlockId; script: BlockScript }
  | { type: "logic.remove_script"; rootId: BlockId }
  /** binding 为 null 表示解除绑定 */
  | { type: "ui.set_binding"; widgetId: WidgetId; property: string; binding: VariableBindingV2 | null }
  | { type: "hardware.upsert_bus"; bus: BusConfig }
  | { type: "user.upsert_custom_code_node"; node: UserCodeNodeInput };

export interface ProjectPatchV2 extends Omit<ProjectPatch, "actions"> {
  actions: ModelActionV2[];
}

/** dispatchPatch 可直接传动作数组，由底座补齐 id/createdAt。 */
export type PatchInput = ProjectPatchV2 | ModelActionV2[] | { title: string; source?: ProjectPatch["source"]; actions: ModelActionV2[] };

/** 动作标识，格式 "a<原下标>"，见 PatchDiffItem.actionId。 */
export type ActionId = string;

export interface PatchSelectOptions {
  /** 只执行这些动作（保持原顺序）；省略则全部执行。 */
  actionIds?: ActionId[];
}

export interface DispatchOptions extends PatchSelectOptions {
  /** 与当前 revision 不符时拒绝，防止应用过期提议。 */
  expectedRevision?: number;
}

export interface PatchDiffItem {
  actionId: ActionId;
  index: number;
  type: ModelActionV2["type"];
  kind: "add" | "update" | "remove";
  targetId: string;
  summary: string;
  before: unknown;
  after: unknown;
  /** 覆盖或删除已有用户代码，界面应二次确认 */
  requiresConfirmation: boolean;
}

export interface PatchPreview {
  ok: boolean;
  errors: string[];
  /** path 为对应的 actionId */
  diagnostics: Diagnostic[];
  diff: PatchDiffItem[];
  /** 试运行后的项目副本；失败时为 null */
  project: NexoraProjectV2 | null;
}

export interface DispatchResult {
  appliedActionCount?: number;
  applied: boolean;
  patchId: string;
  errors: string[];
  diagnostics: Diagnostic[];
}

/** 变量 ID → 运行时值 */
export type RuntimeValues = Record<string, VariableValue>;

/** 未绑定变量的控件属性的运行时覆盖：控件 ID → 部分 props。不写回项目。 */
export type WidgetOverrides = Record<string, Record<string, VariableValue>>;

import type { BlockArgSpec, BlockSpec, NxExtensionId } from "@nexora/contracts";

export type LocalizedText = { "zh-cn": string; en: string };
export type IrKind = BlockSpec["ir"]["kind"];
export type ValueType = NonNullable<BlockSpec["returns"]>;

export type CategoryId =
  | "events" | "screen" | "display" | "pins" | "sensors" | "devices" | "timer"
  | "serial" | "bus" | "network" | "control" | "operators" | "variables" | "functions";

export interface CategorySpec {
  id: CategoryId;
  label: LocalizedText;
  /** 该分类使用的 Nexora 扩展 ID */
  extensionId?: NxExtensionId;
  /** 该分类复用的原生工具箱分类 ID */
  nativeToolboxId?: string;
  /** [主色, 次色, 边框色]，取自 Scratch 默认调色板 */
  colors: [string, string, string];
}

/** 动态下拉的数据来源（NexoraProjectV2 内的路径）。 */
export type MenuSource =
  | "ui.pages[].widgets[]"
  | "ui.pages[]"
  | "hardware.pins[]"
  | "hardware.peripherals[]"
  | "hardware.buses[]"
  | "logic.variables[]"
  | "assets.entries[]";

export interface CatalogArgSpec extends BlockArgSpec {
  irParam: string;
  /** 动态下拉来源；值为对象稳定 ID，显示为名称 */
  source?: MenuSource;
  /** 动态下拉过滤条件：控件 type / 引脚 mode / 外设 kind / 总线 kind */
  filter?: string[];
  /** 取值范围或单位说明 */
  note?: string;
}

export type IrParamType =
  | "ref" | "enum" | "number" | "bool" | "string" | "color" | "any" | "block" | "list";

export interface IrParamSpec {
  name: string;
  type: IrParamType;
  /** true 表示可接受表达式（变量引用或运算），false 表示编译期常量 */
  expr: boolean;
  required: boolean;
  default?: string | number | boolean;
  values?: string[];
  description: string;
}

/** expression 产生值，可作为 {$expr} 的目标；statement 为语句、事件入口或配置。 */
export type IrOpClass = "expression" | "statement";

/** 嵌入 IrNode.params 的表达式引用。 */
export interface IrExprRef {
  $expr: string;
}

export interface IrOpSpec {
  op: string;
  kind: IrKind;
  opClass: IrOpClass;
  /** 同时写入 IrNode.targetObjectId 的参数名 */
  target?: string;
  params: IrParamSpec[];
  returns?: ValueType | "any";
  /** C 运行库接口，命名 nexora_<域>_<动作> */
  cApi?: string;
  semantics: string;
  /** 旧 ir-sync / codegen-espidf 中的对应关系 */
  legacy?: string;
}

/**
 * P1 状态：
 * - toolbox：已在 VM 注册并出现在工具箱
 * - hidden：已在 VM 注册（兼容示例项目）但不出现在工具箱
 * - planned：仅在目录中登记
 */
export type P1Status = "toolbox" | "hidden" | "planned";

export interface CatalogBlockSpec extends BlockSpec {
  category: CategoryId;
  origin: "nexora" | "native";
  args: CatalogArgSpec[];
  /** 不来自积木参数、由转换器固定写入的 IR 参数 */
  fixedParams?: Record<string, string | number | boolean>;
  /** 积木参数到 IR 参数的换算说明 */
  transform?: string;
  /** 子语句块：积木输入名 → IR 参数名 */
  branches?: Record<string, string>;
  semantics: string;
  p1: P1Status;
}

export type QuestionStatus = "open" | "confirmed" | "pending_architecture";

export interface OpenQuestion {
  id: string;
  topic: string;
  question: string;
  proposal: string;
  status: QuestionStatus;
  /** 确认结论 */
  resolution: string;
}

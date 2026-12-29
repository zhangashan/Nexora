import type { BlockCatalog } from "@nexora/contracts";
import { build, type Def } from "./builders.js";
import { CATEGORIES } from "./categories.js";
import { NATIVE_DEFS } from "./defs-native.js";
import { NEXORA_DEFS } from "./defs-nexora.js";
import type { CatalogBlockSpec, CategoryId, IrOpSpec } from "./types.js";

export const CATALOG_VERSION = "0.2.0";

const groups: Array<[CategoryId, Def[]]> = CATEGORIES.map((c) => [
  c.id,
  [...NATIVE_DEFS, ...NEXORA_DEFS].filter(([id]) => id === c.id).flatMap(([, defs]) => defs),
]);
const built = build(groups);

export const BLOCK_SPECS: readonly CatalogBlockSpec[] = built.blocks;
export const IR_OPS: readonly IrOpSpec[] = built.ops;

const byOpcode = new Map(BLOCK_SPECS.map((b) => [b.opcode, b]));
const byOp = new Map(IR_OPS.map((o) => [o.op, o]));

export const blockCatalog: BlockCatalog & { get(opcode: string): CatalogBlockSpec | undefined; list(): readonly CatalogBlockSpec[] } = {
  list: () => BLOCK_SPECS,
  get: (opcode) => byOpcode.get(opcode),
};

export const getIrOp = (op: string): IrOpSpec | undefined => byOp.get(op);
export const listByCategory = (category: CategoryId): CatalogBlockSpec[] => BLOCK_SPECS.filter((b) => b.category === category);

export const isExpressionOp = (op: string): boolean => byOp.get(op)?.opClass === "expression";

/** P3 首批生成范围：P1 已注册积木（含示例项目用到的积木）对应的 op。 */
export const FIRST_BATCH_IR_OPS: readonly string[] = [
  ...new Set(BLOCK_SPECS.filter((b) => b.p1 !== "planned").map((b) => b.ir.op)),
];

/** 旧 IR op → 新 op 的一对一映射，仅在导入旧项目时使用。 */
export const LEGACY_OP_ALIASES: Readonly<Record<string, string>> = {
  "if": "ctrl.if",
  "ui.switch_page": "ui.navigate",
  "ui.set_led_state": "ui.set_value",
  "event.on_click": "event.on_widget",
};

/** 无法一对一改名、导入时需展开改写的旧 op 及其目标 op。 */
export const LEGACY_OP_REWRITES: Readonly<Record<string, readonly string[]>> = {
  "var.toggle": ["var.set", "expr.not", "var.get"],
  "var.string_concat": ["var.set", "expr.concat"],
  "peripheral.gpio_write": ["device.motor_power", "device.relay", "device.led", "gpio.write"],
  "ui.set_text_conditional": ["ctrl.if", "ui.set_text", "var.get"],
  "ctrl.while": ["ctrl.repeat_until", "expr.not"],
  "event.on_pressed": ["event.on_widget"],
  "event.on_released": ["event.on_widget"],
  "event.on_long_press": ["event.on_widget"],
  "event.on_value_changed": ["event.on_widget"],
  "event.on_checked_changed": ["event.on_widget"],
  "event.on_page_load": ["event.on_page"],
  "event.on_page_enter": ["event.on_page"],
  "event.on_page_exit": ["event.on_page"],
};

/** 供 GUI 使用的精简快照：只含 P1 需要在 VM 注册的扩展积木。 */
export function buildGuiSnapshot() {
  const blocks = BLOCK_SPECS.filter((b) => b.origin === "nexora" && b.p1 !== "planned");
  return {
    version: CATALOG_VERSION,
    categories: CATEGORIES.filter((c) => blocks.some((b) => b.category === c.id)),
    blocks: blocks.map(({ opcode, category, shape, text, args, p1 }) => ({ opcode, category, shape, text, args, p1 })),
  };
}

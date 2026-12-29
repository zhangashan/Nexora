import type { BlockSpec } from "@nexora/contracts";
import type { CatalogArgSpec, CatalogBlockSpec, CategoryId, IrKind, IrOpSpec, IrParamSpec, IrParamType, MenuSource, P1Status, ValueType } from "./types.js";

type Arg = CatalogArgSpec & { irType: IrParamType; desc: string };
type Opt = [string, string];

const SOURCES: Partial<Record<CatalogArgSpec["kind"], MenuSource>> = {
  widget: "ui.pages[].widgets[]",
  page: "ui.pages[]",
  pin: "hardware.pins[]",
  peripheral: "hardware.peripherals[]",
  bus: "hardware.buses[]",
  variable: "logic.variables[]",
  asset: "assets.entries[]",
};

export const ref = (name: string, kind: CatalogArgSpec["kind"], irParam: string, desc: string, filter?: string[]): Arg => ({
  name, kind, irParam, source: SOURCES[kind], ...(filter ? { filter } : {}), irType: "ref", desc,
});
export const menu = (name: string, irParam: string, desc: string, opts: Opt[], irType: IrParamType = "enum"): Arg => ({
  name, kind: "menu", irParam, default: opts[0][0], options: opts.map(([value, label]) => ({ value, label })), irType, desc,
});
export const num = (name: string, irParam: string, def: number, desc: string, note?: string): Arg => ({
  name, kind: "number", irParam, default: def, ...(note ? { note } : {}), irType: "number", desc,
});
export const str = (name: string, irParam: string, def: string, desc: string, irType: IrParamType = "string"): Arg => ({
  name, kind: "string", irParam, default: def, irType, desc,
});
export const bool = (name: string, irParam: string, desc: string): Arg => ({ name, kind: "boolean", irParam, irType: "bool", desc });
export const color = (name: string, irParam: string, desc: string): Arg => ({ name, kind: "color", irParam, default: "#4C97FF", irType: "color", desc });

export interface Def {
  opcode: string;
  shape: BlockSpec["shape"];
  zh: string;
  en: string;
  args?: Arg[];
  kind: IrKind;
  op: string;
  returns?: ValueType;
  cApi?: string;
  sem: string;
  legacy?: string;
  p1?: P1Status;
  phase?: BlockSpec["phase"];
  chips?: string[];
  fixed?: Record<string, string | number | boolean>;
  transform?: string;
  branches?: Record<string, string>;
  /** 覆盖自动推导的 IR 参数 */
  irParams?: IrParamSpec[];
  irReturns?: ValueType | "any";
}

export const p = (name: string, type: IrParamType, description: string, extra: Partial<IrParamSpec> = {}): IrParamSpec => ({
  name, type, expr: !["ref", "enum", "block"].includes(type), required: true, description, ...extra,
});

const toIrParam = (a: Arg): IrParamSpec => ({
  name: a.irParam,
  type: a.irType,
  // 积木上是下拉的布尔/数值参数，在 IR 层仍可接受表达式（兼容旧项目导入）
  expr: !a.source && (a.kind !== "menu" || a.irType === "bool" || a.irType === "number"),
  required: true,
  ...(a.default !== undefined ? { default: a.default } : {}),
  ...(a.options ? { values: a.options.map((o) => o.value) } : {}),
  description: a.note ? `${a.desc}（${a.note}）` : a.desc,
});

export function build(groups: Array<[CategoryId, Def[]]>): { blocks: CatalogBlockSpec[]; ops: IrOpSpec[] } {
  const blocks: CatalogBlockSpec[] = [];
  const ops = new Map<string, IrOpSpec>();
  for (const [category, defs] of groups) {
    for (const d of defs) {
      const args = d.args ?? [];
      const native = !d.opcode.startsWith("nx");
      blocks.push({
        opcode: d.opcode,
        category,
        origin: native ? "native" : "nexora",
        shape: d.shape,
        text: { "zh-cn": d.zh, en: d.en },
        args: args.map(({ irType: _t, desc: _d, ...rest }) => rest),
        ir: { kind: d.kind, op: d.op },
        ...(d.returns ? { returns: d.returns } : {}),
        ...(d.chips ? { chips: d.chips } : {}),
        phase: d.phase ?? "P2",
        ...(d.fixed ? { fixedParams: d.fixed } : {}),
        ...(d.transform ? { transform: d.transform } : {}),
        ...(d.branches ? { branches: d.branches } : {}),
        semantics: d.sem,
        p1: d.p1 ?? (native ? "toolbox" : "planned"),
      });
      if (ops.has(d.op)) continue;
      const params = d.irParams ?? [
        ...args.map(toIrParam),
        ...Object.entries(d.fixed ?? {}).map(([k, v]) => p(k, typeof v === "number" ? "number" : typeof v === "boolean" ? "bool" : "enum", "由转换器固定写入", { expr: false, default: v })),
        ...Object.values(d.branches ?? {}).map((b) => p(b, "block", "子语句块（IrNodeId 列表）", { required: false })),
      ];
      const target = params.find((x) => x.type === "ref")?.name;
      const returns = d.irReturns ?? d.returns;
      ops.set(d.op, {
        op: d.op, kind: d.kind,
      opClass: d.shape === "reporter" || d.shape === "boolean" ? "expression" : "statement",
      ...(target ? { target } : {}), params,
        ...(returns ? { returns } : {}), ...(d.cApi ? { cApi: d.cApi } : {}),
        semantics: d.sem, ...(d.legacy ? { legacy: d.legacy } : {}),
      });
    }
  }
  return { blocks, ops: [...ops.values()] };
}

import type { BlocksToIrResult } from "@nexora/contracts";
import { getIrOp } from "./catalog.js";
import type { IrExprRef } from "./types.js";

type Graph = Pick<BlocksToIrResult["ir"], "nodes" | "edges">;

export type IrIssueCode =
  | "UNKNOWN_OP" | "EXPR_NOT_ALLOWED" | "EXPR_MISSING" | "EXPR_NOT_EXPRESSION"
  | "EXPR_EDGE_MISSING" | "EXPR_CYCLE";

export interface IrIssue {
  code: IrIssueCode;
  nodeId: string;
  param?: string;
  message: string;
}

export const isExprRef = (v: unknown): v is IrExprRef =>
  typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as IrExprRef).$expr === "string";

/**
 * 校验 {$expr} 引用：op 已登记、参数允许表达式、目标存在且为表达式类 op、
 * 两节点间有 argument 边（不限方向，可用 requireEdges: false 关闭）、无循环引用。
 */
export function validateIrExprs(graph: Graph, opts: { requireEdges?: boolean } = {}): IrIssue[] {
  const issues: IrIssue[] = [];
  const nodes = new Map<string, Graph["nodes"][number]>(graph.nodes.map((n) => [n.id, n]));
  const edges = new Set<string>();
  for (const e of graph.edges) {
    if (e.relation !== "argument") continue;
    edges.add(`${e.from}\u0000${e.to}`);
    edges.add(`${e.to}\u0000${e.from}`);
  }
  const deps = new Map<string, string[]>();

  for (const n of graph.nodes) {
    const spec = getIrOp(n.op);
    if (!spec) {
      issues.push({ code: "UNKNOWN_OP", nodeId: n.id, message: `未登记的 IR 操作 ${n.op}` });
      continue;
    }
    const out: string[] = [];
    deps.set(n.id, out);
    for (const [param, value] of Object.entries(n.params ?? {})) {
      const refs = (Array.isArray(value) ? value : [value]).filter(isExprRef);
      for (const ref of refs) {
        const add = (code: IrIssueCode, message: string) => issues.push({ code, nodeId: n.id, param, message });
        if (!spec.params.find((x) => x.name === param)?.expr) {
          add("EXPR_NOT_ALLOWED", `${n.op}.${param} 不接受表达式`);
          continue;
        }
        const target = nodes.get(ref.$expr);
        if (!target) {
          add("EXPR_MISSING", `表达式节点 ${ref.$expr} 不存在`);
          continue;
        }
        if (getIrOp(target.op)?.opClass !== "expression") {
          add("EXPR_NOT_EXPRESSION", `${ref.$expr}（${target.op}）不是表达式类操作`);
          continue;
        }
        if (opts.requireEdges !== false && !edges.has(`${n.id}\u0000${target.id}`)) add("EXPR_EDGE_MISSING", `${n.id} 与 ${target.id} 之间缺少 argument 边`);
        out.push(target.id);
      }
    }
  }

  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      issues.push({ code: "EXPR_CYCLE", nodeId: id, message: `表达式存在循环引用：${id}` });
      return;
    }
    state.set(id, 1);
    for (const d of deps.get(id) ?? []) visit(d);
    state.set(id, 2);
  };
  for (const id of deps.keys()) visit(id);
  return issues;
}

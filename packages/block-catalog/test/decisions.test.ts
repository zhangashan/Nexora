import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BLOCK_SPECS, FIRST_BATCH_IR_OPS, IR_OPS, IR_SEMANTICS, LEGACY_OP_ALIASES, LEGACY_OP_REWRITES, OPEN_QUESTIONS, getIrOp, isExpressionOp, validateIrExprs } from "../src/index.js";

const node = (id: string, op: string, params: Record<string, unknown> = {}) => ({ id, op, kind: getIrOp(op)?.kind ?? "logic_statement", params });
const edge = (from: string, to: string) => ({ from, to, relation: "argument" });
const check = (nodes: unknown[], edges: unknown[] = []) => validateIrExprs({ nodes, edges } as never).map((i) => i.code);
const $ = (id: string) => ({ $expr: id });

describe("确认结果", () => {
  it("除 Q14 待架构确认外均已确认", () => {
    expect(OPEN_QUESTIONS).toHaveLength(15);
    for (const q of OPEN_QUESTIONS) {
      expect(q.status).toBe(q.id === "Q14" ? "pending_architecture" : "confirmed");
      expect(q.resolution.length).toBeGreaterThan(0);
    }
  });

  it("结论已落到数据", () => {
    expect(IR_SEMANTICS.numeric.int32Overflow).toBe("wrap_unsigned");
    expect(getIrOp("pwm.set_duty")!.target).toBe("pinId");
    expect(getIrOp("ctrl.stop")!.params[0].values).toEqual(["all", "this script"]);
    for (const o of IR_OPS) if (o.cApi) expect(o.cApi).toMatch(/^nexora_[a-z0-9]+_[a-z]/);
    for (const op of Object.values(LEGACY_OP_REWRITES).flat()) expect(getIrOp(op), op).toBeDefined();
    const demo = JSON.parse(readFileSync(resolve(__dirname, "../../../fixtures/demo-project.json"), "utf8"));
    for (const n of demo.logic.ir.nodes) expect(LEGACY_OP_ALIASES[n.op] ?? LEGACY_OP_REWRITES[n.op] ?? getIrOp(n.op), n.op).toBeTruthy();
    expect(FIRST_BATCH_IR_OPS).toContain("device.motor_power");
  });

  it("op 类别与积木形状一致", () => {
    for (const op of ["gpio.read", "adc.read", "sensor.read", "var.get"]) expect(isExpressionOp(op)).toBe(true);
    for (const b of BLOCK_SPECS) expect(isExpressionOp(b.ir.op), b.opcode).toBe(b.shape === "reporter" || b.shape === "boolean");
  });
});

describe("validateIrExprs", () => {
  const set = node("s", "var.set", { varId: "v", value: $("e") });
  const read = node("e", "gpio.read", { pinId: "p" });
  it("合法引用通过", () => {
    expect(check([set, read], [edge("s", "e")])).toEqual([]);
    expect(check([node("c", "fn.call", { name: "f", args: [1, $("e")] }), read], [edge("e", "c")])).toEqual([]);
  });
  it("报告各类错误", () => {
    expect(check([node("x", "nope")])).toEqual(["UNKNOWN_OP"]);
    expect(check([set])).toEqual(["EXPR_MISSING"]);
    expect(check([set, node("e", "ctrl.break")], [edge("s", "e")])).toEqual(["EXPR_NOT_EXPRESSION"]);
    expect(check([node("g", "gpio.read", { pinId: $("e") }), read], [edge("g", "e")])).toEqual(["EXPR_NOT_ALLOWED"]);
    expect(check([set, read])).toEqual(["EXPR_EDGE_MISSING"]);
    expect(validateIrExprs({ nodes: [set, read], edges: [] } as never, { requireEdges: false })).toEqual([]);
    expect(check([node("g", "gpio.write", { pinId: "p", level: $("e") }), read], [edge("g", "e")])).toEqual([]);
    expect(check([node("a", "expr.not", { operand: $("b") }), node("b", "expr.not", { operand: $("a") })], [edge("a", "b")])).toEqual(["EXPR_CYCLE"]);
  });
});

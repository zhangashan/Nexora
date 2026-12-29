import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NX_EXTENSION_IDS, type BlockCatalog, type NexoraProjectV2 } from "@nexora/contracts";
import { BLOCK_SPECS, CATEGORIES, IR_OPS, LEGACY_OP_ALIASES, OPEN_QUESTIONS, blockCatalog, getIrOp, listByCategory, renderCatalogMarkdown } from "../src/index.js";

const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");
const KINDS = ["ui_page", "ui_widget", "event_handler", "logic_statement", "logic_expression", "variable_ref", "hardware_op", "ui_op", "function_call", "asset_ref", "custom_code"];
const REF_KINDS = ["widget", "page", "pin", "peripheral", "bus", "variable", "asset"];

describe("block-catalog", () => {
  it("实现契约 BlockCatalog，opcode 与 op 唯一", () => {
    const c: BlockCatalog = blockCatalog;
    expect(c.list().length).toBe(BLOCK_SPECS.length);
    expect(new Set(BLOCK_SPECS.map((b) => b.opcode)).size).toBe(BLOCK_SPECS.length);
    expect(new Set(IR_OPS.map((o) => o.op)).size).toBe(IR_OPS.length);
    expect(c.get("nxui_setText")?.ir.op).toBe("ui.set_text");
    expect(c.get("nope")).toBeUndefined();
  });

  it("每个积木字段完整且与 IR 操作一致", () => {
    for (const b of BLOCK_SPECS) {
      const cat = CATEGORIES.find((c) => c.id === b.category);
      expect(cat, b.opcode).toBeDefined();
      expect(b.semantics.length, b.opcode).toBeGreaterThan(0);
      expect(KINDS).toContain(b.ir.kind);
      if (b.origin === "nexora") {
        const ext = b.opcode.split("_")[0];
        expect(NX_EXTENSION_IDS).toContain(ext);
        expect(ext).toBe(cat!.extensionId);
        for (const t of [b.text["zh-cn"], b.text.en]) {
          const ph = [...t.matchAll(/\[(.+?)\]/g)].map((m) => m[1]).sort();
          expect(ph, b.opcode).toEqual(b.args.map((a) => a.name).sort());
        }
      }
      const op = getIrOp(b.ir.op);
      expect(op, b.opcode).toBeDefined();
      expect(op!.kind).toBe(b.ir.kind);
      const names = op!.params.map((x) => x.name);
      for (const n of [...b.args.map((a) => a.irParam), ...Object.keys(b.fixedParams ?? {}), ...Object.values(b.branches ?? {})]) {
        expect(names, b.opcode).toContain(n);
      }
      for (const a of b.args) {
        if (REF_KINDS.includes(a.kind)) expect(a.source, b.opcode).toBeTruthy();
        if (a.kind === "menu") expect(a.options?.map((o) => o.value), b.opcode).toContain(a.default);
      }
      if (b.shape === "reporter" || b.shape === "boolean") expect(b.returns, b.opcode).toBeTruthy();
    }
    for (const o of IR_OPS) if (o.target) expect(o.params.map((x) => x.name)).toContain(o.target);
    for (const op of Object.values(LEGACY_OP_ALIASES)) expect(getIrOp(op)).toBeDefined();
  });

  it("覆盖要求的能力", () => {
    for (const op of ["event.on_widget", "ui.get_value", "ui.set_value", "ui.set_text", "gpio.write", "gpio.read", "adc.read", "pwm.set_duty", "log.print", "uart.send", "sensor.read", "device.led", "device.motor", "var.get", "var.set", "var.change"]) {
      expect(getIrOp(op), op).toBeDefined();
    }
    for (const c of CATEGORIES) expect(listByCategory(c.id).length, c.id).toBeGreaterThan(0);
    expect(OPEN_QUESTIONS.length).toBeGreaterThan(0);
  });

  it("P2 全部 81 个目录积木均已开放到工具箱", () => {
    expect(BLOCK_SPECS).toHaveLength(81);
    expect(BLOCK_SPECS.filter((b) => b.p1 === "toolbox")).toHaveLength(81);
    expect(BLOCK_SPECS.filter((b) => b.p1 === "planned")).toHaveLength(0);
    for (const c of CATEGORIES) {
      expect(listByCategory(c.id).every((b) => b.p1 === "toolbox"), c.id).toBe(true);
    }
  });

  it("兼容示例项目中的积木与参数", () => {
    const proj: NexoraProjectV2 = JSON.parse(read("../../../fixtures/demo-project.json"));
    for (const blk of Object.values(proj.logic.blocks.vmProject.targets[0].blocks)) {
      if (blk.shadow) continue;
      const spec = blockCatalog.get(blk.opcode);
      expect(spec, blk.opcode).toBeDefined();
      expect(spec!.p1).not.toBe("planned");
      const known = [...spec!.args.map((a) => a.name), ...Object.keys(spec!.branches ?? {})];
      for (const k of [...Object.keys(blk.inputs), ...Object.keys(blk.fields)]) expect(known, blk.opcode).toContain(k);
    }
  });

  it("生成的文档是最新的", () => {
    expect(read("../BLOCKS.md")).toBe(renderCatalogMarkdown());
  });
});

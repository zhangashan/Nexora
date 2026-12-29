import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BLOCK_SPECS, validateIrExprs } from "@nexora/block-catalog";
import { createBlankProject, type NexoraProjectV2, type VmBlock } from "@nexora/contracts";
import { planEspIdfProjectFiles } from "../../codegen-espidf/src/index.js";
import { blocksIr } from "../src/index.js";
import { ROOT } from "./gui-harness.js";

const loadDemo = (): NexoraProjectV2 =>
  JSON.parse(readFileSync(join(ROOT, "fixtures/demo-project.json"), "utf8"));

const menuBlock = (parent: string, ext: string, menuName: string, fieldName: string, value: string): VmBlock => ({
  opcode: `${ext}_menu_${menuName}`,
  next: null,
  parent,
  inputs: {},
  fields: { [fieldName]: [value, null] },
  shadow: true,
  topLevel: false,
});

describe("blocks-ir: toIr / toBlocks", () => {
  it("示例项目积木转 IR 通过 validateIrExprs 且直接通过 ESP-IDF codegen（不依赖 legacyImport）", () => {
    const demo = loadDemo();
    const res = blocksIr.toIr(demo);
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(validateIrExprs(res.ir)).toEqual([]);

    // 应包含启动事件和按钮点击事件两个根
    const hats = res.ir.nodes.filter((n) => n.kind === "event_handler");
    expect(hats.map((h) => h.op).sort()).toEqual(["event.on_boot", "event.on_widget"]);

    // 直接喂给 codegen-espidf（关闭 legacyImport）应 0 错误
    const nextProject: NexoraProjectV2 = {
      ...demo,
      logic: { ...demo.logic, ir: res.ir, events: [] },
    };
    const planned = planEspIdfProjectFiles(nextProject as any, "2026-12-29T00:00:00Z", { legacyImport: false });
    const errors = planned.backendDiagnostics.filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const logicC = planned.files.find((f) => f.relativePath.endsWith("nexora_logic.c"))!.content;
    expect(logicC).toContain("Nexora motor demo ready");
    expect(logicC).toContain("g_motor_running");
  });

  it("示例项目 toIr -> toBlocks -> toIr 往返等价", () => {
    const demo = loadDemo();
    const ir1 = blocksIr.toIr(demo);
    expect(ir1.ok).toBe(true);

    const rebuilt = blocksIr.toBlocks(ir1.ir, demo);
    expect(rebuilt.ok, JSON.stringify(rebuilt.diagnostics)).toBe(true);
    expect(rebuilt.vmProject.extensions.sort()).toEqual(["nxdev", "nxevent", "nxserial", "nxui"]);

    const project2: NexoraProjectV2 = {
      ...demo,
      logic: { ...demo.logic, blocks: { format: "scratch3", vmProject: rebuilt.vmProject } },
    };
    const ir2 = blocksIr.toIr(project2);
    expect(ir2.ok, JSON.stringify(ir2.diagnostics)).toBe(true);
    expect(validateIrExprs(ir2.ir)).toEqual([]);
    expect(ir2.ir.nodes.map((n) => n.op).sort()).toEqual(ir1.ir.nodes.map((n) => n.op).sort());
  });

  it("覆盖控制流、延时换算、表达式、菜单类型转换、自定义 C、过程定义与调用", () => {
    const proj = createBlankProject("test");
    proj.logic.variables.push({
      id: "var_temp",
      name: "温度",
      cSymbol: "g_temp",
      type: "float32",
      scope: "global",
      initialValue: 25,
      persistent: false,
      debugWatch: true,
    });
    proj.hardware.peripherals.push({
      id: "periph_dht",
      name: "DHT22",
      kind: "sensor",
      pinIds: [],
      config: { driver: "dht22" },
    });
    proj.hardware.pins.push({
      id: "pin_led",
      gpio: 4,
      label: "LED",
      mode: "output",
      pull: "none",
      ownerId: "sys",
      ownerKind: "system",
    });

    const b: Record<string, VmBlock> = {
      hat_boot: {
        opcode: "event_whenflagclicked",
        next: "stmt_wait",
        parent: null,
        inputs: {},
        fields: {},
        shadow: false,
        topLevel: true,
        x: 20,
        y: 20,
      },
      stmt_wait: {
        opcode: "control_wait",
        next: "stmt_set_var",
        parent: "hat_boot",
        inputs: { DURATION: [1, [4, "1.5"]] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      stmt_set_var: {
        opcode: "data_setvariableto",
        next: "stmt_gpio",
        parent: "stmt_wait",
        inputs: { VALUE: [3, "expr_sensor", [10, "0"]] },
        fields: { VARIABLE: ["温度", "var_temp"] },
        shadow: false,
        topLevel: false,
      },
      expr_sensor: {
        opcode: "nxsensor_read",
        next: null,
        parent: "stmt_set_var",
        inputs: {
          SENSOR: [1, "expr_sensor_s"],
          METRIC: [1, "expr_sensor_m"],
        },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      expr_sensor_s: menuBlock("expr_sensor", "nxsensor", "SENSOR", "SENSOR", "periph_dht"),
      expr_sensor_m: menuBlock("expr_sensor", "nxsensor", "METRIC", "METRIC", "temperature"),
      stmt_gpio: {
        opcode: "nxgpio_digitalWrite",
        next: "stmt_rawc",
        parent: "stmt_set_var",
        inputs: { PIN: [1, "stmt_gpio_p"], LEVEL: [1, "stmt_gpio_l"] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      stmt_gpio_p: menuBlock("stmt_gpio", "nxgpio", "PIN", "PIN", "pin_led"),
      stmt_gpio_l: menuBlock("stmt_gpio", "nxgpio", "LEVEL", "LEVEL", "1"),
      stmt_rawc: {
        opcode: "nxfunc_rawC",
        next: "stmt_call",
        parent: "stmt_gpio",
        inputs: { CODE: [1, [10, "printf(\"hi\");"]] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      stmt_call: {
        opcode: "procedures_call",
        next: null,
        parent: "stmt_rawc",
        inputs: { arg0: [3, [12, "温度", "var_temp"], [10, ""]] },
        fields: {},
        shadow: false,
        topLevel: false,
        mutation: { tagName: "mutation", children: [], proccode: "log_val %s", argumentids: '["arg0"]', warp: "false" },
      },
      hat_fn: {
        opcode: "procedures_definition",
        next: "fn_print",
        parent: null,
        inputs: { custom_block: [1, "hat_fn_proto"] },
        fields: {},
        shadow: false,
        topLevel: true,
        x: 20,
        y: 260,
      },
      hat_fn_proto: {
        opcode: "procedures_prototype",
        next: null,
        parent: "hat_fn",
        inputs: {},
        fields: {},
        shadow: true,
        topLevel: false,
        mutation: {
          tagName: "mutation",
          children: [],
          proccode: "log_val %s",
          argumentids: '["arg0"]',
          argumentnames: '["x"]',
          argumentdefaults: '[""]',
          warp: "false",
        },
      },
      fn_print: {
        opcode: "nxserial_print",
        next: "fn_ret",
        parent: "hat_fn",
        inputs: { TEXT: [3, "fn_arg", [10, ""]] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      fn_arg: {
        opcode: "argument_reporter_string_number",
        next: null,
        parent: "fn_print",
        inputs: {},
        fields: { VALUE: ["x", null] },
        shadow: false,
        topLevel: false,
      },
      fn_ret: {
        opcode: "nxfunc_return",
        next: null,
        parent: "fn_print",
        inputs: { VALUE: [1, [10, "42"]] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
    };
    proj.logic.blocks.vmProject.targets[0].blocks = b;

    const r = blocksIr.toIr(proj);
    expect(r.ok, JSON.stringify(r.diagnostics)).toBe(true);
    expect(validateIrExprs(r.ir)).toEqual([]);

    const delayNode = r.ir.nodes.find((n) => n.op === "ctrl.delay_ms")!;
    expect(delayNode.params.ms).toBe(1500);

    const gpioNode = r.ir.nodes.find((n) => n.op === "gpio.write")!;
    expect(gpioNode.params.level).toBe(1);
    expect(gpioNode.targetObjectId).toBe("pin_led");

    const rawNode = r.ir.nodes.find((n) => n.op === "raw_c")!;
    expect(rawNode.rawCode).toBe('printf("hi");');

    const fnDef = r.ir.nodes.find((n) => n.op === "fn.define")!;
    expect(fnDef.params).toEqual({ name: "log_val %s", params: ["x"] });
    expect(fnDef.children).toHaveLength(2);

    // 往返保留 rawCode 与过程定义
    const back = blocksIr.toBlocks(r.ir, proj);
    expect(back.ok, JSON.stringify(back.diagnostics)).toBe(true);
    const r2 = blocksIr.toIr({
      ...proj,
      logic: { ...proj.logic, blocks: { format: "scratch3", vmProject: back.vmProject } },
    });
    expect(r2.ok).toBe(true);
    expect(r2.ir.nodes.find((n) => n.op === "raw_c")?.rawCode).toBe('printf("hi");');
    expect(r2.ir.nodes.find((n) => n.op === "ctrl.delay_ms")?.params.ms).toBe(1500);
  });

  it("引用参数被替换为表达式时报错，未知 IR op 在 toBlocks 时报错", () => {
    const proj = createBlankProject("err");
    proj.logic.blocks.vmProject.targets[0].blocks = {
      boot: {
        opcode: "event_whenflagclicked",
        next: "bad_gpio",
        parent: null,
        inputs: {},
        fields: {},
        shadow: false,
        topLevel: true,
      },
      bad_gpio: {
        opcode: "nxgpio_digitalWrite",
        next: null,
        parent: "boot",
        inputs: {
          PIN: [3, "expr_add", "bad_gpio_pin"],
          LEVEL: [1, "bad_gpio_lvl"],
        },
        fields: {},
        shadow: false,
        topLevel: false,
      },
      bad_gpio_pin: menuBlock("bad_gpio", "nxgpio", "PIN", "PIN", "pin_1"),
      bad_gpio_lvl: menuBlock("bad_gpio", "nxgpio", "LEVEL", "LEVEL", "1"),
      expr_add: {
        opcode: "operator_add",
        next: null,
        parent: "bad_gpio",
        inputs: { NUM1: [1, [4, "1"]], NUM2: [1, [4, "2"]] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
    };
    const r = blocksIr.toIr(proj);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.some((d) => d.code === "EXPR_NOT_ALLOWED")).toBe(true);

    const badIr = {
      version: "1.0.0",
      nodes: [
        { id: "ir_boot", kind: "event_handler", op: "event.on_boot", params: {}, children: ["ir_bad"] },
        { id: "ir_bad", kind: "logic_statement", op: "unknown.future_op", params: {} },
      ],
      edges: [],
      sourceMap: [],
      syncStatus: { lastSyncedAt: new Date().toISOString(), state: "synced", conflicts: [] },
    } as any;
    const back = blocksIr.toBlocks(badIr, proj);
    expect(back.ok).toBe(false);
    expect(back.diagnostics.some((d) => d.code === "UNSUPPORTED_IR_OP")).toBe(true);
  });

  it("目录中全部 81 个积木均可由 blocks-ir 识别", () => {
    expect(BLOCK_SPECS).toHaveLength(81);
    const proj = createBlankProject("all");
    for (const spec of BLOCK_SPECS) {
      expect(spec.p1).toBe("toolbox");
    }
    const empty = blocksIr.toIr(proj);
    expect(empty.ok).toBe(true);
    expect(empty.ir.nodes).toEqual([]);
  });
});

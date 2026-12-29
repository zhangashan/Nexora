import { describe, expect, it } from "vitest";
import * as catalog from "../../block-catalog/src/index.js";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import { CONST_IR_PARAMS, DEFAULT_PWM_FREQ_HZ, DEFAULT_PWM_RESOLUTION_BITS, SENSOR_DRIVERS, importLegacyIr, isSupportedIrOp, LEGACY_OP_ALIASES, planEspIdfProjectFiles, SUPPORTED_EVENT_OPS, SUPPORTED_IR_EXPRS, SUPPORTED_IR_OPS } from "../src/index.js";
import { buildCoverageProject, loadFixture } from "./coverageProject.js";

const gen = (p: any, legacyImport = false) => {
  const r = planEspIdfProjectFiles(p, "2026-12-29T00:00:00Z", { legacyImport });
  return { c: r.files.find((f) => f.relativePath.endsWith("nexora_logic.c"))!.content, errors: r.backendDiagnostics.filter((d) => d.severity === "error") };
};
/** 在示例项目的启动事件里放一条语句 */
const one = (op: string, params: any, extra: any[] = [], setup?: (p: any) => void) => {
  const p = loadFixture();
  p.logic.events = [];
  p.logic.ir = { ...p.logic.ir, edges: [], sourceMap: [], nodes: [
    { id: "root", kind: "event_handler", op: "event.on_boot", params: {}, children: ["s"] },
    { id: "s", kind: "logic_statement", op, params }, ...extra] };
  setup?.(p);
  return gen(p);
};
const V = "var_motor_speed";

describe("IR 约定", () => {
  it("支持的 op 全部来自 block-catalog，且类别一致", () => {
    for (const op of Object.keys(SUPPORTED_IR_OPS)) expect(["logic_statement", "ui_op", "hardware_op", "custom_code"], op).toContain(catalog.getIrOp(op)?.kind);
    for (const op of SUPPORTED_IR_EXPRS) expect(["logic_expression", "variable_ref"], op).toContain(catalog.getIrOp(op)?.kind);
    for (const op of SUPPORTED_EVENT_OPS) expect(catalog.getIrOp(op)?.kind, op).toBe("event_handler");
    expect(LEGACY_OP_ALIASES).toEqual(catalog.LEGACY_OP_ALIASES);
  });

  it("常量参数与语义常量同 block-catalog 一致", () => {
    for (const op of [...Object.keys(SUPPORTED_IR_OPS), ...SUPPORTED_IR_EXPRS]) {
      if (op === "config.display_spi") continue;
      const want = catalog.getIrOp(op)!.params.filter((p) => !p.expr && p.type !== "block").map((p) => p.name);
      expect([...(CONST_IR_PARAMS[op] ?? [])], op).toEqual(want);
    }
    const s = catalog.IR_SEMANTICS;
    expect(SENSOR_DRIVERS).toEqual(Object.fromEntries(s.sensor.drivers.map((d) => [d.id, [...d.metrics]])));
    expect([DEFAULT_PWM_FREQ_HZ, DEFAULT_PWM_RESOLUTION_BITS]).toEqual([s.pwm.defaultFreqHz, s.pwm.defaultResolutionBits]);
  });

  it("导入结果通过 validateIrExprs 默认校验", () => {
    for (const src of [loadFixture(), createEsp32S3MotorDemoProject()]) {
      const { project } = importLegacyIr(src);
      expect(project.logic.ir.edges.some((e) => e.relation === "argument")).toBe(true);
      expect(catalog.validateIrExprs(project.logic.ir as any)).toEqual([]);
    }
  });

  it("下拉类布尔/数值参数接受表达式，常量参数拒绝", () => {
    const e = [{ id: "e", kind: "variable_ref", op: "var.get", params: { varId: "var_motor_running" } }];
    const x = { $expr: "e" };
    const kind = (k: string) => (p: any) => { p.hardware.peripherals[0].kind = k; };
    const cases: [string, any, string][] = [
      ["gpio.write", { pinId: "pin_motor_ctrl", level: x }, "motor"],
      ["ui.set_visible", { widgetId: "widget_btn_start", visible: x }, "motor"],
      ["ui.set_enabled", { widgetId: "widget_btn_start", enabled: x }, "motor"],
      ["device.led", { periphId: "periph_motor_ctrl", on: x }, "led"],
      ["device.relay", { periphId: "periph_motor_ctrl", closed: x }, "relay"],
      ["device.motor_power", { periphId: "periph_motor_ctrl", on: x }, "motor"],
    ];
    for (const [op, params, k] of cases) {
      const r = one(op, params, e, kind(k));
      expect(r.errors, op).toEqual([]);
      expect(r.c, op).toContain(", g_motor_running);");
    }
    expect(one("ctrl.stop", { scope: x }, e).errors[0].message).toContain("不接受表达式");
    expect(one("ctrl.stop", { scope: "all" }).c).toContain("s_nx_stopped = true; return;");
  });

  it("sensor.read 校验驱动 ID", () => {
    const run = (driver: string, metric: string) => one("var.set", { varId: V, value: { $expr: "e" } }, [{ id: "e", kind: "logic_expression", op: "sensor.read", params: { periphId: "periph_motor_ctrl", metric } }], (p) => { p.hardware.peripherals[0].kind = "sensor"; p.hardware.peripherals[0].config.driver = driver; }).errors[0];
    expect(run("dht22", "humidity").code).toBe("CODEGEN_UNSUPPORTED_IR_OP");
    expect(run("ds18b20", "humidity").code).toBe("CODEGEN_INVALID_IR_PARAM");
    expect(run("x", "temperature").code).toBe("CODEGEN_INVALID_IR_PARAM");
  });

  it("旧名只在导入时映射，生成器本体拒绝旧名", () => {
    expect(isSupportedIrOp("if")).toBe(false);
    expect(one("ui.switch_page", { pageId: "page_main" }).errors[0].code).toBe("CODEGEN_UNSUPPORTED_IR_OP");
    const src = loadFixture();
    const { project, mapped } = importLegacyIr(src);
    expect(mapped).toHaveLength(4);
    expect(src.logic.ir.nodes[1].op).toBe("var.toggle");
    for (const n of project.logic.ir.nodes) expect(catalog.getIrOp(n.op), n.op).toBeDefined();
    expect(gen(project).errors).toEqual([]);
    expect(importLegacyIr(project).mapped).toEqual([]);
  });

  it("读取类操作只能作为表达式，ADC/PWM 只接受 pinId", () => {
    expect(one("gpio.read", { pinId: "pin_motor_ctrl", targetVarId: V }).errors).toHaveLength(1);
    expect(one("pwm.set_duty", { pinId: "periph_motor_ctrl", dutyPercent: 10 }).errors).toHaveLength(1);
    expect(one("var.set", { varId: V, value: { $expr: "e" } }, [{ id: "e", kind: "logic_expression", op: "adc.read", params: { pinId: "pin_motor_ctrl", unit: "mv" } }]).c).toContain("nexora_bsp_adc_read_mv(5)");
  });

  it("PWM 频率取硬件配置，默认 5000", () => {
    expect(one("pwm.set_duty", { pinId: "pin_motor_ctrl", dutyPercent: 10 }).c).toContain("nexora_bsp_pwm_set_ex(5, 5000, 10,");
    expect(one("pwm.set_duty", { pinId: "pin_motor_ctrl", dutyPercent: 10 }, [], (p) => p.hardware.buses.push({ id: "b", name: "b", kind: "PWM", host: "LEDC_LOW_SPEED_MODE", pinIds: ["pin_motor_ctrl"], params: { freqHz: 800, resolutionBits: 12 } })).c).toContain("nexora_bsp_pwm_set_ex(5, 800, 12,");
  });

  it("int32 走回绕运算，字符串截断到 128 字节", () => {
    expect(one("var.change", { varId: V, delta: 5 }).c).toContain("g_motor_speed = nexora_rt_iadd(g_motor_speed, 5);");
    expect(one("var.set", { varId: V, value: 2147483648 }).c).toContain("g_motor_speed = (-2147483647 - 1);");
    expect(one("log.print", { text: "中".repeat(50) }).c).toContain('nexora_rt_print("' + "中".repeat(42) + '");');
  });

  it("电机启停与调速分离，继电器校验外设类型", () => {
    expect(one("device.motor", { periphId: "periph_motor_ctrl", speed: 50 }).errors[0].message).toContain("不支持调速");
    expect(one("device.relay", { periphId: "periph_motor_ctrl", closed: "1" }).errors).toHaveLength(1);
    const r = gen(buildCoverageProject());
    expect(r.errors).toEqual([]);
    expect(r.c).toContain("s_nx_motor0_on = true; s_nx_motor0_apply();");
    expect(r.c).toContain("s_nx_motor0_rev = true;");
    expect(r.c).toContain("nexora_bsp_gpio_write(NEXORA_PERIPH_PERIPH_RELAY_GPIO, !(true));");
  });
});

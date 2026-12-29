import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { UI_WIDGET_TYPES, type NexoraProject } from "@nexora/core-model";

export function loadFixture(): any {
  return JSON.parse(readFileSync(resolve(__dirname, "../../../fixtures/demo-project.json"), "utf8"));
}

/** 覆盖全部已支持 IR 操作与控件类型的工程，供单测和实编使用。 */
export function buildCoverageProject(): NexoraProject {
  const p = loadFixture();
  const page = p.ui.pages[0];
  const base = page.widgets[0];
  for (const type of UI_WIDGET_TYPES) {
    page.widgets.push({ ...structuredClone(base), id: "widget_t_" + type, type, style: { backgroundColor: "#112233", borderColor: "#445566", borderWidth: 1, fontSize: 12 },
      props: { text: "t", min: 0, max: 100, value: 10, step: 2, checked: true, options: "a\nb", selectedIndex: 1, oneLine: true, placeholder: "p", rows: 2, cols: 2, chartType: "bar", pointCount: 5, spinTimeMs: 800, arcLengthDeg: 60, items: "x\ny", scrollable: false } });
  }
  p.ui.pages.push({ ...structuredClone(page), id: "page_two", isEntryPage: false, widgets: [] });
  const v = (id: string, type: string, initialValue: unknown, extra = {}) => p.logic.variables.push({ id, name: "变量" + id, cSymbol: "nx_var_0", type, scope: "global", initialValue, persistent: false, debugWatch: false, ...extra });
  v("var_f", "float32", 1.5); v("var_s", "string", "hi"); v("var_c", "color", "#FF0000"); v("var_e", "enum", "b", { enumValues: ["a", "b"] });
  const w = (t: string) => page.widgets.find((x: any) => x.id === "widget_t_" + t);
  w("slider").bindings = [{ widgetId: "widget_t_slider", property: "props.value", variableId: "var_f", direction: "two_way", transform: { scale: 2, offset: 1 } }];
  w("switch").bindings = [{ widgetId: "widget_t_switch", property: "checked", variableId: "var_motor_running", direction: "two_way", transform: { invert: true } }];
  w("label").bindings = [{ widgetId: "widget_t_label", property: "text", variableId: "var_f", direction: "read", format: "{value:.1f}%" }];
  w("textarea").bindings = [{ widgetId: "widget_t_textarea", property: "text", variableId: "var_s", direction: "read" }];
  w("rect").bindings = [{ widgetId: "widget_t_rect", property: "style.backgroundColor", variableId: "var_c", direction: "read" }, { widgetId: "widget_t_rect", property: "visible", variableId: "var_motor_running", direction: "read" }];
  const pin = (id: string, gpio: number, mode: string) => p.hardware.pins.push({ id, gpio, label: id, mode, pull: "up", ownerId: "x", ownerKind: "peripheral" });
  pin("pin_in", 4, "input"); pin("pin_pwm", 6, "pwm"); pin("pin_adc", 1, "adc");
  pin("pin_dir", 7, "output"); pin("pin_led", 15, "output"); pin("pin_relay", 16, "output"); pin("pin_buz", 17, "pwm"); pin("pin_srv", 18, "pwm");
  const per = (id: string, kind: string, pinIds: string[], config = {}) => p.hardware.peripherals.push({ id, name: id, kind, pinIds, config });
  per("periph_pwm", "motor", ["pin_pwm", "pin_dir"], { activeHigh: false, freqHz: 1000 });
  per("periph_led", "led", ["pin_led"]); per("periph_relay", "relay", ["pin_relay"], { activeHigh: false });
  per("periph_buz", "buzzer", ["pin_buz"]); per("periph_srv", "servo", ["pin_srv"]);
  p.hardware.peripherals.push({ id: "periph_none", name: "none", kind: "sensor", pinIds: [], config: {} });

  const nodes: any[] = [];
  let n = 0;
  const add = (op: string, params: any = {}, extra: any = {}) => { const id = "ir_" + n++; nodes.push({ id, kind: "logic_statement", op, params, ...extra }); return id; };
  const X = (op: string, params: any = {}) => ({ $expr: add(op, params, { kind: "logic_expression" }) });
  const F = X("var.get", { varId: "var_f" });
  const T = X("var.get", { varId: "var_s" });
  const body: string[] = [];
  const s = (op: string, params: any = {}, extra: any = {}) => body.push(add(op, params, extra));
  for (const o of ["add", "sub", "mul", "div", "mod", "random", "gt", "lt", "eq", "and", "or"]) s("var.set", { varId: "var_f", value: X("expr." + o, { left: F, right: "3" }) });
  for (const func of ["abs", "floor", "ceiling", "sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "ln", "log", "e ^", "10 ^"]) s("var.set", { varId: "var_f", value: X("expr.math", { func, value: F }) });
  s("var.set", { varId: "var_s", value: X("expr.concat", { left: T, right: F }) });
  s("var.set", { varId: "var_motor_speed", value: X("expr.length", { value: T }) });
  s("var.set", { varId: "var_motor_speed", value: X("expr.round", { value: F }) });
  s("var.set", { varId: "var_motor_running", value: X("expr.not", { operand: X("gpio.read", { pinId: "pin_in" }) }) });
  s("var.set", { varId: "var_motor_running", value: X("expr.eq", { left: T, right: "abc" }) });
  s("var.set", { varId: "var_f", value: X("adc.read", { pinId: "pin_adc", unit: "raw" }) });
  s("var.set", { varId: "var_f", value: X("ui.get_value", { widgetId: "widget_t_arc" }) });
  s("var.set", { varId: "var_s", value: X("ui.get_value", { widgetId: "widget_lbl_title" }) });
  s("var.set", { varId: "var_f", value: X("timer.millis") });
  s("var.set", { varId: "var_motor_running", value: X("ui.is_page", { pageId: "page_main" }) });
  s("var.set", { varId: "var_e", value: "a" });
  s("var.set", { varId: "var_s", value: "lit" });
  s("var.change", { varId: "var_motor_speed", delta: F });
  const I = X("var.get", { varId: "var_motor_speed" });
  for (const o of ["add", "sub", "mul", "gt", "eq"]) s("var.set", { varId: "var_motor_speed", value: X("expr." + o, { left: I, right: "3" }) });
  s("var.change", { varId: "var_f", delta: 0.5 });
  s("log.print", { text: I });
  s("var.set", { varId: "var_motor_speed", value: X("adc.read", { pinId: "pin_adc", unit: "mv" }) });
  s("ctrl.if", { condition: F, thenChildren: [add("log.print", { text: "yes" })], elseChildren: [add("log.print", { text: F })] });
  s("ctrl.repeat", { times: F, body: [add("ctrl.break")] });
  s("ctrl.forever", { body: [add("ctrl.break")] });
  s("ctrl.repeat_until", { condition: F, body: [add("ctrl.stop", { scope: "all" })] });
  s("ctrl.wait_until", { condition: F });
  s("ctrl.delay_ms", { ms: 10 });
  s("ui.set_text", { widgetId: "widget_btn_start", text: F });
  s("ui.set_value", { widgetId: "widget_t_arc", value: F });
  s("ui.set_value", { widgetId: "widget_bar_speed", value: 5 });
  s("ui.set_visible", { widgetId: "widget_t_arc", visible: "0" });
  s("ui.set_enabled", { widgetId: "widget_t_arc", enabled: false });
  s("ui.set_style", { widgetId: "widget_t_arc", property: "textColor", value: X("var.get", { varId: "var_c" }) });
  s("ui.set_style", { widgetId: "widget_t_arc", property: "backgroundColor", value: "#123456" });
  s("ui.navigate", { pageId: "page_two" });
  s("config.display_spi", {});
  s("gpio.write", { pinId: "pin_motor_ctrl", level: "1" });
  s("gpio.toggle", { pinId: "pin_motor_ctrl" });
  s("pwm.set_duty", { pinId: "pin_pwm", dutyPercent: F });
  s("device.led", { periphId: "periph_led", on: "1" });
  s("device.relay", { periphId: "periph_relay", closed: true });
  s("device.motor_power", { periphId: "periph_motor_ctrl", on: F });
  s("device.motor_power", { periphId: "periph_pwm", on: true });
  s("device.motor", { periphId: "periph_pwm", speed: F, direction: "reverse" });
  s("device.buzzer", { periphId: "periph_buz", freqHz: 2000, durationMs: 10 });
  s("device.servo", { periphId: "periph_srv", angle: 45 });
  s("device.backlight", { brightness: 50 });
  s("timer.reset");
  s("log.print_var", { varId: "var_c" });
  s("log.print_var", { varId: "var_s" });
  s("event.emit", { message: "go" });
  s("event.emit_wait", { message: "go" });
  s("raw_c", {}, { kind: "custom_code", rawCode: "(void)0;" });
  s("ctrl.stop", { scope: "this script" });
  const ev = (op: string, params: any, children: string[] = []) => add(op, params, { kind: "event_handler", children });
  ev("event.on_boot", {}, body);
  for (const eventType of ["onClick", "onPressed", "onReleased", "onLongPress", "onValueChanged"]) ev("event.on_widget", { widgetId: "widget_t_slider", eventType }, [add("log.print", { text: eventType })]);
  ev("event.on_page", { pageId: "page_main", eventType: "onPageEnter" });
  ev("event.on_page", { pageId: "page_two", eventType: "onPageExit" });
  ev("event.on_timer", { intervalMs: 500 });
  ev("event.after_boot", { delayMs: 500 });
  ev("event.on_message", { message: "go" });
  ev("event.on_gpio_edge", { pinId: "pin_in", edge: "both" });
  p.logic.events = [];
  p.logic.ir = { ...p.logic.ir, nodes, edges: [], sourceMap: [{ irNodeId: body[0], blockId: "a*/b" }] };
  return p;
}

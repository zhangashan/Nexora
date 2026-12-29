import type { IrNode, IrNodeId, NexoraProject } from "@nexora/core-model";

/**
 * 旧项目 IR 导入。生成器本体只认 block-catalog 的 op，旧名只在这里映射。
 * LEGACY_OP_ALIASES 是 packages/block-catalog 同名表的镜像（codegen 不依赖该包），单测校验一致。
 */
export const LEGACY_OP_ALIASES: Readonly<Record<string, string>> = {
  "if": "ctrl.if",
  "ui.switch_page": "ui.navigate",
  "ui.set_led_state": "ui.set_value",
  "event.on_click": "event.on_widget",
};

/** 旧 ir-sync 的其他事件名，同样并入 event.on_widget / event.on_page。 */
const LEGACY_EVENTS: Record<string, [string, string]> = {
  "event.on_pressed": ["event.on_widget", "onPressed"],
  "event.on_released": ["event.on_widget", "onReleased"],
  "event.on_long_press": ["event.on_widget", "onLongPress"],
  "event.on_value_changed": ["event.on_widget", "onValueChanged"],
  "event.on_checked_changed": ["event.on_widget", "onValueChanged"],
  "event.on_page_load": ["event.on_page", "onPageEnter"],
  "event.on_page_enter": ["event.on_page", "onPageEnter"],
  "event.on_page_exit": ["event.on_page", "onPageExit"],
};

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
const PARAM_RENAMES: [string, string][] = [
  ["valueVarId", ""], ["conditionVarId", "condition"], ["stateVarId", "value"],
];
const VALUE_KEY: Record<string, string> = {
  "var.set": "value", "ui.set_text": "text", "ui.set_value": "value", "ui.set_visible": "visible", "ui.set_enabled": "enabled",
  "ui.set_style": "value", "gpio.write": "level", "pwm.set_duty": "dutyPercent", "device.led": "on", "device.relay": "closed",
  "device.motor_power": "on", "device.motor": "speed", "device.servo": "angle", "device.backlight": "brightness", "log.print": "text",
};

export interface LegacyImportResult {
  project: NexoraProject;
  /** 被改写的节点 */
  mapped: { irNodeId: string; from: string; to: string }[];
}

/** 把旧 IR 改写为 block-catalog 的 op 与参数形式。不修改入参；无法映射的节点原样保留，由生成器报错。 */
export function importLegacyIr(input: NexoraProject): LegacyImportResult {
  const project = structuredClone(input);
  const mapped: LegacyImportResult["mapped"] = [];
  const ir = project.logic.ir;
  const ids = new Set<string>(ir.nodes.map((n) => n.id));
  const added: IrNode[] = [];
  ir.sourceMap ??= [];
  ir.edges ??= [];

  for (const n of ir.nodes) {
    const from = n.op;
    const p: Record<string, unknown> = (n.params ??= {});
    const origin = ir.sourceMap.find((s) => s.irNodeId === n.id);
    let touched = false;
    let seq = 0;
    const mk = (op: string, params: Record<string, unknown>, kind: IrNode["kind"] = "logic_expression"): IrNodeId => {
      let id: string;
      do id = n.id + "__" + seq++; while (ids.has(id));
      ids.add(id);
      added.push({ id: id as IrNodeId, kind, op, params });
      if (origin?.blockId) ir.sourceMap.push({ irNodeId: id as IrNodeId, blockId: origin.blockId });
      return id as IrNodeId;
    };
    const X = (op: string, params: Record<string, unknown>) => ({ $expr: mk(op, params, op === "var.get" ? "variable_ref" : "logic_expression") });
    const get = (varId: unknown) => X("var.get", { varId });
    const target = (key: string) => (n.targetObjectId as string | undefined) ?? str(p[key]);
    const set = (op: string, kind: IrNode["kind"], params: Record<string, unknown>) => { n.op = op; n.kind = kind; n.params = params; touched = true; };

    if (own(LEGACY_OP_ALIASES, from)) {
      n.op = LEGACY_OP_ALIASES[from];
      touched = true;
      if (from === "event.on_click") p.eventType ??= "onClick";
      if (from === "ui.set_led_state") { p.value = p.on ?? false; delete p.on; }
    } else if (own(LEGACY_EVENTS, from)) {
      const [op, type] = LEGACY_EVENTS[from];
      n.op = op;
      p.eventType = type;
      touched = true;
    } else if (from === "var.toggle") {
      const varId = target("varId");
      set("var.set", "logic_statement", { varId, value: X("expr.not", { operand: get(varId) }) });
    } else if (from === "peripheral.gpio_write") {
      const periphId = target("periphId");
      const per = project.hardware.peripherals.find((x) => x.id === periphId);
      const level = str(p.valueVarId) ? get(p.valueVarId) : p.level ?? false;
      const kind = per?.kind as string | undefined;
      if (kind === "motor") set("device.motor_power", "hardware_op", { periphId, on: level });
      else if (kind === "relay") set("device.relay", "hardware_op", { periphId, closed: level });
      else if (kind === "led") set("device.led", "hardware_op", { periphId, on: level });
      else if (per) {
        delete n.targetObjectId;
        set("gpio.write", "hardware_op", { pinId: per.pinIds[0], level: per.config.activeHigh === false ? X("expr.not", { operand: level }) : level });
      }
    } else if (from === "ui.set_text_conditional") {
      const widgetId = target("widgetId");
      const branch = (text: unknown) => [mk("ui.set_text", { widgetId, text }, "ui_op")];
      delete n.targetObjectId;
      delete n.children;
      set("ctrl.if", "logic_statement", { condition: get(p.conditionVarId), thenChildren: branch(p.trueText ?? "ON"), elseChildren: branch(p.falseText ?? "OFF") });
    } else if (from === "var.string_concat") {
      set("var.set", "logic_statement", { varId: target("varId"), value: X("expr.concat", { left: p.left ?? "", right: p.right ?? "" }) });
    } else if (from === "ctrl.while") {
      const condition = str(p.conditionVarId) ? get(p.conditionVarId) : p.condition ?? true;
      set("ctrl.repeat_until", "logic_statement", { condition: X("expr.not", { operand: condition }), body: n.children ?? [] });
      delete n.children;
    } else if ((from === "gpio.read" || from === "adc.read") && str(p.targetVarId)) {
      const ref = target("pinId") ?? str(p.periphId);
      const pinId = project.hardware.peripherals.find((x) => x.id === ref)?.pinIds[0] ?? ref;
      delete n.targetObjectId;
      set("var.set", "logic_statement", { varId: p.targetVarId, value: X(from, { pinId }) });
    }

    const q = n.params;
    if (own(VALUE_KEY, n.op) || n.op === "ctrl.if") {
      for (const [oldKey, newKey] of PARAM_RENAMES) {
        const key = newKey || VALUE_KEY[n.op];
        if (key && str(q[oldKey])) { q[key] = get(q[oldKey]); delete q[oldKey]; touched = true; }
      }
      if (str(q.variableId)) { q.varId = q.variableId; delete q.variableId; touched = true; }
      if (str(q.peripheralId)) { q.periphId = q.peripheralId; delete q.peripheralId; touched = true; }
    }
    if (n.op === "log.print" && q.text === undefined && q.message !== undefined) { q.text = q.message; delete q.message; touched = true; }
    if (n.op === "device.motor" && q.state !== undefined) { q.speed = q.state; delete q.state; touched = true; }
    if (n.op === "pwm.set_duty" || n.op === "adc.read") {
      const ref = (n.targetObjectId as string | undefined) ?? str(q.periphId) ?? str(q.pinId);
      const per = project.hardware.peripherals.find((x) => x.id === ref);
      if (per) { delete n.targetObjectId; q.pinId = per.pinIds[0]; delete q.periphId; touched = true; }
      // 旧版把频率写在积木上；迁到硬件配置
      if (n.op === "pwm.set_duty" && q.freqHz !== undefined) {
        const pinId = (n.targetObjectId as string | undefined) ?? str(q.pinId);
        const owner = per ?? project.hardware.peripherals.find((x) => x.pinIds[0] === pinId);
        const bus = project.hardware.buses.find((b) => b.kind === "PWM" && b.pinIds.includes(pinId as never));
        const freq = Number(q.freqHz);
        if (Number.isFinite(freq)) {
          if (bus) bus.params.freqHz ??= freq;
          else if (owner) owner.config.freqHz ??= freq;
          else if (pinId) project.hardware.buses.push({ id: ("bus_pwm_" + pinId) as never, name: "PWM " + pinId, kind: "PWM", host: "LEDC_LOW_SPEED_MODE", pinIds: [pinId as never], params: { freqHz: freq } });
        }
        delete q.freqHz;
        touched = true;
      }
    }
    if (touched) mapped.push({ irNodeId: n.id, from, to: n.op });
  }
  ir.nodes.push(...added);
  // 为本次改写产生的 {$expr} 补 argument 边（使用方 → 表达式）
  const fresh = new Set<string>(added.map((n) => n.id));
  for (const n of ir.nodes) {
    for (const v of Object.values(n.params ?? {})) {
      const ref = (v as { $expr?: IrNodeId } | null)?.$expr;
      if (ref && fresh.has(ref)) ir.edges.push({ from: n.id, to: ref, relation: "argument" });
    }
  }
  return { project, mapped };
}

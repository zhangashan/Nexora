import type { IrNode, IrNodeId, NexoraProject, PeripheralConfig, ProjectDiagnostic, ProjectVariable } from "@nexora/core-model";
import { resolvePwmConfig } from "./bspEmitter.js";
import { CONST_IR_PARAMS, isSupportedIrOp, SENSOR_DRIVERS, SUPPORTED_IR_EXPRS } from "./irOps.js";
import { childIds, eventBlockId, followNext, handlerSymbol, uiSymbol, type CodegenBinding, type CodegenEvent } from "./normalize.js";
import { emitComponentManifest } from "./toolchainLock.js";
import { lvglEventEnum } from "./uiEmitter.js";
import {
  escapeCString, formatCInitialValue, hexColorToRgb24, MappedCodeBuilder, sanitizeCComment,
  sanitizeCIdentifier, toBool, toNumber, variableTypeToCType, type EmittedFile,
} from "./utils.js";

class IrError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const bad = (m: string): never => { throw new IrError("CODEGEN_INVALID_IR_PARAM", m); };
const q = (s: unknown) => '"' + escapeCString(String(s ?? "")) + '"';
const S = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
const unsupported = (m: string): never => { throw new IrError("CODEGEN_UNSUPPORTED_IR_OP", m); };
const STR_MAX = 128;
const i32lit = (n: number) => { const w = Math.trunc(n) | 0; return w === -2147483648 ? "(-2147483647 - 1)" : w < 0 ? "(" + w + ")" : String(w); };

/** 把受限格式串（{value}、{value:.1f}）翻译成 printf 格式；其余 % 一律转义。 */
export function bindingFormat(v: ProjectVariable, format?: string): string {
  const def = v.type === "string" ? "%s" : v.type === "float32" ? "%.2f" : v.type === "color" ? "#%06lX" : "%ld";
  const tpl = (format && format.includes("{value") ? format : "{value}").replace(/%/g, "%%");
  let count = 0;
  const out = tpl.replace(/\{value(?::\.([0-6])f)?\}/g, (_m, d?: string) => {
    count++;
    return d !== undefined && v.type === "float32" ? "%." + d + "f" : def;
  });
  return count === 1 ? out : def;
}

function fmtArg(v: ProjectVariable, expr = v.cSymbol): string {
  if (v.type === "string") return expr;
  if (v.type === "float32") return "(double)(" + expr + ")";
  if (v.type === "color") return "(unsigned long)(" + expr + ")";
  return "(long)(" + expr + ")";
}

const exprRef = (x: unknown): string | undefined =>
  x && typeof x === "object" && typeof (x as { $expr?: unknown }).$expr === "string" ? (x as { $expr: string }).$expr : undefined;

function checkConstParams(n: IrNode) {
  for (const k of CONST_IR_PARAMS[n.op] ?? []) if (exprRef(n.params?.[k])) bad(n.op + "." + k + " 不接受表达式");
}

const MATH: Record<string, (a: string) => string> = {
  abs: (a) => "fabsf(" + a + ")", floor: (a) => "floorf(" + a + ")", ceiling: (a) => "ceilf(" + a + ")",
  sqrt: (a) => "sqrtf(" + a + ")", sin: (a) => "sinf((" + a + ") * 0.0174532925f)", cos: (a) => "cosf((" + a + ") * 0.0174532925f)",
  tan: (a) => "tanf((" + a + ") * 0.0174532925f)", asin: (a) => "(asinf(" + a + ") * 57.2957795f)",
  acos: (a) => "(acosf(" + a + ") * 57.2957795f)", atan: (a) => "(atanf(" + a + ") * 57.2957795f)",
  ln: (a) => "logf(" + a + ")", log: (a) => "log10f(" + a + ")", "e ^": (a) => "expf(" + a + ")", "10 ^": (a) => "powf(10.0f, " + a + ")",
};

class Ctx {
  exprDepth = 0;
  messages = new Map<string, string[]>();
  /** 控件主属性上的绑定 */
  bound(id: unknown, props: string[]): { v: ProjectVariable; b: CodegenBinding } | undefined {
    for (const pg of this.project.ui.pages) for (const w of pg.widgets) {
      if (w.id !== id) continue;
      for (const b of (w.bindings ?? []) as CodegenBinding[]) {
        const v = this.findVar(b.variableId);
        if (v && props.includes(b.property.replace(/^props\./, ""))) return { v, b };
      }
    }
    return undefined;
  }
  node(x: unknown): IrNode | undefined {
    const id = exprRef(x);
    return id ? this.nodes.get(id) ?? bad("表达式节点不存在: " + id) : undefined;
  }
  isStr(x: unknown): boolean {
    const n = this.node(x);
    if (!n) return typeof x === "string" && x.trim() !== "" && !Number.isFinite(Number(x));
    if (n.op === "expr.concat" || n.op === "uart.received_line") return true;
    if (n.op === "var.get") return this.v(n.targetObjectId ?? n.params?.varId).type === "string";
    if (n.op === "ui.get_value") {
      const id = n.targetObjectId ?? n.params?.widgetId;
      const b = this.bound(id, ["value", "checked", "on", "text", "selectedIndex"]);
      return b ? b.v.type === "string" : ["label", "textarea"].includes(this.widgets.get(String(id)) ?? "");
    }
    return false;
  }
  /** 该值是否为 int32 语义（字面量整数、int32 变量或返回 int32 的表达式）。 */
  isInt(x: unknown, depth = 0): boolean {
    if (depth > 64) return false;
    const n = this.node(x);
    if (!n) {
      if (typeof x === "boolean") return true;
      const v = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
      return Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;
    }
    const p = n.params ?? {};
    switch (n.op) {
      case "var.get": return ["int32", "bool", "enum"].includes(this.v(n.targetObjectId ?? p.varId).type);
      case "ui.get_value": {
        const b = this.bound(n.targetObjectId ?? p.widgetId, ["value", "checked", "on", "text", "selectedIndex"]);
        return b ? ["int32", "bool", "enum"].includes(b.v.type) : !this.isStr(x);
      }
      case "expr.add": case "expr.sub": case "expr.mul": return this.intPath(n, depth);
      case "adc.read": case "gpio.read": case "timer.millis": case "expr.length": case "expr.round":
      case "expr.gt": case "expr.lt": case "expr.eq": case "expr.and": case "expr.or": case "expr.not": case "ui.is_page": return true;
    }
    return false;
  }
  /** 加减乘默认 float32；两侧都是整数且至少一侧是 int32 表达式时走 int32 回绕。 */
  intPath(n: IrNode, depth = 0): boolean {
    const { left, right } = n.params ?? {};
    return (!!exprRef(left) || !!exprRef(right)) && this.isInt(left, depth + 1) && this.isInt(right, depth + 1);
  }
  int(x: unknown, def = 0): string {
    if (exprRef(x)) return this.isInt(x) ? "(int32_t)(" + this.compile(x) + ")" : "nexora_rt_to_i32((float)(" + this.expr(x) + "))";
    if (x === undefined || x === null || x === "") return String(def);
    if (typeof x === "boolean") return x ? "1" : "0";
    const v = typeof x === "number" ? x : typeof x === "string" ? Number(x) : NaN;
    if (Number.isFinite(v)) return i32lit(v);
    return "nexora_rt_to_i32((float)(" + this.expr(x) + "))";
  }
  str(x: unknown): string {
    if (!exprRef(x)) return q(truncUtf8(String(x ?? "")));
    if (this.isStr(x)) return this.compile(x);
    return this.isInt(x) ? "nexora_rt_str_i32(" + this.int(x) + ")" : "nexora_rt_str_num((float)(" + this.compile(x) + "))";
  }
  compile(x: unknown): string {
    const n = this.node(x)!;
    const p = n.params ?? {};
    const t = n.targetObjectId as string | undefined;
    if (n.op === "sensor.read") {
      checkConstParams(n);
      const per = this.periph(t ?? p.periphId);
      if (per.kind !== "sensor") bad("sensor.read 需要 sensor 外设，" + per.id + " 是 " + per.kind);
      const drv = String(per.config.driver ?? "");
      const metric = String(p.metric ?? "temperature");
      if (!Object.prototype.hasOwnProperty.call(SENSOR_DRIVERS, drv)) bad("传感器 " + per.id + " 的 config.driver 无效：" + (drv || "（未设置）") + "，可选 " + Object.keys(SENSOR_DRIVERS).join("/"));
      if (!SENSOR_DRIVERS[drv].includes(metric)) bad("驱动 " + drv + " 不支持测量量 " + metric);
      this.emitted.push(n.id);
      const gpio = this.macro(per);
      if (drv === "ds18b20") return "nexora_bsp_sensor_read_ds18b20(" + gpio + ")";
      return "nexora_bsp_sensor_read_dht(" + gpio + ", " + (drv === "dht22" ? "true" : "false") + ", " + (metric === "humidity" ? "true" : "false") + ")";
    }
    checkConstParams(n);
    if (!SUPPORTED_IR_EXPRS.includes(n.op)) unsupported("代码生成器不支持表达式操作 " + n.op);
    if (++this.exprDepth > 64) { this.exprDepth = 0; bad("表达式嵌套过深或存在环"); }
    try {
      this.emitted.push(n.id);
      const N = (k: string) => "(float)(" + this.expr(p[k], 0) + ")";
      const B = (k: string) => (this.isBool(p[k]) ? this.compile(p[k]) : "((" + this.expr(p[k], 0) + ") != 0)");
      const arith: Record<string, [string, string]> = { "expr.add": ["+", "iadd"], "expr.sub": ["-", "isub"], "expr.mul": ["*", "imul"] };
      if (arith[n.op]) {
        const [o, fn] = arith[n.op];
        return this.intPath(n) ? "nexora_rt_" + fn + "(" + this.int(p.left) + ", " + this.int(p.right) + ")" : "(" + N("left") + " " + o + " " + N("right") + ")";
      }
      const cmp: Record<string, string> = { "expr.gt": ">", "expr.lt": "<", "expr.eq": "==" };
      if (cmp[n.op]) {
        if (n.op === "expr.eq" && (this.isStr(p.left) || this.isStr(p.right))) return "(strcmp(" + this.str(p.left) + ", " + this.str(p.right) + ") == 0)";
        if (this.isInt(p.left) && this.isInt(p.right)) return "(" + this.int(p.left) + " " + cmp[n.op] + " " + this.int(p.right) + ")";
        return "(" + N("left") + " " + cmp[n.op] + " " + N("right") + ")";
      }
      switch (n.op) {
        case "var.get": return this.v(t ?? p.varId).cSymbol;
        case "expr.div": return "nexora_rt_safe_div(" + N("left") + ", " + N("right") + ")";
        case "expr.mod": return "nexora_rt_mod(" + N("left") + ", " + N("right") + ")";
        case "expr.random": return "nexora_rt_random(" + N("left") + ", " + N("right") + ")";
        case "expr.and": return "(" + B("left") + " && " + B("right") + ")";
        case "expr.or": return "(" + B("left") + " || " + B("right") + ")";
        case "expr.not": return "(!" + B("operand") + ")";
        case "expr.concat": return "nexora_rt_concat(" + this.str(p.left) + ", " + this.str(p.right) + ")";
        case "expr.length": return "nexora_rt_strlen(" + this.str(p.value) + ")";
        case "expr.round": return "nexora_rt_to_i32(floorf(" + N("value") + " + 0.5f))";
        case "expr.math": {
          const f = String(p.func ?? "abs");
          return Object.prototype.hasOwnProperty.call(MATH, f) ? MATH[f](N("value")) : bad("不支持的数学函数 " + f);
        }
        case "gpio.read": return "nexora_bsp_gpio_read(" + this.gpio(t ?? p.pinId) + ")";
        case "adc.read": {
          const g = this.gpio(t ?? p.pinId);
          const unit = p.unit ?? "raw";
          if (unit !== "raw" && unit !== "mv") bad("不支持的 ADC 单位 " + String(unit));
          return (unit === "mv" ? "nexora_bsp_adc_read_mv(" : "nexora_bsp_adc_read(") + g + ")";
        }
        case "ui.is_page": return "(lv_screen_active() == " + this.page(t ?? p.pageId) + ")";
        case "timer.millis": return "nexora_rt_timer_ms()";
        case "sensor.chip_temp": return "nexora_bsp_sensor_read_chip_temp()";
        case "uart.received_line": return "s_nx_uart_line";
        case "fn.arg": {
          const argName = S(p.name) ?? bad("fn.arg 缺少形参名");
          return this.fnParams.get(argName) ?? bad("找不到函数形参 " + argName + "（fn.arg 只能在自定义函数内使用）");
        }
        case "ui.get_value": {
          const id = t ?? p.widgetId;
          const w = this.widget(id);
          const b = this.bound(id, ["value", "checked", "on", "text", "selectedIndex"]);
          if (b) return b.v.cSymbol;
          return (this.isStr(x) ? "nexora_ui_get_text(" : "nexora_ui_get_value(") + w + ")";
        }
      }
      return bad("无法生成表达式 " + n.op);
    } finally { this.exprDepth = Math.max(0, this.exprDepth - 1); }
  }
  vars = new Map<string, ProjectVariable>();
  nodes = new Map<string, IrNode>();
  blocks = new Map<string, string>();
  widgets = new Map<string, string>();
  pages = new Set<string>();
  emitted: IrNodeId[] = [];
  stack = new Set<string>();
  /** 可调速电机：外设 id → 状态变量前缀 */
  motors = new Map<string, string>();
  stopAll = false;
  loopDepth = 0;
  inFn = false;
  fnParams = new Map<string, string>();
  fns = new Map<string, CustomFnMeta>();
  tmp = 0;
  constructor(readonly project: NexoraProject, readonly sb: MappedCodeBuilder, readonly diags: ProjectDiagnostic[]) {
    for (const v of project.logic.variables) this.vars.set(v.id, v);
    for (const n of project.logic.ir.nodes) this.nodes.set(n.id, n);
    for (const s of project.logic.ir.sourceMap ?? []) if (s.blockId) this.blocks.set(s.irNodeId, s.blockId);
    for (const p of project.ui.pages) {
      this.pages.add(p.id);
      for (const w of p.widgets) this.widgets.set(w.id, w.type);
    }
  }
  findVar(id: unknown): ProjectVariable | undefined {
    const k = S(id);
    if (!k) return undefined;
    return this.vars.get(k) ?? [...this.vars.values()].find((v) => v.cSymbol === k);
  }
  v(id: unknown): ProjectVariable { return this.findVar(id) ?? bad("找不到变量 " + String(id)); }
  num(id: unknown): ProjectVariable {
    const v = this.v(id);
    return v.type === "string" ? bad("变量 " + v.id + " 是字符串，不能用于数值运算") : v;
  }
  widget(id: unknown): string { const k = S(id); return k && this.widgets.has(k) ? uiSymbol(k) : bad("找不到控件 " + String(id)); }
  page(id: unknown): string { const k = S(id); return k && this.pages.has(k) ? uiSymbol(k) : bad("找不到页面 " + String(id)); }
  periph(id: unknown): PeripheralConfig {
    const p = this.project.hardware.peripherals.find((x) => x.id === id) ?? bad("找不到外设 " + String(id));
    if (!this.project.hardware.pins.some((x) => x.id === p.pinIds[0])) bad("外设 " + p.id + " 没有配置引脚");
    return p;
  }
  macro(p: PeripheralConfig) { return "NEXORA_PERIPH_" + sanitizeCIdentifier(p.id).toUpperCase() + "_GPIO"; }
  pin(id: unknown) {
    return this.project.hardware.pins.find((x) => x.id === id) ?? bad("找不到引脚 " + String(id));
  }
  gpio(id: unknown): string { return String(Math.trunc(this.pin(id).gpio)); }
  /** 只接受数字、布尔、变量和运算符的受限表达式，防止任意 C 注入。 */
  expr(src: unknown, def?: number): string {
    if (exprRef(src)) return this.isStr(src) ? "strtof(" + this.compile(src) + ", NULL)" : this.compile(src);
    if (src === undefined || src === null || src === "") return def === undefined ? bad("缺少表达式") : String(def);
    if (typeof src === "number") return Number.isFinite(src) ? String(src) : bad("非法数值");
    if (typeof src === "boolean") return String(src);
    if (typeof src !== "string") return bad("不支持的表达式类型");
    const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<=|>=|&&|\|\||[-+*/%<>!()]))/y;
    const s = src.trim();
    const out: string[] = [];
    let depth = 0;
    let prevOperand = false;
    while (re.lastIndex < s.length) {
      const m = re.exec(s);
      if (!m) return bad("不支持的表达式: " + s);
      const [, n, id, op] = m;
      if (n || id) {
        if (prevOperand) bad("表达式语法错误: " + s);
        out.push(n ?? (id === "true" || id === "false" ? id : this.num(id).cSymbol));
        prevOperand = true;
        continue;
      }
      if (op === "(") { if (prevOperand) bad("表达式语法错误: " + s); depth++; }
      else if (op === ")") { if (!prevOperand || --depth < 0) bad("表达式括号不匹配: " + s); }
      else if (op === "!") { if (prevOperand) bad("表达式语法错误: " + s); }
      else if (prevOperand) prevOperand = false;
      else if (op !== "-" && op !== "+") bad("表达式语法错误: " + s);
      out.push(op);
    }
    if (depth !== 0 || !prevOperand) bad("表达式不完整: " + s);
    return out.join(" ");
  }
  isBool(x: unknown): boolean {
    const n = this.node(x);
    if (!n) return false;
    if (n.op === "var.get") return this.v(n.targetObjectId ?? n.params?.varId).type === "bool";
    return ["gpio.read", "ui.is_page", "expr.gt", "expr.lt", "expr.eq", "expr.and", "expr.or", "expr.not"].includes(n.op);
  }
  bool(raw: unknown, def: boolean): string {
    if (exprRef(raw)) {
      if (this.isBool(raw)) return this.compile(raw);
      return "((" + this.expr(raw) + ") != 0)";
    }
    if (raw === undefined || raw === null) return String(def);
    if (typeof raw === "string" && !["", "0", "1", "true", "false"].includes(raw.trim().toLowerCase())) return "((" + this.expr(raw) + ") != 0)";
    return String(toBool(raw));
  }
  /** 赋给变量的 C 语句 */
  store(v: ProjectVariable, x: unknown, def = 0): string {
    const persist = v.persistent ? " " + nvsSaveFnSymbol(v) + "();" : "";
    if (v.type === "string") return "nexora_rt_strcpy(" + v.cSymbol + ", sizeof(" + v.cSymbol + "), " + this.str(x) + ");" + persist;
    if (v.type === "bool") return v.cSymbol + " = " + this.bool(x, def !== 0) + ";" + persist;
    if (v.type === "int32" || v.type === "enum") {
      if (!exprRef(x) && v.type === "enum" && typeof x === "string" && v.enumValues?.includes(x)) return v.cSymbol + " = " + v.enumValues.indexOf(x) + ";" + persist;
      return v.cSymbol + " = " + this.int(x, def) + ";" + persist;
    }
    if (!exprRef(x) && v.type === "color") return v.cSymbol + " = " + formatCInitialValue("color", x) + ";" + persist;
    return assign(v, this.expr(x, def)) + persist;
  }
}


interface ResolvedUartBus {
  uartNum: number;
  txGpio: number;
  rxGpio: number;
  baudRate: number;
}

function resolveUartBus(project: NexoraProject, busId: unknown): ResolvedUartBus {
  const k = S(busId);
  const bus = project.hardware.buses.find((b) => b.id === k && b.kind === "UART") ?? bad("找不到 UART 总线 " + String(busId));
  const hostStr = String(bus.host ?? "UART_NUM_1").toUpperCase();
  const uartNum = hostStr.includes("0") ? 0 : hostStr.includes("2") ? 2 : 1;
  const pinGpio = (id: unknown) => {
    const pin = project.hardware.pins.find((p) => p.id === id);
    return pin ? Math.trunc(pin.gpio) : -1;
  };
  const txId = S(bus.params?.txPinId) ?? bus.pinIds[0];
  const rxId = S(bus.params?.rxPinId) ?? bus.pinIds[1];
  const baudRate = Math.max(300, Math.round(toNumber(bus.params?.baudRate, 115200)));
  return { uartNum, txGpio: pinGpio(txId), rxGpio: pinGpio(rxId), baudRate };
}

interface CustomFnMeta {
  name: string;
  symbol: string;
  node: IrNode;
  params: string[];
  cParams: string[];
}

function assign(v: ProjectVariable, e: string): string {
  if (v.type === "bool") return v.cSymbol + " = (" + e + ") != 0;";
  if (/^-?\d{1,9}$/.test(e)) return v.cSymbol + " = " + e + ";";
  if (v.type === "int32" || v.type === "enum") return v.cSymbol + " = nexora_rt_to_i32((float)(" + e + "));";
  return v.cSymbol + " = (" + variableTypeToCType(v.type) + ")(" + e + ");";
}

function emitList(c: Ctx, ids: readonly string[], ind: string) {
  for (const id of ids) {
    const n = c.nodes.get(id);
    if (n) emitStmt(c, n, ind);
    else c.diags.push({ code: "CODEGEN_MISSING_IR_NODE", severity: "error", message: "IR 节点不存在: " + id, targetId: id, targetKind: "ir" });
  }
}

function branches(c: Ctx, n: IrNode): [string[], string[]] {
  const p = n.params ?? {};
  const arr = (x: unknown) => (Array.isArray(x) ? (x as string[]) : undefined);
  let t = arr(p.thenChildren);
  let f = arr(p.elseChildren);
  if (!t && !f) {
    const edges = c.project.logic.ir.edges ?? [];
    const bt = edges.find((e) => e.from === n.id && e.relation === "branch_true");
    const bf = edges.find((e) => e.from === n.id && e.relation === "branch_false");
    if (bt || bf) {
      t = bt ? followNext(c.project, bt.to) : [];
      f = bf ? followNext(c.project, bf.to) : [];
    }
  }
  return [t ?? (f ? (n.children ?? []).filter((x) => !f!.includes(x)) : n.children ?? []), f ?? []];
}

function emitStmt(c: Ctx, n: IrNode, ind: string) {
  const blockId = c.blocks.get(n.id);
  const target = n.targetObjectId as string | undefined;
  c.emitted.push(n.id);
  c.sb.block({
    irNodeId: n.id, blockId,
    widgetId: target && c.widgets.has(target) ? target : undefined,
    peripheralId: target?.startsWith("periph_") ? target : undefined,
  }, () => {
    try {
      if (c.stack.has(n.id)) bad("IR 子节点存在环");
      c.stack.add(n.id);
      try { emitBody(c, n, ind); } finally { c.stack.delete(n.id); }
    } catch (e) {
      if (!(e instanceof IrError)) throw e;
      c.diags.push({
        code: e.code, severity: "error",
        message: e.message + "（IR " + n.id + (blockId ? "，积木 " + blockId : "") + "）",
        targetId: blockId ?? n.id, targetKind: blockId ? "block" : "ir", path: "logic.ir.nodes." + n.id,
      });
      c.sb.line(ind + "/* [codegen error] " + sanitizeCComment(n.op + " " + n.id) + " */");
    }
  });
}

/** 电机方向脚：config.directionPinId，或第二个输出引脚。 */
function motorDirPin(project: NexoraProject, per: PeripheralConfig) {
  const id = S(per.config.directionPinId) ?? per.pinIds[1];
  const pin = project.hardware.pins.find((x) => x.id === id);
  return pin && (pin.mode === "output" || pin.mode === "input_output") ? pin : undefined;
}

function emitBody(c: Ctx, n: IrNode, ind: string) {
  const p = n.params ?? {};
  const t = n.targetObjectId as string | undefined;
  const out = (s: string) => c.sb.line(ind + s);
  const op = n.kind === "custom_code" ? "raw_c" : n.op;
  if (SUPPORTED_IR_EXPRS.includes(op)) bad(op + " 是表达式，不能作为语句使用");
  if (!isSupportedIrOp(op)) unsupported("代码生成器不支持 IR 操作 " + n.op);
  checkConstParams(n);
  const W = () => c.widget(t ?? p.widgetId);
  const V = () => c.v(t ?? p.varId);
  const P = (...kinds: string[]) => {
    const per = c.periph(t ?? p.periphId);
    return kinds.includes(per.kind) ? per : bad(op + " 需要 " + kinds.join("/") + " 外设，" + per.id + " 是 " + per.kind);
  };
  const cond = () => c.expr(p.condition ?? "false");
  const kids = Array.isArray(p.body) ? (p.body as string[]) : n.children ?? [];
  const guard = () => { if (c.stopAll) out("if (s_nx_stopped) return;"); };
  const body = (head: string, yieldEach = false) => {
    out(head + " {");
    if (c.stopAll) out("    if (s_nx_stopped) return;");
    c.loopDepth++;
    emitList(c, kids, ind + "    ");
    if (yieldEach) out("    nexora_rt_yield();");
    c.loopDepth--;
    out("}");
  };
  const write = (per: PeripheralConfig, e: string) =>
    out("nexora_bsp_gpio_write(" + c.macro(per) + ", " + (per.config.activeHigh === false ? "!(" + e + ")" : e) + ");");
  const pct = (e: string) => "nx_clamp(" + e + ", 0, 100)";
  // Q5：写已绑定的控件时写回变量
  const boundTarget = (props: string[]) => {
    const r = c.bound(t ?? p.widgetId, props);
    if (r && (r.b.format || (r.b.transform && Object.keys(r.b.transform).length))) bad("控件绑定带有 format/transform，请直接修改变量 " + r.v.id);
    return r?.v;
  };

  switch (op) {
    case "raw_c":
      for (const l of String(n.rawCode ?? p.rawCode ?? "").split("\n")) out(l);
      return;
    case "config.display_spi": return out("/* config.display_spi: 以 hardware.display 为准 */");
    case "fn.define": return out("/* fn.define: 已在文件顶层生成静态函数 */");
    case "uart.send": {
      const bus = resolveUartBus(c.project, t ?? p.busId);
      return out("nexora_bsp_uart_send(" + bus.uartNum + ", " + bus.txGpio + ", " + bus.rxGpio + ", " + bus.baudRate + ", " + c.str(p.payload) + ");");
    }
    case "fn.call": {
      const fnName = S(p.name) ?? bad("fn.call 缺少函数名");
      const meta = c.fns.get(fnName) ?? bad("找不到自定义函数 " + fnName);
      const rawArgs = Array.isArray(p.args) ? (p.args as unknown[]) : [];
      const callArgs = meta.params.map((_, idx) => "(float)(" + (idx < rawArgs.length ? c.expr(rawArgs[idx], 0) : "0") + ")");
      return out(meta.symbol + "(" + callArgs.join(", ") + ");");
    }
    case "fn.call_c": {
      const cName = S(p.name) ?? bad("fn.call_c 缺少 C 函数名");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(cName)) bad("非法 C 函数名 " + cName);
      return out(cName + "();");
    }
    case "fn.return": {
      if (!c.inFn) bad("fn.return 只能在自定义函数内使用");
      const hasVal = p.value !== undefined && p.value !== null && p.value !== "";
      return out("return " + (hasVal ? "(float)(" + c.expr(p.value, 0) + ")" : "0.0f") + ";");
    }
    case "ctrl.repeat_until": return body("while (!((" + cond() + ") != 0))", true);
    case "ctrl.wait_until":
      out("while (!((" + cond() + ") != 0)) { nexora_rt_delay_ms(10);" + (c.stopAll ? " if (s_nx_stopped) return;" : "") + " }");
      return;
    case "ctrl.stop": {
      const scope = p.scope ?? "all";
      if (scope === "all") return out("{ s_nx_stopped = true; return; }");
      if (scope !== "this script") bad("不支持的停止范围 " + String(scope));
      return out("return;");
    }
    case "timer.reset": return out("nexora_rt_timer_reset();");
    case "event.emit":
      for (const h of c.messages.get(String(p.message ?? "")) ?? []) out("lv_async_call(" + h + "_async, NULL);");
      return;
    case "event.emit_wait":
      for (const h of c.messages.get(String(p.message ?? "")) ?? []) out(h + "(NULL);");
      return guard();
    case "ctrl.if": {
      const k = cond();
      const [a, b] = branches(c, n);
      out("if (" + k + ") {");
      emitList(c, a, ind + "    ");
      if (b.length) { out("} else {"); emitList(c, b, ind + "    "); }
      out("}");
      return;
    }
    case "ctrl.forever": return body("while (true)", true);
    case "ctrl.repeat": {
      const i = "_nx_i" + c.tmp++;
      return body("for (int32_t " + i + " = 0, " + i + "_n = " + c.int(p.times, 10) + "; " + i + " < " + i + "_n; " + i + "++)", true);
    }
    case "ctrl.delay_ms":
      out("nexora_rt_delay_ms((uint32_t)nx_clamp(" + c.expr(p.ms, 1000) + ", 0, 86400000));");
      return guard();
    case "ctrl.break":
      if (!c.loopDepth) bad(op + " 只能在循环内使用");
      return out("break;");
    case "var.set": return out(c.store(V(), p.value));
    case "var.change": {
      const v = c.num(t ?? p.varId);
      const persist = v.persistent ? " " + nvsSaveFnSymbol(v) + "();" : "";
      if (v.type === "int32" || v.type === "enum") return out(v.cSymbol + " = nexora_rt_iadd(" + v.cSymbol + ", " + c.int(p.delta, 1) + ");" + persist);
      return out(assign(v, v.cSymbol + " + (" + c.expr(p.delta, 1) + ")") + persist);
    }
    case "ui.set_text": {
      const w = W();
      const bv = boundTarget(["text"]);
      return out(bv ? c.store(bv, p.text) : "nexora_ui_set_text(" + w + ", " + c.str(p.text) + ");");
    }
    case "ui.set_value": {
      const w = W();
      const bv = boundTarget(["value", "checked", "on", "selectedIndex"]);
      return out(bv ? c.store(c.num(bv.id), p.value) : "nexora_ui_set_value(" + w + ", " + c.int(p.value) + ");");
    }
    case "ui.set_visible": return out("nexora_ui_set_visible(" + W() + ", " + c.bool(p.visible, true) + ");");
    case "ui.set_enabled": return out("nexora_ui_set_enabled(" + W() + ", " + c.bool(p.enabled, true) + ");");
    case "ui.set_style": {
      const w = W();
      const prop = String(p.property ?? "backgroundColor");
      const fn = prop === "textColor" ? "nexora_ui_set_text_color" : prop === "backgroundColor" ? "nexora_ui_set_bg_color" : bad("不支持的样式属性 " + prop);
      const col = exprRef(p.value) ? "(uint32_t)(" + c.expr(p.value) + ")" : hexColorToRgb24(S(p.value), "") || bad("非法颜色 " + String(p.value));
      return out(fn + "(" + w + ", " + col + ");");
    }
    case "ui.navigate":
      out("nexora_ui_switch_page(" + c.page(t ?? p.pageId) + ");");
      return guard();
    case "gpio.write": return out("nexora_bsp_gpio_write(" + c.gpio(t ?? p.pinId) + ", " + c.bool(p.level, true) + ");");
    case "gpio.toggle": { const g = c.gpio(t ?? p.pinId); return out("nexora_bsp_gpio_write(" + g + ", !nexora_bsp_gpio_read(" + g + "));"); }
    case "pwm.set_duty": {
      const pin = c.pin(t ?? p.pinId);
      const cfg = resolvePwmConfig(c.project, pin.id);
      return out("nexora_bsp_pwm_set_ex(" + c.gpio(pin.id) + ", " + cfg.freqHz + ", " + cfg.resolutionBits + ", (uint32_t)(" + pct(c.expr(p.dutyPercent, 50)) + " * 10));");
    }
    case "device.led": return write(P("led", "gpio_output", "custom"), c.bool(p.on, true));
    case "device.relay": return write(P("relay", "gpio_output"), c.bool(p.closed, true));
    case "device.motor_power": {
      const per = P("motor");
      const e = c.bool(p.on, true);
      const m = c.motors.get(per.id);
      return m ? out("{ " + m + "_on = " + e + "; " + m + "_apply(); }") : write(per, e);
    }
    case "device.motor": {
      const per = P("motor");
      const m = c.motors.get(per.id) ?? bad("电机 " + per.id + " 不支持调速（主引脚需为 pwm 模式）");
      const dir = p.direction ?? "forward";
      if (dir !== "forward" && dir !== "reverse") bad("不支持的电机方向 " + String(dir));
      const dp = motorDirPin(c.project, per);
      if (dir === "reverse" && !dp) bad("电机 " + per.id + " 不支持反转（未配置方向引脚）");
      return out("{ " + m + "_speed = (uint32_t)(" + pct(c.expr(p.speed, 50)) + " * 10); " + (dp ? m + "_rev = " + (dir === "reverse") + "; " : "") + m + "_apply(); }");
    }
    case "device.buzzer": {
      const per = P("buzzer", "gpio_output", "pwm", "custom");
      const g = c.macro(per);
      const wait = "nexora_rt_delay_ms((uint32_t)nx_clamp(" + c.expr(p.durationMs, 200) + ", 0, 600000));";
      if (per.config.active === true) { write(per, "true"); out(wait); write(per, "false"); return guard(); }
      out("{ uint32_t _nx_hz = (uint32_t)nx_clamp(" + c.expr(p.freqHz, 2000) + ", 20, 20000); nexora_bsp_pwm_set(" + g + ", _nx_hz, 500); " + wait + " nexora_bsp_pwm_set(" + g + ", _nx_hz, 0); }");
      return guard();
    }
    case "device.servo":
      // 50Hz：0.5ms–2.5ms 对应千分之 25–125
      return out("nexora_bsp_pwm_set(" + c.macro(P("servo", "pwm", "custom")) + ", 50, (uint32_t)(25 + nx_clamp(" + c.expr(p.angle, 90) + ", 0, 180) * 100 / 180));");
    case "device.backlight":
      if (!c.project.hardware.display.spi?.pins.bl) bad("屏幕未配置背光引脚");
      return out("nexora_bsp_pwm_set_duty(NEXORA_DISP_PIN_BL, (uint32_t)" + pct(c.expr(p.brightness, 80)) + ");");
    case "log.print": return out("nexora_rt_print(" + c.str(p.text) + ");");
    case "log.print_var": {
      const v = V();
      return out('{ char buf[192]; snprintf(buf, sizeof(buf), ' + q(truncUtf8(v.name).slice(0, 40).replace(/%/g, "%%") + "=" + bindingFormat(v)) + ", " + fmtArg(v) + "); nexora_rt_print(buf); }");
    }
  }
}

/** 按字符边界截断到 128 字节。 */
function truncUtf8(s: string): string {
  const enc = new TextEncoder();
  const chars = Array.from(s);
  let n = 0;
  let i = 0;
  for (; i < chars.length; i++) {
    n += enc.encode(chars[i]).length;
    if (n > STR_MAX) break;
  }
  return chars.slice(0, i).join("");
}

function initValue(v: ProjectVariable): string {
  if (v.type === "enum" && typeof v.initialValue === "string") {
    const i = v.enumValues?.indexOf(v.initialValue) ?? -1;
    if (i >= 0) return String(i);
  }
  if (v.type === "int32") return i32lit(toNumber(v.initialValue));
  if (v.type === "string") return formatCInitialValue("string", truncUtf8(String(v.initialValue ?? "")));
  return formatCInitialValue(v.type, v.initialValue);
}

function emitBindings(c: Ctx): { code: string[]; attach: string[]; pre: Map<string, string[]> } {
  const code: string[] = [];
  const attach: string[] = [];
  const pre = new Map<string, string[]>();
  const refresh: string[] = [];
  let i = 0;
  for (const page of c.project.ui.pages) for (const w of page.widgets) for (const b of (w.bindings ?? []) as CodegenBinding[]) {
    const v = c.findVar(b.variableId);
    const prop = b.property.replace(/^(props|style)\./, "");
    const warn = (m: string) => c.diags.push({ code: "CODEGEN_UNSUPPORTED_BINDING", severity: "warning", message: "控件 " + w.id + " 的绑定 " + b.property + "：" + m, targetId: w.id, targetKind: "widget" });
    if (!v) { warn("变量不存在"); continue; }
    const sym = uiSymbol(w.id);
    const id = i++;
    const tr = b.transform ?? {};
    let e = v.cSymbol;
    if (v.type !== "string") {
      if (tr.scale !== undefined) e = "((" + e + ") * " + formatCInitialValue("float32", tr.scale) + ")";
      if (tr.offset !== undefined) e = "((" + e + ") + " + formatCInitialValue("float32", tr.offset) + ")";
      if (tr.invert) e = "!(" + e + ")";
    }
    const truthy = v.type === "string" ? v.cSymbol + "[0] != 0" : "(" + e + ") != 0";
    let apply: string | undefined;
    let writable = false;
    switch (prop) {
      case "text":
        if (v.type === "string" && !b.format) apply = "nexora_ui_set_text(" + sym + ", " + v.cSymbol + ");";
        else apply = "{ char buf[NEXORA_RT_STR_CAP]; snprintf(buf, sizeof(buf), " + q(bindingFormat(v, b.format)) + ", " + fmtArg(v, e) + "); nexora_ui_set_text(" + sym + ", buf); }";
        break;
      case "value": case "selectedIndex":
        if (v.type !== "string") { apply = "nexora_ui_set_value(" + sym + ", (int32_t)(" + e + "));"; writable = true; }
        break;
      case "checked": case "on":
        apply = "nexora_ui_set_checked(" + sym + ", " + truthy + ");"; writable = v.type !== "string"; break;
      case "visible": apply = "nexora_ui_set_visible(" + sym + ", " + truthy + ");"; break;
      case "disabled": apply = "nexora_ui_set_enabled(" + sym + ", !(" + truthy + "));"; break;
      case "backgroundColor": case "color": case "textColor":
        if (v.type !== "string") apply = (prop === "textColor" ? "nexora_ui_set_text_color(" : "nexora_ui_set_bg_color(") + sym + ", (uint32_t)(" + e + "));";
        break;
    }
    if (!apply) { warn("属性或变量类型不受支持"); continue; }
    if (b.direction !== "write") {
      const cache = "s_nx_bind" + id;
      if (v.type === "string") {
        code.push("static char " + cache + "[NEXORA_RT_STR_CAP];");
        refresh.push("if (force || strcmp(" + cache + ", " + v.cSymbol + ") != 0) { memcpy(" + cache + ", " + v.cSymbol + ", sizeof(" + cache + ")); " + apply + " }");
      } else {
        code.push("static " + variableTypeToCType(v.type) + " " + cache + ";");
        refresh.push("if (force || " + cache + " != " + v.cSymbol + ") { " + cache + " = " + v.cSymbol + "; " + apply + " }");
      }
    }
    if (b.direction !== "read") {
      if (!writable) { warn("该属性不支持写回"); continue; }
      let r = "(float)nexora_ui_get_value(" + sym + ")";
      if (tr.invert) r = "!(" + r + ")";
      if (tr.offset !== undefined) r = "((" + r + ") - " + formatCInitialValue("float32", tr.offset) + ")";
      if (tr.scale !== undefined) r = "nexora_rt_safe_div(" + r + ", " + formatCInitialValue("float32", tr.scale) + ")";
      code.push("static void nx_writeback" + id + "(lv_event_t *e) { (void)e; " + assign(v, r) + (v.persistent ? " " + nvsSaveFnSymbol(v) + "();" : "") + " }");
      attach.push("lv_obj_add_event_cb(" + sym + ", nx_writeback" + id + ", LV_EVENT_VALUE_CHANGED, NULL);");
      pre.set(w.id, [...(pre.get(w.id) ?? []), "nx_writeback" + id + "(e);"]);
    }
  }
  code.push("void nexora_logic_sync_bindings(bool force) {", "    (void)force;", ...refresh.map((l) => "    " + l), "}");
  return { code, attach, pre };
}


const BLOCKING_IR_OPS = new Set([
  "ctrl.forever",
  "ctrl.repeat_until",
  "ctrl.wait_until",
  "ctrl.delay_ms",
  "device.buzzer",
  "ctrl.repeat",
]);

function isSubtreeBlocking(
  project: NexoraProject,
  nodes: Map<string, IrNode>,
  fns: Map<string, CustomFnMeta>,
  rootId: string | undefined,
  visited = new Set<string>()
): boolean {
  if (!rootId || visited.has(rootId)) return false;
  visited.add(rootId);
  const n = nodes.get(rootId);
  if (!n) return false;
  if (BLOCKING_IR_OPS.has(n.op)) return true;
  if (n.op === "fn.call") {
    const fnName = S(n.params?.name);
    const meta = fnName ? fns.get(fnName) : undefined;
    if (meta) {
      const fnKids = Array.isArray(meta.node.params?.body) ? (meta.node.params?.body as string[]) : childIds(project, meta.node);
      for (const kid of fnKids) {
        if (isSubtreeBlocking(project, nodes, fns, kid, visited)) return true;
      }
    }
  }
  const p = n.params ?? {};
  const listFields = [p.body, p.thenChildren, p.elseChildren, n.children];
  for (const field of listFields) {
    if (Array.isArray(field)) {
      for (const cid of field) {
        if (typeof cid === "string" && isSubtreeBlocking(project, nodes, fns, cid, visited)) return true;
      }
    }
  }
  for (const cid of childIds(project, n)) {
    if (isSubtreeBlocking(project, nodes, fns, cid, visited)) return true;
  }
  return false;
}

function nvsKeyForVar(v: ProjectVariable, index: number): string {
  // ESP-IDF NVS key 最长 15 字节
  const base = sanitizeCIdentifier(v.cSymbol).slice(0, 10);
  return ("nv" + index + "_" + base).slice(0, 15);
}

function nvsSaveFnSymbol(v: ProjectVariable): string {
  return "nexora_nvs_save_" + v.cSymbol;
}

function emitNvsPersistenceHelpers(sb: MappedCodeBuilder, persistentVars: ProjectVariable[]): void {
  if (persistentVars.length === 0) return;
  sb.line('#define NEXORA_NVS_NAMESPACE "nexora_vars"');
  sb.line("");
  for (const v of persistentVars) {
    if (v.type === "string") {
      sb.line("static char s_nvs_prev_" + v.cSymbol + "[NEXORA_STR_CAP];");
    } else {
      sb.line("static " + variableTypeToCType(v.type) + " s_nvs_prev_" + v.cSymbol + ";");
    }
  }
  sb.line("");
  for (let i = 0; i < persistentVars.length; i++) {
    const v = persistentVars[i];
    const key = nvsKeyForVar(v, i);
    const prev = "s_nvs_prev_" + v.cSymbol;
    sb.line("__attribute__((unused)) static void " + nvsSaveFnSymbol(v) + "(void) {");
    if (v.type === "string") {
      sb.line("    if (strcmp(" + prev + ", " + v.cSymbol + ") == 0) return;");
    } else {
      sb.line("    if (" + prev + " == " + v.cSymbol + ") return;");
    }
    sb.line("    nvs_handle_t h = 0;");
    sb.line('    if (nvs_open(NEXORA_NVS_NAMESPACE, NVS_READWRITE, &h) != ESP_OK) return;');
    if (v.type === "bool") {
      sb.line('    if (nvs_set_u8(h, "' + key + '", ' + v.cSymbol + " ? 1U : 0U) == ESP_OK && nvs_commit(h) == ESP_OK) {");
      sb.line("        " + prev + " = " + v.cSymbol + ";");
      sb.line("    }");
    } else if (v.type === "int32" || v.type === "enum") {
      sb.line('    if (nvs_set_i32(h, "' + key + '", ' + v.cSymbol + ") == ESP_OK && nvs_commit(h) == ESP_OK) {");
      sb.line("        " + prev + " = " + v.cSymbol + ";");
      sb.line("    }");
    } else if (v.type === "color") {
      sb.line('    if (nvs_set_u32(h, "' + key + '", ' + v.cSymbol + ") == ESP_OK && nvs_commit(h) == ESP_OK) {");
      sb.line("        " + prev + " = " + v.cSymbol + ";");
      sb.line("    }");
    } else if (v.type === "float32") {
      sb.line("    uint32_t bits = 0;");
      sb.line("    memcpy(&bits, &" + v.cSymbol + ", sizeof(bits));");
      sb.line('    if (nvs_set_u32(h, "' + key + '", bits) == ESP_OK && nvs_commit(h) == ESP_OK) {');
      sb.line("        " + prev + " = " + v.cSymbol + ";");
      sb.line("    }");
    } else if (v.type === "string") {
      sb.line('    if (nvs_set_str(h, "' + key + '", ' + v.cSymbol + ") == ESP_OK && nvs_commit(h) == ESP_OK) {");
      sb.line("        memcpy(" + prev + ", " + v.cSymbol + ", sizeof(" + prev + "));");
      sb.line("    }");
    }
    sb.line("    nvs_close(h);");
    sb.line("}");
  }
  sb.line("");
  sb.line("void nexora_vars_load_nvs(void) {");
  sb.line("    nvs_handle_t h = 0;");
  sb.line('    if (nvs_open(NEXORA_NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {');
  for (let i = 0; i < persistentVars.length; i++) {
    const v = persistentVars[i];
    const key = nvsKeyForVar(v, i);
    if (v.type === "bool") {
      sb.line('        { uint8_t val = 0; if (nvs_get_u8(h, "' + key + '", &val) == ESP_OK) ' + v.cSymbol + " = (val != 0); }");
    } else if (v.type === "int32" || v.type === "enum") {
      sb.line('        { int32_t val = 0; if (nvs_get_i32(h, "' + key + '", &val) == ESP_OK) ' + v.cSymbol + " = val; }");
    } else if (v.type === "color") {
      sb.line('        { uint32_t val = 0; if (nvs_get_u32(h, "' + key + '", &val) == ESP_OK) ' + v.cSymbol + " = val; }");
    } else if (v.type === "float32") {
      sb.line('        { uint32_t bits = 0; if (nvs_get_u32(h, "' + key + '", &bits) == ESP_OK) memcpy(&' + v.cSymbol + ", &bits, sizeof(float)); }");
    } else if (v.type === "string") {
      sb.line('        { size_t len = sizeof(' + v.cSymbol + '); if (nvs_get_str(h, "' + key + '", ' + v.cSymbol + ", &len) == ESP_OK) " + v.cSymbol + "[sizeof(" + v.cSymbol + ") - 1] = 0; }");
    }
  }
  sb.line("        nvs_close(h);");
  sb.line("    }");
  for (const v of persistentVars) {
    const prev = "s_nvs_prev_" + v.cSymbol;
    if (v.type === "string") {
      sb.line("    memcpy(" + prev + ", " + v.cSymbol + ", sizeof(" + prev + "));");
    } else {
      sb.line("    " + prev + " = " + v.cSymbol + ";");
    }
  }
  sb.line("}");
  sb.line("");
  sb.line("void nexora_vars_save_nvs(void) {");
  for (const v of persistentVars) {
    sb.line("    " + nvsSaveFnSymbol(v) + "();");
  }
  sb.line("}");
  sb.line("");
}

export function emitLogicComponent(project: NexoraProject, diagnostics: ProjectDiagnostic[] = []): EmittedFile[] {
  const persistentVars = project.logic.variables.filter((v) => v.persistent);
  const logicRequires = ["nexora_rt", "nexora_drivers", "nexora_bsp", "nexora_ui", ...(persistentVars.length > 0 ? ["nvs_flash"] : [])];
  const cmake = ["idf_component_register(", '    SRCS "nexora_logic.c"', '    INCLUDE_DIRS "include"', "    REQUIRES " + logicRequires.join(" "), ")", ""].join("\n");
  const events = (project.logic.events as CodegenEvent[]).filter((e) => e.enabled);
  const decl = (v: ProjectVariable) => (v.type === "string" ? "char " + v.cSymbol + "[NEXORA_STR_CAP]" : variableTypeToCType(v.type) + " " + v.cSymbol);

  const headerPath = "firmware/components/nexora_logic/include/nexora_logic.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.raw('#pragma once\n#include <stdbool.h>\n#include <stdint.h>\n#include "lvgl.h"\n\n#define NEXORA_STR_CAP 129 /* 128 字节 + 结尾 0 */\n\n#ifdef __cplusplus\nextern "C" {\n#endif');
  hb.line("");
  for (const v of project.logic.variables) hb.line("extern " + decl(v) + ";");
  hb.line("");
  hb.line("void nexora_logic_init(void);");
  hb.line("void nexora_logic_poll(void);");
  hb.line("void nexora_logic_sync_bindings(bool force);");
  if (persistentVars.length > 0) {
    hb.line("void nexora_vars_load_nvs(void);");
    hb.line("void nexora_vars_save_nvs(void);");
  }
  for (const ev of events) hb.line("void " + handlerSymbol(ev.id) + "(lv_event_t *e);");
  hb.raw('\n#ifdef __cplusplus\n}\n#endif');
  const header = hb.build();

  const srcPath = "firmware/components/nexora_logic/nexora_logic.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.raw([
    '#include "nexora_logic.h"', '#include "nexora_bsp.h"', '#include "nexora_ui.h"', '#include "nexora_rt.h"', '#include "nexora_button.h"',
    ...(persistentVars.length > 0 ? ['#include "nvs.h"', '#include "nvs_flash.h"'] : []),
    "#include <math.h>", "#include <stdio.h>", "#include <stdlib.h>", "#include <string.h>", "",
    "__attribute__((unused)) static float nx_clamp(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }",

  ].join("\n"));
  sb.line("");
  for (const v of project.logic.variables) sb.line(decl(v) + " = " + initValue(v) + ";");
  sb.line("");
  emitNvsPersistenceHelpers(sb, persistentVars);

  const c = new Ctx(project, sb, diagnostics);
  c.stopAll = project.logic.ir.nodes.some((n) => n.op === "ctrl.stop" && (n.params?.scope ?? "all") === "all");
  if (c.stopAll) sb.line("static bool s_nx_stopped;");
  const usesUartRx = events.some((ev) => ev.eventType === "onUartReceive") || project.logic.ir.nodes.some((n) => n.op === "uart.received_line");
  if (usesUartRx) sb.line("static char s_nx_uart_line[NEXORA_STR_CAP];");

  // 外部 user/ C 函数前向声明（fn.call_c）
  const externCFns = new Set<string>();
  for (const node of project.logic.ir.nodes) {
    if (node.op === "fn.call_c") {
      const cName = S(node.params?.name);
      if (cName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(cName)) externCFns.add(cName);
    }
  }
  for (const cName of externCFns) sb.line("extern void " + cName + "(void);");

  // 自定义函数（fn.define）收集与前向声明
  const fnDefs: CustomFnMeta[] = [];
  for (const node of project.logic.ir.nodes) {
    if (node.op !== "fn.define") continue;
    const fnName = S(node.params?.name);
    if (!fnName) {
      diagnostics.push({ code: "CODEGEN_INVALID_IR_PARAM", severity: "error", message: "fn.define 缺少函数名（IR " + node.id + "）", targetId: node.id, targetKind: "ir" });
      continue;
    }
    const rawParams = Array.isArray(node.params?.params) ? (node.params?.params as unknown[]).map((x) => String(x)) : [];
    const cParams = rawParams.map((pname, idx) => "nx_arg_" + idx + "_" + sanitizeCIdentifier(pname));
    const symbol = "nx_fn_" + sanitizeCIdentifier(fnName) + "_" + fnDefs.length;
    const meta: CustomFnMeta = { name: fnName, symbol, node, params: rawParams, cParams };
    fnDefs.push(meta);
    c.fns.set(fnName, meta);
  }
  for (const meta of fnDefs) {
    const sig = meta.cParams.length ? meta.cParams.map((p) => "float " + p).join(", ") : "void";
    sb.line("__attribute__((unused)) static float " + meta.symbol + "(" + sig + ");");
  }
  for (const per of project.hardware.peripherals) {
    if (per.kind !== "motor" || project.hardware.pins.find((x) => x.id === per.pinIds[0])?.mode !== "pwm") continue;
    const m = "s_nx_motor" + c.motors.size;
    c.motors.set(per.id, m);
    const cfg = resolvePwmConfig(project, per.pinIds[0]);
    const dp = motorDirPin(project, per);
    const speed = Math.round(Math.min(100, Math.max(0, toNumber(per.config.defaultSpeed, 100))) * 10);
    sb.line("/* motor " + sanitizeCComment(per.id) + " */");
    sb.line("static bool " + m + "_on = " + (per.config.defaultState === true) + ";");
    sb.line("static uint32_t " + m + "_speed = " + speed + ";");
    if (dp) sb.line("static bool " + m + "_rev;");
    const duty = "(" + m + "_on ? " + m + "_speed : 0)";
    sb.line("__attribute__((unused)) static void " + m + "_apply(void) { " + (dp ? "nexora_bsp_gpio_write(" + Math.trunc(dp.gpio) + ", " + m + "_rev); " : "") +
      "nexora_bsp_pwm_set_ex(" + c.macro(per) + ", " + cfg.freqHz + ", " + cfg.resolutionBits + ", " + (per.config.activeHigh === false ? "1000 - " + duty : duty) + "); }");
  }
  for (const ev of events) if (ev.nxMessage !== undefined) sb.line("__attribute__((unused)) static void " + handlerSymbol(ev.id) + "_async(void *u) { (void)u; " + handlerSymbol(ev.id) + "(NULL); }");
  const bindings = emitBindings(c);
  for (const l of bindings.code) sb.line(l);
  sb.line("");

  // 生成自定义函数体
  for (const meta of fnDefs) {
    c.emitted.push(meta.node.id);
    const sig = meta.cParams.length ? meta.cParams.map((p) => "float " + p).join(", ") : "void";
    sb.line("__attribute__((unused)) static float " + meta.symbol + "(" + sig + ") {");
    for (const cp of meta.cParams) sb.line("    (void)" + cp + ";");
    const prevInFn = c.inFn;
    const prevParams = c.fnParams;
    c.inFn = true;
    c.fnParams = new Map<string, string>(meta.params.map((pn, i) => [pn, meta.cParams[i]]));
    const fnKids = Array.isArray(meta.node.params?.body) ? (meta.node.params?.body as string[]) : childIds(project, meta.node);
    emitList(c, fnKids, "    ");
    c.inFn = prevInFn;
    c.fnParams = prevParams;
    sb.line("    return 0.0f;");
    sb.line("}");
    sb.line("");
  }

  const init: string[] = [
    ...(persistentVars.length > 0 ? ["nexora_vars_load_nvs();"] : []),
    ...bindings.attach,
    "nexora_logic_sync_bindings(true);",
  ];
  const poll: string[] = [];
  let hasDebouncedButtons = false;

  const registerDebouncedButton = (
    cbPrefix: string,
    gpio: number,
    pull: "none" | "up" | "down",
    activeLow: boolean,
    debounceMs: number,
    onPressStmt: string | null,
    onReleaseStmt: string | null
  ) => {
    hasDebouncedButtons = true;
    const pressFn = onPressStmt ? cbPrefix + "_on_press" : "NULL";
    const relFn = onReleaseStmt ? cbPrefix + "_on_release" : "NULL";
    if (onPressStmt) {
      sb.line("static void " + pressFn + "(void *u) { (void)u; " + onPressStmt + " }");
    }
    if (onReleaseStmt) {
      sb.line("static void " + relFn + "(void *u) { (void)u; " + onReleaseStmt + " }");
    }
    init.push(
      "{ nexora_button_config_t _bcfg = { .gpio_num = " + gpio +
      ", .active_low = " + activeLow +
      ", .pull_up = " + (pull === "up") +
      ", .pull_down = " + (pull === "down") +
      ", .debounce_ms = " + Math.max(5, Math.min(1000, Math.round(debounceMs))) +
      ", .on_press = " + pressFn +
      ", .on_release = " + relFn +
      ", .user_data = NULL }; nexora_button_register(&_bcfg); }"
    );
  };

  for (const ev of events) if (ev.nxMessage !== undefined) c.messages.set(ev.nxMessage, [...(c.messages.get(ev.nxMessage) ?? []), handlerSymbol(ev.id)]);
  for (const ev of events) {
    const h = handlerSymbol(ev.id);
    const root = ev.irHandlerNodeId ? c.nodes.get(ev.irHandlerNodeId) : undefined;
    const blockId = (root ? c.blocks.get(root.id) : undefined) ?? eventBlockId(ev);
    if (root) c.emitted.push(root.id);
    const report = (code: string, severity: "error" | "warning", message: string) =>
      diagnostics.push({ code, severity, message, targetId: blockId ?? ev.id, targetKind: blockId ? "block" : "event" });

    const blocking = root ? isSubtreeBlocking(project, c.nodes, c.fns, root.id) : false;

    if (blocking && root) {
      sb.block({ irNodeId: root.id, blockId, widgetId: ev.sourceKind === "widget" ? ev.sourceId : undefined, symbol: h }, () => {
        sb.line("static bool s_nx_task_running_" + h + ";");
        sb.line("static void " + h + "_body(void) {");
        if (c.stopAll) sb.line("    if (s_nx_stopped) return;");
        emitList(c, childIds(project, root), "    ");
        sb.line("}");
        sb.line("static void " + h + "_worker(void *arg) {");
        sb.line("    (void)arg;");
        sb.line("    nexora_rt_ui_lock(-1);");
        sb.line("    " + h + "_body();");
        sb.line("    s_nx_task_running_" + h + " = false;");
        sb.line("    nexora_rt_ui_unlock();");
        sb.line("}");
        sb.line("void " + h + "(lv_event_t *e) {");
        sb.line("    (void)e;");
        if (c.stopAll) sb.line("    if (s_nx_stopped) return;");
        if (ev.sourceKind === "widget" && lvglEventEnum(ev.eventType) === "LV_EVENT_VALUE_CHANGED") {
          for (const l of bindings.pre.get(ev.sourceId ?? "") ?? []) sb.line("    if (e != NULL) " + l);
        }
        sb.line("    if (s_nx_task_running_" + h + ") return;");
        sb.line("    s_nx_task_running_" + h + " = true;");
        const taskName = "nx_" + sanitizeCIdentifier(ev.id).slice(0, 12);
        sb.line('    if (!nexora_rt_spawn_task("' + taskName + '", ' + h + "_worker, NULL, 4096, 3)) {");
        sb.line("        s_nx_task_running_" + h + " = false;");
        sb.line("    }");
        sb.line("}");
      });
    } else {
      sb.block({ irNodeId: root?.id, blockId, widgetId: ev.sourceKind === "widget" ? ev.sourceId : undefined, symbol: h }, () => {
        sb.line("void " + h + "(lv_event_t *e) {");
        sb.line("    (void)e;");
        if (c.stopAll) sb.line("    if (s_nx_stopped) return;");
        // 写回回调注册得比事件处理晚，这里先同步一次，保证脚本读到新值
        if (ev.sourceKind === "widget" && lvglEventEnum(ev.eventType) === "LV_EVENT_VALUE_CHANGED") {
          for (const l of bindings.pre.get(ev.sourceId ?? "") ?? []) sb.line("    if (e != NULL) " + l);
        }
        if (root) emitList(c, childIds(project, root), "    ");
        sb.line("}");
      });
    }
    sb.line("");

    const hasBody = !!root && childIds(project, root).length > 0;
    const resolvePinAndPeriph = (id?: string) => {
      const per = project.hardware.peripherals.find((x) => x.id === id);
      const pin = project.hardware.pins.find((x) => x.id === (per ? per.pinIds[0] : id));
      return { per, pin };
    };
    const edgeWatch = (gpio: number, pull: "none" | "up" | "down", edge: string, debounceMs: number) => {
      const activeLow = edge === "falling" || (edge === "both" && pull === "up");
      const onPress = h + "(NULL);";
      const onRelease = edge === "both" ? h + "(NULL);" : null;
      registerDebouncedButton("s_nx_btn_" + h, gpio, pull, activeLow, debounceMs, onPress, onRelease);
    };
    if (ev.eventType === "onBoot") init.push(h + "(NULL);");
    else if (ev.nxMessage !== undefined) continue;
    else if (ev.nxOnce) {
      sb.line("static void " + h + "_tick(lv_timer_t *t) { lv_timer_delete(t); " + h + "(NULL); }");
      init.push("lv_timer_create(" + h + "_tick, " + Math.max(1, Math.round(toNumber(ev.intervalMs, 1000))) + ", NULL);");
    }
    else if (ev.eventType === "onTimer") {
      const ms = Math.max(10, Math.round(toNumber(ev.intervalMs, 1000)));
      sb.line("static void " + h + "_tick(lv_timer_t *t) { (void)t; " + h + "(NULL); }");
      init.push("lv_timer_create(" + h + "_tick, " + ms + ", NULL);");
    } else if (ev.eventType === "onUartReceive") {
      try {
        const u = resolveUartBus(project, ev.sourceId);
        poll.push("if (nexora_bsp_uart_read_line(" + u.uartNum + ", " + u.txGpio + ", " + u.rxGpio + ", " + u.baudRate + ", s_nx_uart_line, sizeof(s_nx_uart_line))) { " + h + "(NULL); }");
      } catch (e) {
        report("CODEGEN_INVALID_IR_PARAM", "error", e instanceof Error ? e.message : String(e));
      }
    } else if (ev.eventType === "onGpioEdge") {
      const { per, pin } = resolvePinAndPeriph(ev.sourceId);
      if (pin) edgeWatch(pin.gpio, pin.pull, ev.nxEdge ?? (pin.pull === "up" ? "falling" : "rising"), toNumber(per?.config.debounceMs, 30));
      else report("CODEGEN_INVALID_IR_PARAM", "error", "GPIO 边沿事件 " + ev.id + " 找不到引脚");
    } else if ((ev.sourceKind === "widget" || ev.sourceKind === "page") && lvglEventEnum(ev.eventType)) {
      if (ev.sourceKind === "page" && ev.eventType !== "onPageExit") {
        const entry = project.ui.pages.find((p) => p.isEntryPage) ?? project.ui.pages[0];
        // 入口页在逻辑初始化前已加载，补发一次
        if (entry?.id === ev.sourceId) init.push(h + "(NULL);");
      }
      if (ev.sourceKind === "widget" && !project.hardware.display.touch?.enabled) {
        const { per, pin } = resolvePinAndPeriph(ev.fallbackPinId);
        if (pin) edgeWatch(pin.gpio, pin.pull, pin.pull === "up" ? "falling" : "rising", toNumber(per?.config.debounceMs, 30));
        else report("CODEGEN_NO_TOUCH_INPUT", "warning", "事件「" + ev.name + "」依赖屏幕触摸，但未启用触摸，真机上无法触发");
      }
    } else if (hasBody) {
      report("CODEGEN_UNSUPPORTED_EVENT", "error", "代码生成器不支持事件类型 " + ev.eventType + "（" + ev.id + "）");
    }
  }

  // 实体 GPIO 按键外设直接绑定（支持触发控件点击事件或页面切换）
  const sortedPages = [...project.ui.pages].sort((a, b) => a.order - b.order);
  for (const per of project.hardware.peripherals) {
    if (per.kind !== "gpio_input") continue;
    const pin = project.hardware.pins.find((x) => x.id === per.pinIds[0]);
    if (!pin) continue;
    const cfg = per.config ?? {};
    const targetWidgetId = S(cfg.targetWidgetId);
    const targetPageId = S(cfg.targetPageId);
    const action = S(cfg.action);
    const activeLow = cfg.activeLow === true || (cfg.activeLow !== false && (cfg.activeHigh === false || pin.pull === "up"));
    const debounceMs = toNumber(cfg.debounceMs, 30);
    const cbPrefix = "s_nx_pbtn_" + sanitizeCIdentifier(per.id);
    if (targetWidgetId && c.widgets.has(targetWidgetId)) {
      registerDebouncedButton(
        cbPrefix,
        pin.gpio,
        pin.pull,
        activeLow,
        debounceMs,
        "lv_obj_send_event(" + uiSymbol(targetWidgetId) + ", LV_EVENT_CLICKED, NULL);",
        null
      );
    } else if (targetPageId && c.pages.has(targetPageId)) {
      registerDebouncedButton(
        cbPrefix,
        pin.gpio,
        pin.pull,
        activeLow,
        debounceMs,
        "nexora_ui_switch_page(" + uiSymbol(targetPageId) + ");",
        null
      );
    } else if ((action === "navigate_next" || action === "navigate_prev") && sortedPages.length > 1) {
      const syms = sortedPages.map((pg) => uiSymbol(pg.id));
      const delta = action === "navigate_prev" ? sortedPages.length - 1 : 1;
      const bodyStmt =
        "lv_obj_t *pages[] = { " + syms.join(", ") + " }; " +
        "lv_obj_t *cur = lv_screen_active(); " +
        "for (size_t i = 0; i < " + syms.length + "; i++) { if (pages[i] == cur) { nexora_ui_switch_page(pages[(i + " + delta + ") % " + syms.length + "]); break; } }";
      registerDebouncedButton(cbPrefix, pin.gpio, pin.pull, activeLow, debounceMs, bodyStmt, null);
    }
  }

  if (hasDebouncedButtons) {
    poll.unshift("nexora_button_poll_all(nexora_rt_millis());");
  }

  sb.line("void nexora_logic_init(void) {");
  for (const l of init) sb.line("    " + l);
  sb.line("}");
  sb.line("");
  sb.line("void nexora_logic_poll(void) {");
  for (const l of poll) sb.line("    " + l);
  if (persistentVars.length > 0) sb.line("    nexora_vars_save_nvs();");
  sb.line("    nexora_logic_sync_bindings(false);");
  sb.line("}");
  const src = sb.build();

  return [
    emitComponentManifest("firmware/components/nexora_logic"),
    { relativePath: "firmware/components/nexora_logic/CMakeLists.txt", content: cmake, sourceIrIds: [], sourceMapEntries: [] },
    { relativePath: headerPath, content: header.content, sourceIrIds: [], sourceMapEntries: header.spans },
    { relativePath: srcPath, content: src.content, sourceIrIds: c.emitted, sourceMapEntries: src.spans },
  ];
}

import { bool, menu, num, p, ref, str, type Def } from "./builders.js";
import type { CategoryId } from "./types.js";

const body = { SUBSTACK: "body" };
const cond = () => bool("CONDITION", "condition", "条件");
const msg = (name: string) => str(name, "message", "message1", "广播消息名");
const msgParams = [p("message", "string", "广播消息名", { expr: false })];
const variable = () => ref("VARIABLE", "variable", "varId", "变量稳定 ID");

const bin = (opcode: string, zh: string, en: string, op: string, a = "NUM1", b = "NUM2"): Def => ({
  opcode, shape: "reporter", zh: `[${a}] ${zh} [${b}]`, en: `[${a}] ${en} [${b}]`,
  args: [num(a, "left", 0, "左操作数"), num(b, "right", 0, "右操作数")],
  kind: "logic_expression", op, returns: "float32", sem: `二元运算 ${en}，按 float32 计算。`,
});
const cmp = (opcode: string, sym: string, op: string, sem: string): Def => ({
  opcode, shape: "boolean", zh: `[OPERAND1] ${sym} [OPERAND2]`, en: `[OPERAND1] ${sym} [OPERAND2]`,
  args: [str("OPERAND1", "left", "", "左操作数", "any"), str("OPERAND2", "right", "50", "右操作数", "any")],
  kind: "logic_expression", op, returns: "bool", sem,
});
const logic = (opcode: string, zh: string, en: string, op: string): Def => ({
  opcode, shape: "boolean", zh: `[OPERAND1] ${zh} [OPERAND2]`, en: `[OPERAND1] ${en} [OPERAND2]`,
  args: [bool("OPERAND1", "left", "左条件"), bool("OPERAND2", "right", "右条件")],
  kind: "logic_expression", op, returns: "bool", sem: `逻辑${zh}。`,
});

export const NATIVE_DEFS: Array<[CategoryId, Def[]]> = [
  ["events", [
    { opcode: "event_whenflagclicked", shape: "hat", zh: "当设备启动时", en: "when device starts",
      kind: "event_handler", op: "event.on_boot", legacy: "同名", sem: "设备启动（模拟开始）后执行一次。复用绿旗积木并改文案。" },
    { opcode: "event_whenbroadcastreceived", shape: "hat", zh: "当收到 [BROADCAST_OPTION]", en: "when I receive [BROADCAST_OPTION]",
      args: [msg("BROADCAST_OPTION")], irParams: msgParams, kind: "event_handler", op: "event.on_message", sem: "收到指定广播时执行脚本。" },
    { opcode: "event_broadcast", shape: "command", zh: "广播 [BROADCAST_INPUT]", en: "broadcast [BROADCAST_INPUT]",
      args: [msg("BROADCAST_INPUT")], irParams: msgParams, kind: "logic_statement", op: "event.emit", sem: "投递广播，不等待处理完成。" },
    { opcode: "event_broadcastandwait", shape: "command", zh: "广播 [BROADCAST_INPUT] 并等待", en: "broadcast [BROADCAST_INPUT] and wait",
      args: [msg("BROADCAST_INPUT")], irParams: msgParams, kind: "logic_statement", op: "event.emit_wait", sem: "投递广播并等待所有接收脚本结束。生成支持推迟到 P2。" },
  ]],
  ["control", [
    { opcode: "control_wait", shape: "command", zh: "等待 [DURATION] 秒", en: "wait [DURATION] seconds",
      args: [num("DURATION", "ms", 1, "等待毫秒数")], transform: "ms = round(DURATION × 1000)",
      irParams: [p("ms", "number", "等待毫秒数", { default: 1000 })],
      kind: "logic_statement", op: "ctrl.delay_ms", cApi: "nexora_rt_delay_ms(ms)", legacy: "同名", sem: "当前脚本等待并让出逻辑锁。" },
    { opcode: "control_repeat", shape: "loop", zh: "重复执行 [TIMES] 次", en: "repeat [TIMES]",
      args: [num("TIMES", "times", 10, "次数")], branches: body, kind: "logic_statement", op: "ctrl.repeat", legacy: "同名", sem: "重复执行固定次数，次数只求值一次。" },
    { opcode: "control_forever", shape: "loop", zh: "重复执行", en: "forever", branches: body,
      kind: "logic_statement", op: "ctrl.forever", sem: "无限循环，每轮让出一次。" },
    { opcode: "control_if", shape: "conditional", zh: "如果 [CONDITION] 那么", en: "if [CONDITION] then",
      args: [cond()], branches: { SUBSTACK: "thenChildren" },
      irParams: [p("condition", "bool", "条件"), p("thenChildren", "block", "真分支"), p("elseChildren", "block", "假分支", { required: false })],
      kind: "logic_statement", op: "ctrl.if", legacy: "ir-sync 同名；旧 codegen 为 if", sem: "条件分支。" },
    { opcode: "control_if_else", shape: "conditional", zh: "如果 [CONDITION] 那么 … 否则", en: "if [CONDITION] then … else",
      args: [cond()], branches: { SUBSTACK: "thenChildren", SUBSTACK2: "elseChildren" },
      kind: "logic_statement", op: "ctrl.if", sem: "带否则分支的条件分支。" },
    { opcode: "control_wait_until", shape: "command", zh: "等待 [CONDITION]", en: "wait until [CONDITION]",
      args: [cond()], kind: "logic_statement", op: "ctrl.wait_until", sem: "轮询等待直到条件成立，轮询间隔 10 ms。" },
    { opcode: "control_repeat_until", shape: "loop", zh: "重复执行直到 [CONDITION]", en: "repeat until [CONDITION]",
      args: [cond()], branches: body, kind: "logic_statement", op: "ctrl.repeat_until", sem: "条件不成立时重复执行。" },
    { opcode: "control_stop", shape: "command", zh: "停止 [STOP_OPTION]", en: "stop [STOP_OPTION]",
      args: [menu("STOP_OPTION", "scope", "停止范围", [["all", "全部脚本"], ["this script", "这个脚本"]])],
      kind: "logic_statement", op: "ctrl.stop", cApi: "nexora_rt_stop(scope)", sem: "停止本脚本或全部脚本。" },
  ]],
  ["operators", [
    bin("operator_add", "+", "+", "expr.add"),
    bin("operator_subtract", "-", "-", "expr.sub"),
    bin("operator_multiply", "*", "*", "expr.mul"),
    { ...bin("operator_divide", "/", "/", "expr.div"), sem: "除法，按 float32 计算；除零得 0。" },
    { ...bin("operator_mod", "", "", "expr.mod"), zh: "[NUM1] 除以 [NUM2] 的余数", en: "[NUM1] mod [NUM2]", sem: "取余，结果符号与除数相同；除零得 0。" },
    { ...bin("operator_random", "", "", "expr.random", "FROM", "TO"), zh: "在 [FROM] 和 [TO] 之间取随机数", en: "pick random [FROM] to [TO]", sem: "闭区间随机数；两端均为整数时返回整数。" },
    cmp("operator_gt", ">", "expr.gt", "数值大于比较。"),
    cmp("operator_lt", "<", "expr.lt", "数值小于比较。"),
    cmp("operator_equals", "=", "expr.eq", "相等比较：数值直接用 ==，字符串区分大小写。"),
    logic("operator_and", "与", "and", "expr.and"),
    logic("operator_or", "或", "or", "expr.or"),
    { opcode: "operator_not", shape: "boolean", zh: "[OPERAND] 不成立", en: "not [OPERAND]",
      args: [bool("OPERAND", "operand", "条件")], kind: "logic_expression", op: "expr.not", returns: "bool", sem: "逻辑非。" },
    { opcode: "operator_join", shape: "reporter", zh: "连接 [STRING1] 和 [STRING2]", en: "join [STRING1] [STRING2]",
      args: [str("STRING1", "left", "a", "前段", "any"), str("STRING2", "right", "b", "后段", "any")],
      kind: "logic_expression", op: "expr.concat", returns: "string", sem: "UTF-8 字符串拼接，上限 128 字节，超长按字符边界截断。" },
    { opcode: "operator_length", shape: "reporter", zh: "[STRING] 的字符数", en: "length of [STRING]",
      args: [str("STRING", "value", "a", "字符串", "any")], kind: "logic_expression", op: "expr.length", returns: "int32", sem: "UTF-8 字符串的字符数。" },
    { opcode: "operator_round", shape: "reporter", zh: "四舍五入 [NUM]", en: "round [NUM]",
      args: [num("NUM", "value", 0, "操作数")], kind: "logic_expression", op: "expr.round", returns: "int32", sem: "四舍五入取整。" },
    { opcode: "operator_mathop", shape: "reporter", zh: "[OPERATOR] [NUM]", en: "[OPERATOR] of [NUM]",
      args: [menu("OPERATOR", "func", "数学函数", ["abs", "floor", "ceiling", "sqrt", "sin", "cos", "tan", "asin", "acos", "atan", "ln", "log", "e ^", "10 ^"].map((f) => [f, f])), num("NUM", "value", 0, "操作数")],
      kind: "logic_expression", op: "expr.math", returns: "float32", sem: "数学函数，三角函数使用角度。" },
  ]],
  ["variables", [
    { opcode: "data_variable", shape: "reporter", zh: "[VARIABLE]", en: "[VARIABLE]", args: [variable()],
      kind: "variable_ref", op: "var.get", returns: "float32", irReturns: "any", cApi: "nexora_var_get_<cSymbol>()",
      sem: "读取变量。varId 与控件绑定使用的 variableId 相同。" },
    { opcode: "data_setvariableto", shape: "command", zh: "将 [VARIABLE] 设为 [VALUE]", en: "set [VARIABLE] to [VALUE]",
      args: [variable(), str("VALUE", "value", "0", "新值", "any")], kind: "logic_statement", op: "var.set",
      cApi: "nexora_var_set_<cSymbol>(value)", legacy: "同名", sem: "写入变量并刷新所有绑定该变量的控件。" },
    { opcode: "data_changevariableby", shape: "command", zh: "将 [VARIABLE] 增加 [VALUE]", en: "change [VARIABLE] by [VALUE]",
      args: [variable(), num("VALUE", "delta", 1, "增量")], kind: "logic_statement", op: "var.change",
      cApi: "nexora_var_add_<cSymbol>(delta)", legacy: "同名", sem: "数值变量累加。int32 溢出按无符号运算回绕。" },
  ]],
  ["functions", [
    { opcode: "procedures_definition", shape: "hat", zh: "定义函数", en: "define function",
      irParams: [p("name", "string", "函数名（proccode）", { expr: false }), p("params", "list", "参数列表", { expr: false, required: false })],
      kind: "logic_statement", op: "fn.define", sem: "定义带参数的函数。" },
    { opcode: "procedures_call", shape: "command", zh: "调用函数", en: "call function",
      irParams: [p("name", "string", "函数名", { expr: false }), p("args", "list", "实参列表", { required: false })],
      kind: "function_call", op: "fn.call", legacy: "同名", sem: "调用自制函数。" },
    { opcode: "argument_reporter_string_number", shape: "reporter", zh: "[VALUE]", en: "[VALUE]",
      args: [str("VALUE", "name", "x", "形参名")], irParams: [p("name", "string", "形参名", { expr: false })],
      kind: "logic_expression", op: "fn.arg", returns: "float32", irReturns: "any", sem: "读取函数形参。" },
    { opcode: "argument_reporter_boolean", shape: "boolean", zh: "[VALUE]", en: "[VALUE]",
      args: [str("VALUE", "name", "x", "形参名")], kind: "logic_expression", op: "fn.arg", returns: "bool", sem: "读取布尔形参。" },
  ]],
];

import type {
  IrNode,
  IrNodeId,
  NexoraProject,
  PeripheralConfig,
  ProjectVariable,
  UnifiedIrGraph,
} from "@nexora/core-model";

export type CRegionKind = "generated" | "user" | "boilerplate";

export interface CRegionSpan {
  kind: CRegionKind;
  label: string;
  startLine: number;
  endLine: number;
}

export interface CSyntaxIssue {
  code:
    | "SYNTAX_UNCLOSED_STRING"
    | "SYNTAX_UNCLOSED_COMMENT"
    | "SYNTAX_UNMATCHED_BRACE"
    | "SYNTAX_UNCLOSED_BRACE"
    | "SYNTAX_UNMATCHED_PAREN"
    | "MARKER_UNBALANCED";
  line: number;
  message: string;
  severity: "error" | "warning";
}

export interface DegradedStatement {
  nodeId: IrNodeId;
  handlerName: string;
  line: number;
  endLine: number;
  code: string;
  reason: string;
  region: "generated" | "user";
}

export interface ParsedHandlerInfo {
  symbol: string;
  rootNodeId: IrNodeId;
  op: string;
  statementCount: number;
  rawCCount: number;
  startLine: number;
  endLine: number;
}

export interface ParseEspIdfCResult {
  ok: boolean;
  ir: UnifiedIrGraph;
  syntaxIssues: CSyntaxIssue[];
  regions: CRegionSpan[];
  handlers: ParsedHandlerInfo[];
  degradedStatements: DegradedStatement[];
  convertedStatementCount: number;
  rawCStatementCount: number;
}

export interface ParseEspIdfCOptions {
  filePath?: string;
  nowIso?: string;
}

function sanitizeCIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned || "_id";
}

function uiSymbol(id: string): string {
  return `ui_${sanitizeCIdentifier(id)}`;
}

function handlerSymbol(id: string): string {
  return `nexora_on_${sanitizeCIdentifier(id)}`;
}

function periphMacro(id: string): string {
  return `NEXORA_PERIPH_${sanitizeCIdentifier(id).toUpperCase()}_GPIO`;
}

function unescapeCString(raw: string): string {
  let inner = raw;
  if (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2) {
    inner = inner.slice(1, -1);
  }
  return inner.replace(/\\([nrt\\"']|x[0-9a-fA-F]{2})/g, (_m, seq: string) => {
    if (seq === "n") return "\n";
    if (seq === "r") return "\r";
    if (seq === "t") return "\t";
    if (seq === "\\") return "\\";
    if (seq === '"') return '"';
    if (seq === "'") return "'";
    if (seq.startsWith("x")) return String.fromCharCode(parseInt(seq.slice(1), 16));
    return seq;
  });
}

function rgb24ToHex(raw: string): string | null {
  const m = raw.trim().match(/^0[xX]([0-9a-fA-F]{1,6})[uUlL]*$/);
  if (!m) return null;
  return "#" + m[1]!.padStart(6, "0").toUpperCase();
}

/**
 * 校验 C 源码的基础词法与括号/注释/区域标记配对，防止截断或损坏的代码静默破坏积木。
 */
export function validateCSyntaxAndMarkers(cCode: string): CSyntaxIssue[] {
  const issues: CSyntaxIssue[] = [];
  let line = 1;
  let inLineComment = false;
  let inBlockComment = false;
  let blockCommentStartLine = 1;
  let inString = false;
  let stringStartLine = 1;
  let inChar = false;
  let escaped = false;
  const braceStack: number[] = [];
  const parenStack: number[] = [];

  for (let i = 0; i < cCode.length; i++) {
    const ch = cCode[i]!;
    const next = cCode[i + 1];

    if (ch === "\n") {
      if (inString) {
        issues.push({
          code: "SYNTAX_UNCLOSED_STRING",
          line: stringStartLine,
          message: `第 ${stringStartLine} 行存在未闭合的字符串字面量`,
          severity: "error",
        });
        inString = false;
      }
      inLineComment = false;
      inChar = false;
      escaped = false;
      line++;
      continue;
    }

    if (inLineComment) continue;

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (inChar) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "'") {
        inChar = false;
      }
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      blockCommentStartLine = line;
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      stringStartLine = line;
      continue;
    }
    if (ch === "'") {
      inChar = true;
      continue;
    }

    if (ch === "{") braceStack.push(line);
    else if (ch === "}") {
      if (braceStack.length === 0) {
        issues.push({
          code: "SYNTAX_UNMATCHED_BRACE",
          line,
          message: `第 ${line} 行存在多余的右花括号 "}"`,
          severity: "error",
        });
      } else {
        braceStack.pop();
      }
    } else if (ch === "(") parenStack.push(line);
    else if (ch === ")") {
      if (parenStack.length === 0) {
        issues.push({
          code: "SYNTAX_UNMATCHED_PAREN",
          line,
          message: `第 ${line} 行存在多余的右括号 ")"`,
          severity: "error",
        });
      } else {
        parenStack.pop();
      }
    }
  }

  if (inBlockComment) {
    issues.push({
      code: "SYNTAX_UNCLOSED_COMMENT",
      line: blockCommentStartLine,
      message: `第 ${blockCommentStartLine} 行的块注释 "/*" 未闭合`,
      severity: "error",
    });
  }
  if (inString) {
    issues.push({
      code: "SYNTAX_UNCLOSED_STRING",
      line: stringStartLine,
      message: `第 ${stringStartLine} 行存在未闭合的字符串字面量`,
      severity: "error",
    });
  }
  if (braceStack.length > 0) {
    const openLine = braceStack[braceStack.length - 1]!;
    issues.push({
      code: "SYNTAX_UNCLOSED_BRACE",
      line: openLine,
      message: `第 ${openLine} 行的左花括号 "{" 未闭合`,
      severity: "error",
    });
  }
  if (parenStack.length > 0) {
    const openLine = parenStack[parenStack.length - 1]!;
    issues.push({
      code: "SYNTAX_UNMATCHED_PAREN",
      line: openLine,
      message: `第 ${openLine} 行的左括号 "(" 未闭合`,
      severity: "error",
    });
  }

  // 校验区域标记配对（NEXORA:BEGIN/END、USER_CODE:BEGIN/END、@nexora:user:begin/end）
  const lines = cCode.split(/\r?\n/);
  const markerStack: Array<{ kind: "nexora" | "user"; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (/^\/\*\s*NEXORA:BEGIN\b/.test(t) || /^\/\/\s*NEXORA:BEGIN\b/.test(t)) {
      markerStack.push({ kind: "nexora", line: i + 1 });
    } else if (/^\/\*\s*NEXORA:END\b/.test(t) || /^\/\/\s*NEXORA:END\b/.test(t)) {
      const top = markerStack[markerStack.length - 1];
      if (!top || top.kind !== "nexora") {
        issues.push({
          code: "MARKER_UNBALANCED",
          line: i + 1,
          message: `第 ${i + 1} 行的 NEXORA:END 缺少对应的 NEXORA:BEGIN 标记`,
          severity: "warning",
        });
      } else {
        markerStack.pop();
      }
    } else if (
      /^\/\*\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(t) ||
      /^\/\/\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(t)
    ) {
      markerStack.push({ kind: "user", line: i + 1 });
    } else if (
      /^\/\*\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(t) ||
      /^\/\/\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(t)
    ) {
      const top = markerStack[markerStack.length - 1];
      if (!top || top.kind !== "user") {
        issues.push({
          code: "MARKER_UNBALANCED",
          line: i + 1,
          message: `第 ${i + 1} 行的 USER_CODE:END 缺少对应的 USER_CODE:BEGIN 标记`,
          severity: "warning",
        });
      } else {
        markerStack.pop();
      }
    }
  }
  for (const unclosed of markerStack) {
    issues.push({
      code: "MARKER_UNBALANCED",
      line: unclosed.line,
      message: `第 ${unclosed.line} 行的 ${unclosed.kind === "user" ? "USER_CODE:BEGIN" : "NEXORA:BEGIN"} 缺少闭合标记`,
      severity: "warning",
    });
  }

  return issues;
}

/**
 * 识别代码中的自动生成区、用户手写区（USER_CODE）与框架样板区。
 */
export function classifyCRegions(cCode: string): CRegionSpan[] {
  const lines = cCode.split(/\r?\n/);
  const regions: CRegionSpan[] = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i]!.trim();
    if (
      /^\/\*\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(t) ||
      /^\/\/\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(t)
    ) {
      const start = i + 1;
      let end = start;
      for (let j = i + 1; j < lines.length; j++) {
        end = j + 1;
        const jt = lines[j]!.trim();
        if (
          /^\/\*\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(jt) ||
          /^\/\/\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(jt)
        ) {
          i = j;
          break;
        }
      }
      regions.push({ kind: "user", label: "USER_CODE", startLine: start, endLine: end });
      i++;
      continue;
    }
    if (/^\/\*\s*NEXORA:BEGIN\b/.test(t) || /^\/\/\s*NEXORA:BEGIN\b/.test(t)) {
      const start = i + 1;
      let end = start;
      for (let j = i + 1; j < lines.length; j++) {
        end = j + 1;
        const jt = lines[j]!.trim();
        if (/^\/\*\s*NEXORA:END\b/.test(jt) || /^\/\/\s*NEXORA:END\b/.test(jt)) {
          i = j;
          break;
        }
      }
      regions.push({ kind: "generated", label: "NEXORA", startLine: start, endLine: end });
      i++;
      continue;
    }
    i++;
  }
  return regions;
}

/** 分割顶级函数实参（忽略括号和字符串内部的逗号）。 */
function splitTopLevelArgs(argStr: string): string[] {
  const s = argStr.trim();
  if (!s) return [];
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    else if (ch === "," && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out;
}

/** 剥离成对的最外层圆括号。 */
function stripOuterParens(raw: string): string {
  let s = raw.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** 匹配形如 fnName(args...) 的完整调用（确保括号匹配到末尾）。 */
function matchCall(raw: string): { name: string; args: string[] } | null {
  const s = stripOuterParens(raw);
  const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
  if (!m || !s.endsWith(")")) return null;
  const openIdx = s.indexOf("(");
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = openIdx; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return {
    name: m[1]!,
    args: splitTopLevelArgs(s.slice(openIdx + 1, -1)),
  };
}

/** 剥离 C 类型强转前缀，例如 (float)(x), (int32_t)(x), (uint32_t)(x), (double)(x), (long)(x)。 */
function stripCCast(raw: string): string {
  let s = stripOuterParens(raw);
  for (let guard = 0; guard < 6; guard++) {
    const m = s.match(/^\(\s*(?:const\s+)?(?:unsigned\s+)?(?:float|double|int32_t|uint32_t|int|long|bool|char\s*\*)\s*\)\s*(.+)$/);
    if (!m) break;
    s = stripOuterParens(m[1]!);
  }
  return s;
}

/** 查找顶层二元运算符位置（从右往左支持左结合）。 */
function findTopLevelBinaryOp(raw: string, ops: readonly string[]): { op: string; index: number } | null {
  const s = raw.trim();
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let best: { op: string; index: number } | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      continue;
    }
    if (depth !== 0) continue;

    for (const op of ops) {
      if (!s.startsWith(op, i)) continue;
      // 防止 == / != / <= / >= / && / || 误匹配单字符运算符
      if (op.length === 1) {
        const prev = i > 0 ? s[i - 1] : "";
        const next = s[i + 1] ?? "";
        if ((op === "=" || op === "<" || op === ">" || op === "!") && (next === "=" || prev === "=" || prev === "!" || prev === "<" || prev === ">")) {
          continue;
        }
        if ((op === "+" || op === "-") && (prev === "" || /[=(,+\-*/%<>!&|?]/.test(s.slice(0, i).trim().slice(-1)))) {
          // 一元正负号
          continue;
        }
      }
      best = { op, index: i };
      if (op.length > 1) i += op.length - 1;
      break;
    }
  }
  return best;
}

interface RawFunctionBlock {
  name: string;
  paramsRaw: string;
  returnType: string;
  isStatic: boolean;
  startLine: number;
  bodyStartLine: number;
  endLine: number;
  bodyLines: string[];
  precedingComment?: string;
}

function extractTopLevelFunctions(lines: string[]): RawFunctionBlock[] {
  const fns: RawFunctionBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    const fnMatch = trimmed.match(
      /^(?:__attribute__\s*\(\(unused\)\)\s*)?(static\s+)?(void|float|int32_t|int|bool)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{?$/
    );
    if (!fnMatch) {
      i++;
      continue;
    }
    let openLine = i;
    if (!trimmed.endsWith("{")) {
      if (i + 1 < lines.length && lines[i + 1]!.trim() === "{") {
        openLine = i + 1;
      } else {
        i++;
        continue;
      }
    }
    // 找到匹配的闭合花括号
    let depth = 0;
    let endLine = openLine;
    let inStr = false;
    let inBlock = false;
    for (let j = openLine; j < lines.length; j++) {
      const l = lines[j]!;
      let escaped = false;
      for (let k = 0; k < l.length; k++) {
        const ch = l[k]!;
        const nx = l[k + 1];
        if (inBlock) {
          if (ch === "*" && nx === "/") {
            inBlock = false;
            k++;
          }
          continue;
        }
        if (inStr) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === "/" && nx === "/") break;
        if (ch === "/" && nx === "*") {
          inBlock = true;
          k++;
          continue;
        }
        if (ch === '"') {
          inStr = true;
          continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            endLine = j;
            break;
          }
        }
      }
      if (depth === 0) break;
    }
    const preceding = i > 0 ? lines[i - 1]!.trim() : undefined;
    fns.push({
      name: fnMatch[3]!,
      paramsRaw: fnMatch[4]!.trim(),
      returnType: fnMatch[2]!,
      isStatic: Boolean(fnMatch[1]),
      startLine: i + 1,
      bodyStartLine: openLine + 2,
      endLine: endLine + 1,
      bodyLines: lines.slice(openLine + 1, endLine),
      precedingComment: preceding && preceding.startsWith("/*") ? preceding : undefined,
    });
    i = endLine + 1;
  }
  return fns;
}

/**
 * 将 @nexora/codegen-espidf 生成（或经用户编辑）的 ESP-IDF C 逻辑代码反向解析为 UnifiedIrGraph。
 * 不可反向表示的手写 C 语句自动降级为 op="raw_c"（kind="custom_code"），供 blocks-ir 转为 nxfunc_rawC 积木。
 */
export function parseEspIdfLogicCToIr(
  cCode: string,
  project: NexoraProject,
  options: ParseEspIdfCOptions = {}
): ParseEspIdfCResult {
  const filePath = options.filePath ?? "firmware/components/nexora_logic/nexora_logic.c";
  const nowIso = options.nowIso ?? new Date().toISOString();

  const syntaxIssues = validateCSyntaxAndMarkers(cCode);
  const regions = classifyCRegions(cCode);
  const hasFatalSyntaxError = syntaxIssues.some((x) => x.severity === "error");

  const ir: UnifiedIrGraph = {
    version: "1.0.0",
    nodes: [],
    edges: [],
    sourceMap: [],
    syncStatus: {
      lastSyncedAt: nowIso,
      state: hasFatalSyntaxError ? "conflict" : "synced",
      conflicts: [],
    },
  };

  if (hasFatalSyntaxError) {
    return {
      ok: false,
      ir,
      syntaxIssues,
      regions,
      handlers: [],
      degradedStatements: [],
      convertedStatementCount: 0,
      rawCStatementCount: 0,
    };
  }

  // 构建项目符号反查表
  const varBySymbol = new Map<string, ProjectVariable>();
  const varById = new Map<string, ProjectVariable>();
  for (const v of project.logic?.variables ?? []) {
    varBySymbol.set(v.cSymbol, v);
    varById.set(v.id, v);
  }

  const widgetIdBySym = new Map<string, NonNullable<IrNode["targetObjectId"]>>();
  const pageIdBySym = new Map<string, NonNullable<IrNode["targetObjectId"]>>();
  for (const pg of project.ui?.pages ?? []) {
    pageIdBySym.set(uiSymbol(pg.id), pg.id);
    pageIdBySym.set(`nx_ui_${sanitizeCIdentifier(pg.id)}`, pg.id);
    pageIdBySym.set(pg.id, pg.id);
    for (const w of pg.widgets ?? []) {
      widgetIdBySym.set(uiSymbol(w.id), w.id);
      widgetIdBySym.set(`nx_ui_${sanitizeCIdentifier(w.id)}`, w.id);
      widgetIdBySym.set(w.id, w.id);
    }
  }

  const pinIdByGpio = new Map<number, NonNullable<IrNode["targetObjectId"]>>();
  for (const p of project.hardware?.pins ?? []) {
    pinIdByGpio.set(Math.trunc(p.gpio), p.id);
  }

  const periphByMacro = new Map<string, PeripheralConfig>();
  const motorByPrefix = new Map<string, PeripheralConfig>();
  let motorIdx = 0;
  for (const per of project.hardware?.peripherals ?? []) {
    periphByMacro.set(periphMacro(per.id), per);
    const pin0 = project.hardware?.pins?.find((p) => p.id === per.pinIds[0]);
    if (per.kind === "motor" && pin0?.mode === "pwm") {
      motorByPrefix.set(`s_nx_motor${motorIdx}`, per);
      motorIdx++;
    }
  }
  // 同时从 C 注释 /* motor <id> */ 精确恢复电机前缀
  const lines = cCode.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const mm = lines[i]!.trim().match(/^\/\*\s*motor\s+([^\s*]+)\s*\*\/$/);
    if (mm && i + 1 < lines.length) {
      const pm = lines[i + 1]!.trim().match(/^static\s+bool\s+(s_nx_motor\d+)_on\b/);
      if (pm) {
        const per = project.hardware?.peripherals?.find((p) => p.id === mm[1]);
        if (per) motorByPrefix.set(pm[1]!, per);
      }
    }
  }

  const uartBusByNum = new Map<number, NonNullable<IrNode["targetObjectId"]>>();
  for (const bus of project.hardware?.buses ?? []) {
    if (bus.kind !== "UART") continue;
    const hostStr = String(bus.host ?? "UART_NUM_1").toUpperCase();
    const num = hostStr.includes("0") ? 0 : hostStr.includes("2") ? 2 : 1;
    uartBusByNum.set(num, bus.id as unknown as NonNullable<IrNode["targetObjectId"]>);
  }

  // 扫描 extern void <cFn>(void);
  const externCFns = new Set<string>();
  for (const l of lines) {
    const em = l.trim().match(/^extern\s+void\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*void\s*\)\s*;$/);
    if (em) externCFns.add(em[1]!);
  }

  // 现有 IR 节点与 sourceMap（用于保留事件根和稳定 blockId）
  const existingNodeById = new Map<string, IrNode>();
  const existingBlockIdByIrId = new Map<string, string>();
  for (const n of project.logic?.ir?.nodes ?? []) existingNodeById.set(n.id, n);
  for (const sm of project.logic?.ir?.sourceMap ?? []) {
    if (sm.blockId && !existingBlockIdByIrId.has(sm.irNodeId)) {
      existingBlockIdByIrId.set(sm.irNodeId, sm.blockId);
    }
  }

  // 映射 handlerSymbol -> Event & existing IR root
  const eventByHandlerSym = new Map<string, (typeof project.logic.events)[number]>();
  const existingRootByHandlerSym = new Map<string, IrNode>();
  const broadcastMsgByHandlerSym = new Map<string, string>();
  for (const ev of project.logic?.events ?? []) {
    const sym = handlerSymbol(ev.id);
    eventByHandlerSym.set(sym, ev);
    const root = ev.irHandlerNodeId ? existingNodeById.get(ev.irHandlerNodeId) : undefined;
    if (root?.op === "event.on_message" && typeof root.params?.message === "string") {
      broadcastMsgByHandlerSym.set(sym, root.params.message);
      broadcastMsgByHandlerSym.set(`${sym}_async`, root.params.message);
    }
  }
  // 同时从 IR 中未绑定 events 的 event_handler 节点补全
  for (const n of project.logic?.ir?.nodes ?? []) {
    if (n.kind === "event_handler") {
      const sym = handlerSymbol(n.id);
      existingRootByHandlerSym.set(sym, n);
      if (n.op === "event.on_message" && typeof n.params?.message === "string") {
        broadcastMsgByHandlerSym.set(sym, n.params.message);
        broadcastMsgByHandlerSym.set(`${sym}_async`, n.params.message);
      }
    }
  }

  // 从 init / poll 扫描定时器和边沿触发补充信息
  const timerInfoBySym = new Map<string, { ms: number; once: boolean }>();
  const bootHandlers = new Set<string>();
  const fns = extractTopLevelFunctions(lines);
  for (const fn of fns) {
    if (fn.name.endsWith("_tick")) {
      const base = fn.name.slice(0, -5);
      const body = fn.bodyLines.join(" ");
      const once = body.includes("lv_timer_delete");
      timerInfoBySym.set(base, { ms: 1000, once });
    }
  }
  const initFn = fns.find((f) => f.name === "nexora_logic_init");
  if (initFn) {
    for (const l of initFn.bodyLines) {
      const tm = l.trim().match(/^lv_timer_create\(([A-Za-z_][A-Za-z0-9_]*)_tick,\s*(\d+),\s*NULL\);$/);
      if (tm) {
        const prev = timerInfoBySym.get(tm[1]!);
        timerInfoBySym.set(tm[1]!, { ms: Number(tm[2]), once: prev?.once ?? false });
      }
      const bm = l.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\(NULL\);$/);
      if (bm) bootHandlers.add(bm[1]!);
    }
  }

  // 自定义函数表
  const customFnBySym = new Map<string, { name: string; params: string[]; cParams: string[] }>();
  for (const n of project.logic?.ir?.nodes ?? []) {
    if (n.op === "fn.define") {
      const fnName = String(n.params?.name ?? n.id);
      const sym = `nx_fn_${sanitizeCIdentifier(fnName)}`;
      const params = Array.isArray(n.params?.params) ? n.params.params.map(String) : [];
      customFnBySym.set(sym, { name: fnName, params, cParams: params.map((_, idx) => `_p${idx}`) });
    }
  }

  // 节点 ID 分配器
  let seq = 0;
  const usedIds = new Set<string>();
  const allocId = (prefix: string, preferred?: string): IrNodeId => {
    if (preferred && preferred.startsWith("ir_") && !usedIds.has(preferred)) {
      usedIds.add(preferred);
      return preferred as IrNodeId;
    }
    let id = `ir_c_${prefix}_${++seq}` as IrNodeId;
    while (usedIds.has(id)) id = `ir_c_${prefix}_${++seq}` as IrNodeId;
    usedIds.add(id);
    return id;
  };

  const pushNode = (node: IrNode, line: number, endLine: number, preferredBlockId?: string): IrNodeId => {
    ir.nodes.push(node);
    const linkExpr = (val: unknown) => {
      if (val && typeof val === "object" && typeof (val as { $expr?: unknown }).$expr === "string") {
        ir.edges.push({ from: node.id, to: (val as { $expr: IrNodeId }).$expr, relation: "argument" });
      } else if (Array.isArray(val)) {
        for (const item of val) linkExpr(item);
      }
    };
    if (node.params) {
      for (const val of Object.values(node.params)) linkExpr(val);
    }
    ir.sourceMap.push({
      irNodeId: node.id,
      blockId: preferredBlockId,
      codeFile: filePath,
      codeSpan: { startLine: line, startColumn: 1, endLine, endColumn: 1 },
    });
    return node.id;
  };

  const degradedStatements: DegradedStatement[] = [];
  const handlers: ParsedHandlerInfo[] = [];
  let convertedStatementCount = 0;
  let rawCStatementCount = 0;

  let currentFnParams = new Map<string, string>(); // cParam -> paramName
  let currentHandlerName = "";
  let currentHandlerRawC = 0;

  // 解析 C 表达式 -> 字面量或 { $expr: nodeId }
  const parseExpr = (raw: string, line: number, expectedKind: "any" | "number" | "string" | "bool" = "any"): unknown => {
    let s = stripCCast(raw.trim());
    if (!s) return expectedKind === "bool" ? false : expectedKind === "string" ? "" : 0;

    // 剥离 ((x) != 0) 布尔包装
    const nzMatch = s.match(/^(.+?)\s*!=\s*0$/);
    if (nzMatch && expectedKind === "bool") {
      s = stripCCast(nzMatch[1]!);
    }

    // 剥离 nx_clamp(x, lo, hi) 和 nexora_rt_to_i32(x) 和 strtof(x, NULL)
    const outerCall = matchCall(s);
    if (outerCall) {
      if (outerCall.name === "nx_clamp" && outerCall.args.length === 3) {
        return parseExpr(outerCall.args[0]!, line, expectedKind);
      }
      if (outerCall.name === "nexora_rt_to_i32" && outerCall.args.length === 1) {
        // 识别 expr.round: nexora_rt_to_i32(floorf((float)(x) + 0.5f))
        const innerCall = matchCall(outerCall.args[0]!);
        if (innerCall && innerCall.name === "floorf" && innerCall.args.length === 1) {
          const roundM = innerCall.args[0]!.trim().match(/^(.+)\s*\+\s*0\.5f?$/);
          if (roundM) {
            const nid = allocId("round");
            pushNode(
              {
                id: nid,
                kind: "logic_expression",
                op: "expr.round",
                label: "四舍五入",
                params: { value: parseExpr(roundM[1]!, line, "number") },
              },
              line,
              line
            );
            return { $expr: nid };
          }
        }
        return parseExpr(outerCall.args[0]!, line, expectedKind);
      }
      if (outerCall.name === "strtof" && outerCall.args.length === 2) {
        return parseExpr(outerCall.args[0]!, line, "string");
      }
    }

    // 布尔字面量
    if (s === "true") return true;
    if (s === "false") return false;

    // 十六进制颜色字面量
    const hexColor = rgb24ToHex(s);
    if (hexColor && expectedKind === "string") return hexColor;

    // 数值字面量（含 float 后缀 f）
    if (/^-?\d+(?:\.\d+)?[fFuUlL]*$/.test(s)) {
      return Number(s.replace(/[fFuUlL]+$/, ""));
    }
    if (/^0[xX][0-9a-fA-F]+[uUlL]*$/.test(s)) {
      return parseInt(s.replace(/[uUlL]+$/, ""), 16);
    }

    // 字符串字面量
    if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
      // 确保中间没有未转义的双引号（防止 "a" + "b"）
      let isSingleStr = true;
      let esc = false;
      for (let i = 1; i < s.length - 1; i++) {
        if (esc) esc = false;
        else if (s[i] === "\\") esc = true;
        else if (s[i] === '"') {
          isSingleStr = false;
          break;
        }
      }
      if (isSingleStr) return unescapeCString(s);
    }

    // 一元逻辑非 !x
    if (s.startsWith("!") && !s.startsWith("!=")) {
      const inner = s.slice(1).trim();
      const nid = allocId("not");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "expr.not",
          label: "逻辑非",
          params: { operand: parseExpr(inner, line, "bool") },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    // 二元运算符（按 C 优先级从低到高）
    const orHit = findTopLevelBinaryOp(s, ["||"]);
    if (orHit) {
      const nid = allocId("or");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "expr.or",
          label: "或",
          params: {
            left: parseExpr(s.slice(0, orHit.index), line, "bool"),
            right: parseExpr(s.slice(orHit.index + 2), line, "bool"),
          },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    const andHit = findTopLevelBinaryOp(s, ["&&"]);
    if (andHit) {
      const nid = allocId("and");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "expr.and",
          label: "且",
          params: {
            left: parseExpr(s.slice(0, andHit.index), line, "bool"),
            right: parseExpr(s.slice(andHit.index + 2), line, "bool"),
          },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    const eqHit = findTopLevelBinaryOp(s, ["==", "!="]);
    if (eqHit) {
      const leftStr = stripOuterParens(s.slice(0, eqHit.index));
      const rightStr = stripOuterParens(s.slice(eqHit.index + 2));
      // 识别 ui.is_page: lv_screen_active() == nx_ui_page_1
      if (eqHit.op === "==" && leftStr === "lv_screen_active()") {
        const pid = pageIdBySym.get(rightStr);
        if (pid) {
          const nid = allocId("is_page");
          pushNode(
            {
              id: nid,
              kind: "logic_expression",
              op: "ui.is_page",
              label: "当前页面",
              targetObjectId: pid,
              params: { pageId: pid },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }
      // 识别字符串比较 strcmp(a, b) == 0
      const cmpCall = matchCall(leftStr);
      if (eqHit.op === "==" && cmpCall && cmpCall.name === "strcmp" && cmpCall.args.length === 2 && rightStr === "0") {
        const nid = allocId("eq");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "expr.eq",
            label: "等于",
            params: {
              left: parseExpr(cmpCall.args[0]!, line, "string"),
              right: parseExpr(cmpCall.args[1]!, line, "string"),
            },
          },
          line,
          line
        );
        return { $expr: nid };
      }
      if (eqHit.op === "==") {
        const nid = allocId("eq");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "expr.eq",
            label: "等于",
            params: {
              left: parseExpr(leftStr, line, "any"),
              right: parseExpr(rightStr, line, "any"),
            },
          },
          line,
          line
        );
        return { $expr: nid };
      }
      // a != b -> !(a == b)
      const eqId = allocId("eq");
      pushNode(
        {
          id: eqId,
          kind: "logic_expression",
          op: "expr.eq",
          label: "等于",
          params: {
            left: parseExpr(leftStr, line, "any"),
            right: parseExpr(rightStr, line, "any"),
          },
        },
        line,
        line
      );
      const notId = allocId("not");
      pushNode(
        {
          id: notId,
          kind: "logic_expression",
          op: "expr.not",
          label: "逻辑非",
          params: { operand: { $expr: eqId } },
        },
        line,
        line
      );
      return { $expr: notId };
    }

    const relHit = findTopLevelBinaryOp(s, [">", "<"]);
    if (relHit) {
      const op = relHit.op === ">" ? "expr.gt" : "expr.lt";
      const nid = allocId(relHit.op === ">" ? "gt" : "lt");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op,
          label: relHit.op === ">" ? "大于" : "小于",
          params: {
            left: parseExpr(s.slice(0, relHit.index), line, "number"),
            right: parseExpr(s.slice(relHit.index + 1), line, "number"),
          },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    const addHit = findTopLevelBinaryOp(s, ["+", "-"]);
    if (addHit) {
      const op = addHit.op === "+" ? "expr.add" : "expr.sub";
      const nid = allocId(addHit.op === "+" ? "add" : "sub");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op,
          label: addHit.op === "+" ? "加" : "减",
          params: {
            left: parseExpr(s.slice(0, addHit.index), line, "number"),
            right: parseExpr(s.slice(addHit.index + 1), line, "number"),
          },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    const mulHit = findTopLevelBinaryOp(s, ["*", "/", "%"]);
    if (mulHit) {
      const op = mulHit.op === "*" ? "expr.mul" : mulHit.op === "/" ? "expr.div" : "expr.mod";
      const nid = allocId(mulHit.op === "*" ? "mul" : mulHit.op === "/" ? "div" : "mod");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op,
          label: mulHit.op === "*" ? "乘" : mulHit.op === "/" ? "除" : "取余",
          params: {
            left: parseExpr(s.slice(0, mulHit.index), line, "number"),
            right: parseExpr(s.slice(mulHit.index + 1), line, "number"),
          },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    // 函数调用表达式
    const call = matchCall(s);
    if (call) {
      const binFnMap: Record<string, string> = {
        nexora_rt_iadd: "expr.add",
        nexora_rt_isub: "expr.sub",
        nexora_rt_imul: "expr.mul",
        nexora_rt_safe_div: "expr.div",
        nexora_rt_mod: "expr.mod",
        nexora_rt_random: "expr.random",
        nexora_rt_concat: "expr.concat",
      };
      if (binFnMap[call.name] && call.args.length === 2) {
        const op = binFnMap[call.name]!;
        const nid = allocId(op.replace("expr.", ""));
        const k = op === "expr.concat" ? "string" : "number";
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op,
            label: op,
            params: {
              left: parseExpr(call.args[0]!, line, k),
              right: parseExpr(call.args[1]!, line, k),
            },
          },
          line,
          line
        );
        return { $expr: nid };
      }

      if (call.name === "nexora_rt_strlen" && call.args.length === 1) {
        const nid = allocId("len");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "expr.length",
            label: "长度",
            params: { value: parseExpr(call.args[0]!, line, "string") },
          },
          line,
          line
        );
        return { $expr: nid };
      }

      const mathFnMap: Record<string, string> = {
        fabsf: "abs",
        floorf: "floor",
        ceilf: "ceiling",
        sqrtf: "sqrt",
        sinf: "sin",
        cosf: "cos",
        tanf: "tan",
        asinf: "asin",
        acosf: "acos",
        atanf: "atan",
        logf: "ln",
        log10f: "log",
        expf: "e ^",
      };
      if (mathFnMap[call.name] && call.args.length === 1) {
        let argStr = call.args[0]!;
        // 剥离角度弧度换算 * 0.0174532925f
        argStr = argStr.replace(/\*\s*0\.0174532925f?\s*$/, "").trim();
        const nid = allocId("math");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "expr.math",
            label: mathFnMap[call.name]!,
            params: { func: mathFnMap[call.name]!, value: parseExpr(argStr, line, "number") },
          },
          line,
          line
        );
        return { $expr: nid };
      }
      if (call.name === "powf" && call.args.length === 2 && /^10(?:\.0)?f?$/.test(call.args[0]!.trim())) {
        const nid = allocId("math");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "expr.math",
            label: "10 ^",
            params: { func: "10 ^", value: parseExpr(call.args[1]!, line, "number") },
          },
          line,
          line
        );
        return { $expr: nid };
      }

      if ((call.name === "nexora_bsp_gpio_read" || call.name === "gpio_get_level") && call.args.length === 1) {
        const gpioNum = Number(call.args[0]);
        const pinId = Number.isFinite(gpioNum) ? pinIdByGpio.get(Math.trunc(gpioNum)) : undefined;
        if (pinId) {
          const nid = allocId("gpio_read");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "gpio.read",
              label: "读取引脚",
              targetObjectId: pinId,
              params: { pinId },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }

      if ((call.name === "nexora_bsp_adc_read" || call.name === "nexora_bsp_adc_read_mv") && call.args.length === 1) {
        const gpioNum = Number(call.args[0]);
        const pinId = Number.isFinite(gpioNum) ? pinIdByGpio.get(Math.trunc(gpioNum)) : undefined;
        if (pinId) {
          const unit = call.name === "nexora_bsp_adc_read_mv" ? "mv" : "raw";
          const nid = allocId("adc_read");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "adc.read",
              label: "读取模拟量",
              targetObjectId: pinId,
              params: { pinId, unit },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }

      if (call.name === "nexora_bsp_sensor_read_ds18b20" && call.args.length === 1) {
        const per = periphByMacro.get(call.args[0]!.trim());
        if (per) {
          const nid = allocId("sensor");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "sensor.read",
              label: "读取传感器",
              targetObjectId: per.id,
              params: { periphId: per.id, metric: "temperature" },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }

      if (call.name === "nexora_bsp_sensor_read_dht" && call.args.length === 3) {
        const per = periphByMacro.get(call.args[0]!.trim());
        if (per) {
          const metric = call.args[2]!.trim() === "true" ? "humidity" : "temperature";
          const nid = allocId("sensor");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "sensor.read",
              label: "读取传感器",
              targetObjectId: per.id,
              params: { periphId: per.id, metric },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }

      if (call.name === "nexora_bsp_sensor_read_chip_temp" && call.args.length === 0) {
        const nid = allocId("chip_temp");
        pushNode(
          {
            id: nid,
            kind: "hardware_op",
            op: "sensor.chip_temp",
            label: "芯片温度",
            params: {},
          },
          line,
          line
        );
        return { $expr: nid };
      }

      if ((call.name === "nexora_ui_get_value" || call.name === "nexora_ui_get_text") && call.args.length === 1) {
        const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
        if (wid) {
          const nid = allocId("ui_get");
          pushNode(
            {
              id: nid,
              kind: "ui_op",
              op: "ui.get_value",
              label: "读取控件值",
              targetObjectId: wid,
              params: { widgetId: wid },
            },
            line,
            line
          );
          return { $expr: nid };
        }
      }

      if (call.name === "nexora_rt_timer_ms" && call.args.length === 0) {
        const nid = allocId("millis");
        pushNode(
          {
            id: nid,
            kind: "logic_expression",
            op: "timer.millis",
            label: "运行时长",
            params: {},
          },
          line,
          line
        );
        return { $expr: nid };
      }
    }

    // 串口接收行
    if (s === "s_nx_uart_line") {
      const nid = allocId("uart_line");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "uart.received_line",
          label: "串口收到的内容",
          params: {},
        },
        line,
        line
      );
      return { $expr: nid };
    }

    // 自定义函数形参
    const fnParamName = currentFnParams.get(s);
    if (fnParamName) {
      const nid = allocId("fn_arg");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "fn.arg",
          label: fnParamName,
          params: { name: fnParamName },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    // 变量引用
    const variable = varBySymbol.get(s) ?? varById.get(s);
    if (variable) {
      const nid = allocId("var_get");
      pushNode(
        {
          id: nid,
          kind: "logic_expression",
          op: "var.get",
          label: variable.name,
          targetObjectId: variable.id,
          params: { varId: variable.id },
        },
        line,
        line
      );
      return { $expr: nid };
    }

    // 兜底：保留原始字面串
    return s;
  };

  // 将无法反向转换的语句降级为 raw_c（对应 nxfunc_rawC 积木）
  const emitRawC = (
    code: string,
    line: number,
    endLine: number,
    reason: string,
    region: "generated" | "user" = "generated"
  ): IrNodeId => {
    const nid = allocId("raw_c");
    pushNode(
      {
        id: nid,
        kind: "custom_code",
        op: "raw_c",
        label: region === "user" ? "用户手写 C 区域" : "自定义 C 代码",
        params: { rawCode: code },
        rawCode: code,
      },
      line,
      endLine
    );
    degradedStatements.push({
      nodeId: nid,
      handlerName: currentHandlerName,
      line,
      endLine,
      code,
      reason,
      region,
    });
    rawCStatementCount++;
    currentHandlerRawC++;
    return nid;
  };

  const findBlockEnd = (bodyLines: string[], startIdx: number): number => {
    let depth = 0;
    let sawOpen = false;
    let inStr = false;
    let inBlock = false;
    for (let j = startIdx; j < bodyLines.length; j++) {
      const l = bodyLines[j]!;
      let esc = false;
      for (let k = 0; k < l.length; k++) {
        const ch = l[k]!;
        const nx = l[k + 1];
        if (inBlock) {
          if (ch === "*" && nx === "/") {
            inBlock = false;
            k++;
          }
          continue;
        }
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === "/" && nx === "/") break;
        if (ch === "/" && nx === "*") {
          inBlock = true;
          k++;
          continue;
        }
        if (ch === '"') {
          inStr = true;
          continue;
        }
        if (ch === "{") {
          sawOpen = true;
          depth++;
        } else if (ch === "}" && sawOpen) {
          depth--;
          if (depth === 0) return j;
        }
      }
    }
    return bodyLines.length - 1;
  };

  // 解析语句块
  const parseStatements = (bodyLines: string[], baseLine: number, inCustomFn: boolean): IrNodeId[] => {
    const ids: IrNodeId[] = [];
    const append = (nid: IrNodeId) => {
      if (ids.length > 0) {
        ir.edges.push({ from: ids[ids.length - 1]!, to: nid, relation: "next" });
      }
      ids.push(nid);
    };

    let i = 0;
    while (i < bodyLines.length) {
      const rawLine = bodyLines[i]!;
      const trimmed = rawLine.trim();
      const lineNo = baseLine + i;

      if (!trimmed) {
        i++;
        continue;
      }

      // 跳过纯注释与区域标记注释（USER_CODE 单独捕获）
      if (
        /^\/\*\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(trimmed) ||
        /^\/\/\s*(?:USER_CODE:BEGIN|@nexora:user:begin)\b/i.test(trimmed)
      ) {
        const userLines: string[] = [];
        let endIdx = i;
        for (let j = i + 1; j < bodyLines.length; j++) {
          endIdx = j;
          const jt = bodyLines[j]!.trim();
          if (
            /^\/\*\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(jt) ||
            /^\/\/\s*(?:USER_CODE:END|@nexora:user:end)\b/i.test(jt)
          ) {
            break;
          }
          userLines.push(bodyLines[j]!.trim());
        }
        const snippet = userLines.filter(Boolean).join("\n").trim();
        if (snippet) {
          append(emitRawC(snippet, lineNo, baseLine + endIdx, "用户手写区域（USER_CODE）保留为 rawC 积木", "user"));
        }
        i = endIdx + 1;
        continue;
      }

      if (
        (trimmed.startsWith("/*") && trimmed.endsWith("*/")) ||
        trimmed.startsWith("//")
      ) {
        i++;
        continue;
      }

      // 跳过代码生成器自动插入的样板行
      if (
        trimmed === "(void)e;" ||
        /^\(void\)_p\d+;$/.test(trimmed) ||
        trimmed === "if (s_nx_stopped) return;" ||
        trimmed === "nexora_rt_yield();" ||
        /^if\s*\(e\s*!=\s*NULL\)/.test(trimmed)
      ) {
        i++;
        continue;
      }

      // 自定义函数末尾自动补齐的 return 0.0f;
      if (inCustomFn && trimmed === "return 0.0f;" && i === bodyLines.length - 1) {
        i++;
        continue;
      }

      // 1. if (...) { ... } [else { ... }]
      const ifM = trimmed.match(/^if\s*\((.+)\)\s*\{$/);
      if (ifM) {
        const closeIf = findBlockEnd(bodyLines, i);
        const thenIds = parseStatements(bodyLines.slice(i + 1, closeIf), baseLine + i + 1, inCustomFn);
        let elseIds: IrNodeId[] = [];
        let endIdx = closeIf;
        if (/^\}\s*else\s*\{$/.test(bodyLines[closeIf]!.trim())) {
          const closeElse = findBlockEnd(bodyLines, closeIf);
          elseIds = parseStatements(bodyLines.slice(closeIf + 1, closeElse), baseLine + closeIf + 1, inCustomFn);
          endIdx = closeElse;
        }
        const nid = allocId("if");
        const condVal = parseExpr(ifM[1]!, lineNo, "bool");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.if",
            label: "如果",
            params: {
              condition: condVal,
              thenChildren: thenIds,
              ...(elseIds.length > 0 ? { elseChildren: elseIds } : {}),
            },
            children: [...thenIds, ...elseIds],
          },
          lineNo,
          baseLine + endIdx
        );
        if (thenIds[0]) ir.edges.push({ from: nid, to: thenIds[0], relation: "branch_true" });
        if (elseIds[0]) ir.edges.push({ from: nid, to: elseIds[0], relation: "branch_false" });
        convertedStatementCount++;
        append(nid);
        i = endIdx + 1;
        continue;
      }

      // 2. for (int32_t _nx_i0 = 0, _nx_i0_n = N; _nx_i0 < _nx_i0_n; _nx_i0++) { ... } 或标准 for (int i = 0; i < N; i++) {
      const repGenM = trimmed.match(
        /^for\s*\(\s*int32_t\s+(_nx_i\d+)\s*=\s*0,\s*\1_n\s*=\s*(.+?);\s*\1\s*<\s*\1_n;\s*\1\+\+\s*\)\s*\{$/
      );
      const repStdM = !repGenM
        ? trimmed.match(/^for\s*\(\s*(?:int|int32_t)\s+([A-Za-z_]\w*)\s*=\s*0;\s*\1\s*<\s*(.+?);\s*\1\+\+\s*\)\s*\{$/)
        : null;
      if (repGenM || repStdM) {
        const timesRaw = (repGenM ? repGenM[2] : repStdM![2])!;
        const closeIdx = findBlockEnd(bodyLines, i);
        const kids = parseStatements(bodyLines.slice(i + 1, closeIdx), baseLine + i + 1, inCustomFn);
        const nid = allocId("repeat");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.repeat",
            label: "重复执行",
            params: { times: parseExpr(timesRaw, lineNo, "number"), body: kids },
            children: kids,
          },
          lineNo,
          baseLine + closeIdx
        );
        convertedStatementCount++;
        append(nid);
        i = closeIdx + 1;
        continue;
      }

      // 3. while (true) / while (1) -> ctrl.forever
      if (/^while\s*\(\s*(?:true|1)\s*\)\s*\{$/.test(trimmed)) {
        const closeIdx = findBlockEnd(bodyLines, i);
        const kids = parseStatements(bodyLines.slice(i + 1, closeIdx), baseLine + i + 1, inCustomFn);
        const nid = allocId("forever");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.forever",
            label: "重复执行",
            params: { body: kids },
            children: kids,
          },
          lineNo,
          baseLine + closeIdx
        );
        convertedStatementCount++;
        append(nid);
        i = closeIdx + 1;
        continue;
      }

      // 4. while (!((cond) != 0)) { nexora_rt_delay_ms(10); ... } -> ctrl.wait_until
      const waitUntilM = trimmed.match(
        /^while\s*\(\s*!\s*\((.+)\)\s*\)\s*\{\s*nexora_rt_delay_ms\(\s*10\s*\);(?:\s*if\s*\(s_nx_stopped\)\s*return;)?\s*\}$/
      );
      if (waitUntilM) {
        const nid = allocId("wait_until");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.wait_until",
            label: "等待直到",
            params: { condition: parseExpr(waitUntilM[1]!, lineNo, "bool") },
          },
          lineNo,
          lineNo
        );
        convertedStatementCount++;
        append(nid);
        i++;
        continue;
      }

      // 5. while (!((cond) != 0)) { ... } -> ctrl.repeat_until
      const repUntilM = trimmed.match(/^while\s*\(\s*!\s*\((.+)\)\s*\)\s*\{$/);
      if (repUntilM) {
        const closeIdx = findBlockEnd(bodyLines, i);
        const kids = parseStatements(bodyLines.slice(i + 1, closeIdx), baseLine + i + 1, inCustomFn);
        const nid = allocId("repeat_until");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.repeat_until",
            label: "重复执行直到",
            params: { condition: parseExpr(repUntilM[1]!, lineNo, "bool"), body: kids },
            children: kids,
          },
          lineNo,
          baseLine + closeIdx
        );
        convertedStatementCount++;
        append(nid);
        i = closeIdx + 1;
        continue;
      }

      // 6. 单行复合块 { ... }（stop all、motor、buzzer、log.print_var）
      if (trimmed === "{ s_nx_stopped = true; return; }") {
        const nid = allocId("stop");
        pushNode(
          { id: nid, kind: "logic_statement", op: "ctrl.stop", label: "停止全部脚本", params: { scope: "all" } },
          lineNo,
          lineNo
        );
        convertedStatementCount++;
        append(nid);
        i++;
        continue;
      }

      // motor_power: { s_nx_motor0_on = ...; s_nx_motor0_apply(); }
      const motorPowM = trimmed.match(/^\{\s*(s_nx_motor\d+)_on\s*=\s*(.+?);\s*\1_apply\(\);\s*\}$/);
      if (motorPowM) {
        const per = motorByPrefix.get(motorPowM[1]!);
        if (per) {
          const nid = allocId("motor_power");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "device.motor_power",
              label: "电机开关",
              targetObjectId: per.id,
              params: { periphId: per.id, on: parseExpr(motorPowM[2]!, lineNo, "bool") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // motor speed/dir: { s_nx_motor0_speed = (uint32_t)(nx_clamp(expr, 0, 100) * 10); [s_nx_motor0_rev = false;] s_nx_motor0_apply(); }
      const motorSpdM = trimmed.match(
        /^\{\s*(s_nx_motor\d+)_speed\s*=\s*\(uint32_t\)\(nx_clamp\((.+),\s*0,\s*100\)\s*\*\s*10\);\s*(?:\1_rev\s*=\s*(true|false);\s*)?\1_apply\(\);\s*\}$/
      );
      if (motorSpdM) {
        const per = motorByPrefix.get(motorSpdM[1]!);
        if (per) {
          const nid = allocId("motor");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "device.motor",
              label: "电机调速",
              targetObjectId: per.id,
              params: {
                periphId: per.id,
                speed: parseExpr(motorSpdM[2]!, lineNo, "number"),
                direction: motorSpdM[3] === "true" ? "reverse" : "forward",
              },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // buzzer (passive PWM): { uint32_t _nx_hz = (uint32_t)nx_clamp(freq, 20, 20000); nexora_bsp_pwm_set(MACRO, _nx_hz, 500); nexora_rt_delay_ms((uint32_t)nx_clamp(dur, 0, 600000)); nexora_bsp_pwm_set(MACRO, _nx_hz, 0); }
      const buzzerM = trimmed.match(
        /^\{\s*uint32_t\s+_nx_hz\s*=\s*\(uint32_t\)nx_clamp\((.+),\s*20,\s*20000\);\s*nexora_bsp_pwm_set\(([A-Za-z0-9_]+),\s*_nx_hz,\s*500\);\s*nexora_rt_delay_ms\(\(uint32_t\)nx_clamp\((.+),\s*0,\s*600000\)\);\s*nexora_bsp_pwm_set\(\2,\s*_nx_hz,\s*0\);\s*\}$/
      );
      if (buzzerM) {
        const per = periphByMacro.get(buzzerM[2]!);
        if (per) {
          const nid = allocId("buzzer");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "device.buzzer",
              label: "蜂鸣器发声",
              targetObjectId: per.id,
              params: {
                periphId: per.id,
                freqHz: parseExpr(buzzerM[1]!, lineNo, "number"),
                durationMs: parseExpr(buzzerM[3]!, lineNo, "number"),
              },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // log.print_var: { char buf[192]; snprintf(buf, sizeof(buf), "name=...", (long)(g_var)); nexora_rt_print(buf); }
      const logVarM = trimmed.match(
        /^\{\s*char\s+buf\[192\];\s*snprintf\(buf,\s*sizeof\(buf\),\s*"[^"]*",\s*(?:\((?:double|unsigned long|long)\)\()?([A-Za-z_][A-Za-z0-9_]*)\)?\);\s*nexora_rt_print\(buf\);\s*\}$/
      );
      if (logVarM) {
        const v = varBySymbol.get(logVarM[1]!);
        if (v) {
          const nid = allocId("log_var");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "log.print_var",
              label: "串口打印变量",
              targetObjectId: v.id,
              params: { varId: v.id },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // 其他多行块语句（非标准控制流，如 switch / do-while / 复杂 for / 任意嵌套块）-> 整体降级为 raw_c
      if (trimmed.endsWith("{")) {
        const closeIdx = findBlockEnd(bodyLines, i);
        const blockCode = bodyLines.slice(i, closeIdx + 1).map((l) => l.trimEnd()).join("\n").trim();
        append(emitRawC(blockCode, lineNo, baseLine + closeIdx, "复合 C 语句块无法直接表示为标准积木，已保留为 rawC"));
        i = closeIdx + 1;
        continue;
      }

      // 7. break / return
      if (trimmed === "break;") {
        const nid = allocId("break");
        pushNode({ id: nid, kind: "logic_statement", op: "ctrl.break", label: "跳出循环", params: {} }, lineNo, lineNo);
        convertedStatementCount++;
        append(nid);
        i++;
        continue;
      }

      if (trimmed === "return;" && !inCustomFn) {
        const nid = allocId("stop");
        pushNode(
          { id: nid, kind: "logic_statement", op: "ctrl.stop", label: "停止当前脚本", params: { scope: "this script" } },
          lineNo,
          lineNo
        );
        convertedStatementCount++;
        append(nid);
        i++;
        continue;
      }

      const fnRetM = inCustomFn ? trimmed.match(/^return\s+(.+);$/) : null;
      if (fnRetM) {
        const nid = allocId("fn_ret");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "fn.return",
            label: "函数返回",
            params: { value: parseExpr(fnRetM[1]!, lineNo, "number") },
          },
          lineNo,
          lineNo
        );
        convertedStatementCount++;
        append(nid);
        i++;
        continue;
      }

      // 8. 函数调用语句 foo(...);
      const stmtNoSemi = trimmed.endsWith(";") ? trimmed.slice(0, -1).trim() : trimmed;
      const call = trimmed.endsWith(";") ? matchCall(stmtNoSemi) : null;
      if (call) {
        // ctrl.delay_ms
        if (call.name === "nexora_rt_delay_ms" && call.args.length === 1) {
          const nid = allocId("delay");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "ctrl.delay_ms",
              label: "等待毫秒",
              params: { ms: parseExpr(call.args[0]!, lineNo, "number") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
        if (call.name === "vTaskDelay" && call.args.length === 1) {
          const ticks = matchCall(call.args[0]!);
          const msArg = ticks && ticks.name === "pdMS_TO_TICKS" && ticks.args.length === 1 ? ticks.args[0]! : call.args[0]!;
          const nid = allocId("delay");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "ctrl.delay_ms",
              label: "等待毫秒",
              params: { ms: parseExpr(msArg, lineNo, "number") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }

        // timer.reset
        if (call.name === "nexora_rt_timer_reset" && call.args.length === 0) {
          const nid = allocId("timer_reset");
          pushNode({ id: nid, kind: "logic_statement", op: "timer.reset", label: "重置计时器", params: {} }, lineNo, lineNo);
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }

        // var.set (string): nexora_rt_strcpy(g_str, sizeof(g_str), val);
        if (call.name === "nexora_rt_strcpy" && call.args.length === 3) {
          const v = varBySymbol.get(call.args[0]!.trim());
          if (v) {
            const nid = allocId("var_set");
            pushNode(
              {
                id: nid,
                kind: "logic_statement",
                op: "var.set",
                label: `设置 ${v.name}`,
                targetObjectId: v.id,
                params: { varId: v.id, value: parseExpr(call.args[2]!, lineNo, "string") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // UI statements
        if (call.name === "nexora_ui_set_text" && call.args.length === 2) {
          const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (wid) {
            const nid = allocId("ui_text");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.set_text",
                label: "设置控件文本",
                targetObjectId: wid,
                params: { widgetId: wid, text: parseExpr(call.args[1]!, lineNo, "string") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        if (call.name === "nexora_ui_set_value" && call.args.length === 2) {
          const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (wid) {
            const nid = allocId("ui_val");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.set_value",
                label: "设置控件值",
                targetObjectId: wid,
                params: { widgetId: wid, value: parseExpr(call.args[1]!, lineNo, "number") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        if (call.name === "nexora_ui_set_visible" && call.args.length === 2) {
          const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (wid) {
            const nid = allocId("ui_vis");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.set_visible",
                label: "设置控件可见性",
                targetObjectId: wid,
                params: { widgetId: wid, visible: parseExpr(call.args[1]!, lineNo, "bool") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        if (call.name === "nexora_ui_set_enabled" && call.args.length === 2) {
          const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (wid) {
            const nid = allocId("ui_en");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.set_enabled",
                label: "设置控件启用状态",
                targetObjectId: wid,
                params: { widgetId: wid, enabled: parseExpr(call.args[1]!, lineNo, "bool") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        if ((call.name === "nexora_ui_set_text_color" || call.name === "nexora_ui_set_bg_color") && call.args.length === 2) {
          const wid = widgetIdBySym.get(call.args[0]!.trim()) ?? widgetIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (wid) {
            const prop = call.name === "nexora_ui_set_text_color" ? "textColor" : "backgroundColor";
            const hex = rgb24ToHex(call.args[1]!);
            const nid = allocId("ui_style");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.set_style",
                label: "设置控件颜色",
                targetObjectId: wid,
                params: { widgetId: wid, property: prop, value: hex ?? parseExpr(call.args[1]!, lineNo, "string") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        if (call.name === "nexora_ui_switch_page" && call.args.length === 1) {
          const pid = pageIdBySym.get(call.args[0]!.trim()) ?? pageIdBySym.get(unescapeCString(call.args[0]!.trim()));
          if (pid) {
            const nid = allocId("ui_nav");
            pushNode(
              {
                id: nid,
                kind: "ui_op",
                op: "ui.navigate",
                label: "切换页面",
                targetObjectId: pid,
                params: { pageId: pid },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // GPIO / LED / Relay / Motor-power
        if ((call.name === "nexora_bsp_gpio_write" || call.name === "gpio_set_level") && call.args.length === 2) {
          const targetArg = call.args[0]!.trim();
          const valArg = call.args[1]!.trim();

          // 外设宏
          const per = periphByMacro.get(targetArg);
          if (per) {
            const unwrappedVal =
              per.config.activeHigh === false && valArg.startsWith("!")
                ? stripOuterParens(valArg.slice(1))
                : valArg;
            const boolVal = parseExpr(unwrappedVal, lineNo, "bool");
            if ((per.kind as string) === "relay") {
              const nid = allocId("relay");
              pushNode(
                {
                  id: nid,
                  kind: "hardware_op",
                  op: "device.relay",
                  label: "控制继电器",
                  targetObjectId: per.id,
                  params: { periphId: per.id, closed: boolVal },
                },
                lineNo,
                lineNo
              );
            } else if (per.kind === "motor") {
              const nid = allocId("motor_power");
              pushNode(
                {
                  id: nid,
                  kind: "hardware_op",
                  op: "device.motor_power",
                  label: "控制电机开关",
                  targetObjectId: per.id,
                  params: { periphId: per.id, on: boolVal },
                },
                lineNo,
                lineNo
              );
            } else {
              const nid = allocId("led");
              pushNode(
                {
                  id: nid,
                  kind: "hardware_op",
                  op: "device.led",
                  label: "控制指示灯",
                  targetObjectId: per.id,
                  params: { periphId: per.id, on: boolVal },
                },
                lineNo,
                lineNo
              );
            }
            convertedStatementCount++;
            append(ir.nodes[ir.nodes.length - 1]!.id);
            i++;
            continue;
          }

          // GPIO 编号
          const gpioNum = Number(targetArg);
          const pinId = Number.isFinite(gpioNum) ? pinIdByGpio.get(Math.trunc(gpioNum)) : undefined;
          if (pinId) {
            // 翻转：!nexora_bsp_gpio_read(g)
            if (valArg === `!nexora_bsp_gpio_read(${targetArg})`) {
              const nid = allocId("gpio_toggle");
              pushNode(
                {
                  id: nid,
                  kind: "hardware_op",
                  op: "gpio.toggle",
                  label: "翻转引脚",
                  targetObjectId: pinId,
                  params: { pinId },
                },
                lineNo,
                lineNo
              );
            } else {
              const nid = allocId("gpio_write");
              pushNode(
                {
                  id: nid,
                  kind: "hardware_op",
                  op: "gpio.write",
                  label: "写入引脚",
                  targetObjectId: pinId,
                  params: { pinId, level: parseExpr(valArg, lineNo, "bool") },
                },
                lineNo,
                lineNo
              );
            }
            convertedStatementCount++;
            append(ir.nodes[ir.nodes.length - 1]!.id);
            i++;
            continue;
          }
        }

        // PWM: nexora_bsp_pwm_set_ex(gpio, freq, bits, (uint32_t)(nx_clamp(duty, 0, 100) * 10));
        if (call.name === "nexora_bsp_pwm_set_ex" && call.args.length === 4) {
          const gpioNum = Number(call.args[0]);
          const pinId = Number.isFinite(gpioNum) ? pinIdByGpio.get(Math.trunc(gpioNum)) : undefined;
          if (pinId) {
            const dutyM = call.args[3]!.match(/nx_clamp\((.+),\s*0,\s*100\)\s*\*\s*10/);
            const dutyVal = dutyM ? parseExpr(dutyM[1]!, lineNo, "number") : parseExpr(call.args[3]!, lineNo, "number");
            const nid = allocId("pwm");
            pushNode(
              {
                id: nid,
                kind: "hardware_op",
                op: "pwm.set_duty",
                label: "设置 PWM 占空比",
                targetObjectId: pinId,
                params: { pinId, dutyPercent: dutyVal },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // Servo: nexora_bsp_pwm_set(MACRO, 50, (uint32_t)(25 + nx_clamp(angle, 0, 180) * 100 / 180));
        if (call.name === "nexora_bsp_pwm_set" && call.args.length === 3 && call.args[1]!.trim() === "50") {
          const per = periphByMacro.get(call.args[0]!.trim());
          const angleM = call.args[2]!.match(/25\s*\+\s*nx_clamp\((.+),\s*0,\s*180\)\s*\*\s*100\s*\/\s*180/);
          if (per && angleM) {
            const nid = allocId("servo");
            pushNode(
              {
                id: nid,
                kind: "hardware_op",
                op: "device.servo",
                label: "设置舵机角度",
                targetObjectId: per.id,
                params: { periphId: per.id, angle: parseExpr(angleM[1]!, lineNo, "number") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // Backlight: nexora_bsp_pwm_set_duty(NEXORA_DISP_PIN_BL, (uint32_t)nx_clamp(b, 0, 100));
        if (call.name === "nexora_bsp_pwm_set_duty" && call.args.length === 2 && call.args[0]!.trim() === "NEXORA_DISP_PIN_BL") {
          const nid = allocId("backlight");
          pushNode(
            {
              id: nid,
              kind: "hardware_op",
              op: "device.backlight",
              label: "设置屏幕背光",
              params: { brightness: parseExpr(call.args[1]!, lineNo, "number") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }

        // Log: nexora_rt_print(text); / ESP_LOGI(TAG, "..."); / printf("...");
        if (call.name === "nexora_rt_print" && call.args.length === 1) {
          const nid = allocId("log");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "log.print",
              label: "串口打印",
              params: { text: parseExpr(call.args[0]!, lineNo, "string") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
        if ((call.name === "ESP_LOGI" || call.name === "ESP_LOGW" || call.name === "ESP_LOGE") && call.args.length === 2) {
          const nid = allocId("log");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "log.print",
              label: "串口打印",
              params: { text: parseExpr(call.args[1]!, lineNo, "string") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
        if (call.name === "printf" && call.args.length === 1) {
          const nid = allocId("log");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "log.print",
              label: "串口打印",
              params: { text: parseExpr(call.args[0]!, lineNo, "string") },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }

        // UART send: nexora_bsp_uart_send(uartNum, tx, rx, baud, payload);
        if (call.name === "nexora_bsp_uart_send" && call.args.length === 5) {
          const busId = uartBusByNum.get(Number(call.args[0]));
          if (busId) {
            const nid = allocId("uart_send");
            pushNode(
              {
                id: nid,
                kind: "hardware_op",
                op: "uart.send",
                label: "串口发送",
                targetObjectId: busId,
                params: { busId, payload: parseExpr(call.args[4]!, lineNo, "string") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // Broadcast emit: lv_async_call(handler_async, NULL);
        if (call.name === "lv_async_call" && call.args.length === 2) {
          const msg = broadcastMsgByHandlerSym.get(call.args[0]!.trim());
          if (msg) {
            const nid = allocId("emit");
            pushNode(
              {
                id: nid,
                kind: "logic_statement",
                op: "event.emit",
                label: "广播消息",
                params: { message: msg },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // Broadcast emit_wait: nexora_on_xxx(NULL);
        if (call.args.length === 1 && call.args[0]!.trim() === "NULL") {
          const msg = broadcastMsgByHandlerSym.get(call.name);
          if (msg) {
            const nid = allocId("emit_wait");
            pushNode(
              {
                id: nid,
                kind: "logic_statement",
                op: "event.emit_wait",
                label: "广播并等待",
                params: { message: msg },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
        }

        // Custom function call: nx_fn_xxx(...)
        const customFn = customFnBySym.get(call.name);
        if (customFn) {
          const nid = allocId("fn_call");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "fn.call",
              label: `调用 ${customFn.name}`,
              params: {
                name: customFn.name,
                args: call.args.map((a) => parseExpr(a, lineNo, "number")),
              },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }

        // External C function call: user_fn();
        if (call.args.length === 0 && externCFns.has(call.name)) {
          const nid = allocId("fn_call_c");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "fn.call_c",
              label: `调用 C 函数 ${call.name}`,
              params: { name: call.name },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // 9. 变量赋值与增量语句
      // var++; / var--;
      const incDecM = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(\+\+|--)\s*;$/);
      if (incDecM) {
        const v = varBySymbol.get(incDecM[1]!);
        if (v) {
          const nid = allocId("var_change");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "var.change",
              label: `改变 ${v.name}`,
              targetObjectId: v.id,
              params: { varId: v.id, delta: incDecM[2] === "++" ? 1 : -1 },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // var += expr; / var -= expr;
      const compoundAssignM = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(\+=|-=)\s*(.+);$/);
      if (compoundAssignM) {
        const v = varBySymbol.get(compoundAssignM[1]!);
        if (v) {
          const rawDelta = compoundAssignM[3]!.trim();
          const delta =
            compoundAssignM[2] === "+="
              ? parseExpr(rawDelta, lineNo, "number")
              : typeof parseExpr(rawDelta, lineNo, "number") === "number"
              ? -(parseExpr(rawDelta, lineNo, "number") as number)
              : parseExpr(`0 - (${rawDelta})`, lineNo, "number");
          const nid = allocId("var_change");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "var.change",
              label: `改变 ${v.name}`,
              targetObjectId: v.id,
              params: { varId: v.id, delta },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // var = expr;
      const assignM = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+);$/);
      if (assignM) {
        const v = varBySymbol.get(assignM[1]!);
        if (v) {
          const rhs = assignM[2]!.trim();
          // 识别 var.change（int32）：g_v = nexora_rt_iadd(g_v, delta);
          const rhsCall = matchCall(rhs);
          if (rhsCall && rhsCall.name === "nexora_rt_iadd" && rhsCall.args.length === 2 && rhsCall.args[0]!.trim() === v.cSymbol) {
            const nid = allocId("var_change");
            pushNode(
              {
                id: nid,
                kind: "logic_statement",
                op: "var.change",
                label: `改变 ${v.name}`,
                targetObjectId: v.id,
                params: { varId: v.id, delta: parseExpr(rhsCall.args[1]!, lineNo, "number") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }
          // 识别 var.change（float）：g_v = (float)(g_v + (delta));
          const unwrappedRhs = stripCCast(rhs);
          const floatAddM = unwrappedRhs.match(new RegExp(`^${v.cSymbol}\\s*\\+\\s*(.+)$`));
          if (floatAddM) {
            const nid = allocId("var_change");
            pushNode(
              {
                id: nid,
                kind: "logic_statement",
                op: "var.change",
                label: `改变 ${v.name}`,
                targetObjectId: v.id,
                params: { varId: v.id, delta: parseExpr(floatAddM[1]!, lineNo, "number") },
              },
              lineNo,
              lineNo
            );
            convertedStatementCount++;
            append(nid);
            i++;
            continue;
          }

          // 普通 var.set
          const expectedKind = v.type === "bool" ? "bool" : v.type === "string" ? "string" : "number";
          const val = v.type === "color" ? (rgb24ToHex(rhs) ?? parseExpr(rhs, lineNo, "string")) : parseExpr(rhs, lineNo, expectedKind);
          const nid = allocId("var_set");
          pushNode(
            {
              id: nid,
              kind: "logic_statement",
              op: "var.set",
              label: `设置 ${v.name}`,
              targetObjectId: v.id,
              params: { varId: v.id, value: val },
            },
            lineNo,
            lineNo
          );
          convertedStatementCount++;
          append(nid);
          i++;
          continue;
        }
      }

      // 10. 兜底：任何无法反向表示为标准积木的 C 语句 -> 优雅降级为 raw_c（nxfunc_rawC）
      append(emitRawC(trimmed, lineNo, lineNo, "手写 C 语句无法映射到标准积木，已优雅降级为 nxfunc_rawC"));
      i++;
    }

    return ids;
  };

  // 解析所有自定义函数与事件处理函数
  for (const fn of fns) {
    // 忽略框架固定函数
    if (
      fn.name === "nx_clamp" ||
      fn.name === "nexora_logic_init" ||
      fn.name === "nexora_logic_poll" ||
      fn.name === "nexora_logic_sync_bindings" ||
      fn.name.endsWith("_apply") ||
      fn.name.endsWith("_async") ||
      fn.name.endsWith("_tick")
    ) {
      continue;
    }

    // 自定义函数 static float nx_fn_...
    if (fn.name.startsWith("nx_fn_")) {
      const meta = customFnBySym.get(fn.name) ?? {
        name: fn.name.slice("nx_fn_".length),
        params: fn.paramsRaw === "void" || !fn.paramsRaw
          ? []
          : splitTopLevelArgs(fn.paramsRaw).map((p) => p.split(/\s+/).pop() || p),
        cParams: fn.paramsRaw === "void" || !fn.paramsRaw
          ? []
          : splitTopLevelArgs(fn.paramsRaw).map((p) => p.split(/\s+/).pop() || p),
      };
      currentHandlerName = fn.name;
      currentHandlerRawC = 0;
      currentFnParams = new Map(meta.cParams.map((cp, idx) => [cp, meta.params[idx] ?? cp]));
      const bodyIds = parseStatements(fn.bodyLines, fn.bodyStartLine, true);
      currentFnParams = new Map();

      const nid = allocId("fn_def");
      pushNode(
        {
          id: nid,
          kind: "logic_statement",
          op: "fn.define",
          label: `定义函数 ${meta.name}`,
          params: { name: meta.name, params: meta.params },
          children: bodyIds,
        },
        fn.startLine,
        fn.endLine
      );
      if (bodyIds[0]) ir.edges.push({ from: nid, to: bodyIds[0], relation: "handles" });
      handlers.push({
        symbol: fn.name,
        rootNodeId: nid,
        op: "fn.define",
        statementCount: bodyIds.length,
        rawCCount: currentHandlerRawC,
        startLine: fn.startLine,
        endLine: fn.endLine,
      });
      continue;
    }

    // 事件处理函数 void nexora_on_... 或 void nx_script_...
    const isNexoraHandler = fn.name.startsWith("nexora_on_") || fn.name.startsWith("nx_script_");
    if (!isNexoraHandler) continue;

    currentHandlerName = fn.name;
    currentHandlerRawC = 0;
    currentFnParams = new Map();
    const bodyIds = parseStatements(fn.bodyLines, fn.bodyStartLine, false);

    // 匹配已有事件根
    let matchedEv = eventByHandlerSym.get(fn.name);
    if (!matchedEv && fn.name.startsWith("nx_script_")) {
      const idx = Number(fn.name.slice("nx_script_".length)) - 1;
      if (Number.isInteger(idx) && idx >= 0) {
        matchedEv = project.logic?.events?.[idx];
      }
    }
    const existingRoot = (matchedEv?.irHandlerNodeId ? existingNodeById.get(matchedEv.irHandlerNodeId) : undefined) ?? existingRootByHandlerSym.get(fn.name);

    let rootOp = "event.on_boot";
    let rootParams: Record<string, unknown> = {};
    let targetObjectId: IrNode["targetObjectId"];
    let rootLabel = "当设备启动时";
    let preferredId: string | undefined;
    let preferredBlockId: string | undefined;

    if (existingRoot) {
      rootOp = existingRoot.op;
      rootParams = { ...(existingRoot.params ?? {}) };
      targetObjectId = existingRoot.targetObjectId;
      rootLabel = existingRoot.label ?? "事件处理";
      preferredId = existingRoot.id;
      preferredBlockId = existingBlockIdByIrId.get(existingRoot.id);
    } else if (matchedEv) {
      preferredId = matchedEv.irHandlerNodeId || undefined;
      preferredBlockId = preferredId ? existingBlockIdByIrId.get(preferredId) : undefined;
      if (matchedEv.eventType === "onBoot") {
        rootOp = "event.on_boot";
        rootLabel = "当设备启动时";
      } else if (matchedEv.sourceKind === "widget" && matchedEv.sourceId) {
        rootOp = "event.on_widget";
        targetObjectId = matchedEv.sourceId as IrNode["targetObjectId"];
        rootParams = { widgetId: matchedEv.sourceId, eventType: matchedEv.eventType };
        rootLabel = `当控件 ${matchedEv.sourceId} ${matchedEv.eventType}`;
      } else if (matchedEv.sourceKind === "page" && matchedEv.sourceId) {
        rootOp = "event.on_page";
        targetObjectId = matchedEv.sourceId as IrNode["targetObjectId"];
        rootParams = { pageId: matchedEv.sourceId, eventType: matchedEv.eventType };
        rootLabel = `当页面 ${matchedEv.sourceId} ${matchedEv.eventType}`;
      } else if (matchedEv.eventType === "onTimer") {
        const tInfo = timerInfoBySym.get(fn.name);
        if (tInfo?.once) {
          rootOp = "event.after_boot";
          rootParams = { delayMs: tInfo.ms };
          rootLabel = `启动 ${tInfo.ms}ms 后执行`;
        } else {
          rootOp = "event.on_timer";
          rootParams = { intervalMs: tInfo?.ms ?? matchedEv.intervalMs ?? 1000, eventType: "onTimer" };
          rootLabel = `每隔 ${rootParams.intervalMs}ms`;
        }
      } else if (matchedEv.eventType === "onGpioEdge" && matchedEv.sourceId) {
        rootOp = "event.on_gpio_edge";
        targetObjectId = matchedEv.sourceId as IrNode["targetObjectId"];
        rootParams = { pinId: matchedEv.sourceId, edge: "rising", eventType: "onGpioEdge" };
        rootLabel = `引脚 ${matchedEv.sourceId} 边沿触发`;
      } else if (matchedEv.eventType === "onUartReceive" && matchedEv.sourceId) {
        rootOp = "event.on_uart_line";
        targetObjectId = matchedEv.sourceId as IrNode["targetObjectId"];
        rootParams = { busId: matchedEv.sourceId, eventType: "onUartReceive" };
        rootLabel = `串口 ${matchedEv.sourceId} 收到一行`;
      }
    } else if (timerInfoBySym.has(fn.name)) {
      const tInfo = timerInfoBySym.get(fn.name)!;
      rootOp = tInfo.once ? "event.after_boot" : "event.on_timer";
      rootParams = tInfo.once ? { delayMs: tInfo.ms } : { intervalMs: tInfo.ms, eventType: "onTimer" };
      rootLabel = tInfo.once ? `启动 ${tInfo.ms}ms 后执行` : `每隔 ${tInfo.ms}ms`;
    } else if (bootHandlers.has(fn.name)) {
      rootOp = "event.on_boot";
      rootLabel = "当设备启动时";
    }

    const rootId = allocId("ev", preferredId);
    pushNode(
      {
        id: rootId,
        kind: "event_handler",
        op: rootOp,
        label: rootLabel,
        ...(targetObjectId ? { targetObjectId } : {}),
        params: rootParams,
        children: bodyIds,
      },
      fn.startLine,
      fn.endLine,
      preferredBlockId
    );
    if (bodyIds[0]) ir.edges.push({ from: rootId, to: bodyIds[0], relation: "handles" });

    handlers.push({
      symbol: fn.name,
      rootNodeId: rootId,
      op: rootOp,
      statementCount: bodyIds.length,
      rawCCount: currentHandlerRawC,
      startLine: fn.startLine,
      endLine: fn.endLine,
    });
  }

  return {
    ok: true,
    ir,
    syntaxIssues,
    regions,
    handlers,
    degradedStatements,
    convertedStatementCount,
    rawCStatementCount,
  };
}

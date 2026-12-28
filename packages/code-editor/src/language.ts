import type { NexoraProject } from "@nexora/core-model";

export type HighlightTokenKind =
  | "keyword"
  | "type"
  | "preprocessor"
  | "string"
  | "comment"
  | "number"
  | "macro"
  | "identifier"
  | "punctuation"
  | "plain";

export interface HighlightToken {
  kind: HighlightTokenKind;
  text: string;
}

export interface BracketMatch {
  openOffset: number;
  closeOffset: number;
  openLine: number;
  openColumn: number;
  closeLine: number;
  closeColumn: number;
  pair: "()" | "{}" | "[]";
}

export interface CompletionItem {
  label: string;
  insertText: string;
  kind: "variable" | "widget" | "peripheral" | "pin" | "function" | "api" | "keyword";
  detail: string;
}

const C_KEYWORDS = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "default", "break",
  "continue", "return", "static", "const", "volatile", "extern", "struct",
  "enum", "typedef", "sizeof", "class", "public", "private", "protected",
  "namespace", "template", "typename", "true", "false", "NULL", "nullptr",
]);

const C_TYPES = new Set([
  "void", "bool", "char", "short", "int", "long", "float", "double", "unsigned",
  "signed", "int8_t", "int16_t", "int32_t", "int64_t", "uint8_t", "uint16_t",
  "uint32_t", "uint64_t", "size_t", "esp_err_t", "lv_obj_t", "TickType_t",
]);

const EMBEDDED_APIS: readonly CompletionItem[] = [
  { label: "nexora_ui_set_text", insertText: 'nexora_ui_set_text("", "")', kind: "api", detail: "更新 UI 控件文本" },
  { label: "nexora_ui_set_value", insertText: 'nexora_ui_set_value("", 0)', kind: "api", detail: "更新 UI 控件数值" },
  { label: "nexora_ui_set_visible", insertText: 'nexora_ui_set_visible("", true)', kind: "api", detail: "设置 UI 控件可见性" },
  { label: "nexora_ui_set_led_state", insertText: 'nexora_ui_set_led_state("", true)', kind: "api", detail: "更新 UI 指示灯状态" },
  { label: "nexora_ui_navigate", insertText: 'nexora_ui_navigate("")', kind: "api", detail: "切换屏幕页面" },
  { label: "nexora_periph_gpio_write", insertText: 'nexora_periph_gpio_write("", 1)', kind: "api", detail: "按外设 ID 输出 GPIO 电平" },
  { label: "gpio_set_level", insertText: "gpio_set_level(GPIO_NUM_0, 1)", kind: "api", detail: "ESP-IDF GPIO 数字写" },
  { label: "gpio_get_level", insertText: "gpio_get_level(GPIO_NUM_0)", kind: "api", detail: "ESP-IDF GPIO 数字读" },
  { label: "vTaskDelay", insertText: "vTaskDelay(pdMS_TO_TICKS(100))", kind: "api", detail: "FreeRTOS 任务延时" },
  { label: "ESP_LOGI", insertText: 'ESP_LOGI(TAG, "")', kind: "api", detail: "ESP-IDF 信息日志输出" },
];

/**
 * C/C++ 行级词法高亮分词器，识别预处理指令、注释、字符串、数字、关键字、类型与全大写宏。
 */
export function tokenizeCCode(code: string): HighlightToken[][] {
  const lines = code.split("\n");
  const result: HighlightToken[][] = [];
  let inBlockComment = false;

  for (const line of lines) {
    const tokens: HighlightToken[] = [];
    let i = 0;

    if (!inBlockComment && /^\s*#/.test(line)) {
      tokens.push({ kind: "preprocessor", text: line });
      result.push(tokens);
      continue;
    }

    while (i < line.length) {
      if (inBlockComment) {
        const end = line.indexOf("*/", i);
        if (end === -1) {
          tokens.push({ kind: "comment", text: line.slice(i) });
          i = line.length;
        } else {
          tokens.push({ kind: "comment", text: line.slice(i, end + 2) });
          i = end + 2;
          inBlockComment = false;
        }
        continue;
      }

      if (line.startsWith("//", i)) {
        tokens.push({ kind: "comment", text: line.slice(i) });
        break;
      }
      if (line.startsWith("/*", i)) {
        const end = line.indexOf("*/", i + 2);
        if (end === -1) {
          tokens.push({ kind: "comment", text: line.slice(i) });
          inBlockComment = true;
          break;
        }
        tokens.push({ kind: "comment", text: line.slice(i, end + 2) });
        i = end + 2;
        continue;
      }

      const ch = line[i]!;
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < line.length) {
          if (line[j] === "\\") {
            j += 2;
            continue;
          }
          if (line[j] === ch) {
            j += 1;
            break;
          }
          j += 1;
        }
        tokens.push({ kind: "string", text: line.slice(i, j) });
        i = j;
        continue;
      }

      if (/\d/.test(ch)) {
        const m = line.slice(i).match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?[fFuUlL]*)/);
        const text = m ? m[0] : ch;
        tokens.push({ kind: "number", text });
        i += text.length;
        continue;
      }

      if (/[a-zA-Z_]/.test(ch)) {
        const m = line.slice(i).match(/^[a-zA-Z_]\w*/);
        const text = m ? m[0] : ch;
        let kind: HighlightTokenKind = "identifier";
        if (C_KEYWORDS.has(text)) kind = "keyword";
        else if (C_TYPES.has(text)) kind = "type";
        else if (/^[A-Z][A-Z0-9_]{2,}$/.test(text)) kind = "macro";
        tokens.push({ kind, text });
        i += text.length;
        continue;
      }

      if (/[(){}\[\];,.:+\-*/%&|^!~=<>?]/.test(ch)) {
        tokens.push({ kind: "punctuation", text: ch });
        i += 1;
        continue;
      }

      const ws = line.slice(i).match(/^\s+/);
      const text = ws ? ws[0] : ch;
      tokens.push({ kind: "plain", text });
      i += text.length;
    }

    result.push(tokens);
  }

  return result;
}

function offsetToLineCol(code: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < offset && i < code.length; i++) {
    if (code[i] === "\n") {
      line += 1;
      lastNl = i;
    }
  }
  return { line, column: offset - lastNl };
}

/**
 * 括号匹配查找：给定光标偏移，支持 ()、{}、[] 双向匹配，并自动忽略字符串和注释中的括号。
 */
export function findMatchingBracket(code: string, offset: number): BracketMatch | null {
  const opens: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const closes: Record<string, string> = { ")": "(", "}": "{", "]": "[" };

  let targetIdx = offset;
  if (targetIdx < 0 || targetIdx >= code.length || (!opens[code[targetIdx]!] && !closes[code[targetIdx]!])) {
    if (offset - 1 >= 0 && (opens[code[offset - 1]!] || closes[code[offset - 1]!])) {
      targetIdx = offset - 1;
    } else {
      return null;
    }
  }

  // 构建有效括号列表（跳过字符串与注释）
  const validBrackets: Array<{ index: number; ch: string }> = [];
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    const next = code[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "/" && next === "/") { inLineComment = true; i += 1; continue; }
    if (ch === "/" && next === "*") { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (opens[ch] || closes[ch]) {
      validBrackets.push({ index: i, ch });
    }
  }

  const stack: Array<{ index: number; ch: string }> = [];
  for (const item of validBrackets) {
    if (opens[item.ch]) {
      stack.push(item);
    } else {
      const top = stack.pop();
      if (!top || opens[top.ch] !== item.ch) continue;
      if (top.index === targetIdx || item.index === targetIdx) {
        const openPos = offsetToLineCol(code, top.index);
        const closePos = offsetToLineCol(code, item.index);
        return {
          openOffset: top.index,
          closeOffset: item.index,
          openLine: openPos.line,
          openColumn: openPos.column,
          closeLine: closePos.line,
          closeColumn: closePos.column,
          pair: `${top.ch}${item.ch}` as "()" | "{}" | "[]",
        };
      }
    }
  }
  return null;
}

/**
 * C/C++ 代码格式化器：规范化缩进、大括号块层级、预处理指令对齐并去除多余尾随空格。
 */
export function formatCCode(code: string, indentSize = 2): string {
  const unit = " ".repeat(indentSize);
  const rawLines = code.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let level = 0;
  let blankRun = 0;

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      blankRun += 1;
      if (blankRun <= 1 && out.length > 0) {
        out.push("");
      }
      continue;
    }
    blankRun = 0;

    if (trimmed.startsWith("#")) {
      out.push(trimmed);
      continue;
    }

    const startsWithClose = trimmed.startsWith("}");
    const isCaseLabel = /^(case\b|default\s*:)/.test(trimmed);
    const effectiveLevel = Math.max(0, level - (startsWithClose ? 1 : 0) - (isCaseLabel ? 1 : 0));
    out.push(unit.repeat(effectiveLevel) + trimmed);

    // 统计本行净大括号变化（忽略注释和字符串）
    const stripped = trimmed
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/\/\*.*?\*\//g, "")
      .replace(/\/\/.*$/, "");
    let delta = 0;
    for (const ch of stripped) {
      if (ch === "{") delta += 1;
      else if (ch === "}") delta -= 1;
    }
    level = Math.max(0, level + delta);
  }

  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return out.join("\n") + (out.length > 0 ? "\n" : "");
}

/**
 * 智能补全建议：结合项目 UI 控件 ID、硬件外设/引脚、统一变量、自定义函数与常用嵌入式 API。
 */
export function getCompletionSuggestions(
  project: NexoraProject,
  prefix: string
): CompletionItem[] {
  const items: CompletionItem[] = [];

  for (const v of project.logic.variables) {
    items.push({
      label: v.cSymbol,
      insertText: v.cSymbol,
      kind: "variable",
      detail: `变量 ${v.name} (${v.type}, ${v.id})`,
    });
  }

  for (const page of project.ui.pages) {
    for (const w of page.widgets) {
      items.push({
        label: w.id,
        insertText: `"${w.id}"`,
        kind: "widget",
        detail: `UI 控件 ${w.name} [${w.type}]`,
      });
    }
  }

  for (const p of project.hardware.peripherals) {
    items.push({
      label: p.id,
      insertText: `"${p.id}"`,
      kind: "peripheral",
      detail: `硬件外设 ${p.name} [${p.kind}]`,
    });
  }

  for (const pin of project.hardware.pins) {
    items.push({
      label: `GPIO_NUM_${pin.gpio}`,
      insertText: `GPIO_NUM_${pin.gpio}`,
      kind: "pin",
      detail: `${pin.label} (${pin.id}, ${pin.mode})`,
    });
  }

  for (const fn of project.logic.functions) {
    items.push({
      label: fn.cSymbol,
      insertText: `${fn.cSymbol}()`,
      kind: "function",
      detail: `自定义函数 ${fn.name} -> ${fn.returnType}`,
    });
  }

  items.push(...EMBEDDED_APIS);

  const q = prefix.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) || item.detail.toLowerCase().includes(q)
  );
}

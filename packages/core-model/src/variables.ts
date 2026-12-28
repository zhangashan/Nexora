import { createObjectId, type PageId, type VariableId, type WidgetId } from "./ids.js";

/**
 * Nexora 统一变量系统
 * UI 设计器、Blockly、代码编辑器和在线调试共享同一变量定义。
 */

export const VARIABLE_TYPES = ["bool", "int32", "float32", "string", "color", "enum"] as const;
export type VariableType = (typeof VARIABLE_TYPES)[number];

export const VARIABLE_SCOPES = ["global", "page", "local"] as const;
export type VariableScope = (typeof VARIABLE_SCOPES)[number];

export type VariableValue = boolean | number | string;

export interface ProjectVariable {
  id: VariableId;
  /** 用户可读显示名称 */
  name: string;
  /** 生成 C/C++ 代码时的合法符号名 */
  cSymbol: string;
  type: VariableType;
  scope: VariableScope;
  /** scope === "page" 时关联的页面 ID */
  pageId?: PageId;
  initialValue: VariableValue;
  /** type === "enum" 时的合法枚举项 */
  enumValues?: string[];
  /** 是否持久化到 NVS/Flash */
  persistent: boolean;
  /** 是否默认加入在线调试监视列表 */
  debugWatch: boolean;
  description?: string;
}

export type VariableBindingDirection = "read" | "write" | "two_way";

export interface VariableBinding {
  widgetId: WidgetId;
  /** 控件属性名，如 "text"、"value"、"checked"、"color" */
  property: string;
  variableId: VariableId;
  direction: VariableBindingDirection;
  /** 可选的格式化模板，如 "转速: {value} RPM" */
  format?: string;
}

const C_RESERVED_KEYWORDS = new Set([
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if",
  "inline", "int", "long", "register", "restrict", "return", "short", "signed",
  "sizeof", "static", "struct", "switch", "typedef", "union", "unsigned", "void",
  "volatile", "while", "bool", "true", "false", "class", "namespace", "template",
  "public", "private", "protected", "new", "delete", "this", "nullptr",
]);

const C_IDENTIFIER_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isValidCIdentifier(name: string): boolean {
  return C_IDENTIFIER_REGEX.test(name) && !C_RESERVED_KEYWORDS.has(name);
}

export function toSafeCSymbol(name: string, fallbackPrefix = "nx_var"): string {
  const cleaned = name
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) {
    return `${fallbackPrefix}_0`;
  }
  const prefixed = /^[0-9]/.test(cleaned) ? `${fallbackPrefix}_${cleaned}` : cleaned;
  if (C_RESERVED_KEYWORDS.has(prefixed)) {
    return `${fallbackPrefix}_${prefixed}`;
  }
  return prefixed;
}

export function getDefaultValueForType(type: VariableType): VariableValue {
  switch (type) {
    case "bool":
      return false;
    case "int32":
    case "float32":
      return 0;
    case "string":
      return "";
    case "color":
      return "#000000";
    case "enum":
      return "";
  }
}

const HEX_COLOR_REGEX = /^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

export function validateVariableValue(
  type: VariableType,
  value: unknown,
  enumValues?: string[]
): { valid: boolean; reason?: string } {
  switch (type) {
    case "bool":
      return typeof value === "boolean" ? { valid: true } : { valid: false, reason: "bool 类型初始值必须为布尔值" };
    case "int32":
      if (typeof value !== "number" || !Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
        return { valid: false, reason: "int32 类型初始值必须为 32 位有符号整数" };
      }
      return { valid: true };
    case "float32":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { valid: false, reason: "float32 类型初始值必须为有限数值" };
      }
      return { valid: true };
    case "string":
      return typeof value === "string" ? { valid: true } : { valid: false, reason: "string 类型初始值必须为字符串" };
    case "color":
      if (typeof value !== "string" || !HEX_COLOR_REGEX.test(value)) {
        return { valid: false, reason: "color 类型初始值必须为 #RRGGBB 或 #RRGGBBAA 十六进制颜色" };
      }
      return { valid: true };
    case "enum":
      if (typeof value !== "string") {
        return { valid: false, reason: "enum 类型初始值必须为字符串" };
      }
      if (enumValues && enumValues.length > 0 && !enumValues.includes(value)) {
        return { valid: false, reason: `enum 初始值 "${value}" 不在枚举列表 [${enumValues.join(", ")}] 中` };
      }
      return { valid: true };
  }
}

export function createVariable(input: {
  id?: VariableId;
  name: string;
  cSymbol?: string;
  type: VariableType;
  scope?: VariableScope;
  pageId?: PageId;
  initialValue?: VariableValue;
  enumValues?: string[];
  persistent?: boolean;
  debugWatch?: boolean;
  description?: string;
}): ProjectVariable {
  const cSymbol = input.cSymbol ?? toSafeCSymbol(input.name);
  return {
    id: input.id ?? createObjectId("var", cSymbol),
    name: input.name,
    cSymbol,
    type: input.type,
    scope: input.scope ?? "global",
    pageId: input.pageId,
    initialValue: input.initialValue ?? getDefaultValueForType(input.type),
    enumValues: input.enumValues,
    persistent: input.persistent ?? false,
    debugWatch: input.debugWatch ?? true,
    description: input.description,
  };
}

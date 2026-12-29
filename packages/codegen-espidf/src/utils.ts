import { createHash } from "node:crypto";
import type { IrNodeId, NexoraProject, VariableType } from "@nexora/core-model";

export interface SourceMapSpanRecord {
  /** 相对于 generated/ 的正斜杠路径，如 "firmware/components/nexora_ui/nexora_ui.c" */
  file: string;
  startLine: number;
  endLine: number;
  widgetId?: string;
  pageId?: string;
  blockId?: string;
  irNodeId?: IrNodeId;
  pinId?: string;
  gpio?: number;
  peripheralId?: string;
  assetId?: string;
  symbol?: string;
}

export interface GeneratedSourceMapFile {
  schemaVersion: string;
  generatedAt: string;
  projectModelHash: string;
  entries: SourceMapSpanRecord[];
}

export interface EmittedFile {
  /** 相对于 generated/ 目录的正斜杠路径 */
  relativePath: string;
  content: string;
  sourceIrIds: IrNodeId[];
  sourceMapEntries: SourceMapSpanRecord[];
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function computeProjectModelHash(project: NexoraProject): string {
  const hashInput = {
    meta: {
      id: project.meta.id,
      name: project.meta.name,
      schemaVersion: project.meta.schemaVersion,
      targetMcuId: project.meta.targetMcuId,
      displayProfileId: project.meta.displayProfileId,
      toolchain: project.meta.toolchain,
    },
    hardware: project.hardware,
    ui: project.ui,
    logic: project.logic,
    assets: project.assets,
    debug: project.debug,
  };
  return sha256Hex(JSON.stringify(hashInput));
}

export function sanitizeCIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, "_");
  if (!cleaned) return "_nexora_id";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function escapeCString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

export function hexColorToRgb24(hex?: string, fallback = "0x000000"): string {
  if (!hex) return fallback;
  const trimmed = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `0x${trimmed.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split("")
      .map((c) => c + c)
      .join("");
    return `0x${expanded.toUpperCase()}`;
  }
  return fallback;
}

export function variableTypeToCType(type: VariableType | "void"): string {
  switch (type) {
    case "bool":
      return "bool";
    case "int32":
      return "int32_t";
    case "float32":
      return "float";
    case "string":
      return "char";
    case "color":
      return "uint32_t";
    case "enum":
      return "int32_t";
    case "void":
      return "void";
    default: {
      const _exhaustive: never = type;
      return String(_exhaustive);
    }
  }
}

/** Scratch 积木 ID 可能含 "*"、"/" 等字符，写入块注释前需转义。 */
export function sanitizeCComment(value: string): string {
  return value.replace(/\*\//g, "* /").replace(/\/\*/g, "/ *").replace(/[\r\n]+/g, " ");
}

/** Scratch 侧的值常以字符串 "0"/"1" 传递。 */
export function toBool(value: unknown): boolean {
  if (typeof value === "string") {
    const s = value.trim().toLowerCase();
    return s !== "" && s !== "0" && s !== "false";
  }
  return Boolean(value);
}

export function toNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : fallback;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

export function formatCInitialValue(type: VariableType, value: unknown): string {
  switch (type) {
    case "bool":
      return toBool(value) ? "true" : "false";
    case "int32":
    case "enum": {
      const n = Math.max(-2147483648, Math.min(2147483647, Math.trunc(toNumber(value))));
      return n === -2147483648 ? "(-2147483647 - 1)" : String(n);
    }
    case "float32": {
      const num = toNumber(value);
      const s = String(num);
      return /[.e]/.test(s) ? `${s}f` : `${s}.0f`;
    }
    case "color":
      return hexColorToRgb24(typeof value === "string" ? value : undefined, "0x000000");
    case "string":
      return `"${escapeCString(typeof value === "string" ? value : "")}"`;
    default: {
      const _exhaustive: never = type;
      return String(_exhaustive);
    }
  }
}

export class MappedCodeBuilder {
  private readonly lines: string[] = [];
  private readonly spans: SourceMapSpanRecord[] = [];
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  line(text = ""): void {
    this.lines.push(text);
  }

  /** 追加多行 C 代码 */
  raw(text: string): void {
    for (const l of text.replace(/^\n/, "").replace(/\n$/, "").split("\n")) this.lines.push(l);
  }

  block(
    meta: Omit<SourceMapSpanRecord, "file" | "startLine" | "endLine">,
    fn: () => void
  ): void {
    const startLine = this.lines.length + 1;
    const tags: string[] = [];
    if (meta.widgetId) tags.push(`widget=${meta.widgetId}`);
    if (meta.pageId) tags.push(`page=${meta.pageId}`);
    if (meta.irNodeId) tags.push(`ir=${meta.irNodeId}`);
    if (meta.blockId) tags.push(`block=${meta.blockId}`);
    if (meta.pinId) tags.push(`pin=${meta.pinId}`);
    if (meta.gpio !== undefined) tags.push(`gpio=${meta.gpio}`);
    if (meta.peripheralId) tags.push(`peripheral=${meta.peripheralId}`);
    if (meta.assetId) tags.push(`asset=${meta.assetId}`);
    if (tags.length > 0) {
      this.lines.push(`/* @nexora-map ${sanitizeCComment(tags.join(" "))} */`);
    }
    fn();
    const endLine = this.lines.length;
    this.spans.push({
      file: this.filePath,
      startLine,
      endLine,
      ...meta,
    });
  }

  build(): { content: string; spans: SourceMapSpanRecord[] } {
    return {
      content: this.lines.join("\n") + "\n",
      spans: this.spans,
    };
  }
}

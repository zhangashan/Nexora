import { readFile } from "node:fs/promises";
import * as path from "node:path";
import type { DiagnosticSeverity, ProjectDiagnostic } from "@nexora/core-model";

export interface SourceMapSpan {
  file: string;
  startLine: number;
  endLine: number;
  widgetId?: string;
  pageId?: string;
  blockId?: string;
  irNodeId?: string;
  pinId?: string;
  gpio?: number;
  peripheralId?: string;
  assetId?: string;
  symbol?: string;
}

export interface SourceMapIndex {
  entries: SourceMapSpan[];
}

export interface MappedBuildDiagnostic extends ProjectDiagnostic {
  file?: string;
  line?: number;
  column?: number;
  widgetId?: string;
  pageId?: string;
  blockId?: string;
  irNodeId?: string;
  pinId?: string;
  gpio?: number;
  peripheralId?: string;
  assetId?: string;
  rawLine: string;
}

function normalizeRelPath(rawFile: string, projectDir?: string): string {
  const slash = rawFile.replace(/\\/g, "/");
  if (projectDir) {
    const base = path.resolve(projectDir).replace(/\\/g, "/");
    if (slash.startsWith(base + "/")) {
      return slash.slice(base.length + 1);
    }
  }
  const genIdx = slash.indexOf("generated/");
  if (genIdx >= 0) {
    return slash.slice(genIdx);
  }
  const fwIdx = slash.indexOf("firmware/");
  if (fwIdx >= 0) {
    return `generated/${slash.slice(fwIdx)}`;
  }
  const userIdx = slash.indexOf("user/");
  if (userIdx >= 0) {
    return slash.slice(userIdx);
  }
  return slash;
}

function matchSpan(
  entries: readonly SourceMapSpan[],
  normalizedFile: string,
  line: number
): SourceMapSpan | undefined {
  const candidates = entries.filter((e) => {
    const eNorm = e.file.replace(/\\/g, "/");
    return (
      normalizedFile === eNorm ||
      normalizedFile === `generated/${eNorm}` ||
      normalizedFile.endsWith(`/${eNorm}`) ||
      eNorm.endsWith(`/${normalizedFile}`)
    );
  });

  // 优先精确命中最小行跨度（例如控件/积木语句块优先于外层事件函数）
  const matching = candidates
    .filter((e) => line >= e.startLine && line <= e.endLine)
    .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine));

  return matching[0];
}

function pickPrimaryTarget(span: SourceMapSpan | undefined, fallbackFile?: string): {
  targetId?: string;
  targetKind?: string;
  path?: string;
} {
  if (!span) {
    return fallbackFile
      ? { targetId: fallbackFile, targetKind: "source_file", path: fallbackFile }
      : {};
  }
  if (span.blockId) {
    return { targetId: span.blockId, targetKind: "block", path: span.file };
  }
  if (span.widgetId) {
    return { targetId: span.widgetId, targetKind: "widget", path: span.file };
  }
  if (span.pinId) {
    return { targetId: span.pinId, targetKind: "pin", path: span.file };
  }
  if (span.peripheralId) {
    return { targetId: span.peripheralId, targetKind: "peripheral", path: span.file };
  }
  if (span.assetId) {
    return { targetId: span.assetId, targetKind: "asset", path: span.file };
  }
  if (span.pageId) {
    return { targetId: span.pageId, targetKind: "page", path: span.file };
  }
  if (span.irNodeId) {
    return { targetId: span.irNodeId, targetKind: "ir_node", path: span.file };
  }
  return fallbackFile
    ? { targetId: fallbackFile, targetKind: "source_file", path: fallbackFile }
    : {};
}

const GCC_LINE_RE =
  /^(.+?):(\d+):(?:(\d+):)?\s*(fatal error|error|warning|note):\s*(.+)$/;
const CMAKE_ERROR_RE = /^CMake Error at (.+?):(\d+)(?:\s*\([^)]+\))?:\s*(.*)$/;
const LINKER_UNDEF_RE = /^(.+?):(\d+):\s*undefined reference to\s+[`']([^'\`]+)[`']/;
const LINKER_PLAIN_UNDEF_RE = /undefined reference to\s+[`']([^'\`]+)[`']/;

/**
 * 解析 GCC/Clang/CMake/Ninja/Linker 输出，并结合 source-map 映射回控件/积木/引脚/外设/源文件
 */
export function parseAndMapCompilerOutput(
  outputLines: readonly string[],
  sourceMap?: SourceMapIndex,
  projectDir?: string
): MappedBuildDiagnostic[] {
  const results: MappedBuildDiagnostic[] = [];
  const spans = sourceMap?.entries ?? [];

  for (let i = 0; i < outputLines.length; i += 1) {
    const rawLine = outputLines[i].trimEnd();
    if (!rawLine.trim()) continue;

    // 1. GCC / Clang 诊断
    const gccMatch = GCC_LINE_RE.exec(rawLine);
    if (gccMatch) {
      const [, fileRaw, lineStr, colStr, levelRaw, msg] = gccMatch;
      const line = Number.parseInt(lineStr, 10);
      const column = colStr ? Number.parseInt(colStr, 10) : undefined;
      const severity: DiagnosticSeverity =
        levelRaw === "warning" ? "warning" : levelRaw === "note" ? "info" : "error";
      const normFile = normalizeRelPath(fileRaw, projectDir);
      const span = matchSpan(spans, normFile, line);
      const primary = pickPrimaryTarget(span, normFile);

      results.push({
        code: severity === "warning" ? "COMPILER_WARNING" : severity === "info" ? "COMPILER_NOTE" : "COMPILER_ERROR",
        severity,
        message: msg.trim(),
        file: normFile,
        line,
        column,
        widgetId: span?.widgetId,
        pageId: span?.pageId,
        blockId: span?.blockId,
        irNodeId: span?.irNodeId,
        pinId: span?.pinId,
        gpio: span?.gpio,
        peripheralId: span?.peripheralId,
        assetId: span?.assetId,
        targetId: primary.targetId,
        targetKind: primary.targetKind,
        path: primary.path ? `${primary.path}:${line}` : `${normFile}:${line}`,
        rawLine,
      });
      continue;
    }

    // 2. CMake 错误
    const cmakeMatch = CMAKE_ERROR_RE.exec(rawLine);
    if (cmakeMatch) {
      const [, fileRaw, lineStr, tail] = cmakeMatch;
      const line = Number.parseInt(lineStr, 10);
      const normFile = normalizeRelPath(fileRaw, projectDir);
      const nextLine = outputLines[i + 1]?.trim();
      const msg = tail.trim() || nextLine || "CMake 配置错误";
      results.push({
        code: "CMAKE_ERROR",
        severity: "error",
        message: msg,
        file: normFile,
        line,
        targetId: normFile,
        targetKind: "cmake_file",
        path: `${normFile}:${line}`,
        rawLine,
      });
      continue;
    }

    // 3. Linker 未定义符号错误
    const ldFileMatch = LINKER_UNDEF_RE.exec(rawLine);
    if (ldFileMatch) {
      const [, fileRaw, lineStr, symbol] = ldFileMatch;
      const line = Number.parseInt(lineStr, 10);
      const normFile = normalizeRelPath(fileRaw, projectDir);
      const span =
        matchSpan(spans, normFile, line) ?? spans.find((s) => s.symbol === symbol);
      const primary = pickPrimaryTarget(span, normFile);
      results.push({
        code: "LINKER_UNDEFINED_REFERENCE",
        severity: "error",
        message: `链接错误：未定义的符号 "${symbol}"`,
        file: normFile,
        line,
        widgetId: span?.widgetId,
        blockId: span?.blockId,
        irNodeId: span?.irNodeId,
        pinId: span?.pinId,
        gpio: span?.gpio,
        peripheralId: span?.peripheralId,
        targetId: primary.targetId,
        targetKind: primary.targetKind,
        path: `${normFile}:${line}`,
        rawLine,
      });
      continue;
    }

    const ldPlainMatch = LINKER_PLAIN_UNDEF_RE.exec(rawLine);
    if (ldPlainMatch) {
      const symbol = ldPlainMatch[1];
      const span = spans.find((s) => s.symbol === symbol);
      const primary = pickPrimaryTarget(span);
      results.push({
        code: "LINKER_UNDEFINED_REFERENCE",
        severity: "error",
        message: `链接错误：未定义的符号 "${symbol}"`,
        widgetId: span?.widgetId,
        blockId: span?.blockId,
        irNodeId: span?.irNodeId,
        pinId: span?.pinId,
        gpio: span?.gpio,
        peripheralId: span?.peripheralId,
        targetId: primary.targetId ?? symbol,
        targetKind: primary.targetKind ?? "symbol",
        path: primary.path,
        rawLine,
      });
    }
  }

  return results;
}

/**
 * 从项目目录读取 generated/source-map.json（若不存在返回空索引）
 */
export async function loadSourceMapFromProjectDir(projectDir: string): Promise<SourceMapIndex> {
  const smPath = path.join(path.resolve(projectDir), "generated", "source-map.json");
  try {
    const raw = await readFile(smPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<SourceMapIndex>;
    if (Array.isArray(parsed.entries)) {
      return { entries: parsed.entries };
    }
  } catch {
    // fallback to empty
  }
  return { entries: [] };
}

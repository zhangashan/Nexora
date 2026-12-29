import type { NexoraProject, UnifiedIrGraph } from "@nexora/core-model";
import {
  parseEspIdfLogicCToIr,
  type CRegionSpan,
  type CSyntaxIssue,
  type DegradedStatement,
  type ParsedHandlerInfo,
} from "./espidf-parser-c.js";
import { computeContentHash, normalizeProjectPath } from "./zones.js";

export type CodeBlocksConflictKind =
  | "non_logic_file"
  | "syntax_error"
  | "marker_corrupted"
  | "concurrent_edit"
  | "no_handlers_found";

export interface CodeBlocksConflict {
  id: string;
  kind: CodeBlocksConflictKind;
  severity: "error" | "warning";
  blocking: boolean;
  filePath: string;
  line?: number;
  titleZh: string;
  titleEn: string;
  detailZh: string;
  detailEn: string;
}

export interface CodeBlocksSyncSummary {
  handlerCount: number;
  totalStatements: number;
  convertedStatements: number;
  rawCStatements: number;
  userRegionCount: number;
  previousStatements: number;
  addedStatements: number;
  removedStatements: number;
  changedHandlers: string[];
}

export interface CodeBlocksSyncInput {
  cCode: string;
  project: NexoraProject;
  filePath?: string;
  /** 上次同步或生成时的逻辑 C 代码基线哈希（用于双侧修改冲突检测） */
  baselineCodeHash?: string;
  /** 上次同步或生成时的积木快照基线哈希（用于双侧修改冲突检测） */
  baselineBlocksHash?: string;
  /** 当前积木快照的序列化或哈希（未传时自动基于 project.logic 计算） */
  currentBlocksHash?: string;
  nowIso?: string;
}

export interface CodeBlocksSyncAnalysis {
  /** 是否允许直接同步（无阻塞错误且无未确认冲突） */
  ok: boolean;
  /** 是否可通过用户确认强制同步（例如存在 concurrent_edit / marker_corrupted 警告，但无语法错误） */
  canForceSync: boolean;
  hasSyntaxError: boolean;
  requiresConfirmation: boolean;
  filePath: string;
  codeHash: string;
  blocksHash: string;
  ir: UnifiedIrGraph;
  conflicts: CodeBlocksConflict[];
  syntaxIssues: CSyntaxIssue[];
  regions: CRegionSpan[];
  handlers: ParsedHandlerInfo[];
  degradedStatements: DegradedStatement[];
  summary: CodeBlocksSyncSummary;
}

/**
 * 判断文件是否为可反向同步回积木的 Nexora 逻辑 C 文件。
 */
export function isSyncableLogicFile(filePath: string): boolean {
  const norm = normalizeProjectPath(filePath).toLowerCase();
  if (!norm) return false;
  if (
    norm === "logic/nx_logic.c" ||
    norm === "nx_logic.c" ||
    norm === "nexora_logic.c" ||
    norm.endsWith("/nexora_logic.c") ||
    norm.endsWith("/nx_logic.c")
  ) {
    return true;
  }
  return false;
}

/**
 * 计算项目积木/逻辑状态哈希，用于检测代码与积木双侧并发修改。
 */
export function computeProjectBlocksHash(project: NexoraProject): string {
  const logic = project.logic as unknown as Record<string, unknown> | undefined;
  return computeContentHash(
    JSON.stringify({
      blocks: logic?.blocks ?? null,
      events: logic?.events ?? [],
      variables: logic?.variables ?? [],
    })
  );
}

function countIrStatements(ir: UnifiedIrGraph | undefined): number {
  if (!ir || !Array.isArray(ir.nodes)) return 0;
  return ir.nodes.filter(
    (n) =>
      n.kind === "logic_statement" ||
      n.kind === "ui_op" ||
      n.kind === "hardware_op" ||
      n.kind === "custom_code"
  ).length;
}

/**
 * 执行 C 代码 → 统一 IR 反向分析：
 * 1. 文件区域校验（拒绝 CMakeLists.txt / nexora_ui.c / user/ 等非逻辑文件）
 * 2. 语法与标记配对校验（括号/注释/字符串/NEXORA & USER_CODE 标记）
 * 3. 双侧并发编辑冲突检测（concurrent_edit）
 * 4. 反向解析生成 UnifiedIrGraph（不可表示的手写 C 自动优雅降级为 raw_c）
 * 5. 生成结构化变更摘要与冲突列表，供 GUI 展示确认或直接同步
 */
export function analyzeCodeToBlocksSync(input: CodeBlocksSyncInput): CodeBlocksSyncAnalysis {
  const filePath = input.filePath ?? "logic/nx_logic.c";
  const nowIso = input.nowIso ?? new Date().toISOString();
  const codeHash = computeContentHash(input.cCode);
  const blocksHash = input.currentBlocksHash ?? computeProjectBlocksHash(input.project);

  const emptyIr: UnifiedIrGraph = {
    version: "1.0.0",
    nodes: [],
    edges: [],
    sourceMap: [],
    syncStatus: { lastSyncedAt: nowIso, state: "conflict", conflicts: [] },
  };
  const emptySummary: CodeBlocksSyncSummary = {
    handlerCount: 0,
    totalStatements: 0,
    convertedStatements: 0,
    rawCStatements: 0,
    userRegionCount: 0,
    previousStatements: countIrStatements(input.project.logic?.ir),
    addedStatements: 0,
    removedStatements: 0,
    changedHandlers: [],
  };

  const conflicts: CodeBlocksConflict[] = [];

  // 1. 检查是否为可同步的逻辑 C 文件
  if (!isSyncableLogicFile(filePath)) {
    conflicts.push({
      id: "conflict_non_logic_file",
      kind: "non_logic_file",
      severity: "error",
      blocking: true,
      filePath,
      titleZh: "不支持同步非逻辑文件",
      titleEn: "Non-logic file cannot sync to blocks",
      detailZh: `文件 "${filePath}" 不是 Nexora 逻辑源码（nexora_logic.c / nx_logic.c），无法反向同步到积木工作区。`,
      detailEn: `File "${filePath}" is not a Nexora logic source file (nexora_logic.c / nx_logic.c) and cannot be synced to blocks.`,
    });
    return {
      ok: false,
      canForceSync: false,
      hasSyntaxError: false,
      requiresConfirmation: false,
      filePath,
      codeHash,
      blocksHash,
      ir: emptyIr,
      conflicts,
      syntaxIssues: [],
      regions: [],
      handlers: [],
      degradedStatements: [],
      summary: emptySummary,
    };
  }

  // 2. 执行 C 反向解析
  const parsed = parseEspIdfLogicCToIr(input.cCode, input.project, { filePath, nowIso });

  // 语法错误（阻塞）
  const fatalIssues = parsed.syntaxIssues.filter((x) => x.severity === "error");
  if (fatalIssues.length > 0) {
    fatalIssues.forEach((issue, idx) => {
      conflicts.push({
        id: `conflict_syntax_${idx + 1}`,
        kind: "syntax_error",
        severity: "error",
        blocking: true,
        filePath,
        line: issue.line,
        titleZh: "C 代码存在语法错误",
        titleEn: "C syntax error detected",
        detailZh: issue.message,
        detailEn: `Syntax error at line ${issue.line}: ${issue.code}`,
      });
    });
    return {
      ok: false,
      canForceSync: false,
      hasSyntaxError: true,
      requiresConfirmation: false,
      filePath,
      codeHash,
      blocksHash,
      ir: parsed.ir,
      conflicts,
      syntaxIssues: parsed.syntaxIssues,
      regions: parsed.regions,
      handlers: [],
      degradedStatements: [],
      summary: emptySummary,
    };
  }

  // 标记损坏警告（需用户确认）
  const markerIssues = parsed.syntaxIssues.filter((x) => x.code === "MARKER_UNBALANCED");
  markerIssues.forEach((issue, idx) => {
    conflicts.push({
      id: `conflict_marker_${idx + 1}`,
      kind: "marker_corrupted",
      severity: "warning",
      blocking: false,
      filePath,
      line: issue.line,
      titleZh: "代码区域标记不完整",
      titleEn: "Corrupted region marker",
      detailZh: `${issue.message}。强制同步将按现有函数结构解析并尽量保留自定义代码。`,
      detailEn: `Unbalanced region marker at line ${issue.line}. Force-sync will parse functions and preserve custom code as rawC.`,
    });
  });

  // 3. 双侧并发编辑冲突检测
  if (
    input.baselineCodeHash &&
    input.baselineBlocksHash &&
    input.baselineCodeHash !== codeHash &&
    input.baselineBlocksHash !== blocksHash
  ) {
    conflicts.push({
      id: "conflict_concurrent_edit",
      kind: "concurrent_edit",
      severity: "warning",
      blocking: false,
      filePath,
      titleZh: "检测到积木与 C 代码双侧同时修改",
      titleEn: "Concurrent edits detected in both blocks and C code",
      detailZh: "自上次同步以来，积木工作区和 C 逻辑源码均发生了变更。继续同步将以当前 C 代码覆盖积木工作区（可通过「撤销本次同步」恢复）。",
      detailEn: "Both the blocks workspace and C logic code changed since the last sync. Continuing will overwrite blocks with the C code (undoable).",
    });
  }

  // 若原项目有事件但解析出 0 个事件处理函数，给出明确冲突提示防止误清空积木
  const prevRoots = (input.project.logic?.ir?.nodes ?? []).filter(
    (n) => n.kind === "event_handler" || n.op === "fn.define"
  );
  if (parsed.handlers.length === 0 && (prevRoots.length > 0 || (input.project.logic?.events?.length ?? 0) > 0)) {
    conflicts.push({
      id: "conflict_no_handlers",
      kind: "no_handlers_found",
      severity: "warning",
      blocking: false,
      filePath,
      titleZh: "未识别到任何 Nexora 事件处理函数",
      titleEn: "No Nexora event handlers found",
      detailZh: "当前 C 源码中未找到 void nexora_on_* / void nx_script_* 函数。强制同步将清空积木工作区。",
      detailEn: "No void nexora_on_* / void nx_script_* handlers were found in the C source. Force-sync will clear the blocks workspace.",
    });
  }

  // 4. 变更摘要
  const totalStatements = parsed.convertedStatementCount + parsed.rawCStatementCount;
  const previousStatements = countIrStatements(input.project.logic?.ir);
  const delta = totalStatements - previousStatements;
  const userRegionCount = parsed.regions.filter((r) => r.kind === "user").length;

  const summary: CodeBlocksSyncSummary = {
    handlerCount: parsed.handlers.length,
    totalStatements,
    convertedStatements: parsed.convertedStatementCount,
    rawCStatements: parsed.rawCStatementCount,
    userRegionCount,
    previousStatements,
    addedStatements: delta > 0 ? delta : 0,
    removedStatements: delta < 0 ? -delta : 0,
    changedHandlers: parsed.handlers.map((h) => h.symbol),
  };

  const hasBlocking = conflicts.some((c) => c.blocking);
  const requiresConfirmation = !hasBlocking && conflicts.length > 0;

  return {
    ok: !hasBlocking && !requiresConfirmation,
    canForceSync: !hasBlocking,
    hasSyntaxError: false,
    requiresConfirmation,
    filePath,
    codeHash,
    blocksHash,
    ir: parsed.ir,
    conflicts,
    syntaxIssues: parsed.syntaxIssues,
    regions: parsed.regions,
    handlers: parsed.handlers,
    degradedStatements: parsed.degradedStatements,
    summary,
  };
}

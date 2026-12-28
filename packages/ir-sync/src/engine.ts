import {
  type IrSyncEngine,
  type IrSyncResult,
  type NexoraProject,
  type SyncConflict,
  type SyncStatus,
  type UnifiedIrGraph,
} from "@nexora/core-model";
import { blocklyWorkspaceToIr, irToBlocklyWorkspace } from "./blockly-ir.js";
import {
  GENERATED_LOGIC_SOURCE_PATH,
  generateLogicCCode,
  type GeneratedLogicOutput,
} from "./codegen-c.js";
import {
  applyManualMerge,
  computeThreeWayDiff,
  type ManualMergeChoice,
  type SyncBaseline,
  type ThreeWayDiffView,
} from "./conflict.js";
import { parseCCodeToIr } from "./parser-c.js";
import {
  assertWritableByGenerator,
  classifyFileZone,
  computeContentHash,
  filterProtectedGeneratorWrites,
  normalizeProjectPath,
  type ZoneGuardResult,
} from "./zones.js";

export interface ExtendedIrSyncResult extends IrSyncResult {
  generatedFiles?: Record<string, string>;
  blockedWrites?: ZoneGuardResult[];
  threeWayDiffs?: ThreeWayDiffView[];
}

interface PendingConflictRecord {
  conflict: SyncConflict;
  diff: ThreeWayDiffView;
  graphicalIr: UnifiedIrGraph;
  codeIr: UnifiedIrGraph;
  filePath: string;
}

/**
 * Nexora 统一 IR 双向互通引擎默认实现：
 * - Blockly JSON ↔ Unified IR ↔ C/C++
 * - 不可解析语法保留为 CustomCodeNode（kind="custom_code"），绝不静默丢失
 * - 严格隔离 generated/ 与 user/、只读框架代码
 * - 基线哈希追踪 + 双侧修改冲突检测 + 三方对比与合并（keep_graphical / keep_code / manual_merge）
 */
export class DefaultIrSyncEngine implements IrSyncEngine {
  private baseline: SyncBaseline | null = null;
  private pendingConflicts = new Map<string, PendingConflictRecord>();
  private lastGenerated: GeneratedLogicOutput | null = null;

  getBaseline(): SyncBaseline | null {
    return this.baseline;
  }

  getLastGenerated(): GeneratedLogicOutput | null {
    return this.lastGenerated;
  }

  getThreeWayDiff(conflictId: string): ThreeWayDiffView | null {
    return this.pendingConflicts.get(conflictId)?.diff ?? null;
  }

  private computeGraphicalHash(project: NexoraProject): string {
    return computeContentHash(
      JSON.stringify({
        blockly: project.logic.blockly,
        events: project.logic.events,
        variables: project.logic.variables,
        functions: project.logic.functions,
      })
    );
  }

  /**
   * 正向同步：图形化工作区 → Unified IR → C/C++（仅写入 generated/ 目录）
   */
  syncGraphicalToIr(project: NexoraProject): ExtendedIrSyncResult {
    const nowIso = new Date().toISOString();
    const ir = blocklyWorkspaceToIr(project, nowIso);
    const gen = generateLogicCCode(project, ir, nowIso);

    // 将 CodeSpan 写回 IR sourceMap
    for (const entry of ir.sourceMap) {
      const spanInfo = gen.nodeSpans.get(entry.irNodeId);
      if (spanInfo) {
        entry.codeFile = spanInfo.filePath;
        entry.codeSpan = spanInfo.span;
      }
    }

    const { allowedFiles, blocked } = filterProtectedGeneratorWrites(gen.files);
    const status: SyncStatus = {
      lastSyncedAt: nowIso,
      state: "synced",
      conflicts: [],
    };
    ir.syncStatus = status;

    project.logic.ir = ir;
    this.lastGenerated = { ...gen, files: allowedFiles };
    this.baseline = {
      syncedAt: nowIso,
      graphicalHash: this.computeGraphicalHash(project),
      codeHashes: { ...gen.hashes },
      generatedCode: { ...allowedFiles },
    };
    this.pendingConflicts.clear();

    return {
      ir,
      status,
      conflicts: [],
      generatedFiles: allowedFiles,
      blockedWrites: blocked,
    };
  }

  /**
   * 反向同步：C/C++ 代码修改 → Unified IR → Blockly JSON
   * - 检测图形化侧与代码侧是否同时自基线修改（concurrent_edit 冲突）
   * - 保护 user/ 目录与只读框架代码
   * - 不可转换语法保留为 custom_code 节点
   */
  syncCodeToIr(
    project: NexoraProject,
    modifiedFiles: Record<string, string>
  ): ExtendedIrSyncResult {
    const nowIso = new Date().toISOString();
    const blockedWrites: ZoneGuardResult[] = [];
    const conflicts: SyncConflict[] = [];
    const threeWayDiffs: ThreeWayDiffView[] = [];

    let targetLogicFile: string | null = null;
    let targetLogicCode: string | null = null;

    for (const [rawPath, content] of Object.entries(modifiedFiles)) {
      const normalized = normalizeProjectPath(rawPath);
      const zone = classifyFileZone(normalized);

      if (zone === "framework") {
        blockedWrites.push({
          allowed: false,
          zone,
          normalizedPath: normalized,
          code: "FRAMEWORK_ZONE_READONLY",
          reason: `忽略只读框架文件 "${normalized}" 的回写请求`,
        });
        continue;
      }
      if (zone === "user") {
        // user/ 目录独立保存，绝不覆盖，不强行转成 generated 积木
        continue;
      }
      if (normalized.endsWith(".c") || normalized.endsWith(".cpp")) {
        targetLogicFile = normalized;
        targetLogicCode = content;
      }
    }

    // 如果本次仅修改了 user/ 文件或无受控生成源码，保持现有 IR 同步状态
    if (!targetLogicFile || targetLogicCode === null) {
      const status: SyncStatus = {
        lastSyncedAt: this.baseline?.syncedAt ?? nowIso,
        state: project.logic.ir.syncStatus.state,
        conflicts: project.logic.ir.syncStatus.conflicts,
      };
      return {
        ir: project.logic.ir,
        status,
        conflicts: status.conflicts,
        blockedWrites,
      };
    }

    const parsed = parseCCodeToIr(targetLogicCode, targetLogicFile, project, nowIso);
    const currentGraphicalHash = this.computeGraphicalHash(project);
    const incomingCodeHash = computeContentHash(targetLogicCode);

    // 双侧并发修改检测：自上次基线以来，图形化侧改过，且代码侧也改过（且不同于基线）
    if (this.baseline) {
      const baseCode =
        this.baseline.generatedCode[targetLogicFile] ??
        this.baseline.generatedCode[GENERATED_LOGIC_SOURCE_PATH] ??
        "";
      const baseCodeHash =
        this.baseline.codeHashes[targetLogicFile] ??
        this.baseline.codeHashes[GENERATED_LOGIC_SOURCE_PATH];

      const graphicalChanged = currentGraphicalHash !== this.baseline.graphicalHash;
      const codeChanged = incomingCodeHash !== baseCodeHash;

      if (graphicalChanged && codeChanged) {
        const graphicalIr = blocklyWorkspaceToIr(project, nowIso);
        const graphicalGen = generateLogicCCode(project, graphicalIr, nowIso);
        const graphicalCode =
          graphicalGen.files[targetLogicFile] ??
          graphicalGen.files[GENERATED_LOGIC_SOURCE_PATH] ??
          "";

        if (computeContentHash(graphicalCode) !== incomingCodeHash) {
          const conflictId = `conflict_concurrent_${Date.now()}`;
          const diff = computeThreeWayDiff(
            baseCode,
            graphicalCode,
            targetLogicCode,
            targetLogicFile,
            conflictId
          );
          const conflict: SyncConflict = {
            id: conflictId,
            kind: "concurrent_edit",
            codeFile: targetLogicFile,
            message: `检测到图形化工作区与代码文件 "${targetLogicFile}" 同时修改（${diff.conflictHunkCount} 处冲突），请选择保留图形化、保留代码或手动合并`,
            graphicalSummary: `图形化侧包含 ${graphicalIr.nodes.length} 个 IR 节点`,
            codeSnippet: targetLogicCode.slice(0, 240),
            resolution: "unresolved",
          };
          conflicts.push(conflict);
          threeWayDiffs.push(diff);
          this.pendingConflicts.set(conflictId, {
            conflict,
            diff,
            graphicalIr,
            codeIr: parsed.ir,
            filePath: targetLogicFile,
          });

          const status: SyncStatus = {
            lastSyncedAt: this.baseline.syncedAt,
            state: "conflict",
            conflicts: [...conflicts, ...parsed.diagnostics],
          };
          project.logic.ir.syncStatus = status;

          return {
            ir: project.logic.ir,
            status,
            conflicts: status.conflicts,
            blockedWrites,
            threeWayDiffs,
          };
        }
      }
    }

    // 无并发冲突：代码侧顺利回写到 IR 与 Blockly 工作区
    const nextBlockly = irToBlocklyWorkspace(parsed.ir, project);
    project.logic.blockly = nextBlockly;

    const status: SyncStatus = {
      lastSyncedAt: nowIso,
      state: "synced",
      conflicts: parsed.diagnostics,
    };
    parsed.ir.syncStatus = status;
    project.logic.ir = parsed.ir;

    const regenerated = generateLogicCCode(project, parsed.ir, nowIso);
    this.lastGenerated = regenerated;
    this.baseline = {
      syncedAt: nowIso,
      graphicalHash: this.computeGraphicalHash(project),
      codeHashes: { ...regenerated.hashes, [targetLogicFile]: incomingCodeHash },
      generatedCode: { ...regenerated.files, [targetLogicFile]: targetLogicCode },
    };

    return {
      ir: parsed.ir,
      status,
      conflicts: parsed.diagnostics,
      generatedFiles: regenerated.files,
      blockedWrites,
    };
  }

  /**
   * 解决同步冲突：支持 keep_graphical（保留图形化）、keep_code（保留代码）、manual_merge（手动合并）。
   */
  resolveConflict(
    project: NexoraProject,
    conflictId: string,
    resolution: "keep_graphical" | "keep_code" | "manual_merge",
    manualOptions?: {
      mergedCode?: string;
      hunkChoices?: Record<string, ManualMergeChoice>;
    }
  ): ExtendedIrSyncResult {
    const record = this.pendingConflicts.get(conflictId);
    if (!record) {
      // 若无挂起记录，按 resolution 回退同步
      if (resolution === "keep_graphical") {
        return this.syncGraphicalToIr(project);
      }
      const nowIso = new Date().toISOString();
      const status: SyncStatus = {
        lastSyncedAt: nowIso,
        state: "synced",
        conflicts: [],
      };
      project.logic.ir.syncStatus = status;
      return { ir: project.logic.ir, status, conflicts: [] };
    }

    const nowIso = new Date().toISOString();
    this.pendingConflicts.delete(conflictId);

    if (resolution === "keep_graphical") {
      return this.syncGraphicalToIr(project);
    }

    if (resolution === "keep_code") {
      const codeIr = record.codeIr;
      project.logic.blockly = irToBlocklyWorkspace(codeIr, project);
      const status: SyncStatus = {
        lastSyncedAt: nowIso,
        state: "synced",
        conflicts: [],
      };
      codeIr.syncStatus = status;
      project.logic.ir = codeIr;
      const gen = generateLogicCCode(project, codeIr, nowIso);
      this.lastGenerated = gen;
      this.baseline = {
        syncedAt: nowIso,
        graphicalHash: this.computeGraphicalHash(project),
        codeHashes: { ...gen.hashes, [record.filePath]: computeContentHash(record.diff.codeSideCode) },
        generatedCode: { ...gen.files, [record.filePath]: record.diff.codeSideCode },
      };
      return { ir: codeIr, status, conflicts: [], generatedFiles: gen.files };
    }

    // manual_merge：支持直接提供合并后源码或逐 hunk 选择
    const mergedCode =
      manualOptions?.mergedCode ??
      applyManualMerge(record.diff, manualOptions?.hunkChoices ?? {});
    const parsed = parseCCodeToIr(mergedCode, record.filePath, project, nowIso);
    project.logic.blockly = irToBlocklyWorkspace(parsed.ir, project);

    const status: SyncStatus = {
      lastSyncedAt: nowIso,
      state: "synced",
      conflicts: parsed.diagnostics,
    };
    parsed.ir.syncStatus = status;
    project.logic.ir = parsed.ir;

    const gen = generateLogicCCode(project, parsed.ir, nowIso);
    this.lastGenerated = gen;
    this.baseline = {
      syncedAt: nowIso,
      graphicalHash: this.computeGraphicalHash(project),
      codeHashes: { ...gen.hashes, [record.filePath]: computeContentHash(mergedCode) },
      generatedCode: { ...gen.files, [record.filePath]: mergedCode },
    };

    return {
      ir: parsed.ir,
      status,
      conflicts: parsed.diagnostics,
      generatedFiles: { ...gen.files, [record.filePath]: mergedCode },
    };
  }

  /**
   * 校验任意路径是否允许由代码生成器写入（用于对外暴露保护守卫）。
   */
  checkGeneratorWriteGuard(filePath: string): ZoneGuardResult {
    return assertWritableByGenerator(filePath);
  }
}

export function createIrSyncEngine(): DefaultIrSyncEngine {
  return new DefaultIrSyncEngine();
}

import type {
  AssetId,
  CodeNodeId,
  EventId,
  FunctionId,
  IrNodeId,
  NexoraObjectId,
  PageId,
  PeripheralId,
  PinId,
  VariableId,
  WidgetId,
} from "./ids.js";

/**
 * Nexora 统一中间表示层 (Unified IR)
 * 串联 UI 设计器、Blockly 图形化逻辑、硬件配置、资源与 C/C++ 代码编辑器。
 */

export const IR_NODE_KINDS = [
  "ui_page",
  "ui_widget",
  "event_handler",
  "logic_statement",
  "logic_expression",
  "variable_ref",
  "hardware_op",
  "ui_op",
  "function_call",
  "asset_ref",
  "custom_code",
] as const;

export type IrNodeKind = (typeof IR_NODE_KINDS)[number];

export interface CodeSpan {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface IrNode {
  id: IrNodeId;
  kind: IrNodeKind;
  /** 具体操作码，如 "gpio.write"、"ui.set_text"、"var.toggle"、"if"、"raw_c" */
  op: string;
  label?: string;
  /** 关联的项目领域对象稳定 ID */
  targetObjectId?:
    | PageId
    | WidgetId
    | EventId
    | VariableId
    | FunctionId
    | PeripheralId
    | PinId
    | AssetId
    | CodeNodeId;
  /** 结构化参数（供代码生成与双向同步使用） */
  params: Record<string, unknown>;
  /** 不可转回积木的原生 C/C++ 片段（kind === "custom_code" 时保留原文） */
  rawCode?: string;
  /** 子节点有序列表（语句块、分支体等） */
  children?: IrNodeId[];
}

export interface IrEdge {
  from: IrNodeId;
  to: IrNodeId;
  relation: "next" | "branch_true" | "branch_false" | "argument" | "handles" | "reads" | "writes";
}

export interface IrSourceMapEntry {
  irNodeId: IrNodeId;
  uiObjectId?: NexoraObjectId;
  blockId?: string;
  codeFile?: string;
  codeSpan?: CodeSpan;
}

export type SyncConflictKind =
  | "concurrent_edit"
  | "unrepresentable_code"
  | "missing_target_object"
  | "type_mismatch";

export interface SyncConflict {
  id: string;
  kind: SyncConflictKind;
  irNodeId?: IrNodeId;
  blockId?: string;
  codeFile?: string;
  codeSpan?: CodeSpan;
  message: string;
  graphicalSummary?: string;
  codeSnippet?: string;
  resolution?: "keep_graphical" | "keep_code" | "manual_merge" | "unresolved";
}

export interface SyncStatus {
  lastSyncedAt: string;
  state: "synced" | "dirty_graphical" | "dirty_code" | "conflict";
  conflicts: SyncConflict[];
}

export interface UnifiedIrGraph {
  version: string;
  nodes: IrNode[];
  edges: IrEdge[];
  sourceMap: IrSourceMapEntry[];
  syncStatus: SyncStatus;
}

export function createEmptyIrGraph(nowIso = new Date().toISOString()): UnifiedIrGraph {
  return {
    version: "1.0.0",
    nodes: [],
    edges: [],
    sourceMap: [],
    syncStatus: {
      lastSyncedAt: nowIso,
      state: "synced",
      conflicts: [],
    },
  };
}

export function findIrNodesByObjectId(ir: UnifiedIrGraph, objectId: string): IrNode[] {
  return ir.nodes.filter((n) => n.targetObjectId === objectId);
}

export function buildSourceMapIndex(ir: UnifiedIrGraph): {
  byIrNodeId: Map<IrNodeId, IrSourceMapEntry>;
  byBlockId: Map<string, IrSourceMapEntry>;
  byUiObjectId: Map<string, IrSourceMapEntry[]>;
} {
  const byIrNodeId = new Map<IrNodeId, IrSourceMapEntry>();
  const byBlockId = new Map<string, IrSourceMapEntry>();
  const byUiObjectId = new Map<string, IrSourceMapEntry[]>();

  for (const entry of ir.sourceMap) {
    byIrNodeId.set(entry.irNodeId, entry);
    if (entry.blockId) {
      byBlockId.set(entry.blockId, entry);
    }
    if (entry.uiObjectId) {
      const list = byUiObjectId.get(entry.uiObjectId) ?? [];
      list.push(entry);
      byUiObjectId.set(entry.uiObjectId, list);
    }
  }
  return { byIrNodeId, byBlockId, byUiObjectId };
}

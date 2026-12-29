export type {
  IrEdge,
  IrNode,
  IrSourceMapEntry,
  IrSyncEngine,
  IrSyncResult,
  SyncConflict,
  SyncStatus,
  UnifiedIrGraph,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/ir-sync" as const;

export * from "./zones.js";
export * from "./conflict.js";
export * from "./blockly-ir.js";
export * from "./codegen-c.js";
export * from "./parser-c.js";
export * from "./espidf-parser-c.js";
export * from "./code-blocks-sync.js";
export * from "./engine.js";

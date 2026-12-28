export type {
  CodeEditorController,
  CodeEditorDocument,
  CustomCodeNode,
  ProjectDiagnostic,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/code-editor" as const;

export * from "./language.js";
export * from "./search.js";
export * from "./file-tree.js";
export * from "./controller.js";

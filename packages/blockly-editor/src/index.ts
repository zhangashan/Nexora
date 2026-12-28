export type {
  BlocklyBlockPlugin,
  BlocklyEditorController,
  BlocklyWorkspaceState,
  EventBinding,
  ProjectVariable,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/blockly-editor" as const;

export * from "./toolbox.js";
export * from "./linkers.js";
export * from "./controller.js";

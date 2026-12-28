import type { Component } from "vue";
import type {
  EditorMode,
  NexoraProject,
  PatchApplyResult,
  ProjectPatch,
  ValidationReport,
} from "@nexora/core-model";

export type CenterWorkspaceView = EditorMode | "hardware" | "assets" | "extensions";
export type LeftNavTab = "project" | "pages" | "tree" | "widgets" | "assets" | "extensions";
export type RightPanelTab = "inspector" | "ai";
export type BottomPanelTab = "build" | "serial" | "debug" | "jtag" | "problems" | "resources";

/**
 * 提供给各 Phase 2 子模块（Blockly / 代码编辑器 / 硬件配置 / AI 助手 / 构建串口调试）
 * 挂载进主工作区壳时的标准上下文对象
 */
export interface WorkspaceSlotContext {
  project: NexoraProject;
  activeView: CenterWorkspaceView;
  validationReport: ValidationReport;
  applyPatch: (patch: ProjectPatch) => PatchApplyResult;
  setView: (view: CenterWorkspaceView) => void;
}

/**
 * 外部模块组件挂载注册表：
 * 其他工程师可直接通过 <WorkspaceShell :slots="{ blockly: MyBlocklyView, ... }" />
 * 或通过 Vue 具名插槽 (#blockly-workspace / #code-workspace / #hardware-workspace / #ai-panel / #bottom-build / #bottom-serial / #bottom-debug) 接入。
 */
export interface WorkspaceSlots {
  blockly?: Component;
  code?: Component;
  hardware?: Component;
  aiAssistant?: Component;
  buildOutput?: Component;
  serialMonitor?: Component;
  debugConsole?: Component;
}

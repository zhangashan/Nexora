import type {
  CodeNodeId,
  EventId,
  IrNodeId,
  PageId,
  PatchId,
  PeripheralId,
  PinId,
  VariableId,
  WidgetId,
} from "./ids.js";
import type { EventBinding } from "./events.js";
import type { IrNode } from "./ir.js";
import {
  analyzeDeletionImpact,
  checkReferentialIntegrity,
  type IntegrityReport,
} from "./integrity.js";
import type {
  BlocklyWorkspaceState,
  CustomCodeNode,
  DisplayConfig,
  NexoraProject,
  PeripheralConfig,
  PinAssignment,
  UiPage,
  UiWidget,
} from "./schema.js";
import { validateProjectModel, type ValidationReport } from "./validation.js";
import type { ProjectVariable } from "./variables.js";

/**
 * 声明式项目变更补丁 (ProjectPatch / ModelAction)
 * 用于 AI 对话式开发、批量编辑器操作与全局 Undo/Redo 栈。
 * 严守原子性：应用前先在克隆副本上执行 + 校验；校验不通过则整批拒绝，不破坏原模型。
 */

export type ModelAction =
  // UI 页面与控件
  | { type: "ui.add_page"; page: UiPage }
  | { type: "ui.update_page"; pageId: PageId; patch: Partial<Omit<UiPage, "id" | "widgets">> }
  | { type: "ui.remove_page"; pageId: PageId }
  | { type: "ui.add_widget"; pageId: PageId; widget: UiWidget }
  | { type: "ui.update_widget"; widgetId: WidgetId; patch: Partial<Omit<UiWidget, "id" | "pageId">> }
  | { type: "ui.remove_widget"; widgetId: WidgetId }
  // 变量、事件、Blockly 与 IR
  | { type: "logic.add_variable"; variable: ProjectVariable }
  | { type: "logic.update_variable"; variableId: VariableId; patch: Partial<Omit<ProjectVariable, "id">> }
  | { type: "logic.remove_variable"; variableId: VariableId }
  | { type: "logic.add_event"; event: EventBinding }
  | { type: "logic.update_event"; eventId: EventId; patch: Partial<Omit<EventBinding, "id">> }
  | { type: "logic.remove_event"; eventId: EventId }
  | { type: "logic.set_blockly_state"; blockly: BlocklyWorkspaceState }
  | { type: "logic.upsert_ir_node"; node: IrNode }
  | { type: "logic.remove_ir_node"; nodeId: IrNodeId }
  // 硬件配置（屏幕、引脚、外设）
  | { type: "hardware.update_display"; patch: Partial<DisplayConfig> }
  | { type: "hardware.upsert_pin"; pin: PinAssignment }
  | { type: "hardware.remove_pin"; pinId: PinId }
  | { type: "hardware.upsert_peripheral"; peripheral: PeripheralConfig }
  | { type: "hardware.remove_peripheral"; peripheralId: PeripheralId }
  // 用户自定义代码（仅允许操作 user/ 目录下的自定义节点，禁止直接修改 generated/）
  | { type: "user.upsert_custom_code_node"; node: CustomCodeNode }
  | { type: "user.remove_custom_code_node"; codeNodeId: CodeNodeId };

export type PatchSource = "user" | "ai" | "migration" | "sync";

export interface ProjectPatch {
  id: PatchId;
  title: string;
  description?: string;
  source: PatchSource;
  createdAt: string;
  actions: ModelAction[];
}

export interface PatchPreviewItem {
  actionIndex: number;
  actionType: ModelAction["type"];
  targetId: string;
  summary: string;
  affectedObjectIds: string[];
  warnings: string[];
}

export interface PatchPreviewResult {
  patchId: PatchId;
  valid: boolean;
  executionErrors: string[];
  validation: ValidationReport;
  integrity: IntegrityReport;
  items: PatchPreviewItem[];
  previewProject?: NexoraProject;
}

export interface PatchApplyOptions {
  /** 是否允许跳过完整模型/引用校验（默认 false，强烈建议保持 false） */
  skipValidation?: boolean;
}

export interface PatchApplyResult {
  applied: boolean;
  patchId: PatchId;
  /** 应用后的项目；若应用失败则保持原项目不变 */
  project: NexoraProject;
  /** 应用前的深拷贝快照，用于无损原子回滚 */
  beforeSnapshot: NexoraProject;
  executionErrors: string[];
  validation: ValidationReport;
  integrity: IntegrityReport;
  appliedActionCount: number;
}

function findWidgetLocation(
  project: NexoraProject,
  widgetId: WidgetId
): { page: UiPage; index: number } | null {
  for (const page of project.ui.pages) {
    const idx = page.widgets.findIndex((w) => w.id === widgetId);
    if (idx !== -1) {
      return { page, index: idx };
    }
  }
  return null;
}

function executeSingleAction(
  draft: NexoraProject,
  action: ModelAction,
  actionIndex: number
): { item: PatchPreviewItem; error?: string } {
  const warnings: string[] = [];

  switch (action.type) {
    case "ui.add_page": {
      if (draft.ui.pages.some((p) => p.id === action.page.id)) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.page.id,
            summary: `新增页面 ${action.page.name} 失败（ID 已存在）`,
            affectedObjectIds: [action.page.id],
            warnings,
          },
          error: `页面 ID "${action.page.id}" 已存在`,
        };
      }
      draft.ui.pages.push(structuredClone(action.page));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.page.id,
          summary: `新增页面 "${action.page.name}" (${action.page.width}×${action.page.height})`,
          affectedObjectIds: [action.page.id, ...action.page.widgets.map((w) => w.id)],
          warnings,
        },
      };
    }

    case "ui.update_page": {
      const page = draft.ui.pages.find((p) => p.id === action.pageId);
      if (!page) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.pageId,
            summary: `更新页面 ${action.pageId} 失败（不存在）`,
            affectedObjectIds: [action.pageId],
            warnings,
          },
          error: `未找到页面 "${action.pageId}"`,
        };
      }
      Object.assign(page, structuredClone(action.patch));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.pageId,
          summary: `更新页面 "${page.name}" 属性: ${Object.keys(action.patch).join(", ")}`,
          affectedObjectIds: [action.pageId],
          warnings,
        },
      };
    }

    case "ui.remove_page": {
      const idx = draft.ui.pages.findIndex((p) => p.id === action.pageId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.pageId,
            summary: `删除页面 ${action.pageId} 失败（不存在）`,
            affectedObjectIds: [action.pageId],
            warnings,
          },
          error: `未找到页面 "${action.pageId}"`,
        };
      }
      const impact = analyzeDeletionImpact(draft, action.pageId);
      if (!impact.canDeleteSafely) {
        warnings.push(impact.summary);
      }
      const [removed] = draft.ui.pages.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.pageId,
          summary: `删除页面 "${removed.name}"`,
          affectedObjectIds: [action.pageId, ...impact.impacts.map((i) => i.dependentId)],
          warnings,
        },
      };
    }

    case "ui.add_widget": {
      const page = draft.ui.pages.find((p) => p.id === action.pageId);
      if (!page) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.widget.id,
            summary: `在页面 ${action.pageId} 新增控件失败（页面不存在）`,
            affectedObjectIds: [action.pageId, action.widget.id],
            warnings,
          },
          error: `未找到目标页面 "${action.pageId}"`,
        };
      }
      page.widgets.push(structuredClone(action.widget));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.widget.id,
          summary: `在页面 "${page.name}" 新增 ${action.widget.type} 控件 "${action.widget.name}"`,
          affectedObjectIds: [action.pageId, action.widget.id],
          warnings,
        },
      };
    }

    case "ui.update_widget": {
      const loc = findWidgetLocation(draft, action.widgetId);
      if (!loc) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.widgetId,
            summary: `更新控件 ${action.widgetId} 失败（不存在）`,
            affectedObjectIds: [action.widgetId],
            warnings,
          },
          error: `未找到控件 "${action.widgetId}"`,
        };
      }
      const target = loc.page.widgets[loc.index];
      const cloned = structuredClone(action.patch);
      if (cloned.style) {
        target.style = { ...target.style, ...cloned.style };
        delete cloned.style;
      }
      if (cloned.props) {
        target.props = { ...target.props, ...cloned.props };
        delete cloned.props;
      }
      Object.assign(target, cloned);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.widgetId,
          summary: `更新控件 "${target.name}" 属性: ${Object.keys(action.patch).join(", ")}`,
          affectedObjectIds: [loc.page.id, action.widgetId],
          warnings,
        },
      };
    }

    case "ui.remove_widget": {
      const loc = findWidgetLocation(draft, action.widgetId);
      if (!loc) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.widgetId,
            summary: `删除控件 ${action.widgetId} 失败（不存在）`,
            affectedObjectIds: [action.widgetId],
            warnings,
          },
          error: `未找到控件 "${action.widgetId}"`,
        };
      }
      const impact = analyzeDeletionImpact(draft, action.widgetId);
      if (!impact.canDeleteSafely) {
        warnings.push(impact.summary);
      }
      const [removed] = loc.page.widgets.splice(loc.index, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.widgetId,
          summary: `删除控件 "${removed.name}"`,
          affectedObjectIds: [loc.page.id, action.widgetId, ...impact.impacts.map((i) => i.dependentId)],
          warnings,
        },
      };
    }

    case "logic.add_variable": {
      if (draft.logic.variables.some((v) => v.id === action.variable.id)) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.variable.id,
            summary: `新增变量 ${action.variable.name} 失败（ID 已存在）`,
            affectedObjectIds: [action.variable.id],
            warnings,
          },
          error: `变量 ID "${action.variable.id}" 已存在`,
        };
      }
      draft.logic.variables.push(structuredClone(action.variable));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.variable.id,
          summary: `新增变量 "${action.variable.name}" (${action.variable.type} ${action.variable.cSymbol})`,
          affectedObjectIds: [action.variable.id],
          warnings,
        },
      };
    }

    case "logic.update_variable": {
      const variable = draft.logic.variables.find((v) => v.id === action.variableId);
      if (!variable) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.variableId,
            summary: `更新变量 ${action.variableId} 失败（不存在）`,
            affectedObjectIds: [action.variableId],
            warnings,
          },
          error: `未找到变量 "${action.variableId}"`,
        };
      }
      Object.assign(variable, structuredClone(action.patch));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.variableId,
          summary: `更新变量 "${variable.name}"`,
          affectedObjectIds: [action.variableId],
          warnings,
        },
      };
    }

    case "logic.remove_variable": {
      const idx = draft.logic.variables.findIndex((v) => v.id === action.variableId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.variableId,
            summary: `删除变量 ${action.variableId} 失败（不存在）`,
            affectedObjectIds: [action.variableId],
            warnings,
          },
          error: `未找到变量 "${action.variableId}"`,
        };
      }
      const impact = analyzeDeletionImpact(draft, action.variableId);
      if (!impact.canDeleteSafely) {
        warnings.push(impact.summary);
      }
      const [removed] = draft.logic.variables.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.variableId,
          summary: `删除变量 "${removed.name}"`,
          affectedObjectIds: [action.variableId, ...impact.impacts.map((i) => i.dependentId)],
          warnings,
        },
      };
    }

    case "logic.add_event": {
      draft.logic.events.push(structuredClone(action.event));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.event.id,
          summary: `新增事件绑定 "${action.event.name}" (${action.event.eventType})`,
          affectedObjectIds: [action.event.id, ...(action.event.sourceId ? [action.event.sourceId] : [])],
          warnings,
        },
      };
    }

    case "logic.update_event": {
      const ev = draft.logic.events.find((e) => e.id === action.eventId);
      if (!ev) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.eventId,
            summary: `更新事件 ${action.eventId} 失败（不存在）`,
            affectedObjectIds: [action.eventId],
            warnings,
          },
          error: `未找到事件 "${action.eventId}"`,
        };
      }
      Object.assign(ev, structuredClone(action.patch));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.eventId,
          summary: `更新事件 "${ev.name}"`,
          affectedObjectIds: [action.eventId],
          warnings,
        },
      };
    }

    case "logic.remove_event": {
      const idx = draft.logic.events.findIndex((e) => e.id === action.eventId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.eventId,
            summary: `删除事件 ${action.eventId} 失败（不存在）`,
            affectedObjectIds: [action.eventId],
            warnings,
          },
          error: `未找到事件 "${action.eventId}"`,
        };
      }
      const [removed] = draft.logic.events.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.eventId,
          summary: `删除事件 "${removed.name}"`,
          affectedObjectIds: [action.eventId],
          warnings,
        },
      };
    }

    case "logic.set_blockly_state": {
      draft.logic.blockly = structuredClone(action.blockly);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: "blockly_workspace",
          summary: "更新 Blockly 图形化逻辑工作区状态",
          affectedObjectIds: ["blockly_workspace"],
          warnings,
        },
      };
    }

    case "logic.upsert_ir_node": {
      const idx = draft.logic.ir.nodes.findIndex((n) => n.id === action.node.id);
      if (idx === -1) {
        draft.logic.ir.nodes.push(structuredClone(action.node));
      } else {
        draft.logic.ir.nodes[idx] = structuredClone(action.node);
      }
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.node.id,
          summary: `${idx === -1 ? "新增" : "更新"} IR 节点 "${action.node.label ?? action.node.op}"`,
          affectedObjectIds: [action.node.id],
          warnings,
        },
      };
    }

    case "logic.remove_ir_node": {
      const idx = draft.logic.ir.nodes.findIndex((n) => n.id === action.nodeId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.nodeId,
            summary: `删除 IR 节点 ${action.nodeId} 失败（不存在）`,
            affectedObjectIds: [action.nodeId],
            warnings,
          },
          error: `未找到 IR 节点 "${action.nodeId}"`,
        };
      }
      draft.logic.ir.nodes.splice(idx, 1);
      draft.logic.ir.edges = draft.logic.ir.edges.filter(
        (e) => e.from !== action.nodeId && e.to !== action.nodeId
      );
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.nodeId,
          summary: `删除 IR 节点 "${action.nodeId}"`,
          affectedObjectIds: [action.nodeId],
          warnings,
        },
      };
    }

    case "hardware.update_display": {
      Object.assign(draft.hardware.display, structuredClone(action.patch));
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: draft.hardware.display.profileId,
          summary: `更新屏幕配置: ${Object.keys(action.patch).join(", ")}`,
          affectedObjectIds: [draft.hardware.display.profileId],
          warnings,
        },
      };
    }

    case "hardware.upsert_pin": {
      const idx = draft.hardware.pins.findIndex((p) => p.id === action.pin.id);
      if (idx === -1) {
        draft.hardware.pins.push(structuredClone(action.pin));
      } else {
        draft.hardware.pins[idx] = structuredClone(action.pin);
      }
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.pin.id,
          summary: `${idx === -1 ? "新增" : "更新"} GPIO${action.pin.gpio} (${action.pin.label})`,
          affectedObjectIds: [action.pin.id],
          warnings,
        },
      };
    }

    case "hardware.remove_pin": {
      const idx = draft.hardware.pins.findIndex((p) => p.id === action.pinId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.pinId,
            summary: `删除引脚 ${action.pinId} 失败（不存在）`,
            affectedObjectIds: [action.pinId],
            warnings,
          },
          error: `未找到引脚 "${action.pinId}"`,
        };
      }
      const impact = analyzeDeletionImpact(draft, action.pinId);
      if (!impact.canDeleteSafely) {
        warnings.push(impact.summary);
      }
      draft.hardware.pins.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.pinId,
          summary: `删除引脚 "${action.pinId}"`,
          affectedObjectIds: [action.pinId, ...impact.impacts.map((i) => i.dependentId)],
          warnings,
        },
      };
    }

    case "hardware.upsert_peripheral": {
      const idx = draft.hardware.peripherals.findIndex((p) => p.id === action.peripheral.id);
      if (idx === -1) {
        draft.hardware.peripherals.push(structuredClone(action.peripheral));
      } else {
        draft.hardware.peripherals[idx] = structuredClone(action.peripheral);
      }
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.peripheral.id,
          summary: `${idx === -1 ? "新增" : "更新"}外设 "${action.peripheral.name}"`,
          affectedObjectIds: [action.peripheral.id],
          warnings,
        },
      };
    }

    case "hardware.remove_peripheral": {
      const idx = draft.hardware.peripherals.findIndex((p) => p.id === action.peripheralId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.peripheralId,
            summary: `删除外设 ${action.peripheralId} 失败（不存在）`,
            affectedObjectIds: [action.peripheralId],
            warnings,
          },
          error: `未找到外设 "${action.peripheralId}"`,
        };
      }
      draft.hardware.peripherals.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.peripheralId,
          summary: `删除外设 "${action.peripheralId}"`,
          affectedObjectIds: [action.peripheralId],
          warnings,
        },
      };
    }

    case "user.upsert_custom_code_node": {
      const idx = draft.user.customNodes.findIndex((c) => c.id === action.node.id);
      if (idx === -1) {
        draft.user.customNodes.push(structuredClone(action.node));
      } else {
        draft.user.customNodes[idx] = structuredClone(action.node);
      }
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.node.id,
          summary: `${idx === -1 ? "新增" : "更新"}用户代码模块 "${action.node.filePath}"`,
          affectedObjectIds: [action.node.id],
          warnings,
        },
      };
    }

    case "user.remove_custom_code_node": {
      const idx = draft.user.customNodes.findIndex((c) => c.id === action.codeNodeId);
      if (idx === -1) {
        return {
          item: {
            actionIndex,
            actionType: action.type,
            targetId: action.codeNodeId,
            summary: `删除用户代码节点 ${action.codeNodeId} 失败（不存在）`,
            affectedObjectIds: [action.codeNodeId],
            warnings,
          },
          error: `未找到用户代码节点 "${action.codeNodeId}"`,
        };
      }
      draft.user.customNodes.splice(idx, 1);
      return {
        item: {
          actionIndex,
          actionType: action.type,
          targetId: action.codeNodeId,
          summary: `删除用户代码节点 "${action.codeNodeId}"`,
          affectedObjectIds: [action.codeNodeId],
          warnings,
        },
      };
    }
  }
}

/**
 * 预览补丁：在深拷贝上试运行全部动作并输出 Diff 摘要、校验与引用完整性报告，不修改原项目。
 */
export function previewProjectPatch(
  project: NexoraProject,
  patch: ProjectPatch
): PatchPreviewResult {
  const draft = structuredClone(project);
  const items: PatchPreviewItem[] = [];
  const executionErrors: string[] = [];

  for (let i = 0; i < patch.actions.length; i++) {
    const { item, error } = executeSingleAction(draft, patch.actions[i], i);
    items.push(item);
    if (error) {
      executionErrors.push(`[action #${i} ${patch.actions[i].type}] ${error}`);
    }
  }

  draft.meta.updatedAt = new Date().toISOString();
  const validation = validateProjectModel(draft);
  const integrity = checkReferentialIntegrity(draft);
  const valid = executionErrors.length === 0 && validation.valid && integrity.valid;

  return {
    patchId: patch.id,
    valid,
    executionErrors,
    validation,
    integrity,
    items,
    previewProject: valid ? draft : undefined,
  };
}

/**
 * 原子应用补丁：任一动作失败或校验/引用完整性报错时整批回绝，返回原始项目与详细诊断。
 */
export function applyProjectPatch(
  project: NexoraProject,
  patch: ProjectPatch,
  options?: PatchApplyOptions
): PatchApplyResult {
  const beforeSnapshot = structuredClone(project);
  const preview = previewProjectPatch(project, patch);

  const canCommit =
    preview.executionErrors.length === 0 &&
    (options?.skipValidation || (preview.validation.valid && preview.integrity.valid));

  if (!canCommit) {
    return {
      applied: false,
      patchId: patch.id,
      project: beforeSnapshot,
      beforeSnapshot,
      executionErrors: preview.executionErrors,
      validation: preview.validation,
      integrity: preview.integrity,
      appliedActionCount: 0,
    };
  }

  const nextProject = preview.previewProject ?? (() => {
    const draft = structuredClone(project);
    for (let i = 0; i < patch.actions.length; i++) {
      executeSingleAction(draft, patch.actions[i], i);
    }
    draft.meta.updatedAt = new Date().toISOString();
    return draft;
  })();

  return {
    applied: true,
    patchId: patch.id,
    project: nextProject,
    beforeSnapshot,
    executionErrors: [],
    validation: preview.validation,
    integrity: preview.integrity,
    appliedActionCount: patch.actions.length,
  };
}

/**
 * 根据 applyProjectPatch 返回的结果无损回滚至应用前状态。
 */
export function rollbackProjectPatch(applyResult: PatchApplyResult): NexoraProject {
  return structuredClone(applyResult.beforeSnapshot);
}

export interface PatchHistoryEntry {
  patch: ProjectPatch;
  before: NexoraProject;
  after: NexoraProject;
}

export interface PatchHistoryStack {
  getCurrent(): NexoraProject;
  apply(patch: ProjectPatch, options?: PatchApplyOptions): PatchApplyResult;
  undo(): NexoraProject | null;
  redo(): NexoraProject | null;
  canUndo(): boolean;
  canRedo(): boolean;
  getEntries(): readonly PatchHistoryEntry[];
}

/**
 * 创建接入全局 Undo/Redo 栈的补丁历史管理器。
 */
export function createPatchHistory(initialProject: NexoraProject): PatchHistoryStack {
  let current = structuredClone(initialProject);
  const undoStack: PatchHistoryEntry[] = [];
  const redoStack: PatchHistoryEntry[] = [];

  return {
    getCurrent() {
      return structuredClone(current);
    },
    apply(patch, options) {
      const result = applyProjectPatch(current, patch, options);
      if (result.applied) {
        undoStack.push({
          patch: structuredClone(patch),
          before: result.beforeSnapshot,
          after: structuredClone(result.project),
        });
        redoStack.length = 0;
        current = structuredClone(result.project);
      }
      return result;
    },
    undo() {
      const entry = undoStack.pop();
      if (!entry) return null;
      redoStack.push(entry);
      current = structuredClone(entry.before);
      return structuredClone(current);
    },
    redo() {
      const entry = redoStack.pop();
      if (!entry) return null;
      undoStack.push(entry);
      current = structuredClone(entry.after);
      return structuredClone(current);
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    getEntries() {
      return undoStack;
    },
  };
}

import {
  createObjectId,
  createVariable,
  toSafeCSymbol,
  type EventBinding,
  type FunctionId,
  type FunctionParam,
  type NexoraProject,
  type ProjectDiagnostic,
  type ProjectFunction,
  type ProjectVariable,
  type UiEventType,
  type VariableType,
  type VariableValue,
  type WidgetId,
} from "@nexora/core-model";

export interface WorkspaceBlockNode {
  type: string;
  id: string;
  x?: number;
  y?: number;
  fields?: Record<string, string | number | boolean>;
  inputs?: Record<string, { block?: WorkspaceBlockNode }>;
  next?: { block?: WorkspaceBlockNode };
}

export interface WorkspaceJsonRoot {
  blocks?: {
    languageVersion?: number;
    blocks?: WorkspaceBlockNode[];
  };
}

export interface DropdownOption {
  label: string;
  value: string;
  meta?: string;
}

export interface ProjectReferenceOptions {
  widgets: DropdownOption[];
  pages: DropdownOption[];
  variables: DropdownOption[];
  pins: DropdownOption[];
  peripherals: DropdownOption[];
  buses: DropdownOption[];
  functions: DropdownOption[];
}

function getWorkspaceTopBlocks(project: NexoraProject): WorkspaceBlockNode[] {
  const ws = project.logic.blockly.workspace as WorkspaceJsonRoot;
  if (!ws.blocks) {
    ws.blocks = { languageVersion: 0, blocks: [] };
  }
  if (!ws.blocks.blocks) {
    ws.blocks.blocks = [];
  }
  return ws.blocks.blocks;
}

function traverseBlocks(
  blocks: WorkspaceBlockNode[],
  visitor: (block: WorkspaceBlockNode) => void
): void {
  const visit = (b?: WorkspaceBlockNode) => {
    if (!b) return;
    visitor(b);
    if (b.inputs) {
      for (const inp of Object.values(b.inputs)) {
        visit(inp.block);
      }
    }
    visit(b.next?.block);
  };
  for (const top of blocks) visit(top);
}

/**
 * 基于稳定 widgetId 动态解析控件当前展示标签：
 * 即使控件在 UI 设计器中重命名或移动位置，积木绑定依然不断裂，标签实时更新。
 */
export function resolveWidgetDisplayLabel(project: NexoraProject, widgetId: string): string {
  for (const page of project.ui.pages) {
    const widget = page.widgets.find((w) => w.id === widgetId);
    if (widget) {
      return `${widget.name} (${widget.id})`;
    }
  }
  return `[已删除控件: ${widgetId}]`;
}

/**
 * 将项目中的 UI 事件绑定同步到 Blockly 工作区：
 * - 为每个尚未生成入口积木的 UI EventBinding 自动基于稳定 sourceId 生成 nexora_on_widget_event 入口积木
 * - 已有入口积木时仅同步 EVENT_TYPE 并保持 sourceId 绑定与积木体完整不丢失
 */
export function syncUiEventsToWorkspace(project: NexoraProject): {
  createdBlockIds: string[];
  updatedBlockIds: string[];
  orphanEventIds: string[];
} {
  const topBlocks = getWorkspaceTopBlocks(project);
  const createdBlockIds: string[] = [];
  const updatedBlockIds: string[] = [];
  const orphanEventIds: string[] = [];

  const allWidgetIds = new Set<string>();
  for (const page of project.ui.pages) {
    for (const w of page.widgets) allWidgetIds.add(w.id);
  }

  for (const evt of project.logic.events) {
    if (evt.handlerKind !== "blockly" || evt.sourceKind !== "widget" || !evt.sourceId) {
      continue;
    }
    if (!allWidgetIds.has(evt.sourceId)) {
      orphanEventIds.push(evt.id);
    }

    const existing = topBlocks.find(
      (b) =>
        b.type === "nexora_on_widget_event" &&
        (b.id === evt.blocklyEntryBlockId ||
          (b.fields?.WIDGET_ID === evt.sourceId && b.fields?.EVENT_TYPE === evt.eventType))
    );

    if (existing) {
      existing.fields = {
        ...(existing.fields ?? {}),
        WIDGET_ID: evt.sourceId,
        EVENT_TYPE: evt.eventType,
      };
      evt.blocklyEntryBlockId = existing.id;
      updatedBlockIds.push(existing.id);
    } else {
      const entryId = evt.blocklyEntryBlockId || `blk_${evt.id}`;
      const newBlock: WorkspaceBlockNode = {
        type: "nexora_on_widget_event",
        id: entryId,
        x: 40,
        y: 40 + topBlocks.length * 160,
        fields: {
          WIDGET_ID: evt.sourceId,
          EVENT_TYPE: evt.eventType,
        },
      };
      topBlocks.push(newBlock);
      evt.blocklyEntryBlockId = entryId;
      createdBlockIds.push(entryId);
    }
  }

  return { createdBlockIds, updatedBlockIds, orphanEventIds };
}

/**
 * 为指定 UI 控件配置事件并自动在工作区生成基于稳定 widgetId 的事件入口积木。
 */
export function ensureWidgetEventEntry(
  project: NexoraProject,
  widgetId: WidgetId,
  eventType: UiEventType
): { event: EventBinding; blockId: string; created: boolean } {
  let evt = project.logic.events.find(
    (e) => e.sourceKind === "widget" && e.sourceId === widgetId && e.eventType === eventType
  );
  let created = false;
  if (!evt) {
    const widgetLabel = resolveWidgetDisplayLabel(project, widgetId);
    evt = {
      id: createObjectId("event", `${widgetId.replace(/^widget_/, "")}_${eventType.toLowerCase()}`),
      name: `${widgetLabel} ${eventType}`,
      eventType,
      sourceKind: "widget",
      sourceId: widgetId,
      handlerKind: "blockly",
      enabled: true,
    };
    project.logic.events.push(evt);
    created = true;
  }
  syncUiEventsToWorkspace(project);
  return {
    event: evt,
    blockId: evt.blocklyEntryBlockId!,
    created,
  };
}

/**
 * 从当前统一项目模型动态构建积木字段的 UI / 变量 / 硬件配置 / 函数下拉选项。
 */
export function buildProjectReferenceOptions(project: NexoraProject): ProjectReferenceOptions {
  const widgets: DropdownOption[] = [];
  for (const page of project.ui.pages) {
    for (const w of page.widgets) {
      widgets.push({
        label: `${w.name} [${w.type}]`,
        value: w.id,
        meta: page.name,
      });
    }
  }

  const pages: DropdownOption[] = project.ui.pages.map((p) => ({
    label: p.name,
    value: p.id,
    meta: `${p.width}x${p.height}`,
  }));

  const variables: DropdownOption[] = project.logic.variables.map((v) => ({
    label: `${v.name} (${v.cSymbol}: ${v.type})`,
    value: v.id,
    meta: v.scope,
  }));

  const pins: DropdownOption[] = project.hardware.pins.map((p) => ({
    label: `GPIO${p.gpio} - ${p.label}`,
    value: p.id,
    meta: p.mode,
  }));

  const peripherals: DropdownOption[] = project.hardware.peripherals.map((p) => ({
    label: `${p.name} [${p.kind}]`,
    value: p.id,
    meta: p.pinIds.join(","),
  }));

  const buses: DropdownOption[] = project.hardware.buses.map((b) => ({
    label: `${b.name} (${b.host})`,
    value: b.id,
    meta: b.kind,
  }));

  const functions: DropdownOption[] = project.logic.functions.map((f) => ({
    label: `${f.name} (${f.cSymbol})`,
    value: f.id,
    meta: f.returnType,
  }));

  return { widgets, pages, variables, pins, peripherals, buses, functions };
}

/**
 * 校验工作区积木对 UI 控件、硬件外设/引脚与统一变量的引用完整性。
 */
export function validateWorkspaceReferences(project: NexoraProject): ProjectDiagnostic[] {
  const diagnostics: ProjectDiagnostic[] = [];
  const topBlocks = getWorkspaceTopBlocks(project);

  const widgetIds = new Set(project.ui.pages.flatMap((p) => p.widgets.map((w) => w.id)));
  const pageIds = new Set(project.ui.pages.map((p) => p.id));
  const pinIds = new Set(project.hardware.pins.map((p) => p.id));
  const periphIds = new Set(project.hardware.peripherals.map((p) => p.id));
  const busIds = new Set(project.hardware.buses.map((b) => b.id));
  const varIds = new Set(project.logic.variables.map((v) => v.id));

  traverseBlocks(topBlocks, (block) => {
    const f = block.fields ?? {};
    const check = (key: string, validSet: Set<string>, kind: string, code: string) => {
      const val = f[key];
      if (typeof val === "string" && val.length > 0 && !validSet.has(val)) {
        diagnostics.push({
          code,
          severity: "error",
          message: `积木 "${block.id}" (${block.type}) 引用的${kind} "${val}" 不存在于项目配置中`,
          targetId: val,
          targetKind: kind,
          path: `logic.blockly.blocks[${block.id}].fields.${key}`,
        });
      }
    };

    check("WIDGET_ID", widgetIds, "UI 控件", "BLOCK_MISSING_WIDGET");
    check("LABEL_ID", widgetIds, "UI 控件", "BLOCK_MISSING_WIDGET");
    check("LED_ID", widgetIds, "UI 控件", "BLOCK_MISSING_WIDGET");
    check("PAGE_ID", pageIds, "页面", "BLOCK_MISSING_PAGE");
    check("PIN_ID", pinIds, "GPIO 引脚", "BLOCK_MISSING_PIN");
    check("PERIPH_ID", periphIds, "硬件外设", "BLOCK_MISSING_PERIPHERAL");
    check("BUS_ID", busIds, "硬件总线", "BLOCK_MISSING_BUS");
    check("VAR_ID", varIds, "项目变量", "BLOCK_MISSING_VARIABLE");
  });

  return diagnostics;
}

/**
 * 统一变量系统辅助：向工程添加变量并立即供所有积木与代码使用。
 */
export function addProjectVariable(
  project: NexoraProject,
  input: {
    name: string;
    type: VariableType;
    initialValue?: VariableValue;
    scope?: "global" | "page" | "local";
    description?: string;
  }
): ProjectVariable {
  const variable = createVariable(input);
  project.logic.variables.push(variable);
  return variable;
}

/**
 * 自定义积木封装：注册 ProjectFunction 并在工作区生成对应的 nexora_fn_define 积木。
 */
export function defineCustomFunctionBlock(
  project: NexoraProject,
  input: {
    name: string;
    params?: FunctionParam[];
    returnType?: VariableType | "void";
    description?: string;
  }
): { fn: ProjectFunction; entryBlockId: string } {
  const cSymbol = toSafeCSymbol(input.name);
  const fnId: FunctionId = createObjectId("fn", cSymbol);
  const fn: ProjectFunction = {
    id: fnId,
    name: input.name,
    cSymbol,
    params: input.params ?? [],
    returnType: input.returnType ?? "void",
    implementationKind: "blockly",
    description: input.description,
  };
  project.logic.functions.push(fn);

  const topBlocks = getWorkspaceTopBlocks(project);
  const entryBlockId = `blk_${fnId}`;
  const paramsSpec = fn.params.map((p) => `${p.type === "int32" ? "int32_t" : p.type === "float32" ? "float" : p.type} ${p.name}`).join(", ");
  topBlocks.push({
    type: "nexora_fn_define",
    id: entryBlockId,
    x: 40,
    y: 40 + topBlocks.length * 160,
    fields: {
      FN_ID: fnId,
      NAME: cSymbol,
      PARAMS: paramsSpec,
      RETURN_TYPE: fn.returnType,
    },
  });

  return { fn, entryBlockId };
}

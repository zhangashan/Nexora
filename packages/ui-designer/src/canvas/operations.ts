import {
  createObjectId,
  type EventBinding,
  type EventId,
  type ModelAction,
  type PageId,
  type ProjectPatch,
  type UiPage,
  type UiWidget,
  type UiWidgetStyle,
  type VariableBinding,
  type WidgetId,
} from "@nexora/core-model";
import { getBoundingBox } from "./snap.js";

export type LayerOrderDirection = "forward" | "backward" | "front" | "back";

export function createUiPatch(
  title: string,
  actions: ModelAction[],
  description?: string
): ProjectPatch {
  return {
    id: createObjectId("patch", "ui"),
    title,
    description,
    source: "user",
    createdAt: new Date().toISOString(),
    actions,
  };
}

export function buildAddWidgetPatch(pageId: PageId, widget: UiWidget): ProjectPatch {
  return createUiPatch(`新增控件 "${widget.name}"`, [
    { type: "ui.add_widget", pageId, widget },
  ]);
}

export function buildUpdateWidgetPatch(
  widgetId: WidgetId,
  patch: Partial<Omit<UiWidget, "id" | "pageId">>,
  title = "更新控件属性"
): ProjectPatch {
  return createUiPatch(title, [{ type: "ui.update_widget", widgetId, patch }]);
}

export function buildMoveWidgetsPatch(
  moves: ReadonlyArray<{ widgetId: WidgetId; x: number; y: number }>
): ProjectPatch {
  return createUiPatch(
    `移动 ${moves.length} 个控件`,
    moves.map((m) => ({
      type: "ui.update_widget" as const,
      widgetId: m.widgetId,
      patch: { x: Math.round(m.x), y: Math.round(m.y) },
    }))
  );
}

export function buildResizeWidgetPatch(
  widgetId: WidgetId,
  rect: { x: number; y: number; width: number; height: number }
): ProjectPatch {
  return createUiPatch("调整控件尺寸", [
    {
      type: "ui.update_widget",
      widgetId,
      patch: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(4, Math.round(rect.width)),
        height: Math.max(4, Math.round(rect.height)),
      },
    },
  ]);
}

export function buildDeleteWidgetsPatch(widgetIds: ReadonlyArray<WidgetId>): ProjectPatch {
  return createUiPatch(
    `删除 ${widgetIds.length} 个控件`,
    widgetIds.map((widgetId) => ({ type: "ui.remove_widget" as const, widgetId }))
  );
}

export function buildPasteWidgetsPatch(
  targetPageId: PageId,
  sourceWidgets: ReadonlyArray<UiWidget>,
  offset = { x: 12, y: 12 },
  baseZIndex = 1
): { patch: ProjectPatch; newWidgetIds: WidgetId[] } {
  const idMap = new Map<WidgetId, WidgetId>();
  for (const w of sourceWidgets) {
    idMap.set(w.id, createObjectId("widget", w.type));
  }

  const actions: ModelAction[] = [];
  const newWidgetIds: WidgetId[] = [];
  sourceWidgets.forEach((src, index) => {
    const newId = idMap.get(src.id)!;
    newWidgetIds.push(newId);
    const cloned: UiWidget = {
      ...structuredClone(src),
      id: newId,
      pageId: targetPageId,
      parentId: src.parentId ? idMap.get(src.parentId) : undefined,
      name: `${src.name}_副本`,
      x: Math.round(src.x + offset.x),
      y: Math.round(src.y + offset.y),
      zIndex: baseZIndex + index,
      locked: false,
    };
    actions.push({ type: "ui.add_widget", pageId: targetPageId, widget: cloned });
  });

  return {
    patch: createUiPatch(`粘贴 ${sourceWidgets.length} 个控件`, actions),
    newWidgetIds,
  };
}

/**
 * 组合多个选中控件为一个容器分组（写入 parentId）
 */
export function buildGroupWidgetsPatch(
  page: UiPage,
  widgetIds: ReadonlyArray<WidgetId>,
  groupName?: string
): { patch: ProjectPatch; groupId: WidgetId } | null {
  const targets = page.widgets.filter((w) => widgetIds.includes(w.id));
  if (targets.length < 2) return null;

  const bounds = getBoundingBox(targets);
  if (!bounds) return null;

  const padding = 4;
  const maxZ = page.widgets.reduce((acc, w) => Math.max(acc, w.zIndex), 0);
  const groupId = createObjectId("widget", "group");
  const containerWidget: UiWidget = {
    id: groupId,
    pageId: page.id,
    name: groupName ?? `组合_${groupId.slice(-4)}`,
    type: "container",
    x: Math.max(0, bounds.x - padding),
    y: Math.max(0, bounds.y - padding),
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
    zIndex: maxZ + 1,
    visible: true,
    locked: false,
    disabled: false,
    layout: { mode: "fixed" },
    style: {
      backgroundOpacity: 0,
      borderColor: "#475569",
      borderWidth: 1,
      borderRadius: 4,
      padding,
    },
    props: { isGroup: true },
    bindings: [],
    assetRefs: [],
  };

  const actions: ModelAction[] = [
    { type: "ui.add_widget", pageId: page.id, widget: containerWidget },
    ...targets.map((w, idx) => ({
      type: "ui.update_widget" as const,
      widgetId: w.id,
      patch: { parentId: groupId, zIndex: maxZ + 2 + idx },
    })),
  ];

  return {
    patch: createUiPatch(`组合 ${targets.length} 个控件`, actions),
    groupId,
  };
}

/**
 * 解组容器控件：释放子控件 parentId 并移除该分组容器
 */
export function buildUngroupWidgetPatch(
  page: UiPage,
  groupWidgetId: WidgetId
): { patch: ProjectPatch; childIds: WidgetId[] } | null {
  const group = page.widgets.find((w) => w.id === groupWidgetId && w.type === "container");
  if (!group) return null;
  const children = page.widgets.filter((w) => w.parentId === groupWidgetId);

  const actions: ModelAction[] = [
    ...children.map((child) => ({
      type: "ui.update_widget" as const,
      widgetId: child.id,
      patch: { parentId: group.parentId },
    })),
    { type: "ui.remove_widget", widgetId: groupWidgetId },
  ];

  return {
    patch: createUiPatch(`解组 "${group.name}"`, actions),
    childIds: children.map((c) => c.id),
  };
}

/**
 * 图层层级调整：前移(forward) / 后移(backward) / 置顶(front) / 置底(back)
 */
export function buildLayerOrderPatch(
  page: UiPage,
  widgetIds: ReadonlyArray<WidgetId>,
  direction: LayerOrderDirection
): ProjectPatch | null {
  if (widgetIds.length === 0) return null;
  const selectedSet = new Set(widgetIds);
  const sorted = [...page.widgets].sort((a, b) => a.zIndex - b.zIndex);
  const order = sorted.map((w) => w.id);

  if (direction === "front") {
    const rest = order.filter((id) => !selectedSet.has(id));
    const sel = order.filter((id) => selectedSet.has(id));
    order.splice(0, order.length, ...rest, ...sel);
  } else if (direction === "back") {
    const rest = order.filter((id) => !selectedSet.has(id));
    const sel = order.filter((id) => selectedSet.has(id));
    order.splice(0, order.length, ...sel, ...rest);
  } else if (direction === "forward") {
    for (let i = order.length - 2; i >= 0; i--) {
      if (selectedSet.has(order[i]) && !selectedSet.has(order[i + 1])) {
        [order[i], order[i + 1]] = [order[i + 1], order[i]];
      }
    }
  } else if (direction === "backward") {
    for (let i = 1; i < order.length; i++) {
      if (selectedSet.has(order[i]) && !selectedSet.has(order[i - 1])) {
        [order[i - 1], order[i]] = [order[i], order[i - 1]];
      }
    }
  }

  const actions: ModelAction[] = [];
  order.forEach((id, idx) => {
    const newZ = idx + 1;
    const orig = page.widgets.find((w) => w.id === id);
    if (orig && orig.zIndex !== newZ) {
      actions.push({
        type: "ui.update_widget",
        widgetId: id,
        patch: { zIndex: newZ },
      });
    }
  });

  if (actions.length === 0) return null;
  return createUiPatch(`调整图层顺序 (${direction})`, actions);
}

export function buildSetWidgetsLockPatch(
  widgetIds: ReadonlyArray<WidgetId>,
  locked: boolean
): ProjectPatch {
  return createUiPatch(
    locked ? "锁定控件" : "解锁控件",
    widgetIds.map((widgetId) => ({
      type: "ui.update_widget" as const,
      widgetId,
      patch: { locked },
    }))
  );
}

export function buildSetWidgetsVisibilityPatch(
  widgetIds: ReadonlyArray<WidgetId>,
  visible: boolean
): ProjectPatch {
  return createUiPatch(
    visible ? "显示控件" : "隐藏控件",
    widgetIds.map((widgetId) => ({
      type: "ui.update_widget" as const,
      widgetId,
      patch: { visible },
    }))
  );
}

export function buildUpdateWidgetStylePatch(
  widget: UiWidget,
  stylePatch: Partial<UiWidgetStyle>
): ProjectPatch {
  return createUiPatch(`更新控件 "${widget.name}" 样式`, [
    {
      type: "ui.update_widget",
      widgetId: widget.id,
      patch: {
        style: { ...widget.style, ...stylePatch },
      },
    },
  ]);
}

export function buildUpdateWidgetBindingsPatch(
  widgetId: WidgetId,
  bindings: VariableBinding[]
): ProjectPatch {
  return createUiPatch("更新控件数据绑定", [
    {
      type: "ui.update_widget",
      widgetId,
      patch: { bindings },
    },
  ]);
}

export function buildAddPagePatch(input: {
  name: string;
  width: number;
  height: number;
  backgroundColor?: string;
  order: number;
  isEntryPage?: boolean;
}): { patch: ProjectPatch; page: UiPage } {
  const page: UiPage = {
    id: createObjectId("page", "screen"),
    name: input.name,
    width: input.width,
    height: input.height,
    backgroundColor: input.backgroundColor ?? "#0F172A",
    layoutMode: "fixed",
    isEntryPage: input.isEntryPage ?? false,
    order: input.order,
    widgets: [],
  };
  return {
    patch: createUiPatch(`新增页面 "${page.name}"`, [{ type: "ui.add_page", page }]),
    page,
  };
}

export function buildDuplicatePagePatch(
  sourcePage: UiPage,
  order: number
): { patch: ProjectPatch; page: UiPage } {
  const newPageId = createObjectId("page", "copy");
  const widgetIdMap = new Map<WidgetId, WidgetId>();
  for (const w of sourcePage.widgets) {
    widgetIdMap.set(w.id, createObjectId("widget", w.type));
  }
  const clonedWidgets: UiWidget[] = sourcePage.widgets.map((w) => ({
    ...structuredClone(w),
    id: widgetIdMap.get(w.id)!,
    pageId: newPageId,
    parentId: w.parentId ? widgetIdMap.get(w.parentId) : undefined,
  }));
  const newPage: UiPage = {
    ...structuredClone(sourcePage),
    id: newPageId,
    name: `${sourcePage.name}_副本`,
    isEntryPage: false,
    order,
    widgets: clonedWidgets,
  };
  return {
    patch: createUiPatch(`复制页面 "${sourcePage.name}"`, [{ type: "ui.add_page", page: newPage }]),
    page: newPage,
  };
}

export function buildUpdatePagePatch(
  pageId: PageId,
  patch: Partial<Omit<UiPage, "id" | "widgets">>
): ProjectPatch {
  return createUiPatch("更新页面属性", [{ type: "ui.update_page", pageId, patch }]);
}

export function buildDeletePagePatch(pageId: PageId): ProjectPatch {
  return createUiPatch("删除页面", [{ type: "ui.remove_page", pageId }]);
}

export function buildAddEventPatch(event: EventBinding): ProjectPatch {
  return createUiPatch(`新增事件 "${event.name}"`, [{ type: "logic.add_event", event }]);
}

export function buildRemoveEventPatch(eventId: EventId): ProjectPatch {
  return createUiPatch("移除事件绑定", [{ type: "logic.remove_event", eventId }]);
}

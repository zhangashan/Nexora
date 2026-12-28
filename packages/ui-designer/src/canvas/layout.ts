import {
  createObjectId,
  type ModelAction,
  type ProjectPatch,
  type UiPage,
  type UiWidget,
  type WidgetId,
} from "@nexora/core-model";
import type { LogicalRect, Size2D } from "./viewport.js";

export interface WidgetGeometryUpdate {
  widgetId: WidgetId;
  x: number;
  y: number;
  width: number;
  height: number;
  outOfBounds: boolean;
}

/**
 * 计算单个锚点/百分比控件在新容器尺寸下的几何位置。
 * 注意：符合需求 4.4 节——固定布局控件不无条件拉伸，锚点与百分比控件按规则重算。
 */
export function computeAnchoredGeometry(
  widget: UiWidget,
  oldContainer: Size2D,
  newContainer: Size2D
): LogicalRect {
  const layout = widget.layout;
  let nextW = widget.width;
  let nextH = widget.height;

  if (layout?.widthPercent !== undefined && layout.widthPercent > 0) {
    nextW = Math.max(4, Math.round((newContainer.width * layout.widthPercent) / 100));
  }
  if (layout?.heightPercent !== undefined && layout.heightPercent > 0) {
    nextH = Math.max(4, Math.round((newContainer.height * layout.heightPercent) / 100));
  }

  if (!layout || layout.mode === "fixed") {
    return { x: widget.x, y: widget.y, width: nextW, height: nextH };
  }

  if (layout.mode === "anchor") {
    const anchor = layout.anchor ?? "top_left";
    const marginLeft = widget.x;
    const marginRight = oldContainer.width - (widget.x + widget.width);
    const marginTop = widget.y;
    const marginBottom = oldContainer.height - (widget.y + widget.height);

    let nextX = widget.x;
    let nextY = widget.y;

    if (anchor === "top_left" || anchor === "bottom_left") {
      nextX = marginLeft;
    } else if (anchor === "top_right" || anchor === "bottom_right") {
      nextX = newContainer.width - nextW - marginRight;
    } else {
      // top_center | center | bottom_center
      const oldCenterOffset = widget.x + widget.width / 2 - oldContainer.width / 2;
      nextX = newContainer.width / 2 + oldCenterOffset - nextW / 2;
    }

    if (anchor === "top_left" || anchor === "top_center" || anchor === "top_right") {
      nextY = marginTop;
    } else if (anchor === "bottom_left" || anchor === "bottom_center" || anchor === "bottom_right") {
      nextY = newContainer.height - nextH - marginBottom;
    } else {
      // center
      const oldMiddleOffset = widget.y + widget.height / 2 - oldContainer.height / 2;
      nextY = newContainer.height / 2 + oldMiddleOffset - nextH / 2;
    }

    return {
      x: Math.round(nextX),
      y: Math.round(nextY),
      width: Math.round(nextW),
      height: Math.round(nextH),
    };
  }

  return { x: widget.x, y: widget.y, width: Math.round(nextW), height: Math.round(nextH) };
}

/**
 * 弹性布局计算（flex_row / flex_col）
 */
export function computeFlexChildrenLayout(
  containerRect: LogicalRect,
  children: ReadonlyArray<UiWidget>,
  direction: "flex_row" | "flex_col",
  gap = 8,
  padding = 8
): Map<WidgetId, LogicalRect> {
  const result = new Map<WidgetId, LogicalRect>();
  const innerW = Math.max(1, containerRect.width - padding * 2);
  const innerH = Math.max(1, containerRect.height - padding * 2);
  const ordered = [...children].sort((a, b) => a.zIndex - b.zIndex);

  let cursorX = containerRect.x + padding;
  let cursorY = containerRect.y + padding;

  for (const child of ordered) {
    const w =
      child.layout?.widthPercent !== undefined && child.layout.widthPercent > 0
        ? Math.max(4, Math.round((innerW * child.layout.widthPercent) / 100))
        : child.width;
    const h =
      child.layout?.heightPercent !== undefined && child.layout.heightPercent > 0
        ? Math.max(4, Math.round((innerH * child.layout.heightPercent) / 100))
        : child.height;

    if (direction === "flex_row") {
      result.set(child.id, {
        x: Math.round(cursorX),
        y: Math.round(containerRect.y + padding),
        width: Math.round(w),
        height: Math.round(h),
      });
      cursorX += w + gap;
    } else {
      result.set(child.id, {
        x: Math.round(containerRect.x + padding),
        y: Math.round(cursorY),
        width: Math.round(w),
        height: Math.round(h),
      });
      cursorY += h + gap;
    }
  }

  return result;
}

/**
 * 切换屏幕分辨率或横竖屏后，按固定/锚点/百分比/弹性布局规则重新计算整页控件位置
 */
export function recalculatePageLayout(
  page: UiPage,
  newWidth: number,
  newHeight: number
): WidgetGeometryUpdate[] {
  const oldSize: Size2D = { width: page.width, height: page.height };
  const newSize: Size2D = { width: newWidth, height: newHeight };
  const rectMap = new Map<WidgetId, LogicalRect>();

  const topLevel = page.widgets.filter((w) => !w.parentId);
  const byParent = new Map<WidgetId, UiWidget[]>();
  for (const w of page.widgets) {
    if (w.parentId) {
      const list = byParent.get(w.parentId) ?? [];
      list.push(w);
      byParent.set(w.parentId, list);
    }
  }

  // 1. 顶层控件布局
  if (page.layoutMode === "flex_row" || page.layoutMode === "flex_col") {
    const flexMap = computeFlexChildrenLayout(
      { x: 0, y: 0, width: newWidth, height: newHeight },
      topLevel,
      page.layoutMode,
      8,
      8
    );
    for (const [id, rect] of flexMap.entries()) {
      rectMap.set(id, rect);
    }
  } else {
    for (const w of topLevel) {
      rectMap.set(w.id, computeAnchoredGeometry(w, oldSize, newSize));
    }
  }

  // 2. 容器子控件布局
  for (const parent of page.widgets) {
    const children = byParent.get(parent.id);
    if (!children || children.length === 0) continue;
    const newParentRect = rectMap.get(parent.id) ?? {
      x: parent.x,
      y: parent.y,
      width: parent.width,
      height: parent.height,
    };

    if (parent.layout?.mode === "flex_row" || parent.layout?.mode === "flex_col") {
      const flexMap = computeFlexChildrenLayout(
        newParentRect,
        children,
        parent.layout.mode,
        parent.layout.gap ?? 6,
        parent.style.padding ?? 6
      );
      for (const [id, rect] of flexMap.entries()) {
        rectMap.set(id, rect);
      }
    } else {
      const oldParentSize: Size2D = { width: parent.width, height: parent.height };
      const newParentSize: Size2D = { width: newParentRect.width, height: newParentRect.height };
      const dxParent = newParentRect.x - parent.x;
      const dyParent = newParentRect.y - parent.y;

      for (const child of children) {
        if (!child.layout || child.layout.mode === "fixed") {
          rectMap.set(child.id, {
            x: Math.round(child.x + dxParent),
            y: Math.round(child.y + dyParent),
            width: child.width,
            height: child.height,
          });
        } else {
          // 转换为相对父容器坐标重算后再还原到逻辑页坐标
          const relChild: UiWidget = {
            ...child,
            x: child.x - parent.x,
            y: child.y - parent.y,
          };
          const relRect = computeAnchoredGeometry(relChild, oldParentSize, newParentSize);
          rectMap.set(child.id, {
            x: Math.round(newParentRect.x + relRect.x),
            y: Math.round(newParentRect.y + relRect.y),
            width: relRect.width,
            height: relRect.height,
          });
        }
      }
    }
  }

  return page.widgets.map((w) => {
    const r = rectMap.get(w.id) ?? { x: w.x, y: w.y, width: w.width, height: w.height };
    const outOfBounds =
      r.x < 0 || r.y < 0 || r.x + r.width > newWidth || r.y + r.height > newHeight;
    return {
      widgetId: w.id,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      outOfBounds,
    };
  });
}

/**
 * 生成分辨率切换 + 自适应布局重算的原子 ProjectPatch（接入全局 Undo/Redo）
 */
export function buildResizePageAndLayoutPatch(
  page: UiPage,
  newWidth: number,
  newHeight: number
): ProjectPatch {
  const updates = recalculatePageLayout(page, newWidth, newHeight);
  const actions: ModelAction[] = [
    {
      type: "ui.update_page",
      pageId: page.id,
      patch: { width: newWidth, height: newHeight },
    },
  ];

  for (const u of updates) {
    const orig = page.widgets.find((w) => w.id === u.widgetId);
    if (
      orig &&
      (orig.x !== u.x || orig.y !== u.y || orig.width !== u.width || orig.height !== u.height)
    ) {
      actions.push({
        type: "ui.update_widget",
        widgetId: u.widgetId,
        patch: { x: u.x, y: u.y, width: u.width, height: u.height },
      });
    }
  }

  return {
    id: createObjectId("patch", "resize_page_layout"),
    title: `调整页面 "${page.name}" 分辨率为 ${newWidth}×${newHeight}`,
    source: "user",
    createdAt: new Date().toISOString(),
    actions,
  };
}

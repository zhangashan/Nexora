import type { UiWidget, WidgetId } from "@nexora/core-model";
import type { LogicalRect, Size2D } from "./viewport.js";

export type AlignmentGuideKind = "edge" | "center" | "screen";

export interface AlignmentGuide {
  orientation: "vertical" | "horizontal";
  /** 逻辑像素坐标位置（vertical 为 x，horizontal 为 y） */
  position: number;
  /** 辅助线起点（vertical 为 y1，horizontal 为 x1） */
  start: number;
  /** 辅助线终点（vertical 为 y2，horizontal 为 x2） */
  end: number;
  kind: AlignmentGuideKind;
  targetId?: string;
}

export interface SnapOptions {
  snapToGrid?: boolean;
  gridSize?: number;
  snapToGuides?: boolean;
  threshold?: number;
}

export interface SnapResult {
  x: number;
  y: number;
  guides: AlignmentGuide[];
}

export function snapValueToGrid(value: number, gridSize: number): number {
  const step = Math.max(1, gridSize);
  return Math.round(value / step) * step;
}

export function snapRectToGrid(rect: LogicalRect, gridSize: number): LogicalRect {
  return {
    x: snapValueToGrid(rect.x, gridSize),
    y: snapValueToGrid(rect.y, gridSize),
    width: Math.max(1, snapValueToGrid(rect.width, gridSize)),
    height: Math.max(1, snapValueToGrid(rect.height, gridSize)),
  };
}

interface CandidateLine {
  pos: number;
  start: number;
  end: number;
  kind: AlignmentGuideKind;
  targetId?: string;
}

/**
 * 智能对齐辅助线计算（对比同级控件左/中/右、上/中/下及屏幕边界/中心线）
 * 返回逻辑像素坐标下吸附后的 (x, y) 与辅助线列表
 */
export function computeSmartAlignmentGuides(
  movingRect: LogicalRect,
  siblings: ReadonlyArray<Pick<UiWidget, "id" | "x" | "y" | "width" | "height" | "visible">>,
  screenSize: Size2D,
  options: SnapOptions = {}
): SnapResult {
  const threshold = options.threshold ?? 4;
  const snapToGuides = options.snapToGuides ?? true;
  const snapToGrid = options.snapToGrid ?? false;
  const gridSize = options.gridSize ?? 8;

  let snappedX = movingRect.x;
  let snappedY = movingRect.y;
  const guides: AlignmentGuide[] = [];

  if (snapToGuides) {
    const vCandidates: CandidateLine[] = [
      { pos: 0, start: 0, end: screenSize.height, kind: "screen" },
      { pos: screenSize.width / 2, start: 0, end: screenSize.height, kind: "screen" },
      { pos: screenSize.width, start: 0, end: screenSize.height, kind: "screen" },
    ];
    const hCandidates: CandidateLine[] = [
      { pos: 0, start: 0, end: screenSize.width, kind: "screen" },
      { pos: screenSize.height / 2, start: 0, end: screenSize.width, kind: "screen" },
      { pos: screenSize.height, start: 0, end: screenSize.width, kind: "screen" },
    ];

    for (const s of siblings) {
      if (!s.visible) continue;
      vCandidates.push(
        { pos: s.x, start: s.y, end: s.y + s.height, kind: "edge", targetId: s.id },
        { pos: s.x + s.width / 2, start: s.y, end: s.y + s.height, kind: "center", targetId: s.id },
        { pos: s.x + s.width, start: s.y, end: s.y + s.height, kind: "edge", targetId: s.id }
      );
      hCandidates.push(
        { pos: s.y, start: s.x, end: s.x + s.width, kind: "edge", targetId: s.id },
        { pos: s.y + s.height / 2, start: s.x, end: s.x + s.width, kind: "center", targetId: s.id },
        { pos: s.y + s.height, start: s.x, end: s.x + s.width, kind: "edge", targetId: s.id }
      );
    }

    const movingXAnchors = [
      { value: movingRect.x, offset: 0 },
      { value: movingRect.x + movingRect.width / 2, offset: movingRect.width / 2 },
      { value: movingRect.x + movingRect.width, offset: movingRect.width },
    ];
    const movingYAnchors = [
      { value: movingRect.y, offset: 0 },
      { value: movingRect.y + movingRect.height / 2, offset: movingRect.height / 2 },
      { value: movingRect.y + movingRect.height, offset: movingRect.height },
    ];

    let bestDx = threshold + 1;
    let bestV: { delta: number; candidate: CandidateLine } | null = null;
    for (const anchor of movingXAnchors) {
      for (const c of vCandidates) {
        const dist = Math.abs(c.pos - anchor.value);
        if (dist <= threshold && dist < bestDx) {
          bestDx = dist;
          bestV = { delta: c.pos - anchor.value, candidate: c };
        }
      }
    }

    let bestDy = threshold + 1;
    let bestH: { delta: number; candidate: CandidateLine } | null = null;
    for (const anchor of movingYAnchors) {
      for (const c of hCandidates) {
        const dist = Math.abs(c.pos - anchor.value);
        if (dist <= threshold && dist < bestDy) {
          bestDy = dist;
          bestH = { delta: c.pos - anchor.value, candidate: c };
        }
      }
    }

    if (bestV) {
      snappedX = Math.round(movingRect.x + bestV.delta);
      guides.push({
        orientation: "vertical",
        position: bestV.candidate.pos,
        start: Math.min(bestV.candidate.start, snappedY),
        end: Math.max(bestV.candidate.end, snappedY + movingRect.height),
        kind: bestV.candidate.kind,
        targetId: bestV.candidate.targetId,
      });
    } else if (snapToGrid) {
      snappedX = snapValueToGrid(movingRect.x, gridSize);
    }

    if (bestH) {
      snappedY = Math.round(movingRect.y + bestH.delta);
      guides.push({
        orientation: "horizontal",
        position: bestH.candidate.pos,
        start: Math.min(bestH.candidate.start, snappedX),
        end: Math.max(bestH.candidate.end, snappedX + movingRect.width),
        kind: bestH.candidate.kind,
        targetId: bestH.candidate.targetId,
      });
    } else if (snapToGrid) {
      snappedY = snapValueToGrid(movingRect.y, gridSize);
    }
  } else if (snapToGrid) {
    snappedX = snapValueToGrid(movingRect.x, gridSize);
    snappedY = snapValueToGrid(movingRect.y, gridSize);
  }

  return { x: Math.round(snappedX), y: Math.round(snappedY), guides };
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): LogicalRect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function rectsIntersect(a: LogicalRect, b: LogicalRect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function hitTestMarquee(
  marquee: LogicalRect,
  widgets: ReadonlyArray<UiWidget>
): WidgetId[] {
  return widgets
    .filter((w) => w.visible && !w.locked && rectsIntersect(marquee, w))
    .map((w) => w.id);
}

export function getBoundingBox(rects: ReadonlyArray<LogicalRect>): LogicalRect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

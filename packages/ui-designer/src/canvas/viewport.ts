import type { CanvasViewportState } from "@nexora/core-model";

export const DEFAULT_SCREEN_WIDTH = 240;
export const DEFAULT_SCREEN_HEIGHT = 320;
export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.5, 2] as const;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

export interface Point2D {
  x: number;
  y: number;
}

export interface Size2D {
  width: number;
  height: number;
}

export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function createDefaultViewport(
  overrides?: Partial<CanvasViewportState>
): CanvasViewportState {
  return {
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: true,
    snapToGrid: true,
    gridSize: 8,
    ...overrides,
  };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom * 1000) / 1000));
}

/**
 * 逻辑像素坐标 -> 屏幕渲染像素坐标
 * screen = logical * zoom + pan
 */
export function logicalToScreen(
  logical: Point2D,
  viewport: Pick<CanvasViewportState, "zoom" | "panX" | "panY">
): Point2D {
  return {
    x: logical.x * viewport.zoom + viewport.panX,
    y: logical.y * viewport.zoom + viewport.panY,
  };
}

/**
 * 屏幕渲染像素坐标 -> 逻辑像素坐标
 * logical = (screen - pan) / zoom
 */
export function screenToLogical(
  screen: Point2D,
  viewport: Pick<CanvasViewportState, "zoom" | "panX" | "panY">
): Point2D {
  const z = viewport.zoom || 1;
  return {
    x: (screen.x - viewport.panX) / z,
    y: (screen.y - viewport.panY) / z,
  };
}

export function logicalRectToScreen(
  rect: LogicalRect,
  viewport: Pick<CanvasViewportState, "zoom" | "panX" | "panY">
): LogicalRect {
  const tl = logicalToScreen({ x: rect.x, y: rect.y }, viewport);
  return {
    x: tl.x,
    y: tl.y,
    width: rect.width * viewport.zoom,
    height: rect.height * viewport.zoom,
  };
}

export function screenRectToLogical(
  rect: LogicalRect,
  viewport: Pick<CanvasViewportState, "zoom" | "panX" | "panY">
): LogicalRect {
  const tl = screenToLogical({ x: rect.x, y: rect.y }, viewport);
  const z = viewport.zoom || 1;
  return {
    x: tl.x,
    y: tl.y,
    width: rect.width / z,
    height: rect.height / z,
  };
}

/**
 * 绕光标点缩放（用于鼠标滚轮缩放），保持鼠标指向的逻辑像素点不漂移
 */
export function zoomAtScreenPoint(
  viewport: CanvasViewportState,
  targetZoom: number,
  screenAnchorX: number,
  screenAnchorY: number
): CanvasViewportState {
  const nextZoom = clampZoom(targetZoom);
  const logicalAnchor = screenToLogical({ x: screenAnchorX, y: screenAnchorY }, viewport);
  return {
    ...viewport,
    zoom: nextZoom,
    panX: screenAnchorX - logicalAnchor.x * nextZoom,
    panY: screenAnchorY - logicalAnchor.y * nextZoom,
  };
}

export function zoomStepIn(viewport: CanvasViewportState): CanvasViewportState {
  const nextPreset = ZOOM_PRESETS.find((z) => z > viewport.zoom + 0.001);
  const nextZoom = nextPreset ?? clampZoom(viewport.zoom * 1.25);
  return { ...viewport, zoom: nextZoom };
}

export function zoomStepOut(viewport: CanvasViewportState): CanvasViewportState {
  const reversed = [...ZOOM_PRESETS].reverse();
  const nextPreset = reversed.find((z) => z < viewport.zoom - 0.001);
  const nextZoom = nextPreset ?? clampZoom(viewport.zoom / 1.25);
  return { ...viewport, zoom: nextZoom };
}

export function resetZoomTo100(
  viewport: CanvasViewportState,
  screenSize?: Size2D,
  containerSize?: Size2D
): CanvasViewportState {
  if (screenSize && containerSize) {
    return {
      ...viewport,
      zoom: 1,
      panX: Math.round((containerSize.width - screenSize.width) / 2),
      panY: Math.round((containerSize.height - screenSize.height) / 2),
    };
  }
  return { ...viewport, zoom: 1, panX: 0, panY: 0 };
}

/**
 * 一键适应窗口：计算让屏幕画布完整居中显示的缩放比例与平移偏移
 */
export function calculateFitViewport(
  viewport: CanvasViewportState,
  screenSize: Size2D,
  containerSize: Size2D,
  padding = 48
): CanvasViewportState {
  const availW = Math.max(32, containerSize.width - padding * 2);
  const availH = Math.max(32, containerSize.height - padding * 2);
  const scaleX = availW / Math.max(1, screenSize.width);
  const scaleY = availH / Math.max(1, screenSize.height);
  const zoom = clampZoom(Math.min(scaleX, scaleY));
  const panX = Math.round((containerSize.width - screenSize.width * zoom) / 2);
  const panY = Math.round((containerSize.height - screenSize.height * zoom) / 2);
  return {
    ...viewport,
    zoom,
    panX,
    panY,
  };
}

export function panViewport(
  viewport: CanvasViewportState,
  deltaScreenX: number,
  deltaScreenY: number
): CanvasViewportState {
  return {
    ...viewport,
    panX: viewport.panX + deltaScreenX,
    panY: viewport.panY + deltaScreenY,
  };
}

export type ScreenOrientation = "portrait" | "landscape";

export function getScreenOrientation(width: number, height: number): ScreenOrientation {
  return width > height ? "landscape" : "portrait";
}

export function toggleResolutionOrientation(width: number, height: number): Size2D {
  return { width: height, height: width };
}

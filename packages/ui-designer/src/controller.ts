import {
  applyProjectPatch,
  type CanvasViewportState,
  type NexoraProject,
  type PageId,
  type PatchApplyResult,
  type ProjectPatch,
  type UiDesignerController,
  type UiPage,
  type UiWidget,
  type WidgetId,
} from "@nexora/core-model";
import {
  buildAddWidgetPatch,
  buildDeleteWidgetsPatch,
  buildGroupWidgetsPatch,
  buildLayerOrderPatch,
  buildPasteWidgetsPatch,
  buildSetWidgetsLockPatch,
  buildSetWidgetsVisibilityPatch,
  buildUngroupWidgetPatch,
  buildUpdateWidgetPatch,
  type LayerOrderDirection,
} from "./canvas/operations.js";
import {
  calculateFitViewport,
  clampZoom,
  createDefaultViewport,
  panViewport,
  resetZoomTo100,
  zoomAtScreenPoint,
  zoomStepIn,
  zoomStepOut,
  type Size2D,
} from "./canvas/viewport.js";
import { buildResizePageAndLayoutPatch } from "./canvas/layout.js";

export type DesignerTool = "select" | "pan";

export interface UiDesignerControllerOptions {
  getProject: () => NexoraProject;
  dispatchPatch: (patch: ProjectPatch) => PatchApplyResult;
  initialViewport?: Partial<CanvasViewportState>;
}

export interface ExtendedUiDesignerController extends UiDesignerController {
  getActivePageId(): PageId | null;
  getTool(): DesignerTool;
  setTool(tool: DesignerTool): void;
  toggleWidgetSelection(widgetId: WidgetId, additive?: boolean): void;
  clearSelection(): void;
  onSelectionChanged(listener: (widgetIds: WidgetId[]) => void): () => void;
  onPageChanged(listener: (pageId: PageId | null) => void): () => void;
  copySelectedWidgets(): UiWidget[];
  pasteClipboard(offset?: { x: number; y: number }): WidgetId[];
  groupSelectedWidgets(): WidgetId | null;
  ungroupSelectedWidget(): WidgetId[];
  reorderSelectedLayers(direction: LayerOrderDirection): boolean;
  setSelectedLocked(locked: boolean): boolean;
  setSelectedVisible(visible: boolean): boolean;
  resizeActivePageWithLayout(newWidth: number, newHeight: number): PatchApplyResult | null;
  zoomIn(): CanvasViewportState;
  zoomOut(): CanvasViewportState;
  zoomAtPoint(targetZoom: number, anchorX: number, anchorY: number): CanvasViewportState;
  fitToContainer(containerSize: Size2D, padding?: number): CanvasViewportState;
  resetZoom(containerSize?: Size2D): CanvasViewportState;
  panBy(deltaX: number, deltaY: number): CanvasViewportState;
}

export function createUiDesignerController(
  options: UiDesignerControllerOptions
): ExtendedUiDesignerController {
  const initialPages = options.getProject().ui.pages;
  let activePageId: PageId | null =
    initialPages.find((p) => p.isEntryPage)?.id ?? initialPages[0]?.id ?? null;
  let selectedWidgetIds: WidgetId[] = [];
  let clipboard: UiWidget[] = [];
  let tool: DesignerTool = "select";
  let viewport: CanvasViewportState = createDefaultViewport({
    gridSize: options.getProject().meta.settings.gridSize,
    snapToGrid: options.getProject().meta.settings.snapToGrid,
    ...options.initialViewport,
  });

  const selectionListeners = new Set<(ids: WidgetId[]) => void>();
  const pageListeners = new Set<(pageId: PageId | null) => void>();

  const emitSelection = () => {
    const snapshot = [...selectedWidgetIds];
    for (const fn of selectionListeners) fn(snapshot);
  };

  const emitPage = () => {
    for (const fn of pageListeners) fn(activePageId);
  };

  const getActivePage = (): UiPage | null => {
    const pages = options.getProject().ui.pages;
    if (pages.length === 0) return null;
    const found = activePageId ? pages.find((p) => p.id === activePageId) : undefined;
    if (found) return found;
    activePageId = pages.find((p) => p.isEntryPage)?.id ?? pages[0].id;
    return pages.find((p) => p.id === activePageId) ?? null;
  };

  const dispatch = (patch: ProjectPatch): PatchApplyResult => {
    if (options.dispatchPatch) {
      return options.dispatchPatch(patch);
    }
    return applyProjectPatch(options.getProject(), patch);
  };

  return {
    getActivePage,
    getActivePageId() {
      return getActivePage()?.id ?? null;
    },
    selectPage(pageId: PageId) {
      const exists = options.getProject().ui.pages.some((p) => p.id === pageId);
      if (!exists) return;
      activePageId = pageId;
      selectedWidgetIds = [];
      emitPage();
      emitSelection();
    },
    selectWidgets(widgetIds: WidgetId[]) {
      const page = getActivePage();
      if (!page) {
        selectedWidgetIds = [];
      } else {
        const validSet = new Set(page.widgets.map((w) => w.id));
        selectedWidgetIds = Array.from(new Set(widgetIds.filter((id) => validSet.has(id))));
      }
      emitSelection();
    },
    toggleWidgetSelection(widgetId: WidgetId, additive = false) {
      if (!additive) {
        this.selectWidgets([widgetId]);
        return;
      }
      if (selectedWidgetIds.includes(widgetId)) {
        this.selectWidgets(selectedWidgetIds.filter((id) => id !== widgetId));
      } else {
        this.selectWidgets([...selectedWidgetIds, widgetId]);
      }
    },
    clearSelection() {
      selectedWidgetIds = [];
      emitSelection();
    },
    getSelectedWidgetIds() {
      return [...selectedWidgetIds];
    },
    onSelectionChanged(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    onPageChanged(listener) {
      pageListeners.add(listener);
      return () => pageListeners.delete(listener);
    },
    getTool() {
      return tool;
    },
    setTool(nextTool: DesignerTool) {
      tool = nextTool;
    },
    addWidget(pageId: PageId, widget: UiWidget) {
      const res = dispatch(buildAddWidgetPatch(pageId, widget));
      if (res.applied) {
        activePageId = pageId;
        selectedWidgetIds = [widget.id];
        emitSelection();
      }
    },
    updateWidget(widgetId: WidgetId, patch: Partial<UiWidget>) {
      const { id: _id, pageId: _pageId, ...rest } = patch;
      dispatch(buildUpdateWidgetPatch(widgetId, rest));
    },
    deleteWidgets(widgetIds: WidgetId[]) {
      if (widgetIds.length === 0) return;
      const res = dispatch(buildDeleteWidgetsPatch(widgetIds));
      if (res.applied) {
        const removed = new Set(widgetIds);
        selectedWidgetIds = selectedWidgetIds.filter((id) => !removed.has(id));
        emitSelection();
      }
    },
    copySelectedWidgets() {
      const page = getActivePage();
      if (!page) return [];
      const set = new Set(selectedWidgetIds);
      clipboard = page.widgets.filter((w) => set.has(w.id)).map((w) => structuredClone(w));
      return clipboard;
    },
    pasteClipboard(offset = { x: 12, y: 12 }) {
      const page = getActivePage();
      if (!page || clipboard.length === 0) return [];
      const maxZ = page.widgets.reduce((acc, w) => Math.max(acc, w.zIndex), 0);
      const { patch, newWidgetIds } = buildPasteWidgetsPatch(page.id, clipboard, offset, maxZ + 1);
      const res = dispatch(patch);
      if (res.applied) {
        selectedWidgetIds = newWidgetIds;
        emitSelection();
        return newWidgetIds;
      }
      return [];
    },
    groupSelectedWidgets() {
      const page = getActivePage();
      if (!page) return null;
      const built = buildGroupWidgetsPatch(page, selectedWidgetIds);
      if (!built) return null;
      const res = dispatch(built.patch);
      if (res.applied) {
        selectedWidgetIds = [built.groupId];
        emitSelection();
        return built.groupId;
      }
      return null;
    },
    ungroupSelectedWidget() {
      const page = getActivePage();
      if (!page || selectedWidgetIds.length !== 1) return [];
      const built = buildUngroupWidgetPatch(page, selectedWidgetIds[0]);
      if (!built) return [];
      const res = dispatch(built.patch);
      if (res.applied) {
        selectedWidgetIds = built.childIds;
        emitSelection();
        return built.childIds;
      }
      return [];
    },
    reorderSelectedLayers(direction: LayerOrderDirection) {
      const page = getActivePage();
      if (!page) return false;
      const patch = buildLayerOrderPatch(page, selectedWidgetIds, direction);
      if (!patch) return false;
      return dispatch(patch).applied;
    },
    setSelectedLocked(locked: boolean) {
      if (selectedWidgetIds.length === 0) return false;
      return dispatch(buildSetWidgetsLockPatch(selectedWidgetIds, locked)).applied;
    },
    setSelectedVisible(visible: boolean) {
      if (selectedWidgetIds.length === 0) return false;
      return dispatch(buildSetWidgetsVisibilityPatch(selectedWidgetIds, visible)).applied;
    },
    resizeActivePageWithLayout(newWidth: number, newHeight: number) {
      const page = getActivePage();
      if (!page) return null;
      const patch = buildResizePageAndLayoutPatch(page, newWidth, newHeight);
      return dispatch(patch);
    },
    setViewport(patch: Partial<CanvasViewportState>) {
      viewport = {
        ...viewport,
        ...patch,
        zoom: patch.zoom !== undefined ? clampZoom(patch.zoom) : viewport.zoom,
      };
    },
    getViewport() {
      return { ...viewport };
    },
    zoomIn() {
      viewport = zoomStepIn(viewport);
      return { ...viewport };
    },
    zoomOut() {
      viewport = zoomStepOut(viewport);
      return { ...viewport };
    },
    zoomAtPoint(targetZoom: number, anchorX: number, anchorY: number) {
      viewport = zoomAtScreenPoint(viewport, targetZoom, anchorX, anchorY);
      return { ...viewport };
    },
    fitToContainer(containerSize: Size2D, padding = 48) {
      const page = getActivePage();
      const screenSize = page ? { width: page.width, height: page.height } : { width: 240, height: 320 };
      viewport = calculateFitViewport(viewport, screenSize, containerSize, padding);
      return { ...viewport };
    },
    resetZoom(containerSize?: Size2D) {
      const page = getActivePage();
      const screenSize = page ? { width: page.width, height: page.height } : { width: 240, height: 320 };
      viewport = resetZoomTo100(viewport, screenSize, containerSize);
      return { ...viewport };
    },
    panBy(deltaX: number, deltaY: number) {
      viewport = panViewport(viewport, deltaX, deltaY);
      return { ...viewport };
    },
  };
}

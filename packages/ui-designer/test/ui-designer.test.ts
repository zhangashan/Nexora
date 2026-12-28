import { describe, expect, it } from "vitest";
import {
  UI_WIDGET_TYPES,
  createEsp32S3MotorDemoProject,
  createPatchHistory,
  type UiWidget,
} from "@nexora/core-model";
import {
  WIDGET_CATALOG,
  ZOOM_PRESETS,
  buildAddPagePatch,
  buildDuplicatePagePatch,
  buildResizePageAndLayoutPatch,
  calculateFitViewport,
  computeSmartAlignmentGuides,
  createDefaultViewport,
  createUiDesignerController,
  createWidgetFromCatalog,
  hitTestMarquee,
  logicalToScreen,
  panViewport,
  recalculatePageLayout,
  resetZoomTo100,
  screenToLogical,
  snapRectToGrid,
  snapValueToGrid,
  toggleResolutionOrientation,
  zoomAtScreenPoint,
  zoomStepIn,
  zoomStepOut,
} from "../src/index.js";

describe("@nexora/ui-designer viewport & coordinate transforms", () => {
  it("converts logical <-> screen coordinates accurately across zoom presets", () => {
    for (const zoom of ZOOM_PRESETS) {
      const vp = createDefaultViewport({ zoom, panX: 40, panY: 25 });
      const screen = logicalToScreen({ x: 120, y: 160 }, vp);
      expect(screen.x).toBeCloseTo(120 * zoom + 40);
      expect(screen.y).toBeCloseTo(160 * zoom + 25);

      const back = screenToLogical(screen, vp);
      expect(back.x).toBeCloseTo(120);
      expect(back.y).toBeCloseTo(160);
    }
  });

  it("supports wheel zoom around cursor without drifting anchor point", () => {
    const vp = createDefaultViewport({ zoom: 1, panX: 100, panY: 50 });
    const anchorScreen = { x: 220, y: 210 };
    const beforeLogical = screenToLogical(anchorScreen, vp);

    const zoomed = zoomAtScreenPoint(vp, 2, anchorScreen.x, anchorScreen.y);
    const afterLogical = screenToLogical(anchorScreen, zoomed);
    expect(zoomed.zoom).toBe(2);
    expect(afterLogical.x).toBeCloseTo(beforeLogical.x);
    expect(afterLogical.y).toBeCloseTo(beforeLogical.y);
  });

  it("computes fit-to-viewport, step zoom, reset 100%, pan, and orientation toggle", () => {
    const vp = createDefaultViewport();
    const fit = calculateFitViewport(vp, { width: 240, height: 320 }, { width: 600, height: 800 }, 80);
    // availW=440 -> 440/240=1.833, availH=640 -> 640/320=2 -> min=1.833
    expect(fit.zoom).toBeCloseTo(440 / 240, 2);
    expect(fit.panX).toBe(80);

    expect(zoomStepIn(createDefaultViewport({ zoom: 1 })).zoom).toBe(1.5);
    expect(zoomStepOut(createDefaultViewport({ zoom: 1 })).zoom).toBe(0.75);

    const reset = resetZoomTo100(fit, { width: 240, height: 320 }, { width: 600, height: 800 });
    expect(reset.zoom).toBe(1);
    expect(reset.panX).toBe(180);
    expect(reset.panY).toBe(240);

    const panned = panViewport(reset, 15, -20);
    expect(panned.panX).toBe(195);
    expect(panned.panY).toBe(220);

    expect(toggleResolutionOrientation(240, 320)).toEqual({ width: 320, height: 240 });
  });
});

describe("@nexora/ui-designer grid snap & smart alignment guides", () => {
  it("snaps scalar and rect values to grid", () => {
    expect(snapValueToGrid(13, 8)).toBe(16);
    expect(snapValueToGrid(11, 8)).toBe(8);
    expect(snapRectToGrid({ x: 13, y: 19, width: 45, height: 31 }, 8)).toEqual({
      x: 16,
      y: 16,
      width: 48,
      height: 32,
    });
  });

  it("snaps moving widget to sibling edges and screen center with guide lines", () => {
    const siblings = [
      { id: "widget_a", x: 40, y: 60, width: 80, height: 40, visible: true },
    ] as const;

    // Near sibling left edge (42 -> 40) and screen center Y (160 -> top at 140 for h=40)
    const result = computeSmartAlignmentGuides(
      { x: 42, y: 138, width: 80, height: 40 },
      siblings,
      { width: 240, height: 320 },
      { threshold: 4, snapToGuides: true }
    );
    expect(result.x).toBe(40);
    expect(result.y).toBe(140);
    expect(result.guides.some((g) => g.orientation === "vertical" && g.position === 40)).toBe(true);
    expect(result.guides.some((g) => g.orientation === "horizontal" && g.position === 160)).toBe(true);
  });

  it("hit-tests marquee selection ignoring hidden and locked widgets", () => {
    const project = createEsp32S3MotorDemoProject();
    const page = project.ui.pages[0];
    const w1 = createWidgetFromCatalog(page.id, "button", { x: 10, y: 10, width: 40, height: 30 });
    const w2 = createWidgetFromCatalog(page.id, "label", { x: 20, y: 20, width: 40, height: 20, locked: true });
    const w3 = createWidgetFromCatalog(page.id, "led", { x: 30, y: 30, width: 20, height: 20, visible: false });
    const w4 = createWidgetFromCatalog(page.id, "switch", { x: 180, y: 260, width: 40, height: 20 });

    const hits = hitTestMarquee({ x: 0, y: 0, width: 80, height: 80 }, [w1, w2, w3, w4]);
    expect(hits).toEqual([w1.id]);
  });
});

describe("@nexora/ui-designer adaptive layout engine", () => {
  it("recalculates fixed, anchor, percentage, and flex layouts on resolution change", () => {
    const project = createEsp32S3MotorDemoProject();
    const page = structuredClone(project.ui.pages[0]);
    page.width = 240;
    page.height = 320;
    page.widgets = [
      createWidgetFromCatalog(page.id, "label", {
        name: "FixedTitle",
        x: 16,
        y: 12,
        width: 100,
        height: 24,
        layout: { mode: "fixed" },
      }),
      createWidgetFromCatalog(page.id, "button", {
        name: "BottomRightBtn",
        x: 160,
        y: 268,
        width: 64,
        height: 36,
        layout: { mode: "anchor", anchor: "bottom_right" },
      }),
      createWidgetFromCatalog(page.id, "bar", {
        name: "PercentBar",
        x: 24,
        y: 140,
        width: 192,
        height: 16,
        layout: { mode: "anchor", anchor: "center", widthPercent: 80 },
      }),
      createWidgetFromCatalog(page.id, "container", {
        name: "FlexRowBox",
        x: 10,
        y: 60,
        width: 220,
        height: 50,
        layout: { mode: "flex_row", gap: 10, widthPercent: 90 },
        style: { padding: 8 },
      }),
    ];
    const flexContainer = page.widgets[3];
    const c1 = createWidgetFromCatalog(page.id, "button", {
      name: "FlexChild1",
      parentId: flexContainer.id,
      x: 18,
      y: 68,
      width: 50,
      height: 30,
      zIndex: 1,
    });
    const c2 = createWidgetFromCatalog(page.id, "button", {
      name: "FlexChild2",
      parentId: flexContainer.id,
      x: 78,
      y: 68,
      width: 60,
      height: 30,
      zIndex: 2,
    });
    page.widgets.push(c1, c2);

    // Switch portrait 240x320 -> landscape 320x240
    const updates = recalculatePageLayout(page, 320, 240);
    const byId = new Map(updates.map((u) => [u.widgetId, u]));

    // Fixed widget preserves exact pixel coordinates (no blind stretching)
    expect(byId.get(page.widgets[0].id)).toMatchObject({ x: 16, y: 12, width: 100, height: 24 });

    // Bottom-right anchored button preserves right margin (240 - 224 = 16) and bottom margin (320 - 304 = 16)
    expect(byId.get(page.widgets[1].id)).toMatchObject({ x: 320 - 64 - 16, y: 240 - 36 - 16 });

    // 80% width bar centered on 320x240 -> width = 256, centered horizontally at x = 32
    expect(byId.get(page.widgets[2].id)).toMatchObject({ width: 256, x: 32 });

    // Flex container resizes to 90% of 320 = 288 and reflows children with gap=10, padding=8
    expect(byId.get(flexContainer.id)?.width).toBe(288);
    expect(byId.get(c1.id)?.x).toBe(10 + 8);
    expect(byId.get(c2.id)?.x).toBe(10 + 8 + 50 + 10);

    // Patch generation applies cleanly
    const patch = buildResizePageAndLayoutPatch(page, 320, 240);
    expect(patch.actions[0]).toMatchObject({ type: "ui.update_page", pageId: page.id });
  });
});

describe("@nexora/ui-designer controller, catalog & Undo/Redo via ProjectPatch", () => {
  it("covers all core-model UI_WIDGET_TYPES in WIDGET_CATALOG", () => {
    const catalogTypes = new Set(WIDGET_CATALOG.map((w) => w.type));
    for (const type of UI_WIDGET_TYPES) {
      expect(catalogTypes.has(type)).toBe(true);
    }
  });

  it("performs add, select, copy/paste, group/ungroup, z-order, lock/hide, and Undo/Redo cleanly", () => {
    const history = createPatchHistory(createEsp32S3MotorDemoProject());
    const controller = createUiDesignerController({
      getProject: () => history.getCurrent(),
      dispatchPatch: (patch) => history.apply(patch),
    });

    const page = controller.getActivePage()!;
    const initialCount = page.widgets.length;

    // Add 2 widgets
    const wA = createWidgetFromCatalog(page.id, "button", { name: "BtnA", x: 10, y: 10, width: 60, height: 30, zIndex: 10 });
    const wB = createWidgetFromCatalog(page.id, "label", { name: "LblB", x: 80, y: 10, width: 60, height: 30, zIndex: 11 });
    controller.addWidget(page.id, wA);
    controller.addWidget(page.id, wB);
    expect(controller.getActivePage()!.widgets.length).toBe(initialCount + 2);

    // Multi-select + Group
    controller.selectWidgets([wA.id, wB.id]);
    expect(controller.getSelectedWidgetIds()).toEqual([wA.id, wB.id]);
    const groupId = controller.groupSelectedWidgets();
    expect(groupId).toBeTruthy();
    const afterGroup = controller.getActivePage()!;
    expect(afterGroup.widgets.find((w) => w.id === wA.id)?.parentId).toBe(groupId);

    // Ungroup
    const restoredChildren = controller.ungroupSelectedWidget();
    expect(restoredChildren).toHaveLength(2);
    expect(controller.getActivePage()!.widgets.find((w) => w.id === groupId)).toBeUndefined();

    // Copy & Paste
    controller.selectWidgets([wA.id]);
    controller.copySelectedWidgets();
    const pastedIds = controller.pasteClipboard({ x: 16, y: 16 });
    expect(pastedIds).toHaveLength(1);
    const pasted = controller.getActivePage()!.widgets.find((w) => w.id === pastedIds[0])!;
    expect(pasted.x).toBe(26);
    expect(pasted.y).toBe(26);

    // Layer z-order & lock/hide
    controller.selectWidgets([wA.id]);
    expect(controller.reorderSelectedLayers("back")).toBe(true);
    expect(controller.getActivePage()!.widgets.find((w) => w.id === wA.id)?.zIndex).toBe(1);

    expect(controller.setSelectedLocked(true)).toBe(true);
    expect(controller.getActivePage()!.widgets.find((w) => w.id === wA.id)?.locked).toBe(true);

    expect(controller.setSelectedVisible(false)).toBe(true);
    expect(controller.getActivePage()!.widgets.find((w) => w.id === wA.id)?.visible).toBe(false);

    // Undo / Redo round-trip
    expect(history.canUndo()).toBe(true);
    history.undo();
    expect(controller.getActivePage()!.widgets.find((w) => w.id === wA.id)?.visible).toBe(true);
    history.redo();
    expect(controller.getActivePage()!.widgets.find((w) => w.id === wA.id)?.visible).toBe(false);

    // Page add & duplicate patches
    const { patch: addPagePatch, page: page2 } = buildAddPagePatch({
      name: "设置页",
      width: 240,
      height: 320,
      order: 1,
    });
    expect(history.apply(addPagePatch).applied).toBe(true);
    const { patch: dupPatch } = buildDuplicatePagePatch(page2, 2);
    expect(history.apply(dupPatch).applied).toBe(true);
    expect(history.getCurrent().ui.pages.length).toBe(3);

    // Selection sync callback fires
    const seen: string[][] = [];
    const unsub = controller.onSelectionChanged((ids) => seen.push(ids));
    controller.selectWidgets([wB.id]);
    unsub();
    expect(seen).toEqual([[wB.id]]);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { createWidgetFromCatalog } from "@nexora/ui-designer";
import { createAssetEntryFromMetadata } from "@nexora/asset-manager";
import { useProjectStore } from "../src/stores/projectStore.js";
import { DEFAULT_LAYOUT_STATE, useLayoutStore } from "../src/stores/layoutStore.js";
import {
  createDesktopDeviceStack,
  createDesktopIrSyncEngine,
  generateCodeDocuments,
  isElectronRuntime,
  mergeHardwareDiagnostics,
  runBrowserSafeBuildPipeline,
  runBrowserSafeFlash,
} from "../src/services/desktopIntegration.js";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import { DefaultHardwareConfigService } from "@nexora/hardware-config";

describe("@nexora/desktop stores integration", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("manages layout panel sizes, theme toggle, and resetDefaultLayout", () => {
    const layout = useLayoutStore();
    expect(layout.theme).toBe("dark");
    layout.toggleTheme();
    expect(layout.theme).toBe("light");

    layout.setLeftWidth(100);
    expect(layout.leftWidth).toBe(190);
    layout.setRightWidth(999);
    expect(layout.rightWidth).toBe(520);
    layout.setBottomHeight(50);
    expect(layout.bottomHeight).toBe(120);

    layout.resetDefaultLayout();
    expect(layout.theme).toBe(DEFAULT_LAYOUT_STATE.theme);
    expect(layout.leftWidth).toBe(DEFAULT_LAYOUT_STATE.leftWidth);
  });

  it("wires ui-designer ProjectPatch undo/redo and asset-manager budget estimator in projectStore", () => {
    const store = useProjectStore();
    expect(store.activePage).toBeTruthy();
    expect(store.validationReport.valid).toBe(true);
    expect(store.resourceBudget.isEstimate).toBe(true);
    expect(store.deviceStack.defaultPort).toContain("SIM");

    const pageId = store.activePage!.id;
    const initialCount = store.activePage!.widgets.length;
    const widget = createWidgetFromCatalog(pageId, "slider", { x: 20, y: 120 });
    store.uiDesigner.addWidget(pageId, widget);
    expect(store.activePage!.widgets.length).toBe(initialCount + 1);
    expect(store.canUndo).toBe(true);

    store.undo();
    expect(store.activePage!.widgets.length).toBe(initialCount);
    store.redo();
    expect(store.activePage!.widgets.length).toBe(initialCount + 1);

    const asset = createAssetEntryFromMetadata({
      name: "banner.png",
      kind: "image",
      sizeBytes: 4096,
      width: 64,
      height: 32,
      colorFormat: "RGB565",
    });
    store.addAssetEntry(asset);
    expect(store.unusedAssetIds).toContain(asset.id);
    const cleaned = store.cleanUnusedAssets();
    expect(cleaned.removedIds).toContain(asset.id);
  });
});

describe("@nexora/desktop full-module assembly services", () => {
  it("runs browser-safe IR sync, codegen document generation, and build/flash simulation", async () => {
    expect(isElectronRuntime()).toBe(false);

    const project = createEsp32S3MotorDemoProject();
    const irSync = createDesktopIrSyncEngine();
    const { documents, sync } = generateCodeDocuments(project, irSync);
    expect(sync.status.state).toBe("synced");
    expect(documents.length).toBeGreaterThan(0);
    expect(documents.some((d) => d.zone === "generated")).toBe(true);

    const logs: string[] = [];
    const build = await runBrowserSafeBuildPipeline(project, (ev) => logs.push(ev.line));
    expect(build.simulated).toBe(true);
    expect(build.generatedFileCount).toBeGreaterThan(0);
    expect(logs.some((l) => l.includes("IR 同步") || l.includes("仿真编译") || l.includes("预检"))).toBe(true);

    const flash = await runBrowserSafeFlash({
      projectDir: "/tmp/demo",
      port: "COM_SIM_ESP32S3",
      baudRate: 921600,
      chip: "esp32s3",
    });
    expect(flash.success).toBe(true);
    expect(flash.simulated).toBe(true);
  });

  it("creates simulated device stack and merges hardware pin diagnostics", () => {
    const stack = createDesktopDeviceStack();
    expect(stack.defaultPort).toBe("COM_SIM_ESP32S3");
    expect(stack.mode === "simulated" || stack.mode === "electron").toBe(true);

    const project = createEsp32S3MotorDemoProject();
    const modelReport = {
      valid: true,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
    };
    const pinReport = new DefaultHardwareConfigService().analyzePinConflicts(project.hardware);
    const merged = mergeHardwareDiagnostics(modelReport, pinReport);
    expect(Array.isArray(merged)).toBe(true);
    expect(merged.length).toBe(pinReport.diagnostics.length);
  });
});

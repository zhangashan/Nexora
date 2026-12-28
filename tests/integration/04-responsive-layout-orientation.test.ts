import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyProjectPatch, createEsp32S3MotorDemoProject } from "@nexora/core-model";
import {
  buildResizePageAndLayoutPatch,
  createUiDesignerController,
  recalculatePageLayout,
  toggleResolutionOrientation,
} from "../../packages/ui-designer/src/index.js";
import { updateDisplaySpiConfig } from "../../packages/hardware-config/src/index.js";
import { createEspIdfCodeGenerator } from "../../packages/codegen-espidf/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-layout-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("④ 多分辨率与横竖屏切换自适应布局重算", () => {
  it("竖屏 240x320 切换为横屏 320x240 以及 320x480 时，锚点与百分比布局按规则重算且不越界", () => {
    const project = createEsp32S3MotorDemoProject();
    const page = project.ui.pages[0]!;
    expect(page.width).toBe(240);
    expect(page.height).toBe(320);

    const btn = page.widgets.find((w) => w.id === "widget_btn_start")!;
    btn.layout = {
      mode: "anchor",
      anchor: "bottom_center",
      widthPercent: 70,
      heightPercent: 18,
    };

    const status = page.widgets.find((w) => w.id === "widget_lbl_status")!;
    status.layout = {
      mode: "anchor",
      anchor: "top_center",
      widthPercent: 80,
    };

    // 切换为横屏 320x240
    const landscapeUpdates = recalculatePageLayout(page, 320, 240);
    const btnLandscape = landscapeUpdates.find((u) => u.widgetId === "widget_btn_start")!;
    expect(btnLandscape.width).toBe(Math.round(320 * 0.7));
    expect(btnLandscape.height).toBe(Math.round(240 * 0.18));
    expect(btnLandscape.outOfBounds).toBe(false);

    const statusLandscape = landscapeUpdates.find((u) => u.widgetId === "widget_lbl_status")!;
    expect(statusLandscape.width).toBe(Math.round(320 * 0.8));
    expect(statusLandscape.outOfBounds).toBe(false);

    // 扩展到 320x480
    const tallUpdates = recalculatePageLayout(page, 320, 480);
    const btnTall = tallUpdates.find((u) => u.widgetId === "widget_btn_start")!;
    expect(btnTall.width).toBe(Math.round(320 * 0.7));
    expect(btnTall.height).toBe(Math.round(480 * 0.18));
    expect(btnTall.outOfBounds).toBe(false);
  });

  it("视口横竖屏切换 + 硬件显示方向更新 + ESP-IDF 代码生成全链路一致", async () => {
    let project = createEsp32S3MotorDemoProject();
    const designer = createUiDesignerController({
      getProject: () => project,
      dispatchPatch: (patch) => {
        const r = applyProjectPatch(project, patch);
        if (r.applied) project = r.project;
        return r;
      },
    });
    const page = designer.getActivePage()!;

    // 视口方向切换 240x320 -> 320x240
    const flipped = toggleResolutionOrientation(240, 320);
    expect(flipped).toEqual({ width: 320, height: 240 });

    const resizePatch = buildResizePageAndLayoutPatch(page, 320, 240);
    expect(resizePatch.actions.length).toBeGreaterThan(0);
    const applied = applyProjectPatch(project, resizePatch);
    expect(applied.applied).toBe(true);
    project = applied.project;
    expect(designer.getActivePage()!.width).toBe(320);
    expect(designer.getActivePage()!.height).toBe(240);

    updateDisplaySpiConfig(project.hardware, {
      width: 320,
      height: 240,
      rotation: 90,
    });

    const outDir = await makeTempDir();
    const res = await createEspIdfCodeGenerator().generateProject(project, outDir);
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const bspH = await readFile(
      path.join(outDir, "generated/firmware/components/nexora_bsp/include/nexora_bsp.h"),
      "utf8"
    );
    expect(bspH).toContain("320");
    expect(bspH).toContain("240");
  });
});

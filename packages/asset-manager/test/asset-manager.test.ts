import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject, type AssetEntry } from "@nexora/core-model";
import {
  RESOURCE_BUDGET_DISCLAIMER,
  checkAssetRemoval,
  cleanupUnusedAssets,
  collectProjectCharacters,
  computeCropAndResizePlan,
  convertRgbaBuffer,
  createAssetEntryFromMetadata,
  createAssetManagerService,
  cropAndResizeRgbaBuffer,
  estimateImageByteSize,
  estimateResourceBudget,
  findAssetReferences,
  findUnusedAssets,
  rgb565ToRgb888,
  rgb888ToRgb565,
  subsetFontCharset,
} from "../src/index.js";

describe("@nexora/asset-manager reference checking & unused cleanup", () => {
  it("detects referenced vs unused assets and cleans up unused assets safely", async () => {
    const project = createEsp32S3MotorDemoProject();
    const usedImg: AssetEntry = createAssetEntryFromMetadata({
      name: "logo.png",
      kind: "image",
      sizeBytes: 12800,
      width: 80,
      height: 80,
      colorFormat: "RGB565",
    });
    const usedFont: AssetEntry = createAssetEntryFromMetadata({
      name: "noto_sans_16.ttf",
      kind: "font",
      sizeBytes: 24576,
    });
    const unusedIcon: AssetEntry = createAssetEntryFromMetadata({
      name: "unused_gear.svg",
      kind: "icon",
      sizeBytes: 4096,
      width: 32,
      height: 32,
    });

    project.assets.entries.push(usedImg, usedFont, unusedIcon);
    project.ui.pages[0].widgets[0].assetRefs.push(usedImg.id);
    project.ui.pages[0].widgets[0].style.fontAssetId = usedFont.id;

    const refs = findAssetReferences(project);
    expect(refs.some((r) => r.assetId === usedImg.id)).toBe(true);
    expect(refs.some((r) => r.assetId === usedFont.id)).toBe(true);

    const unused = findUnusedAssets(project);
    expect(unused).toContain(unusedIcon.id);
    expect(unused).not.toContain(usedImg.id);
    expect(unused).not.toContain(usedFont.id);

    // Referenced asset cannot be removed
    const checkUsed = checkAssetRemoval(project, usedImg.id);
    expect(checkUsed.canRemove).toBe(false);
    expect(checkUsed.blockedBy.length).toBeGreaterThan(0);

    // Unused cleanup reclaims bytes without mutating original
    const cleanup = cleanupUnusedAssets(project);
    expect(cleanup.removedIds).toContain(unusedIcon.id);
    expect(cleanup.reclaimedBytes).toBeGreaterThanOrEqual(4096);
    expect(cleanup.updatedProject.assets.entries.some((a) => a.id === unusedIcon.id)).toBe(false);
    expect(cleanup.updatedProject.assets.entries.some((a) => a.id === usedImg.id)).toBe(true);

    // Service interface removeAsset respects reference protection
    const svc = createAssetManagerService();
    const blocked = await svc.removeAsset(project, usedImg.id);
    expect(blocked.removed).toBe(false);
    const removed = await svc.removeAsset(project, unusedIcon.id);
    expect(removed.removed).toBe(true);
  });
});

describe("@nexora/asset-manager color conversion & crop/resize", () => {
  it("packs and unpacks RGB565 exact bit representations (LE & BE)", () => {
    // Pure Red (255, 0, 0) -> 0xF800
    expect(rgb888ToRgb565(255, 0, 0)).toBe(0xf800);
    // Pure Green (0, 255, 0) -> 0x07E0
    expect(rgb888ToRgb565(0, 255, 0)).toBe(0x07e0);
    // Pure Blue (0, 0, 255) -> 0x001F
    expect(rgb888ToRgb565(0, 0, 255)).toBe(0x001f);
    // White -> 0xFFFF
    expect(rgb888ToRgb565(255, 255, 255)).toBe(0xffff);
    expect(rgb565ToRgb888(0xf800)).toEqual({ r: 255, g: 0, b: 0 });

    // 2x1 RGBA buffer: [Red, Blue]
    const rgba = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
    const le = convertRgbaBuffer(rgba, 2, 1, "RGB565_LE");
    expect(Array.from(le.data)).toEqual([0x00, 0xf8, 0x1f, 0x00]);
    expect(le.byteLength).toBe(4);

    const be = convertRgbaBuffer(rgba, 2, 1, "RGB565_BE");
    expect(Array.from(be.data)).toEqual([0xf8, 0x00, 0x00, 0x1f]);

    const rgb888 = convertRgbaBuffer(rgba, 2, 1, "RGB888");
    expect(Array.from(rgb888.data)).toEqual([255, 0, 0, 0, 0, 255]);

    const argb = convertRgbaBuffer(rgba, 2, 1, "ARGB8888");
    expect(Array.from(argb.data)).toEqual([255, 255, 0, 0, 255, 0, 0, 255]);

    const mono = convertRgbaBuffer(new Uint8Array([255, 255, 255, 255, 0, 0, 0, 255]), 2, 1, "MONO_1BPP");
    expect(mono.data[0]).toBe(0x80);

    expect(estimateImageByteSize(240, 320, "RGB565")).toBe(240 * 320 * 2);
    expect(estimateImageByteSize(16, 16, "MONO_1BPP")).toBe(32);
  });

  it("computes crop & resize plans and resizes RGBA pixel buffers", () => {
    const plan = computeCropAndResizePlan(100, 50, {
      crop: { x: 10, y: 10, width: 40, height: 20 },
      targetWidth: 20,
      targetHeight: 20,
      fit: "contain",
    });
    expect(plan.outputWidth).toBe(20);
    expect(plan.outputHeight).toBe(10);

    // 4x4 red image with blue bottom-right 2x2 quadrant
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const idx = (y * 4 + x) * 4;
        const isBR = x >= 2 && y >= 2;
        rgba[idx] = isBR ? 0 : 255;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = isBR ? 255 : 0;
        rgba[idx + 3] = 255;
      }
    }
    const resized = cropAndResizeRgbaBuffer(rgba, 4, 4, {
      crop: { x: 2, y: 2, width: 2, height: 2 },
      targetWidth: 1,
      targetHeight: 1,
      fit: "stretch",
    });
    expect(Array.from(resized.data)).toEqual([0, 0, 255, 255]);
  });
});

describe("@nexora/asset-manager font subsetting & memory budget estimator", () => {
  it("computes deduplicated glyph codepoints and estimated byte savings", () => {
    const project = createEsp32S3MotorDemoProject();
    const sources = collectProjectCharacters(project, "电机启动停止");
    const result = subsetFontCharset({
      textSources: sources,
      fontSizePx: 16,
      bpp: 4,
      includeAscii: true,
    });
    expect(result.isEstimate).toBe(true);
    expect(result.glyphCount).toBeGreaterThan(95);
    expect(result.charset).toContain("电");
    expect(result.charset).toContain("A");
    expect(result.estimatedTotalBytes).toBeLessThan(result.estimatedFullCjkFontBytes);
    expect(result.estimatedSavingsPercent).toBeGreaterThan(80);
  });

  it("estimates Flash, RAM, PSRAM, and LVGL draw buffer with explicit isEstimate=true", () => {
    const project = createEsp32S3MotorDemoProject();
    // 240x320 RGB565, bufferLines=40, doubleBuffer=true -> 240 * 40 * 2 * 2 = 38400 bytes
    const budget = estimateResourceBudget(project);
    expect(budget.isEstimate).toBe(true);
    expect(budget.disclaimer).toBe(RESOURCE_BUDGET_DISCLAIMER);
    expect(budget.lvglBufferBytes).toBe(240 * 40 * 2 * 2);
    expect(budget.estimatedFlashBytes).toBeGreaterThan(0);
    expect(budget.estimatedRamBytes).toBeGreaterThan(0);
    expect(budget.flash.limitBytes).toBe(16 * 1024 * 1024);
    expect(budget.psram.limitBytes).toBe(8 * 1024 * 1024);

    // Full-screen double buffer = 240 * 320 * 2 * 2 = 307200 bytes -> placed in PSRAM automatically
    const fullScreenBudget = estimateResourceBudget(project, { bufferMode: "full_screen" });
    expect(fullScreenBudget.lvglBufferBytes).toBe(240 * 320 * 2 * 2);
    expect(fullScreenBudget.lvglBuffer.placedIn).toBe("psram");
    expect(fullScreenBudget.estimatedPsramBytes).toBeGreaterThanOrEqual(307200);
  });
});

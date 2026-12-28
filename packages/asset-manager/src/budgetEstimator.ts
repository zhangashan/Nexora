import type {
  AssetId,
  NexoraProject,
  ResourceBudgetEstimate,
} from "@nexora/core-model";
import { estimateImageByteSize } from "./colorConverter.js";

export type LvglBufferMode = "partial" | "full_screen";

export interface BudgetEstimationOptions {
  /** 绘制缓冲区模式：partial 使用 display.bufferLines，full_screen 使用整屏高度 */
  bufferMode?: LvglBufferMode;
  /** 覆盖双缓冲配置 */
  doubleBufferOverride?: boolean;
  /** 是否将 LVGL 绘制缓冲区与解码缓存优先放入 PSRAM（若板卡支持） */
  preferPsramForBuffers?: boolean;
}

export interface MemoryQuotaMetric {
  usedBytes: number;
  limitBytes: number;
  utilizationPercent: number;
  status: "ok" | "warning" | "critical";
}

export interface ExtendedResourceBudgetEstimate extends ResourceBudgetEstimate {
  isEstimate: true;
  disclaimer: string;
  flash: MemoryQuotaMetric;
  ram: MemoryQuotaMetric;
  psram: MemoryQuotaMetric;
  lvglBuffer: {
    bytes: number;
    lines: number;
    doubleBuffer: boolean;
    bytesPerPixel: number;
    placedIn: "internal_ram" | "psram";
  };
  categories: {
    firmwareBaseFlashBytes: number;
    imagesFlashBytes: number;
    fontsFlashBytes: number;
    otherAssetsFlashBytes: number;
    rtosAndLvglBaseRamBytes: number;
    widgetRuntimeRamBytes: number;
    decodedImageCacheBytes: number;
  };
  warnings: string[];
}

export const RESOURCE_BUDGET_DISCLAIMER =
  "估算值（非实测）：基于项目模型、色彩格式与缓冲区配置推算，最终以 ESP-IDF 编译链接结果与设备运行时统计为准。";

function buildQuota(usedBytes: number, limitBytes: number): MemoryQuotaMetric {
  const pct =
    limitBytes > 0 ? Number(((usedBytes / limitBytes) * 100).toFixed(1)) : usedBytes > 0 ? 100 : 0;
  let status: MemoryQuotaMetric["status"] = "ok";
  if (pct >= 90) status = "critical";
  else if (pct >= 75) status = "warning";
  return { usedBytes, limitBytes, utilizationPercent: pct, status };
}

function getPsramLimitBytes(mode: NexoraProject["hardware"]["board"]["psramMode"]): number {
  switch (mode) {
    case "octal":
      return 8 * 1024 * 1024;
    case "quad":
      return 4 * 1024 * 1024;
    case "none":
    default:
      return 0;
  }
}

/**
 * 估算项目 Flash / 内部 RAM / PSRAM / LVGL 绘制缓冲区占用
 * 明确标记 isEstimate: true，区分预估值与实测值（需求第 13.2 节）
 */
export function estimateResourceBudget(
  project: NexoraProject,
  options: BudgetEstimationOptions = {}
): ExtendedResourceBudgetEstimate {
  const board = project.hardware.board;
  const display = project.hardware.display;
  const warnings: string[] = [];

  const flashLimitBytes = Math.max(1, board.flashSizeMB) * 1024 * 1024;
  // ESP32-S3 典型可用内部 SRAM 约 512 KB
  const ramLimitBytes = 512 * 1024;
  const psramLimitBytes = getPsramLimitBytes(board.psramMode);

  // 1. LVGL 绘制缓冲区
  const bytesPerPixel = display.colorFormat === "RGB888" ? 3 : 2;
  const lines =
    options.bufferMode === "full_screen"
      ? display.height
      : Math.max(1, Math.min(display.height, display.bufferLines || 40));
  const doubleBuffer = options.doubleBufferOverride ?? display.doubleBuffer;
  const lvglBufferBytes = display.width * lines * bytesPerPixel * (doubleBuffer ? 2 : 1);

  const canUsePsram = psramLimitBytes > 0;
  const placeBufferInPsram =
    canUsePsram && (options.preferPsramForBuffers ?? lvglBufferBytes > 96 * 1024);

  // 2. 资源占用明细 (Flash & 解码缓存)
  let imagesFlashBytes = 0;
  let fontsFlashBytes = 0;
  let otherAssetsFlashBytes = 0;
  let decodedImageCacheBytes = 0;

  const breakdown: Array<{ assetId: AssetId; name: string; bytes: number }> = [];

  for (const entry of project.assets.entries) {
    let bytes = entry.sizeBytes;
    if ((entry.kind === "image" || entry.kind === "icon") && entry.width && entry.height) {
      const calcBytes = estimateImageByteSize(
        entry.width,
        entry.height,
        entry.colorFormat ?? "RGB565"
      );
      bytes = Math.max(bytes, calcBytes);
      imagesFlashBytes += bytes;
      // 估算活动页面解码缓存开销（按每张图片约 25% 常驻缓存折算）
      decodedImageCacheBytes += Math.round(calcBytes * 0.25);
    } else if (entry.kind === "font") {
      fontsFlashBytes += bytes;
    } else {
      otherAssetsFlashBytes += bytes;
    }
    breakdown.push({ assetId: entry.id, name: entry.name, bytes });
  }

  // 3. 固件与运行时基线估算（ESP-IDF + LVGL 9 + 控件树）
  const firmwareBaseFlashBytes = 780 * 1024;
  const rtosAndLvglBaseRamBytes = 110 * 1024;
  const totalWidgets = project.ui.pages.reduce((acc, p) => acc + p.widgets.length, 0);
  const widgetRuntimeRamBytes =
    project.ui.pages.length * 1024 +
    totalWidgets * 512 +
    project.logic.variables.length * 64 +
    project.logic.events.length * 96;

  const estimatedFlashBytes =
    firmwareBaseFlashBytes + imagesFlashBytes + fontsFlashBytes + otherAssetsFlashBytes;

  let estimatedRamBytes = rtosAndLvglBaseRamBytes + widgetRuntimeRamBytes;
  let estimatedPsramBytes = 0;

  if (placeBufferInPsram) {
    estimatedPsramBytes += lvglBufferBytes;
  } else {
    estimatedRamBytes += lvglBufferBytes;
  }

  if (canUsePsram) {
    estimatedPsramBytes += decodedImageCacheBytes;
  } else {
    estimatedRamBytes += decodedImageCacheBytes;
  }

  const flash = buildQuota(estimatedFlashBytes, flashLimitBytes);
  const ram = buildQuota(estimatedRamBytes, ramLimitBytes);
  const psram = buildQuota(estimatedPsramBytes, psramLimitBytes);

  if (ram.status !== "ok") {
    warnings.push(
      `内部 RAM 预估占用偏高 (${ram.utilizationPercent}%)，建议减小 LVGL 绘制缓冲行数或启用 PSRAM 缓冲`
    );
  }
  if (flash.status !== "ok") {
    warnings.push(
      `Flash 预估占用偏高 (${flash.utilizationPercent}%)，建议对图片使用 RGB565 并对字体执行子集裁剪`
    );
  }
  if (!canUsePsram && options.bufferMode === "full_screen") {
    warnings.push("当前板卡未启用 PSRAM，全屏绘制缓冲可能导致内部 RAM 不足");
  }

  return {
    estimatedFlashBytes,
    estimatedRamBytes,
    estimatedPsramBytes,
    lvglBufferBytes,
    isEstimate: true,
    disclaimer: RESOURCE_BUDGET_DISCLAIMER,
    breakdown,
    flash,
    ram,
    psram,
    lvglBuffer: {
      bytes: lvglBufferBytes,
      lines,
      doubleBuffer,
      bytesPerPixel,
      placedIn: placeBufferInPsram ? "psram" : "internal_ram",
    },
    categories: {
      firmwareBaseFlashBytes,
      imagesFlashBytes,
      fontsFlashBytes,
      otherAssetsFlashBytes,
      rtosAndLvglBaseRamBytes,
      widgetRuntimeRamBytes,
      decodedImageCacheBytes,
    },
    warnings,
  };
}

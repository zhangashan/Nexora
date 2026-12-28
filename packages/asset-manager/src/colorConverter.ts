export type EmbeddedColorFormat =
  | "RGB565_LE"
  | "RGB565_BE"
  | "RGB888"
  | "ARGB8888"
  | "MONO_1BPP"
  | "GRAYSCALE_8"
  | "INDEXED_8";

export interface ColorConversionResult {
  format: EmbeddedColorFormat;
  width: number;
  height: number;
  bitsPerPixel: number;
  byteLength: number;
  data: Uint8Array;
}

/**
 * RGB888 -> RGB565 精确位打包: RRRRR GGGGGG BBBBB (16-bit)
 */
export function rgb888ToRgb565(r: number, g: number, b: number): number {
  const r5 = (Math.max(0, Math.min(255, r)) & 0xf8) << 8;
  const g6 = (Math.max(0, Math.min(255, g)) & 0xfc) << 3;
  const b5 = (Math.max(0, Math.min(255, b)) & 0xf8) >> 3;
  return (r5 | g6 | b5) & 0xffff;
}

/**
 * RGB565 -> RGB888 还原（带低位扩展）
 */
export function rgb565ToRgb888(pixel: number): { r: number; g: number; b: number } {
  const r5 = (pixel >> 11) & 0x1f;
  const g6 = (pixel >> 5) & 0x3f;
  const b5 = pixel & 0x1f;
  return {
    r: (r5 << 3) | (r5 >> 2),
    g: (g6 << 2) | (g6 >> 4),
    b: (b5 << 3) | (b5 >> 2),
  };
}

export function getBitsPerPixel(format: EmbeddedColorFormat | "RGB565"): number {
  switch (format) {
    case "RGB565":
    case "RGB565_LE":
    case "RGB565_BE":
      return 16;
    case "RGB888":
      return 24;
    case "ARGB8888":
      return 32;
    case "MONO_1BPP":
      return 1;
    case "GRAYSCALE_8":
    case "INDEXED_8":
      return 8;
  }
}

export function estimateImageByteSize(
  width: number,
  height: number,
  format: EmbeddedColorFormat | "RGB565"
): number {
  const w = Math.max(0, Math.round(width));
  const h = Math.max(0, Math.round(height));
  if (format === "MONO_1BPP") {
    return Math.ceil(w / 8) * h;
  }
  const bpp = getBitsPerPixel(format);
  const pixelBytes = Math.ceil((w * h * bpp) / 8);
  // INDEXED_8 需附加 256 色调色板 (256 * 4 = 1024 字节)
  return format === "INDEXED_8" ? pixelBytes + 1024 : pixelBytes;
}

/**
 * 将 RGBA8888 原始像素缓冲转换为指定嵌入式目标色彩格式
 */
export function convertRgbaBuffer(
  rgba: Uint8Array,
  width: number,
  height: number,
  format: EmbeddedColorFormat
): ColorConversionResult {
  const pixelCount = width * height;
  if (rgba.length < pixelCount * 4) {
    throw new Error(`RGBA buffer length (${rgba.length}) is smaller than expected (${pixelCount * 4})`);
  }

  if (format === "RGB565_LE" || format === "RGB565_BE") {
    const out = new Uint8Array(pixelCount * 2);
    for (let i = 0; i < pixelCount; i++) {
      const p = rgb888ToRgb565(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
      if (format === "RGB565_LE") {
        out[i * 2] = p & 0xff;
        out[i * 2 + 1] = (p >> 8) & 0xff;
      } else {
        out[i * 2] = (p >> 8) & 0xff;
        out[i * 2 + 1] = p & 0xff;
      }
    }
    return { format, width, height, bitsPerPixel: 16, byteLength: out.byteLength, data: out };
  }

  if (format === "RGB888") {
    const out = new Uint8Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      out[i * 3] = rgba[i * 4];
      out[i * 3 + 1] = rgba[i * 4 + 1];
      out[i * 3 + 2] = rgba[i * 4 + 2];
    }
    return { format, width, height, bitsPerPixel: 24, byteLength: out.byteLength, data: out };
  }

  if (format === "ARGB8888") {
    const out = new Uint8Array(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      out[i * 4] = rgba[i * 4 + 3];
      out[i * 4 + 1] = rgba[i * 4];
      out[i * 4 + 2] = rgba[i * 4 + 1];
      out[i * 4 + 3] = rgba[i * 4 + 2];
    }
    return { format, width, height, bitsPerPixel: 32, byteLength: out.byteLength, data: out };
  }

  if (format === "GRAYSCALE_8" || format === "INDEXED_8") {
    const out = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const r = rgba[i * 4];
      const g = rgba[i * 4 + 1];
      const b = rgba[i * 4 + 2];
      // BT.601 luma
      out[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    return { format, width, height, bitsPerPixel: 8, byteLength: out.byteLength, data: out };
  }

  // MONO_1BPP (每行按字节对齐，MSB 在左)
  const stride = Math.ceil(width / 8);
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const luma = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
      if (luma >= 128) {
        out[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return { format, width, height, bitsPerPixel: 1, byteLength: out.byteLength, data: out };
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropResizeOptions {
  crop?: CropRect;
  targetWidth?: number;
  targetHeight?: number;
  fit?: "stretch" | "contain" | "cover";
}

export interface CropResizePlan {
  crop: CropRect;
  outputWidth: number;
  outputHeight: number;
  scaleX: number;
  scaleY: number;
}

export function computeCropAndResizePlan(
  srcWidth: number,
  srcHeight: number,
  options: CropResizeOptions
): CropResizePlan {
  const rawCrop = options.crop ?? { x: 0, y: 0, width: srcWidth, height: srcHeight };
  const cx = Math.max(0, Math.min(srcWidth - 1, Math.round(rawCrop.x)));
  const cy = Math.max(0, Math.min(srcHeight - 1, Math.round(rawCrop.y)));
  const cw = Math.max(1, Math.min(srcWidth - cx, Math.round(rawCrop.width)));
  const ch = Math.max(1, Math.min(srcHeight - cy, Math.round(rawCrop.height)));

  const fit = options.fit ?? "contain";
  let outW = options.targetWidth ? Math.max(1, Math.round(options.targetWidth)) : cw;
  let outH = options.targetHeight ? Math.max(1, Math.round(options.targetHeight)) : ch;

  if (options.targetWidth && options.targetHeight && fit === "contain") {
    const scale = Math.min(options.targetWidth / cw, options.targetHeight / ch);
    outW = Math.max(1, Math.round(cw * scale));
    outH = Math.max(1, Math.round(ch * scale));
  } else if (options.targetWidth && !options.targetHeight) {
    const scale = options.targetWidth / cw;
    outH = Math.max(1, Math.round(ch * scale));
  } else if (!options.targetWidth && options.targetHeight) {
    const scale = options.targetHeight / ch;
    outW = Math.max(1, Math.round(cw * scale));
  }

  return {
    crop: { x: cx, y: cy, width: cw, height: ch },
    outputWidth: outW,
    outputHeight: outH,
    scaleX: outW / cw,
    scaleY: outH / ch,
  };
}

/**
 * 对 RGBA8888 缓冲区执行裁剪 + 最近邻缩放
 */
export function cropAndResizeRgbaBuffer(
  rgba: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  options: CropResizeOptions
): { plan: CropResizePlan; data: Uint8Array } {
  const plan = computeCropAndResizePlan(srcWidth, srcHeight, options);
  const out = new Uint8Array(plan.outputWidth * plan.outputHeight * 4);

  for (let y = 0; y < plan.outputHeight; y++) {
    const sy = plan.crop.y + Math.min(plan.crop.height - 1, Math.floor((y / plan.outputHeight) * plan.crop.height));
    for (let x = 0; x < plan.outputWidth; x++) {
      const sx = plan.crop.x + Math.min(plan.crop.width - 1, Math.floor((x / plan.outputWidth) * plan.crop.width));
      const srcIdx = (sy * srcWidth + sx) * 4;
      const dstIdx = (y * plan.outputWidth + x) * 4;
      out[dstIdx] = rgba[srcIdx];
      out[dstIdx + 1] = rgba[srcIdx + 1];
      out[dstIdx + 2] = rgba[srcIdx + 2];
      out[dstIdx + 3] = rgba[srcIdx + 3];
    }
  }

  return { plan, data: out };
}

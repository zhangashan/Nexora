import type { NexoraProject } from "@nexora/core-model";

export interface FontSubsetInput {
  textSources: string[];
  fontSizePx: number;
  bpp: 1 | 2 | 4 | 8;
  includeAscii?: boolean;
}

export interface FontSubsetResult {
  charset: string;
  codepoints: number[];
  glyphCount: number;
  fontSizePx: number;
  bpp: 1 | 2 | 4 | 8;
  estimatedBitmapBytes: number;
  estimatedMetricTableBytes: number;
  estimatedCmapBytes: number;
  estimatedTotalBytes: number;
  estimatedFullCjkFontBytes: number;
  estimatedSavingsPercent: number;
  isEstimate: true;
}

/**
 * 收集项目中所有页面名称与控件文本出现的字符，用于按需字体子集裁剪
 */
export function collectProjectCharacters(
  project: NexoraProject,
  extraCharset = ""
): string[] {
  const texts: string[] = [];
  if (extraCharset) texts.push(extraCharset);

  for (const page of project.ui.pages) {
    texts.push(page.name);
    for (const widget of page.widgets) {
      for (const key of ["text", "label", "placeholder", "options", "items", "unit"]) {
        const val = widget.props[key];
        if (typeof val === "string" && val.length > 0) {
          texts.push(val);
        }
      }
    }
  }

  return texts;
}

/**
 * 计算字体子集唯一码点、字形位图与度量表预估大小（LVGL lv_font_conv 模型估算）
 */
export function subsetFontCharset(input: FontSubsetInput): FontSubsetResult {
  const codepointSet = new Set<number>();

  if (input.includeAscii ?? true) {
    for (let cp = 0x20; cp <= 0x7e; cp++) {
      codepointSet.add(cp);
    }
  }

  for (const source of input.textSources) {
    for (const ch of source) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && cp >= 0x20) {
        codepointSet.add(cp);
      }
    }
  }

  const codepoints = Array.from(codepointSet).sort((a, b) => a - b);
  const glyphCount = codepoints.length;
  const size = Math.max(8, Math.round(input.fontSizePx));

  // ASCII 字符平均宽度约 0.6 * fontSize，CJK 字符约 1.0 * fontSize
  let estimatedBitmapBytes = 0;
  for (const cp of codepoints) {
    const avgWidth = cp <= 0x7e ? Math.ceil(size * 0.6) : size;
    const avgHeight = Math.ceil(size * 0.85);
    estimatedBitmapBytes += Math.ceil((avgWidth * avgHeight * input.bpp) / 8);
  }

  // LVGL glyph_dsc 每字形约 8~12 字节；cmap 约每连续段 16 字节或每字符 2 字节
  const estimatedMetricTableBytes = glyphCount * 10;
  const estimatedCmapBytes = Math.max(32, glyphCount * 2);
  const headerBytes = 64;
  const estimatedTotalBytes =
    headerBytes + estimatedBitmapBytes + estimatedMetricTableBytes + estimatedCmapBytes;

  // 对照：完整 GB2312 (约 6763 CJK + 95 ASCII) 同字号/位深估算体积
  const fullCjkGlyphBytes = Math.ceil((size * Math.ceil(size * 0.85) * input.bpp) / 8) + 12;
  const estimatedFullCjkFontBytes = 64 + 6858 * fullCjkGlyphBytes;
  const estimatedSavingsPercent =
    estimatedFullCjkFontBytes > 0
      ? Math.max(0, Math.min(99.9, Number(((1 - estimatedTotalBytes / estimatedFullCjkFontBytes) * 100).toFixed(1))))
      : 0;

  return {
    charset: codepoints.map((cp) => String.fromCodePoint(cp)).join(""),
    codepoints,
    glyphCount,
    fontSizePx: size,
    bpp: input.bpp,
    estimatedBitmapBytes,
    estimatedMetricTableBytes,
    estimatedCmapBytes,
    estimatedTotalBytes,
    estimatedFullCjkFontBytes,
    estimatedSavingsPercent,
    isEstimate: true,
  };
}

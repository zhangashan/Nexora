import {
  NEXORA_PROTO_SOF_0,
  NEXORA_PROTO_SOF_1,
  NEXORA_PROTO_VERSION,
  type AssetEntry,
  type NexoraProject,
} from "@nexora/core-model";
import { emitComponentManifest } from "./toolchainLock.js";
import {
  escapeCString,
  MappedCodeBuilder,
  sanitizeCIdentifier,
  type EmittedFile,
} from "./utils.js";

export interface EmbeddableAssetEntry extends AssetEntry {
  /** 可选内联 Base64 或 data URI（图片/音频/二进制原始字节） */
  dataBase64?: string;
  /** 资源抽屉保存的 Data URL */
  dataUrl?: string;
  /** 兼容使用完整路径的旧资源条目 */
  path?: string;
  /** 可选内联字节数组 */
  bytes?: number[];
  /** 音频采样率（Hz，默认 16000） */
  sampleRate?: number;
  /** 音频声道数（默认 1） */
  channels?: number;
  /** 音频位深（默认 16） */
  bitsPerSample?: number;
}

export function imageAssetSymbol(assetId: string): string {
  return "nexora_img_" + sanitizeCIdentifier(assetId);
}

export function audioAssetSymbol(assetId: string): string {
  return "nexora_audio_" + sanitizeCIdentifier(assetId);
}

function nonEmpty(bytes: Uint8Array): Uint8Array | null {
  return bytes.length > 0 ? bytes : null;
}

function encodeUtf8(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "utf8"));
}

/** 按字节解码百分号序列，避免非 UTF-8 字节或孤立的 % 导致解码失败。 */
function decodePercentBytes(text: string): Uint8Array {
  const src = encodeUtf8(text);
  const out = new Uint8Array(src.length);
  const hex = (c: number): number => {
    if (c >= 48 && c <= 57) return c - 48;
    if (c >= 65 && c <= 70) return c - 55;
    if (c >= 97 && c <= 102) return c - 87;
    return -1;
  };
  let len = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === 37 && i + 2 < src.length) {
      const hi = hex(src[i + 1]!);
      const lo = hex(src[i + 2]!);
      if (hi >= 0 && lo >= 0) {
        out[len++] = hi * 16 + lo;
        i += 2;
        continue;
      }
    }
    out[len++] = src[i]!;
  }
  return out.slice(0, len);
}

function decodeStrictBase64(text: string): Uint8Array | null {
  const compact = text.replace(/[ \t\r\n\f]/g, "");
  if (!compact || compact.length % 4 === 1) return null;
  let end = compact.length;
  let padding = 0;
  while (end > 0 && compact.charCodeAt(end - 1) === 61 && padding < 2) {
    end--;
    padding++;
  }
  if (padding > 0 && compact.length % 4 !== 0) return null;
  for (let i = 0; i < end; i++) {
    const c = compact.charCodeAt(i);
    const ok =
      (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) ||
      c === 43 || c === 47 || c === 45 || c === 95;
    if (!ok) return null;
  }
  return nonEmpty(new Uint8Array(Buffer.from(compact, "base64")));
}

function isDataUrl(text: string): boolean {
  return text.slice(0, 5).toLowerCase() === "data:";
}

function decodeDataUrl(text: string): Uint8Array | null {
  const raw = text.trim();
  if (!isDataUrl(raw)) return null;
  const comma = raw.indexOf(",");
  if (comma < 0) return null;
  const meta = raw.slice(5, comma).trim().toLowerCase();
  const payload = raw.slice(comma + 1);
  if (meta === "base64" || meta.endsWith(";base64")) {
    let b64 = payload;
    if (payload.includes("%")) {
      // Base64 在 Data URL 中也可能经过百分号编码。
      b64 = "";
      const decoded = decodePercentBytes(payload);
      for (let i = 0; i < decoded.length; i += 8192) {
        b64 += String.fromCharCode(...decoded.subarray(i, i + 8192));
      }
    }
    return decodeStrictBase64(b64);
  }
  return nonEmpty(decodePercentBytes(payload));
}

function decodeBinaryValue(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return nonEmpty(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return nonEmpty(new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)));
  }
  if (value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    return nonEmpty(new Uint8Array((value as ArrayBuffer).slice(0)));
  }
  if (Array.isArray(value) && value.length > 0) {
    return Uint8Array.from(value, (b) => Number(b) & 0xff);
  }
  return null;
}

function tryDecode(fn: () => Uint8Array | null): Uint8Array | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function decodeProjectFile(value: unknown): Uint8Array | null {
  if (typeof value !== "string") return decodeBinaryValue(value);
  if (value.length === 0) return null;
  const trimmed = value.trim();
  if (isDataUrl(trimmed)) return decodeDataUrl(trimmed);
  // 资源抽屉和 .nexora 归档以 Base64 保存 extraFiles；其他文本按 UTF-8 原样嵌入。
  return decodeStrictBase64(trimmed) ?? encodeUtf8(value);
}

function decodeInlineBytes(entry: EmbeddableAssetEntry, project?: NexoraProject): Uint8Array | null {
  const bytes = tryDecode(() => decodeBinaryValue(entry.bytes));
  if (bytes) return bytes;

  if (typeof entry.dataBase64 === "string" && entry.dataBase64.trim().length > 0) {
    const raw = entry.dataBase64.trim();
    const decoded = tryDecode(() => {
      if (isDataUrl(raw) && !raw.slice(0, Math.max(0, raw.indexOf(","))).toLowerCase().endsWith(";base64")) {
        return decodeDataUrl(raw);
      }
      const b64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw;
      return nonEmpty(new Uint8Array(Buffer.from(b64, "base64")));
    });
    if (decoded) return decoded;
  }

  if (typeof entry.dataUrl === "string") {
    const dataUrl = entry.dataUrl;
    const decoded = tryDecode(() => decodeDataUrl(dataUrl));
    if (decoded) return decoded;
  }

  const extraFiles = (project as any)?.extraFiles;
  if (extraFiles && typeof extraFiles === "object") {
    const keys: string[] = [];
    const addKey = (k: unknown) => {
      if (typeof k === "string" && k.length > 0 && !keys.includes(k)) keys.push(k);
    };
    addKey(entry.path);
    if (typeof entry.relativePath === "string" && entry.relativePath) {
      // 资源抽屉保存位置：project.extraFiles["assets/" + relativePath]
      addKey("assets/" + entry.relativePath);
      addKey(entry.relativePath);
    }
    if (typeof entry.path === "string" && entry.path && !entry.path.startsWith("assets/")) {
      addKey("assets/" + entry.path);
    }
    for (const key of keys) {
      const decoded = tryDecode(() => {
        if (extraFiles instanceof Map) return extraFiles.has(key) ? decodeProjectFile(extraFiles.get(key)) : null;
        return Object.prototype.hasOwnProperty.call(extraFiles, key) ? decodeProjectFile(extraFiles[key]) : null;
      });
      if (decoded) return decoded;
    }
  }
  return null;
}

function resolveLvColorFormat(colorFormat?: AssetEntry["colorFormat"]): { cf: string; bpp: number } {
  switch (colorFormat) {
    case "ARGB8888":
      return { cf: "LV_COLOR_FORMAT_ARGB8888", bpp: 4 };
    case "INDEXED_8":
      return { cf: "LV_COLOR_FORMAT_L8", bpp: 1 };
    default:
      return { cf: "LV_COLOR_FORMAT_RGB565", bpp: 2 };
  }
}

function buildFallbackImagePixels(w: number, h: number, bpp: number, seedStr: string): Uint8Array {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const r = 64 + ((hash >>> 0) & 0x7f);
  const g = 64 + ((hash >>> 8) & 0x7f);
  const b = 64 + ((hash >>> 16) & 0x7f);
  const out = new Uint8Array(w * h * bpp);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * bpp;
      const alt = ((x >> 2) ^ (y >> 2)) & 1;
      const cr = alt ? r : Math.max(0, r - 24);
      const cg = alt ? g : Math.max(0, g - 24);
      const cb = alt ? b : Math.max(0, b - 24);
      if (bpp === 4) {
        out[idx] = cb;
        out[idx + 1] = cg;
        out[idx + 2] = cr;
        out[idx + 3] = 0xff;
      } else if (bpp === 1) {
        out[idx] = Math.round((cr + cg + cb) / 3) & 0xff;
      } else {
        const rgb565 = ((cr & 0xf8) << 8) | ((cg & 0xfc) << 3) | (cb >> 3);
        out[idx] = rgb565 & 0xff;
        out[idx + 1] = (rgb565 >> 8) & 0xff;
      }
    }
  }
  return out;
}

function buildFallbackAudioPcm(samples = 32): Uint8Array {
  const out = new Uint8Array(samples * 2);
  for (let i = 0; i < samples; i++) {
    const s = Math.round(Math.sin((2 * Math.PI * i) / samples) * 12000);
    out[i * 2] = s & 0xff;
    out[i * 2 + 1] = (s >> 8) & 0xff;
  }
  return out;
}

function emitByteArray(sb: MappedCodeBuilder, name: string, bytes: Uint8Array): void {
  sb.line(`static const uint8_t ${name}[${bytes.length}] = {`);
  const cols = 16;
  for (let i = 0; i < bytes.length; i += cols) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + cols));
    const hex = Array.from(slice, (v) => "0x" + v.toString(16).padStart(2, "0").toUpperCase()).join(", ");
    sb.line(`    ${hex},`);
  }
  sb.line("};");
}

export function emitAssetsComponent(project: NexoraProject): EmittedFile[] {
  const entries = project.assets.entries as EmbeddableAssetEntry[];
  const imageEntries = entries.filter((e) => e.kind === "image" || e.kind === "icon");
  const audioEntries = entries.filter((e) => e.kind === "audio");

  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_assets.c"',
    '    INCLUDE_DIRS "include"',
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_assets/include/nexora_assets.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stddef.h>");
  hb.line("#include <stdint.h>");
  hb.line('#include "lvgl.h"');
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line("typedef struct {");
  hb.line("    const char *id;");
  hb.line("    const char *name;");
  hb.line("    const char *kind;");
  hb.line("    const char *relative_path;");
  hb.line("    uint32_t size_bytes;");
  hb.line("    uint16_t width;");
  hb.line("    uint16_t height;");
  hb.line("    const uint8_t *data;");
  hb.line("    uint32_t data_size;");
  hb.line("} nexora_asset_desc_t;");
  hb.line("");
  hb.line("typedef struct {");
  hb.line("    const char *id;");
  hb.line("    const char *name;");
  hb.line("    const char *mime_type;");
  hb.line("    const uint8_t *data;");
  hb.line("    uint32_t data_size;");
  hb.line("    uint32_t sample_rate;");
  hb.line("    uint8_t channels;");
  hb.line("    uint8_t bits_per_sample;");
  hb.line("} nexora_audio_asset_t;");
  hb.line("");
  hb.line(`#define NEXORA_ASSET_COUNT (${entries.length})`);
  hb.line(`#define NEXORA_IMAGE_ASSET_COUNT (${imageEntries.length})`);
  hb.line(`#define NEXORA_AUDIO_ASSET_COUNT (${audioEntries.length})`);
  hb.line("");
  for (const img of imageEntries) {
    hb.block({ assetId: img.id, symbol: imageAssetSymbol(img.id) }, () => {
      hb.line(`extern const lv_image_dsc_t ${imageAssetSymbol(img.id)};`);
    });
  }
  for (const aud of audioEntries) {
    hb.block({ assetId: aud.id, symbol: audioAssetSymbol(aud.id) }, () => {
      hb.line(`extern const nexora_audio_asset_t ${audioAssetSymbol(aud.id)};`);
    });
  }
  hb.line("");
  hb.line("void nexora_assets_init(void);");
  hb.line("const nexora_asset_desc_t *nexora_assets_find(const char *asset_id);");
  hb.line("const lv_image_dsc_t *nexora_assets_find_image(const char *asset_id);");
  hb.line("const nexora_audio_asset_t *nexora_assets_find_audio(const char *asset_id);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_assets/nexora_assets.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_assets.h"');
  sb.line("#include <string.h>");
  sb.line("");

  const dataRefById = new Map<string, { sym: string; size: number }>();

  // 嵌入图片与图标为 LVGL lv_image_dsc_t
  for (const img of imageEntries) {
    const sym = imageAssetSymbol(img.id);
    const mapSym = sym + "_map";
    const { cf, bpp } = resolveLvColorFormat(img.colorFormat);
    const inlineBytes = decodeInlineBytes(img, project);
    let w = Math.max(1, Math.trunc(img.width ?? 16));
    let h = Math.max(1, Math.trunc(img.height ?? 16));
    let pixelBytes: Uint8Array;
    if (inlineBytes) {
      pixelBytes = inlineBytes;
    } else {
      // 无内联像素数据时生成紧凑的合法像素占位图，防止元信息大尺寸撑爆 Flash
      if (w * h > 256) {
        w = Math.min(16, w);
        h = Math.min(16, h);
      }
      pixelBytes = buildFallbackImagePixels(w, h, bpp, img.id);
    }
    const stride = w * bpp;
    dataRefById.set(img.id, { sym: mapSym, size: pixelBytes.length });
    sb.block({ assetId: img.id, symbol: sym }, () => {
      emitByteArray(sb, mapSym, pixelBytes);
      sb.line(`const lv_image_dsc_t ${sym} = {`);
      sb.line("    .header = {");
      sb.line("        .magic = LV_IMAGE_HEADER_MAGIC,");
      sb.line(`        .cf = ${cf},`);
      sb.line("        .flags = 0,");
      sb.line(`        .w = ${w}U,`);
      sb.line(`        .h = ${h}U,`);
      sb.line(`        .stride = ${stride}U,`);
      sb.line("    },");
      sb.line(`    .data_size = sizeof(${mapSym}),`);
      sb.line(`    .data = ${mapSym},`);
      sb.line("};");
      sb.line("");
    });
  }

  // 嵌入音频为 C 常量数组与 nexora_audio_asset_t 描述符
  for (const aud of audioEntries) {
    const sym = audioAssetSymbol(aud.id);
    const dataSym = sym + "_data";
    const inlineBytes = decodeInlineBytes(aud, project);
    const audioBytes = inlineBytes ?? buildFallbackAudioPcm(32);
    const sampleRate = Math.max(8000, Math.trunc(aud.sampleRate ?? 16000));
    const channels = Math.max(1, Math.min(2, Math.trunc(aud.channels ?? 1)));
    const bitsPerSample = aud.bitsPerSample === 8 ? 8 : 16;
    dataRefById.set(aud.id, { sym: dataSym, size: audioBytes.length });
    sb.block({ assetId: aud.id, symbol: sym }, () => {
      emitByteArray(sb, dataSym, audioBytes);
      sb.line(`const nexora_audio_asset_t ${sym} = {`);
      sb.line(`    .id = "${escapeCString(aud.id)}",`);
      sb.line(`    .name = "${escapeCString(aud.name)}",`);
      sb.line(`    .mime_type = "${escapeCString(aud.mimeType || "audio/pcm")}",`);
      sb.line(`    .data = ${dataSym},`);
      sb.line(`    .data_size = sizeof(${dataSym}),`);
      sb.line(`    .sample_rate = ${sampleRate}U,`);
      sb.line(`    .channels = ${channels}U,`);
      sb.line(`    .bits_per_sample = ${bitsPerSample}U,`);
      sb.line("};");
      sb.line("");
    });
  }

  // 嵌入其他带内联数据的资源（如 binary）
  for (const entry of entries) {
    if (dataRefById.has(entry.id)) continue;
    const inlineBytes = decodeInlineBytes(entry);
    if (inlineBytes) {
      const binSym = "nexora_bin_" + sanitizeCIdentifier(entry.id) + "_data";
      dataRefById.set(entry.id, { sym: binSym, size: inlineBytes.length });
      emitByteArray(sb, binSym, inlineBytes);
      sb.line("");
    }
  }

  sb.line("static const nexora_asset_desc_t s_assets[] = {");
  if (entries.length === 0) {
    sb.line('    { "", "", "none", "", 0U, 0U, 0U, NULL, 0U }');
  } else {
    for (const entry of entries) {
      const ref = dataRefById.get(entry.id);
      const dataPtr = ref ? ref.sym : "NULL";
      const dataSize = ref ? ref.size : 0;
      sb.block({ assetId: entry.id }, () => {
        sb.line(
          `    { "${escapeCString(entry.id)}", "${escapeCString(entry.name)}", "${entry.kind}", "${escapeCString(entry.relativePath)}", ${entry.sizeBytes}U, ${entry.width ?? 0}U, ${entry.height ?? 0}U, ${dataPtr}, ${dataSize}U },`
        );
      });
    }
  }
  sb.line("};");
  sb.line("");

  sb.line("typedef struct { const char *id; const lv_image_dsc_t *dsc; } nexora_img_entry_t;");
  sb.line("static const nexora_img_entry_t s_image_assets[] = {");
  if (imageEntries.length === 0) {
    sb.line('    { "", NULL }');
  } else {
    for (const img of imageEntries) {
      sb.line(`    { "${escapeCString(img.id)}", &${imageAssetSymbol(img.id)} },`);
    }
  }
  sb.line("};");
  sb.line("");

  sb.line("typedef struct { const char *id; const nexora_audio_asset_t *audio; } nexora_audio_entry_t;");
  sb.line("static const nexora_audio_entry_t s_audio_assets[] = {");
  if (audioEntries.length === 0) {
    sb.line('    { "", NULL }');
  } else {
    for (const aud of audioEntries) {
      sb.line(`    { "${escapeCString(aud.id)}", &${audioAssetSymbol(aud.id)} },`);
    }
  }
  sb.line("};");
  sb.line("");

  sb.line("void nexora_assets_init(void) {");
  sb.line("    /* Embedded C asset descriptors initialized */");
  sb.line("}");
  sb.line("");
  sb.line("const nexora_asset_desc_t *nexora_assets_find(const char *asset_id) {");
  sb.line("    if (asset_id == NULL) return NULL;");
  sb.line("    const size_t count = NEXORA_ASSET_COUNT;");
  sb.line("    for (size_t i = 0; i < count; ++i) {");
  sb.line("        if (strcmp(s_assets[i].id, asset_id) == 0) return &s_assets[i];");
  sb.line("    }");
  sb.line("    return NULL;");
  sb.line("}");
  sb.line("");
  sb.line("const lv_image_dsc_t *nexora_assets_find_image(const char *asset_id) {");
  sb.line("    if (asset_id == NULL) return NULL;");
  sb.line("    const size_t count = NEXORA_IMAGE_ASSET_COUNT;");
  sb.line("    for (size_t i = 0; i < count; ++i) {");
  sb.line("        if (strcmp(s_image_assets[i].id, asset_id) == 0) return s_image_assets[i].dsc;");
  sb.line("    }");
  sb.line("    return NULL;");
  sb.line("}");
  sb.line("");
  sb.line("const nexora_audio_asset_t *nexora_assets_find_audio(const char *asset_id) {");
  sb.line("    if (asset_id == NULL) return NULL;");
  sb.line("    const size_t count = NEXORA_AUDIO_ASSET_COUNT;");
  sb.line("    for (size_t i = 0; i < count; ++i) {");
  sb.line("        if (strcmp(s_audio_assets[i].id, asset_id) == 0) return s_audio_assets[i].audio;");
  sb.line("    }");
  sb.line("    return NULL;");
  sb.line("}");
  const builtSrc = sb.build();

  return [
    emitComponentManifest("firmware/components/nexora_assets"),
    {
      relativePath: "firmware/components/nexora_assets/CMakeLists.txt",
      content: cmakeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: headerPath,
      content: builtHeader.content,
      sourceIrIds: [],
      sourceMapEntries: builtHeader.spans,
    },
    {
      relativePath: srcPath,
      content: builtSrc.content,
      sourceIrIds: [],
      sourceMapEntries: builtSrc.spans,
    },
  ];
}

export function emitDebugAgentComponent(
  project: NexoraProject,
  projectModelHash: string
): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_debug_agent.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES driver nexora_bsp nexora_ui nexora_logic",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_debug_agent/include/nexora_debug_agent.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line("#include <stdint.h>");
  hb.line('#include "esp_err.h"');
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line(`#define NEXORA_DEBUG_PROTO_SOF_0      (0x${NEXORA_PROTO_SOF_0.toString(16).toUpperCase()})`);
  hb.line(`#define NEXORA_DEBUG_PROTO_SOF_1      (0x${NEXORA_PROTO_SOF_1.toString(16).toUpperCase()})`);
  hb.line(`#define NEXORA_DEBUG_PROTO_VERSION    (${NEXORA_PROTO_VERSION})`);
  hb.line(`#define NEXORA_DEBUG_FIRMWARE_VERSION "${escapeCString(project.generated.firmwareVersion || "0.1.0")}"`);
  hb.line(`#define NEXORA_DEBUG_MODEL_HASH       "${projectModelHash}"`);
  hb.line(`#define NEXORA_DEBUG_BAUD_RATE        (${project.debug.session.baudRate})`);
  hb.line("");
  hb.line("esp_err_t nexora_debug_agent_init(void);");
  hb.line("void nexora_debug_agent_poll(void);");
  hb.line("void nexora_debug_agent_report_touch(const char *widget_id, const char *event_type);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_debug_agent/nexora_debug_agent.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_debug_agent.h"');
  sb.line('#include "nexora_logic.h"');
  sb.line('#include "nexora_ui.h"');
  sb.line('#include "esp_log.h"');
  sb.line("");
  sb.line('static const char *TAG = "nexora_debug_agent";');
  sb.line("");
  sb.line("typedef struct {");
  sb.line("    const char *id;");
  sb.line("    const char *type;");
  sb.line("    void *ptr;");
  sb.line("} nexora_watch_var_t;");
  sb.line("");
  sb.line("static const nexora_watch_var_t s_watch_vars[] = {");
  const watchedVars = project.logic.variables.filter(
    (v) => v.debugWatch || project.debug.watch.variableIds.includes(v.id)
  );
  if (watchedVars.length === 0) {
    sb.line('    { "", "none", NULL }');
  } else {
    for (const v of watchedVars) {
      sb.line(`    { "${escapeCString(v.id)}", "${v.type}", (void *)&${v.cSymbol} },`);
    }
  }
  sb.line("};");
  sb.line("");
  sb.line("static const char *s_watch_widgets[] = {");
  if (project.debug.watch.widgetIds.length === 0) {
    sb.line('    ""');
  } else {
    for (const wid of project.debug.watch.widgetIds) {
      sb.line(`    "${escapeCString(wid)}", /* ui_${sanitizeCIdentifier(wid)} */`);
    }
  }
  sb.line("};");
  sb.line("");
  sb.line("esp_err_t nexora_debug_agent_init(void) {");
  sb.line("    (void)s_watch_vars;");
  sb.line("    (void)s_watch_widgets;");
  sb.line(
    '    ESP_LOGI(TAG, "nexora_debug_agent v%d ready (fw=%s, hash=%.12s, vars=%d)", NEXORA_DEBUG_PROTO_VERSION, NEXORA_DEBUG_FIRMWARE_VERSION, NEXORA_DEBUG_MODEL_HASH, ' +
      `${watchedVars.length});`
  );
  sb.line("    return ESP_OK;");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_debug_agent_poll(void) {");
  sb.line("    /* Binary frame SOF=0xAA55 rx/tx dispatch loop hook */");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_debug_agent_report_touch(const char *widget_id, const char *event_type) {");
  sb.line('    ESP_LOGD(TAG, "touch report widget=%s event=%s", widget_id ? widget_id : "", event_type ? event_type : "");');
  sb.line("}");
  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/components/nexora_debug_agent/CMakeLists.txt",
      content: cmakeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: headerPath,
      content: builtHeader.content,
      sourceIrIds: [],
      sourceMapEntries: builtHeader.spans,
    },
    {
      relativePath: srcPath,
      content: builtSrc.content,
      sourceIrIds: [],
      sourceMapEntries: builtSrc.spans,
    },
  ];
}

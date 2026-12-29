import { sha256Hex } from "@nexora/core-model/browser";
import { unzipSync, zipSync, type Zippable } from "fflate";
import { HostError, type Diagnostic } from "./common.js";
import {
  NEXORA_FORMAT_VERSION, NEXORA_LAYOUT as L, PROJECT_SCHEMA_V2,
  type DerivedEvent, type HardwareModelV2, type NexoraManifest, type NexoraProjectV2, type UiPageV2, type VmBlock, type VmProject,
} from "./model.js";

/** .nexora（zip）编解码，浏览器与 Node 共用。 */

export const NEXORA_APP_VERSION = "0.2.0";
export const NEXORA_LIMITS = { maxEntries: 2000, maxTotalBytes: 128 * 1024 * 1024, maxArchiveBytes: 128 * 1024 * 1024 };

const enc = new TextEncoder();
const dec = new TextDecoder();
const bad = (msg: string): never => { throw new HostError("INVALID_ARGUMENT", msg); };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 0x8000)));
  return btoa(s);
}
export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function assertSafeArchivePath(p: string): void {
  if (typeof p !== "string" || !p || p.length > 512 || p.startsWith("/") || /[\\:\u0000-\u001f]/.test(p) ||
      p.split("/").some((s) => s === ".." || s === "." || s === "")) bad("项目文件包含非法路径");
}
const assertPageId = (id: unknown) => { if (typeof id !== "string" || !/^page_[A-Za-z0-9_-]{1,80}$/.test(id)) bad("非法页面 ID"); };

export function createBlankVmProject(): VmProject {
  return {
    targets: [{
      isStage: true, name: "Stage", variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
      currentCostume: 0,
      costumes: [{ name: "backdrop1", dataFormat: "svg", assetId: "cd21514d0531fdffb22204e0ec5ed84a", md5ext: "cd21514d0531fdffb22204e0ec5ed84a.svg", rotationCenterX: 240, rotationCenterY: 180 }],
      sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: "off", textToSpeechLanguage: null,
    }],
    monitors: [], extensions: [], meta: { semver: "3.0.0", vm: "5.0.300", agent: "Nexora" },
  };
}

const DEFAULT_HARDWARE = {"board":{"mcuId":"mcu_esp32s3","chip":"esp32s3","boardName":"ESP32-S3-DevKitC-1 (N16R8)","flashSizeMB":16,"psramMode":"octal","cpuFreqMHz":240,"usbConnection":"both","sdkconfigOverrides":{"CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240":true,"CONFIG_SPIRAM":true,"CONFIG_LV_COLOR_DEPTH_16":true}},"display":{"profileId":"disp_st7789_240x320_spi_2in","vendor":"Generic","model":"2.0 inch TFT ST7789 SPI","sizeInch":2,"width":240,"height":320,"driverIc":"ST7789","interface":"SPI","rotation":0,"colorFormat":"RGB565","colorOrder":"RGB","invertColors":true,"spi":{"busId":"bus_spi2_display","freqHz":40000000,"pins":{"sclk":"pin_spi2_sclk","mosi":"pin_spi2_mosi","cs":"pin_disp_cs","dc":"pin_disp_dc","rst":"pin_disp_rst","bl":"pin_disp_bl"}},"bufferLines":40,"doubleBuffer":true},"pins":[{"id":"pin_spi2_sclk","gpio":12,"label":"LCD_SCLK","mode":"spi","pull":"none","ownerId":"bus_spi2_display","ownerKind":"bus"},{"id":"pin_spi2_mosi","gpio":11,"label":"LCD_MOSI","mode":"spi","pull":"none","ownerId":"bus_spi2_display","ownerKind":"bus"},{"id":"pin_disp_cs","gpio":10,"label":"LCD_CS","mode":"output","pull":"none","ownerId":"disp_st7789_240x320_spi_2in","ownerKind":"display"},{"id":"pin_disp_dc","gpio":9,"label":"LCD_DC","mode":"output","pull":"none","ownerId":"disp_st7789_240x320_spi_2in","ownerKind":"display"},{"id":"pin_disp_rst","gpio":14,"label":"LCD_RST","mode":"output","pull":"none","ownerId":"disp_st7789_240x320_spi_2in","ownerKind":"display"},{"id":"pin_disp_bl","gpio":21,"label":"LCD_BL","mode":"output","pull":"none","ownerId":"disp_st7789_240x320_spi_2in","ownerKind":"display"}],"buses":[{"id":"bus_spi2_display","name":"SPI2 Display Bus","kind":"SPI","host":"SPI2_HOST","pinIds":["pin_spi2_sclk","pin_spi2_mosi"],"params":{"maxTransferBytes":19200,"dmaEnabled":true}}],"peripherals":[]} as unknown as HardwareModelV2;
const DEFAULT_THEME = {"name":"Nexora Light","primaryColor":"#3B82F6","secondaryColor":"#10B981","backgroundColor":"#FFFFFF","surfaceColor":"#F1F5F9","textColor":"#1E293B","dangerColor":"#EF4444","successColor":"#22C55E","warningColor":"#F59E0B"};
const emptyGenerated = () => ({ schemaVersion: PROJECT_SCHEMA_V2, generatedAt: null, projectModelHash: null, firmwareVersion: "0.1.0", files: [] });
const emptySession = () => ({ lastPort: null, baudRate: 115200, protocolVersion: 1, syncMode: "design_sync" as const });

/** 空白项目：ESP32-S3 + 2.0 寸 ST7789，一个空页面。 */
export function createBlankProject(name = "未命名项目"): NexoraProjectV2 {
  const now = new Date().toISOString();
  const sync = { lastSyncedAt: now, state: "synced" as const, conflicts: [] };
  const hardware = clone(DEFAULT_HARDWARE);
  return {
    meta: {
      id: "proj_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), name, description: "",
      schemaVersion: PROJECT_SCHEMA_V2, createdAt: now, updatedAt: now, targetMcuId: hardware.board.mcuId,
      displayProfileId: hardware.display.profileId, activeMode: "blocks",
      toolchain: { espIdfVersion: "5.5.7", lvglVersion: "9.2.0" },
      settings: { autoSave: true, gridSize: 8, snapToGrid: true, defaultTheme: "light" },
    },
    hardware,
    ui: {
      pages: [{ id: "page_main", name: "页面1", width: 240, height: 320, backgroundColor: "#FFFFFF", layoutMode: "fixed", isEntryPage: true, order: 0, widgets: [] }],
      styles: [], theme: { ...DEFAULT_THEME },
    },
    logic: {
      variables: [], functions: [], events: [], blocks: { format: "scratch3", vmProject: createBlankVmProject() },
      ir: { version: "1.0.0", nodes: [], edges: [], sourceMap: [], syncStatus: clone(sync) }, sync,
    },
    assets: { entries: [] }, user: { customNodes: [] }, generated: emptyGenerated(),
    debug: { watch: { variableIds: [], widgetIds: [], peripheralIds: [] }, session: emptySession() },
  };
}

function argValue(blocks: Record<string, VmBlock>, b: VmBlock, name: string): string | undefined {
  const f = b.fields?.[name];
  if (f) return String(f[0]);
  const inp = b.inputs?.[name];
  if (!inp) return undefined;
  const v = inp[1];
  if (typeof v === "string") {
    const fs = blocks[v]?.fields;
    const m = fs?.[name] ?? (fs && blocks[v].shadow && Object.keys(fs).length === 1 ? Object.values(fs)[0] : undefined);
    return m ? String(m[0]) : undefined;
  }
  return Array.isArray(v) ? String(v[1]) : undefined;
}

/** 从事件帽子积木派生事件列表。 */
export function deriveEvents(vm: VmProject, ir?: NexoraProjectV2["logic"]["ir"]): DerivedEvent[] {
  const blocks = vm.targets[0]?.blocks ?? {};
  const out: DerivedEvent[] = [];
  for (const [id, b] of Object.entries(blocks)) {
    if (!b || !b.topLevel || b.shadow) continue;
    const base = { id: ("event_" + id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60)) as DerivedEvent["id"], blockId: id, enabled: true };
    const mapped = ir?.sourceMap?.find((s) => s.blockId === id);
    const node = mapped && ir?.nodes.find((n) => n.id === mapped.irNodeId && n.kind === "event_handler");
    const extra = node ? { irHandlerNodeId: node.id, ...(String(node.targetObjectId).startsWith("event_") ? { id: node.targetObjectId as DerivedEvent["id"] } : {}) } : {};
    if (b.opcode === "event_whenflagclicked") out.push({ ...base, ...extra, name: "设备启动", eventType: "onBoot", sourceKind: "system" });
    else if (b.opcode === "nxtimer_every" || b.opcode === "nxtimer_once") {
      const ms = Number(argValue(blocks, b, "MS") ?? 1000);
      const once = b.opcode === "nxtimer_once";
      const intervalMs = Number.isFinite(ms) ? ms : 1000;
      out.push({ ...base, ...extra, name: once ? intervalMs + "ms 后执行一次" : "每 " + intervalMs + "ms", eventType: "onTimer", sourceKind: "system", intervalMs, ...(once ? { oneShot: true } : {}) });
    } else if (b.opcode === "nxgpio_whenEdge") {
      const pin = argValue(blocks, b, "PIN");
      const e = argValue(blocks, b, "EDGE");
      const edge = e === "falling" || e === "both" ? e : "rising";
      if (pin && pin !== "__none__") out.push({ ...base, ...extra, name: "onGpioEdge", eventType: "onGpioEdge", sourceKind: "pin", sourceId: pin as DerivedEvent["sourceId"], edge });
    } else if (b.opcode === "nxserial_whenLine") {
      const busId = argValue(blocks, b, "BUS");
      if (busId && busId !== "__none__") out.push({ ...base, ...extra, name: "onUartReceive", eventType: "onUartReceive", sourceKind: "system", busId });
    }
    else if (b.opcode.startsWith("nxevent_")) {
      const widget = argValue(blocks, b, "WIDGET"), page = argValue(blocks, b, "PAGE");
      const ev = (argValue(blocks, b, "EVENT") ?? (widget ? "onClick" : "onPageEnter")) as DerivedEvent["eventType"];
      if (widget) out.push({ ...base, ...extra, name: ev, eventType: ev, sourceKind: "widget", sourceId: widget as DerivedEvent["sourceId"] });
      else if (page) out.push({ ...base, ...extra, name: ev, eventType: ev, sourceKind: "page", sourceId: page as DerivedEvent["sourceId"] });
    }
  }
  return out;
}

const userPath = (p: string) => (p.startsWith("user/") ? p : "user/" + p);

/** 项目 → 归档内文件表（含 manifest.json）。 */
export function projectToFiles(p: NexoraProjectV2): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const [k, v] of Object.entries(p.extraFiles ?? {})) {
    assertSafeArchivePath(k);
    if (k === L.manifest || k.startsWith("generated/") || k.startsWith(L.pagesDir)) continue;
    files[k] = base64ToBytes(v);
  }
  const put = (k: string, v: unknown) => { files[k] = enc.encode(JSON.stringify(v, null, 2) + "\n"); };
  put(L.project, p.meta);
  put(L.board, p.hardware.board); put(L.display, p.hardware.display); put(L.pins, p.hardware.pins);
  put(L.buses, p.hardware.buses); put(L.peripherals, p.hardware.peripherals);
  put(L.pages, p.ui.pages.map((pg) => { assertPageId(pg.id); return { id: pg.id, name: pg.name, order: pg.order, isEntryPage: pg.isEntryPage, file: "pages/" + pg.id + ".json" }; }));
  for (const pg of p.ui.pages) put(L.pagesDir + pg.id + ".json", pg);
  put(L.styles, p.ui.styles); put(L.theme, p.ui.theme);
  put(L.variables, p.logic.variables); put(L.functions, p.logic.functions);
  put(L.scratch, p.logic.blocks.vmProject); put(L.ir, p.logic.ir); put(L.sync, p.logic.sync);
  put(L.assets, p.assets); put(L.watch, p.debug.watch);
  delete files[L.userNodes];
  if (p.user.customNodes.length) {
    put(L.userNodes, { customNodes: p.user.customNodes.map(({ content, ...meta }) => {
      const k = userPath(meta.filePath); assertSafeArchivePath(k);
      if (typeof content === "string") files[k] = enc.encode(content);
      return meta;
    }) });
  }
  const keys = Object.keys(files).sort();
  const manifest: NexoraManifest = { formatVersion: NEXORA_FORMAT_VERSION, appVersion: NEXORA_APP_VERSION, files: {} };
  const sorted: Record<string, Uint8Array> = {};
  for (const k of keys) manifest.files[k] = sha256Hex(files[k]);
  sorted[L.manifest] = enc.encode(JSON.stringify(manifest, null, 2) + "\n");
  for (const k of keys) sorted[k] = files[k];
  return sorted;
}

export interface DecodedProject { project: NexoraProjectV2; diagnostics: Diagnostic[] }

export function filesToProject(files: Record<string, Uint8Array>): DecodedProject {
  const used = new Set<string>([L.manifest]);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(files, k);
  const get = <T>(k: string, fallback?: T): T => {
    if (!has(k)) return fallback !== undefined ? fallback : bad("项目文件缺少 " + k);
    used.add(k);
    try { return JSON.parse(dec.decode(files[k])) as T; } catch { return bad("项目文件损坏：" + k); }
  };
  const arr = <T>(k: string, fallback?: T[]): T[] => { const v = get<T[]>(k, fallback); return Array.isArray(v) ? v : bad("项目文件格式错误：" + k); };
  const obj = <T>(k: string, fallback?: T): T => { const v = get<T>(k, fallback); return v && typeof v === "object" && !Array.isArray(v) ? v : bad("项目文件格式错误：" + k); };

  const manifest = obj<NexoraManifest>(L.manifest);
  if (manifest.formatVersion !== NEXORA_FORMAT_VERSION) bad("不支持的 .nexora 格式版本");
  const listed = manifest.files ?? bad("项目清单损坏");
  for (const k of Object.keys(files)) {
    assertSafeArchivePath(k);
    if (k === L.manifest) continue;
    if (listed[k] !== sha256Hex(files[k])) bad("项目文件校验失败：" + k);
  }
  for (const k of Object.keys(listed)) if (!has(k)) bad("项目文件缺少 " + k);

  const meta = obj<NexoraProjectV2["meta"]>(L.project);
  if (String(meta.schemaVersion).split(".")[0] !== "2") bad("不支持的项目模型版本：" + meta.schemaVersion);
  const base = createBlankProject();
  const index = arr<{ id: string; file: string }>(L.pages);
  if (!index.length) bad("项目至少需要一个页面");
  const pages = index.map((e) => {
    assertPageId(e?.id);
    if (e.file !== "pages/" + e.id + ".json") bad("非法页面文件路径");
    const pg = obj<UiPageV2>(L.pagesDir + e.id + ".json");
    if (pg.id !== e.id || !Array.isArray(pg.widgets)) bad("页面文件格式错误");
    return pg;
  });
  const vmProject = obj<VmProject>(L.scratch, base.logic.blocks.vmProject);
  if (!Array.isArray(vmProject.targets) || !vmProject.targets[0]?.isStage) bad("积木数据格式错误");
  const ir = obj(L.ir, base.logic.ir);
  const user = obj(L.userNodes, base.user);
  if (!Array.isArray(user.customNodes)) bad("项目文件格式错误：" + L.userNodes);
  for (const n of user.customNodes) {
    const k = userPath(String(n.filePath)); assertSafeArchivePath(k);
    if (has(k)) { n.content = dec.decode(files[k]); used.add(k); }
  }
  const project: NexoraProjectV2 = {
    meta,
    hardware: { board: obj(L.board), display: obj(L.display), pins: arr(L.pins, []), buses: arr(L.buses, []), peripherals: arr(L.peripherals, []) },
    ui: { pages, styles: arr(L.styles, []), theme: obj(L.theme, base.ui.theme) },
    logic: {
      variables: arr(L.variables, []), functions: arr(L.functions, []), events: deriveEvents(vmProject, ir),
      blocks: { format: "scratch3", vmProject }, ir, sync: obj(L.sync, ir.syncStatus ?? base.logic.sync),
    },
    assets: obj(L.assets, base.assets), user, generated: emptyGenerated(),
    debug: { watch: obj(L.watch, base.debug.watch), session: emptySession() },
  };
  const extra: Record<string, string> = {};
  for (const k of Object.keys(files)) if (!used.has(k) && !k.startsWith("generated/")) extra[k] = bytesToBase64(files[k]);
  if (Object.keys(extra).length) project.extraFiles = extra;
  return { project, diagnostics: [] };
}

export function encodeNexora(p: NexoraProjectV2): Uint8Array {
  const files = projectToFiles(p);
  const z: Zippable = {};
  for (const k of Object.keys(files)) z[k] = [files[k], { mtime: new Date(2026, 0, 1), level: 6 }];
  return zipSync(z);
}

/** 检查中央目录：条目数、声明大小、符号链接、路径。 */
function inspectZip(b: Uint8Array) {
  if (b.length > NEXORA_LIMITS.maxArchiveBytes) bad("项目文件过大");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) bad("不是有效的 .nexora 文件");
  const count = v.getUint16(e + 10, true);
  if (count > NEXORA_LIMITS.maxEntries) bad("项目文件条目过多");
  let o = v.getUint32(e + 16, true), total = 0;
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (o + 46 > b.length || v.getUint32(o, true) !== 0x02014b50) bad("项目文件损坏");
    const size = v.getUint32(o + 24, true), nl = v.getUint16(o + 28, true), xl = v.getUint16(o + 30, true), cl = v.getUint16(o + 32, true);
    const mode = v.getUint32(o + 38, true) >>> 16;
    if ((mode & 0xf000) === 0xa000) bad("项目文件不允许包含符号链接");
    const name = dec.decode(b.subarray(o + 46, o + 46 + nl));
    const clean = name.endsWith("/") ? name.slice(0, -1) : name;
    assertSafeArchivePath(clean);
    if (seen.has(clean.toLowerCase())) bad("项目文件包含重复条目");
    seen.add(clean.toLowerCase());
    total += size;
    if (total > NEXORA_LIMITS.maxTotalBytes) bad("项目解压后过大");
    o += 46 + nl + xl + cl;
  }
}

export function decodeNexora(bytes: Uint8Array): DecodedProject {
  inspectZip(bytes);
  let raw: Record<string, Uint8Array>;
  try { raw = unzipSync(bytes, { filter: (f) => !f.name.endsWith("/") }); } catch { return bad("项目文件损坏，无法解压"); }
  return filesToProject(raw);
}

import {
  DebugFrameFlags,
  DebugMsgType,
  NEXORA_PROTO_CRC_SIZE,
  NEXORA_PROTO_HEADER_SIZE,
  NEXORA_PROTO_MAX_PAYLOAD_SIZE,
  NEXORA_PROTO_SOF_0,
  NEXORA_PROTO_SOF_1,
  NEXORA_PROTO_VERSION,
  crc16Ccitt,
  decodeDebugFrame,
  encodeDebugFrame,
  type DebugFrame,
  type DebugMsgTypeValue,
  type DecodedDebugFrame,
} from "@nexora/core-model";

export {
  DebugFrameFlags,
  DebugMsgType,
  NEXORA_PROTO_CRC_SIZE,
  NEXORA_PROTO_HEADER_SIZE,
  NEXORA_PROTO_MAX_PAYLOAD_SIZE,
  NEXORA_PROTO_SOF_0,
  NEXORA_PROTO_SOF_1,
  NEXORA_PROTO_VERSION,
  crc16Ccitt,
  decodeDebugFrame,
  encodeDebugFrame,
};
export type { DebugFrame, DebugMsgTypeValue, DecodedDebugFrame };

/**
 * 标准协议错误码（与 firmware/components/nexora_debug_agent/include/nexora_debug_protocol.h 中 nexora_error_code_t 一致）
 */
export const DebugErrorCode = {
  OK: 0,
  UNKNOWN_MSG: 1,
  BAD_PAYLOAD: 2,
  WIDGET_NOT_FOUND: 3,
  OUT_OF_MEMORY: 4,
  ASSET_CRC_MISMATCH: 5,
  ASSET_SEQ_ERROR: 6,
  VERSION_MISMATCH: 7,
  BUSY: 8,
  INTERNAL_ERROR: 9,
  MODE_FORBIDDEN: 10,
} as const;

export type DebugErrorCodeValue = (typeof DebugErrorCode)[keyof typeof DebugErrorCode];

export const TouchEventKindCode = {
  pressed: 0,
  released: 1,
  move: 2,
  click: 3,
  value_changed: 4,
} as const;

export type TouchEventKind = keyof typeof TouchEventKindCode;

export const AssetKindCode = {
  image: 0,
  font: 1,
  icon: 2,
  audio: 3,
  raw: 4,
} as const;

export type AssetKind = keyof typeof AssetKindCode;

/**
 * 标准 IEEE 802.3 CRC-32（与 C 端 nexora_crc32 逐字节一致），用于大资源整包校验。
 */
export function crc32(data: Uint8Array, offset = 0, length = data.length - offset): number {
  let crc = 0xffffffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 1) !== 0) {
        crc = (crc >>> 1) ^ 0xedb88320;
      } else {
        crc = crc >>> 1;
      }
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ============================================================================
// 二进制流式帧解析器（处理粘包、半包、脏字节同步恢复、CRC 错误上报与越界保护）
// ============================================================================

export interface StreamParseErrorEvent {
  reason: "bad_crc" | "payload_too_large";
  message: string;
  droppedBytes: number;
}

export interface StreamParserStats {
  framesDecoded: number;
  crcErrors: number;
  resyncDrops: number;
  oversizeErrors: number;
}

export class DebugFrameStreamParser {
  private buffer = new Uint8Array(0);
  private stats: StreamParserStats = {
    framesDecoded: 0,
    crcErrors: 0,
    resyncDrops: 0,
    oversizeErrors: 0,
  };
  private readonly maxBufferBytes: number;

  constructor(maxBufferBytes = NEXORA_PROTO_MAX_PAYLOAD_SIZE * 4) {
    this.maxBufferBytes = maxBufferBytes;
  }

  getStats(): StreamParserStats {
    return { ...this.stats };
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  feed(
    chunk: Uint8Array,
    onError?: (err: StreamParseErrorEvent) => void
  ): DecodedDebugFrame[] {
    if (chunk.byteLength > 0) {
      const merged = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
      merged.set(this.buffer, 0);
      merged.set(chunk, this.buffer.byteLength);
      this.buffer = merged;
    }

    const frames: DecodedDebugFrame[] = [];

    while (this.buffer.byteLength > 0) {
      // 1. 搜索帧头 SOF (0xAA 0x55)
      const sofIdx = this.findSofIndex(this.buffer);
      if (sofIdx < 0) {
        // 如果最后一个字节是 0xAA，保留它以防与下一包首字节 0x55 拼成帧头
        const keepLast = this.buffer[this.buffer.byteLength - 1] === NEXORA_PROTO_SOF_0 ? 1 : 0;
        this.stats.resyncDrops += this.buffer.byteLength - keepLast;
        this.buffer = keepLast ? new Uint8Array([NEXORA_PROTO_SOF_0]) : new Uint8Array(0);
        break;
      }

      if (sofIdx > 0) {
        this.stats.resyncDrops += sofIdx;
        this.buffer = this.buffer.slice(sofIdx);
      }

      // 2. 尝试解码当前帧
      const res = decodeDebugFrame(this.buffer);
      if (res.ok) {
        this.stats.framesDecoded += 1;
        frames.push(res.frame);
        this.buffer = this.buffer.slice(res.bytesConsumed);
        continue;
      }

      if (res.error === "incomplete") {
        // 防止恶意或异常超长缓冲区无限堆积
        if (this.buffer.byteLength > this.maxBufferBytes) {
          this.stats.resyncDrops += 2;
          this.buffer = this.buffer.slice(2);
          continue;
        }
        break;
      }

      if (res.error === "bad_crc") {
        this.stats.crcErrors += 1;
        onError?.({ reason: "bad_crc", message: res.message, droppedBytes: 2 });
        // 跳过假帧头 0xAA 0x55，继续向后重同步
        this.buffer = this.buffer.slice(2);
        continue;
      }

      if (res.error === "payload_too_large") {
        this.stats.oversizeErrors += 1;
        onError?.({ reason: "payload_too_large", message: res.message, droppedBytes: 2 });
        this.buffer = this.buffer.slice(2);
        continue;
      }

      // bad_sof 兜底
      this.stats.resyncDrops += 1;
      this.buffer = this.buffer.slice(1);
    }

    return frames;
  }

  private findSofIndex(buf: Uint8Array): number {
    for (let i = 0; i < buf.byteLength - 1; i++) {
      if (buf[i] === NEXORA_PROTO_SOF_0 && buf[i + 1] === NEXORA_PROTO_SOF_1) {
        return i;
      }
    }
    return -1;
  }
}

// ============================================================================
// 二进制负载读写辅助（严格 Little-Endian，与 C 端结构体/解析器逐字节一致）
// ============================================================================

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class BinaryWriter {
  private chunks: Uint8Array[] = [];
  private total = 0;

  writeU8(v: number): this {
    const b = new Uint8Array(1);
    b[0] = v & 0xff;
    this.chunks.push(b);
    this.total += 1;
    return this;
  }

  writeU16(v: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v & 0xffff, true);
    this.chunks.push(b);
    this.total += 2;
    return this;
  }

  writeI16(v: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setInt16(0, v, true);
    this.chunks.push(b);
    this.total += 2;
    return this;
  }

  writeU32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.chunks.push(b);
    this.total += 4;
    return this;
  }

  writeI32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v | 0, true);
    this.chunks.push(b);
    this.total += 4;
    return this;
  }

  writeString(str: string): this {
    const encoded = textEncoder.encode(str);
    this.writeU16(encoded.byteLength);
    if (encoded.byteLength > 0) {
      this.chunks.push(encoded);
      this.total += encoded.byteLength;
    }
    return this;
  }

  writeBytes(bytes: Uint8Array): this {
    if (bytes.byteLength > 0) {
      this.chunks.push(bytes);
      this.total += bytes.byteLength;
    }
    return this;
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }
}

export class BinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  readU8(): number {
    this.ensure(1);
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readU16(): number {
    this.ensure(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readI16(): number {
    this.ensure(2);
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readU32(): number {
    this.ensure(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readI32(): number {
    this.ensure(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readString(): string {
    const len = this.readU16();
    this.ensure(len);
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return textDecoder.decode(slice);
  }

  readRemainingBytes(): Uint8Array {
    const slice = this.bytes.slice(this.offset);
    this.offset = this.bytes.byteLength;
    return slice;
  }

  private ensure(n: number): void {
    if (this.offset + n > this.bytes.byteLength) {
      throw new Error(`二进制负载越界：需要 ${n} 字节，剩余 ${this.remaining} 字节`);
    }
  }
}

// ============================================================================
// 各消息类型负载编解码器
// ============================================================================

export interface HandshakeReqPayload {
  protocolVersion: number;
  projectModelHash: string;
  assetManifestHash: string;
}

export interface HandshakeRespPayload {
  protocolVersion: number;
  firmwareVersion: string;
  projectModelHash: string;
  assetManifestHash: string;
  syncMode: "design_sync" | "normal_run";
}

export function encodeHandshakeReq(p: HandshakeReqPayload): Uint8Array {
  return new BinaryWriter()
    .writeU8(p.protocolVersion)
    .writeString(p.projectModelHash)
    .writeString(p.assetManifestHash)
    .toUint8Array();
}

export function decodeHandshakeReq(bytes: Uint8Array): HandshakeReqPayload {
  const r = new BinaryReader(bytes);
  return {
    protocolVersion: r.readU8(),
    projectModelHash: r.readString(),
    assetManifestHash: r.readString(),
  };
}

export function encodeHandshakeResp(p: HandshakeRespPayload): Uint8Array {
  return new BinaryWriter()
    .writeU8(p.protocolVersion)
    .writeU8(p.syncMode === "design_sync" ? 1 : 0)
    .writeString(p.firmwareVersion)
    .writeString(p.projectModelHash)
    .writeString(p.assetManifestHash)
    .toUint8Array();
}

export function decodeHandshakeResp(bytes: Uint8Array): HandshakeRespPayload {
  const r = new BinaryReader(bytes);
  const protocolVersion = r.readU8();
  const modeByte = r.readU8();
  return {
    protocolVersion,
    syncMode: modeByte === 1 ? "design_sync" : "normal_run",
    firmwareVersion: r.readString(),
    projectModelHash: r.readString(),
    assetManifestHash: r.readString(),
  };
}

export interface SetSyncModePayload {
  mode: "design_sync" | "normal_run";
  resetTempProperties: boolean;
}

export function encodeSetSyncMode(p: SetSyncModePayload): Uint8Array {
  return new BinaryWriter()
    .writeU8(p.mode === "design_sync" ? 1 : 0)
    .writeU8(p.resetTempProperties ? 1 : 0)
    .toUint8Array();
}

export function decodeSetSyncMode(bytes: Uint8Array): SetSyncModePayload {
  const r = new BinaryReader(bytes);
  return {
    mode: r.readU8() === 1 ? "design_sync" : "normal_run",
    resetTempProperties: r.readU8() === 1,
  };
}

export interface UiSetPropPayload {
  widgetId: string;
  property: string;
  valueJson: string;
}

export function encodeUiSetProp(widgetId: string, property: string, value: unknown): Uint8Array {
  return new BinaryWriter()
    .writeString(widgetId)
    .writeString(property)
    .writeString(JSON.stringify(value))
    .toUint8Array();
}

export function decodeUiSetProp(bytes: Uint8Array): UiSetPropPayload & { value: unknown } {
  const r = new BinaryReader(bytes);
  const widgetId = r.readString();
  const property = r.readString();
  const valueJson = r.readString();
  return { widgetId, property, valueJson, value: JSON.parse(valueJson) as unknown };
}

export interface UiCreateWidgetPayload {
  parentId: string;
  widgetId: string;
  widgetType: string;
  index: number;
  propsJson: string;
}

export function encodeUiCreateWidget(p: UiCreateWidgetPayload): Uint8Array {
  return new BinaryWriter()
    .writeString(p.parentId)
    .writeString(p.widgetId)
    .writeString(p.widgetType)
    .writeU16(p.index)
    .writeString(p.propsJson)
    .toUint8Array();
}

export function decodeUiCreateWidget(bytes: Uint8Array): UiCreateWidgetPayload {
  const r = new BinaryReader(bytes);
  return {
    parentId: r.readString(),
    widgetId: r.readString(),
    widgetType: r.readString(),
    index: r.readU16(),
    propsJson: r.readString(),
  };
}

export function encodeUiDeleteWidget(widgetId: string): Uint8Array {
  return new BinaryWriter().writeString(widgetId).toUint8Array();
}

export function decodeUiDeleteWidget(bytes: Uint8Array): { widgetId: string } {
  return { widgetId: new BinaryReader(bytes).readString() };
}

export function encodeUiSwitchPage(pageId: string): Uint8Array {
  return new BinaryWriter().writeString(pageId).toUint8Array();
}

export function decodeUiSwitchPage(bytes: Uint8Array): { pageId: string } {
  return { pageId: new BinaryReader(bytes).readString() };
}

// ============================================================================
// 大资源分块传输编解码
// ============================================================================

export interface AssetBeginPayload {
  assetId: string;
  assetKind: AssetKind;
  totalBytes: number;
  totalChunks: number;
  chunkSize: number;
  fullCrc32: number;
}

export function encodeAssetBegin(p: AssetBeginPayload): Uint8Array {
  validateAssetBegin(p);
  return new BinaryWriter()
    .writeString(p.assetId)
    .writeU8(AssetKindCode[p.assetKind])
    .writeU32(p.totalBytes)
    .writeU16(p.totalChunks)
    .writeU16(p.chunkSize)
    .writeU32(p.fullCrc32)
    .toUint8Array();
}

export const NEXORA_ASSET_MAX_BYTES = 4 * 1024 * 1024;

export function validateAssetBegin(p: Pick<AssetBeginPayload, "totalBytes" | "totalChunks" | "chunkSize">): void {
  const { totalBytes, totalChunks, chunkSize } = p;
  if (!Number.isInteger(totalBytes) || totalBytes <= 0 || totalBytes > NEXORA_ASSET_MAX_BYTES) {
    throw new Error("资源长度无效或超过上限 (" + NEXORA_ASSET_MAX_BYTES + " 字节): " + totalBytes);
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 512 ||
      !Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 65535) {
    throw new Error("资源分块参数无效");
  }
  const capacity = totalChunks * chunkSize;
  if (!Number.isSafeInteger(capacity) || capacity > 0xffffffff ||
      totalBytes > capacity || totalBytes <= capacity - chunkSize) {
    throw new Error("资源总长度与分块数量不一致");
  }
}

export function decodeAssetBegin(bytes: Uint8Array): AssetBeginPayload {
  const r = new BinaryReader(bytes);
  const assetId = r.readString();
  const kindByte = r.readU8();
  const kindMap: Record<number, AssetKind> = {
    0: "image",
    1: "font",
    2: "icon",
    3: "audio",
    4: "raw",
  };
  const decoded: AssetBeginPayload = {
    assetId,
    assetKind: kindMap[kindByte] ?? "raw",
    totalBytes: r.readU32(),
    totalChunks: r.readU16(),
    chunkSize: r.readU16(),
    fullCrc32: r.readU32(),
  };
  validateAssetBegin(decoded);
  return decoded;
}

export interface AssetChunkPayload {
  assetId: string;
  chunkIndex: number;
  chunkCrc16: number;
  data: Uint8Array;
}

export function encodeAssetChunk(p: AssetChunkPayload): Uint8Array {
  return new BinaryWriter()
    .writeString(p.assetId)
    .writeU16(p.chunkIndex)
    .writeU16(p.chunkCrc16)
    .writeBytes(p.data)
    .toUint8Array();
}

export function decodeAssetChunk(bytes: Uint8Array): AssetChunkPayload {
  const r = new BinaryReader(bytes);
  return {
    assetId: r.readString(),
    chunkIndex: r.readU16(),
    chunkCrc16: r.readU16(),
    data: r.readRemainingBytes(),
  };
}

export function encodeAssetCommit(assetId: string, fullCrc32: number): Uint8Array {
  return new BinaryWriter().writeString(assetId).writeU32(fullCrc32).toUint8Array();
}

export function decodeAssetCommit(bytes: Uint8Array): { assetId: string; fullCrc32: number } {
  const r = new BinaryReader(bytes);
  return { assetId: r.readString(), fullCrc32: r.readU32() };
}

export function encodeAssetAbort(assetId: string, reasonCode: number): Uint8Array {
  return new BinaryWriter().writeString(assetId).writeU8(reasonCode).toUint8Array();
}

export function decodeAssetAbort(bytes: Uint8Array): { assetId: string; reasonCode: number } {
  const r = new BinaryReader(bytes);
  return { assetId: r.readString(), reasonCode: r.readU8() };
}

// ============================================================================
// 变量、触摸、遥测、崩溃与 ACK/NACK 编解码
// ============================================================================

export function encodeVarSubscribe(variableIds: string[]): Uint8Array {
  const w = new BinaryWriter().writeU16(variableIds.length);
  for (const id of variableIds) {
    w.writeString(id);
  }
  return w.toUint8Array();
}

export function decodeVarSubscribe(bytes: Uint8Array): string[] {
  const r = new BinaryReader(bytes);
  const count = r.readU16();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    ids.push(r.readString());
  }
  return ids;
}

export function encodeVarSetValue(variableId: string, value: unknown): Uint8Array {
  return new BinaryWriter()
    .writeString(variableId)
    .writeString(JSON.stringify(value))
    .toUint8Array();
}

export interface VarValueReportPayload {
  variableId: string;
  value: unknown;
  timestampMs: number;
}

export function encodeVarValueReport(p: VarValueReportPayload): Uint8Array {
  return new BinaryWriter()
    .writeString(p.variableId)
    .writeU32(p.timestampMs >>> 0)
    .writeString(JSON.stringify(p.value))
    .toUint8Array();
}

export function decodeVarValueReport(bytes: Uint8Array): VarValueReportPayload {
  const r = new BinaryReader(bytes);
  const variableId = r.readString();
  const timestampMs = r.readU32();
  const value = JSON.parse(r.readString()) as unknown;
  return { variableId, timestampMs, value };
}

export interface TouchEventPayload {
  widgetId: string;
  eventType: TouchEventKind;
  x: number;
  y: number;
  value: number;
  timestampMs: number;
}

export function encodeTouchEvent(p: TouchEventPayload): Uint8Array {
  return new BinaryWriter()
    .writeString(p.widgetId)
    .writeU8(TouchEventKindCode[p.eventType])
    .writeI16(p.x)
    .writeI16(p.y)
    .writeI32(p.value)
    .writeU32(p.timestampMs >>> 0)
    .toUint8Array();
}

export function decodeTouchEvent(bytes: Uint8Array): TouchEventPayload {
  const r = new BinaryReader(bytes);
  const widgetId = r.readString();
  const code = r.readU8();
  const codeMap: Record<number, TouchEventKind> = {
    0: "pressed",
    1: "released",
    2: "move",
    3: "click",
    4: "value_changed",
  };
  return {
    widgetId,
    eventType: codeMap[code] ?? "click",
    x: r.readI16(),
    y: r.readI16(),
    value: r.readI32(),
    timestampMs: r.readU32(),
  };
}

export interface MemoryStatsPayload {
  heapFreeBytes: number;
  heapTotalBytes: number;
  heapMinFreeBytes: number;
  psramFreeBytes: number;
  psramTotalBytes: number;
  flashUsedBytes: number;
  flashTotalBytes: number;
  taskCount: number;
  timerCount: number;
  uptimeMs: number;
  resetReason: number;
}

export function encodeMemoryStats(p: MemoryStatsPayload): Uint8Array {
  return new BinaryWriter()
    .writeU32(p.heapFreeBytes)
    .writeU32(p.heapTotalBytes)
    .writeU32(p.heapMinFreeBytes)
    .writeU32(p.psramFreeBytes)
    .writeU32(p.psramTotalBytes)
    .writeU32(p.flashUsedBytes)
    .writeU32(p.flashTotalBytes)
    .writeU16(p.taskCount)
    .writeU16(p.timerCount)
    .writeU32(p.uptimeMs)
    .writeU8(p.resetReason)
    .toUint8Array();
}

export function decodeMemoryStats(bytes: Uint8Array): MemoryStatsPayload {
  const r = new BinaryReader(bytes);
  return {
    heapFreeBytes: r.readU32(),
    heapTotalBytes: r.readU32(),
    heapMinFreeBytes: r.readU32(),
    psramFreeBytes: r.readU32(),
    psramTotalBytes: r.readU32(),
    flashUsedBytes: r.readU32(),
    flashTotalBytes: r.readU32(),
    taskCount: r.readU16(),
    timerCount: r.readU16(),
    uptimeMs: r.readU32(),
    resetReason: r.readU8(),
  };
}

export interface CrashReportPayload {
  resetReason: number;
  exceptionCode: number;
  pc: number;
  backtrace: string;
}

export function encodeCrashReport(p: CrashReportPayload): Uint8Array {
  return new BinaryWriter()
    .writeU8(p.resetReason)
    .writeU32(p.exceptionCode)
    .writeU32(p.pc)
    .writeString(p.backtrace)
    .toUint8Array();
}

export function decodeCrashReport(bytes: Uint8Array): CrashReportPayload {
  const r = new BinaryReader(bytes);
  return {
    resetReason: r.readU8(),
    exceptionCode: r.readU32(),
    pc: r.readU32(),
    backtrace: r.readString(),
  };
}

export function encodeAck(ackedSeq: number, statusCode = DebugErrorCode.OK): Uint8Array {
  return new BinaryWriter().writeU16(ackedSeq).writeU16(statusCode).toUint8Array();
}

export function decodeAck(bytes: Uint8Array): { ackedSeq: number; statusCode: number } {
  const r = new BinaryReader(bytes);
  return { ackedSeq: r.readU16(), statusCode: r.readU16() };
}

export function encodeNack(nackedSeq: number, errorCode: number, message = ""): Uint8Array {
  return new BinaryWriter()
    .writeU16(nackedSeq)
    .writeU16(errorCode)
    .writeString(message)
    .toUint8Array();
}

export function decodeNack(bytes: Uint8Array): {
  nackedSeq: number;
  errorCode: number;
  message: string;
} {
  const r = new BinaryReader(bytes);
  return {
    nackedSeq: r.readU16(),
    errorCode: r.readU16(),
    message: r.remaining >= 2 ? r.readString() : "",
  };
}

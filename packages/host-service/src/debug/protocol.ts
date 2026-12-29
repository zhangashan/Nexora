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
  sha256Hex,
  type DebugFrame,
  type DebugMsgTypeValue,
  type DecodedDebugFrame,
} from "@nexora/core-model";
import type { NexoraProjectV2 } from "@nexora/contracts";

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

export const TouchEventKindCode = {
  pressed: 0,
  released: 1,
  move: 2,
  click: 3,
  value_changed: 4,
} as const;

export type TouchEventKind = keyof typeof TouchEventKindCode;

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

/**
 * 二进制流式帧解析器：处理粘包、半包、脏字节重同步、CRC16 错误恢复与越界保护。
 */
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
      const sofIdx = this.findSofIndex(this.buffer);
      if (sofIdx < 0) {
        const keepLast = this.buffer[this.buffer.byteLength - 1] === NEXORA_PROTO_SOF_0 ? 1 : 0;
        this.stats.resyncDrops += this.buffer.byteLength - keepLast;
        this.buffer = keepLast ? new Uint8Array([NEXORA_PROTO_SOF_0]) : new Uint8Array(0);
        break;
      }

      if (sofIdx > 0) {
        this.stats.resyncDrops += sofIdx;
        this.buffer = this.buffer.slice(sofIdx);
      }

      const res = decodeDebugFrame(this.buffer);
      if (res.ok) {
        this.stats.framesDecoded += 1;
        frames.push(res.frame);
        this.buffer = this.buffer.slice(res.bytesConsumed);
        continue;
      }

      if (res.error === "incomplete") {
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
        this.buffer = this.buffer.slice(2);
        continue;
      }

      if (res.error === "payload_too_large") {
        this.stats.oversizeErrors += 1;
        onError?.({ reason: "payload_too_large", message: res.message, droppedBytes: 2 });
        this.buffer = this.buffer.slice(2);
        continue;
      }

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

  private ensure(n: number): void {
    if (this.offset + n > this.bytes.byteLength) {
      throw new Error(`二进制负载越界：需要 ${n} 字节，剩余 ${this.remaining} 字节`);
    }
  }
}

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

export function encodeSetSyncMode(mode: "design_sync" | "normal_run", resetTempProperties = false): Uint8Array {
  return new BinaryWriter()
    .writeU8(mode === "design_sync" ? 1 : 0)
    .writeU8(resetTempProperties ? 1 : 0)
    .toUint8Array();
}

export function decodeSetSyncMode(bytes: Uint8Array): { mode: "design_sync" | "normal_run"; resetTempProperties: boolean } {
  const r = new BinaryReader(bytes);
  return {
    mode: r.readU8() === 1 ? "design_sync" : "normal_run",
    resetTempProperties: r.readU8() === 1,
  };
}

export function encodeUiSetProp(widgetId: string, property: string, value: unknown): Uint8Array {
  return new BinaryWriter()
    .writeString(widgetId)
    .writeString(property)
    .writeString(JSON.stringify(value))
    .toUint8Array();
}

export function decodeUiSetProp(bytes: Uint8Array): { widgetId: string; property: string; value: unknown } {
  const r = new BinaryReader(bytes);
  const widgetId = r.readString();
  const property = r.readString();
  const value = JSON.parse(r.readString()) as unknown;
  return { widgetId, property, value };
}

export function encodeVarSubscribe(variableIds: string[]): Uint8Array {
  const w = new BinaryWriter().writeU16(variableIds.length);
  for (const id of variableIds) w.writeString(id);
  return w.toUint8Array();
}

export function decodeVarSubscribe(bytes: Uint8Array): string[] {
  const r = new BinaryReader(bytes);
  const count = r.readU16();
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push(r.readString());
  return ids;
}

export function encodeVarSetValue(variableId: string, value: unknown): Uint8Array {
  return new BinaryWriter()
    .writeString(variableId)
    .writeString(JSON.stringify(value))
    .toUint8Array();
}

export function decodeVarSetValue(bytes: Uint8Array): { variableId: string; value: unknown } {
  const r = new BinaryReader(bytes);
  return {
    variableId: r.readString(),
    value: JSON.parse(r.readString()) as unknown,
  };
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

export interface LogRecordPayload {
  level: "info" | "warn" | "error";
  message: string;
}

export function encodeLogRecord(p: LogRecordPayload): Uint8Array {
  const levelCode = p.level === "error" ? 2 : p.level === "warn" ? 1 : 0;
  return new BinaryWriter().writeU8(levelCode).writeString(p.message).toUint8Array();
}

export function decodeLogRecord(bytes: Uint8Array): LogRecordPayload {
  if (bytes.byteLength >= 3) {
    const levelCode = bytes[0];
    const declaredLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(1, true);
    if (levelCode <= 2 && 3 + declaredLen === bytes.byteLength) {
      const r = new BinaryReader(bytes);
      const code = r.readU8();
      const message = r.readString();
      return {
        level: code === 2 ? "error" : code === 1 ? "warn" : "info",
        message,
      };
    }
  }
  return {
    level: "info",
    message: textDecoder.decode(bytes),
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

export function encodeAck(ackedSeq: number, statusCode: number = DebugErrorCode.OK): Uint8Array {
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

export function decodeNack(bytes: Uint8Array): { nackedSeq: number; errorCode: number; message: string } {
  const r = new BinaryReader(bytes);
  return {
    nackedSeq: r.readU16(),
    errorCode: r.readU16(),
    message: r.remaining >= 2 ? r.readString() : "",
  };
}

export function computeProjectModelHash(project: NexoraProjectV2 | undefined): string {
  if (!project) return "0000000000000000";
  const canonical = JSON.stringify({
    meta: { id: project.meta?.id ?? "", name: project.meta?.name ?? "" },
    pages: project.ui?.pages ?? [],
    variables: project.logic?.variables ?? [],
  });
  return sha256Hex(canonical).slice(0, 16);
}

export function computeAssetManifestHash(project: NexoraProjectV2 | undefined): string {
  const assets = (project as { assets?: unknown } | undefined)?.assets;
  if (!assets) return "0000000000000000";
  return sha256Hex(JSON.stringify(assets)).slice(0, 16);
}

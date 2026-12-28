/**
 * Nexora 在线调试二进制帧协议 (PC <-> ESP32-S3 nexora_debug_agent)
 * 与 firmware/components/nexora_debug_agent/include/nexora_debug_protocol.h 严格一致。
 *
 * 帧结构（Little-Endian）：
 * [0..1]   SOF: 0xAA 0x55
 * [2]      version: uint8 (0x01)
 * [3]      flags: uint8 (bit0=ACK_REQ, bit1=IS_ACK, bit2=FRAGMENTED, bit3=ERROR)
 * [4..5]   msgType: uint16 LE
 * [6..7]   seq: uint16 LE
 * [8..9]   payloadLen: uint16 LE
 * [10..N]  payload: uint8[payloadLen]
 * [N+1..N+2] crc16: uint16 LE (CRC-16/CCITT-FALSE over bytes [2..10+payloadLen-1])
 */

export const NEXORA_PROTO_SOF_0 = 0xaa;
export const NEXORA_PROTO_SOF_1 = 0x55;
export const NEXORA_PROTO_VERSION = 0x01;
export const NEXORA_PROTO_HEADER_SIZE = 10;
export const NEXORA_PROTO_CRC_SIZE = 2;
export const NEXORA_PROTO_MAX_PAYLOAD_SIZE = 4096;

export const DebugFrameFlags = {
  NONE: 0x00,
  ACK_REQ: 0x01,
  IS_ACK: 0x02,
  FRAGMENTED: 0x04,
  ERROR: 0x08,
} as const;

export const DebugMsgType = {
  // 0x0001 - 0x00FF: 握手、心跳、版本与模式切换
  HEARTBEAT: 0x0001,
  HANDSHAKE_REQ: 0x0002,
  HANDSHAKE_RESP: 0x0003,
  SET_SYNC_MODE: 0x0004,
  DEVICE_INFO_REQ: 0x0005,
  DEVICE_INFO_RESP: 0x0006,

  // 0x0100 - 0x01FF: UI 在线实时同步
  UI_SET_PROP: 0x0101,
  UI_CREATE_WIDGET: 0x0102,
  UI_DELETE_WIDGET: 0x0103,
  UI_SWITCH_PAGE: 0x0104,
  UI_FULL_SYNC_BEGIN: 0x0105,
  UI_FULL_SYNC_END: 0x0106,

  // 0x0200 - 0x02FF: 图片/字体分块资源传输
  ASSET_TRANSFER_BEGIN: 0x0201,
  ASSET_TRANSFER_CHUNK: 0x0202,
  ASSET_TRANSFER_COMMIT: 0x0203,
  ASSET_TRANSFER_ABORT: 0x0204,

  // 0x0300 - 0x03FF: 统一变量监视与写入
  VAR_SUBSCRIBE: 0x0301,
  VAR_VALUE_REPORT: 0x0302,
  VAR_SET_VALUE: 0x0303,

  // 0x0400 - 0x04FF: 硬件外设遥测与真实触摸回传
  TOUCH_EVENT_REPORT: 0x0401,
  GPIO_STATE_REPORT: 0x0402,
  MEMORY_STATS_REPORT: 0x0403,

  // 0x0500 - 0x05FF: 运行日志与诊断
  LOG_RECORD: 0x0501,
  CRASH_REPORT: 0x0502,

  // 0xFF00 - 0xFFFF: 通用应答与错误
  ACK: 0xff00,
  NACK: 0xff01,
} as const;

export type DebugMsgTypeValue = (typeof DebugMsgType)[keyof typeof DebugMsgType];

export interface DebugFrame {
  version?: number;
  flags?: number;
  msgType: number;
  seq: number;
  payload: Uint8Array;
}

export interface DecodedDebugFrame {
  version: number;
  flags: number;
  msgType: number;
  seq: number;
  payload: Uint8Array;
  crc16: number;
}

/**
 * CRC-16/CCITT-FALSE (poly=0x1021, init=0xFFFF)
 */
export function crc16Ccitt(data: Uint8Array, offset = 0, length = data.length - offset): number {
  let crc = 0xffff;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    crc ^= data[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

export function encodeDebugFrame(frame: DebugFrame): Uint8Array {
  const version = frame.version ?? NEXORA_PROTO_VERSION;
  const flags = frame.flags ?? DebugFrameFlags.NONE;
  const payloadLen = frame.payload.byteLength;

  if (payloadLen > NEXORA_PROTO_MAX_PAYLOAD_SIZE) {
    throw new Error(
      `调试帧 payload 长度 (${payloadLen}) 超过上限 (${NEXORA_PROTO_MAX_PAYLOAD_SIZE})`
    );
  }

  const totalLen = NEXORA_PROTO_HEADER_SIZE + payloadLen + NEXORA_PROTO_CRC_SIZE;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  buf[0] = NEXORA_PROTO_SOF_0;
  buf[1] = NEXORA_PROTO_SOF_1;
  buf[2] = version & 0xff;
  buf[3] = flags & 0xff;
  view.setUint16(4, frame.msgType & 0xffff, true);
  view.setUint16(6, frame.seq & 0xffff, true);
  view.setUint16(8, payloadLen & 0xffff, true);
  buf.set(frame.payload, NEXORA_PROTO_HEADER_SIZE);

  const crc = crc16Ccitt(buf, 2, NEXORA_PROTO_HEADER_SIZE - 2 + payloadLen);
  view.setUint16(NEXORA_PROTO_HEADER_SIZE + payloadLen, crc, true);

  return buf;
}

export type DecodeFrameResult =
  | { ok: true; frame: DecodedDebugFrame; bytesConsumed: number }
  | { ok: false; error: "incomplete" | "bad_sof" | "payload_too_large" | "bad_crc"; message: string };

export function decodeDebugFrame(bytes: Uint8Array): DecodeFrameResult {
  if (bytes.byteLength < NEXORA_PROTO_HEADER_SIZE + NEXORA_PROTO_CRC_SIZE) {
    return { ok: false, error: "incomplete", message: "缓冲区字节数不足一帧最小长度" };
  }
  if (bytes[0] !== NEXORA_PROTO_SOF_0 || bytes[1] !== NEXORA_PROTO_SOF_1) {
    return { ok: false, error: "bad_sof", message: "帧头 SOF 不匹配 (期望 0xAA 0x55)" };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = bytes[2];
  const flags = bytes[3];
  const msgType = view.getUint16(4, true);
  const seq = view.getUint16(6, true);
  const payloadLen = view.getUint16(8, true);

  if (payloadLen > NEXORA_PROTO_MAX_PAYLOAD_SIZE) {
    return {
      ok: false,
      error: "payload_too_large",
      message: `声明的 payloadLen (${payloadLen}) 超过协议上限`,
    };
  }

  const totalLen = NEXORA_PROTO_HEADER_SIZE + payloadLen + NEXORA_PROTO_CRC_SIZE;
  if (bytes.byteLength < totalLen) {
    return { ok: false, error: "incomplete", message: "帧体尚未接收完整" };
  }

  const expectedCrc = crc16Ccitt(bytes, 2, NEXORA_PROTO_HEADER_SIZE - 2 + payloadLen);
  const receivedCrc = view.getUint16(NEXORA_PROTO_HEADER_SIZE + payloadLen, true);
  if (expectedCrc !== receivedCrc) {
    return {
      ok: false,
      error: "bad_crc",
      message: `CRC16 校验失败: 期望 0x${expectedCrc.toString(16)}, 实际 0x${receivedCrc.toString(16)}`,
    };
  }

  const payload = bytes.slice(NEXORA_PROTO_HEADER_SIZE, NEXORA_PROTO_HEADER_SIZE + payloadLen);
  return {
    ok: true,
    frame: { version, flags, msgType, seq, payload, crc16: receivedCrc },
    bytesConsumed: totalLen,
  };
}

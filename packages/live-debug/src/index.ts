export {
  DebugFrameFlags,
  DebugMsgType,
  crc16Ccitt,
  decodeDebugFrame,
  encodeDebugFrame,
} from "@nexora/core-model";
export type {
  DebugFrame,
  DebugSessionState,
  DecodedDebugFrame,
  LiveDebugService,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/live-debug" as const;

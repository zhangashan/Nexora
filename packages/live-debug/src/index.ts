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

export * from "./protocol.js";
export * from "./reliability.js";
export * from "./versioning.js";
export * from "./diagnostics.js";
export * from "./jtag.js";
export * from "./liveDebugService.js";

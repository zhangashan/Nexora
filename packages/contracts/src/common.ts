import type { ProjectDiagnostic } from "@nexora/core-model";

export const CONTRACTS_VERSION = "0.1.0";

export type Unsubscribe = () => void;

export type HostErrorCode =
  | "NOT_IMPLEMENTED"
  | "HOST_UNAVAILABLE"
  | "INVALID_ARGUMENT"
  | "NOT_FOUND"
  | "BUSY"
  | "CANCELLED"
  | "UNAUTHORIZED"
  | "TOOLCHAIN_MISSING"
  | "DEVICE_MISSING"
  | "PORT_BUSY"
  | "AI_NOT_CONFIGURED"
  | "INTERNAL";

/** 跨传输可序列化的错误。message 必须可直接展示，不含内部堆栈与敏感路径。 */
export interface HostErrorInfo {
  code: HostErrorCode;
  message: string;
  diagnostics?: Diagnostic[];
}

export class HostError extends Error implements HostErrorInfo {
  readonly code: HostErrorCode;
  readonly diagnostics?: Diagnostic[];
  constructor(code: HostErrorCode, message: string, diagnostics?: Diagnostic[]) {
    super(message);
    this.name = "HostError";
    this.code = code;
    if (diagnostics) this.diagnostics = diagnostics;
  }
}

/** 在旧 ProjectDiagnostic 上补充定位信息，用于点击跳转。 */
export interface Diagnostic extends ProjectDiagnostic {
  blockId?: string;
  widgetId?: string;
  pageId?: string;
  pinId?: string;
  file?: string;
  line?: number;
  column?: number;
}

/** 二进制数据在传输层统一用 base64 字符串。 */
export type Base64 = string;

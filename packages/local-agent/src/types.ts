/**
 * Nexora Web 版 + 本地 Agent 桥接服务协议类型定义
 * 对应规划书第 16.2 节：浏览器复用核心编辑器，通过受控本地 Agent 执行编译、烧录与串口调试。
 */

export interface LocalAgentDevice {
  port: string;
  manufacturer?: string;
  product?: string;
  serialNumber?: string;
  vid?: string;
  pid?: string;
  chipGuess?: string;
  connected: boolean;
}

export interface LocalAgentHealthResponse {
  ok: true;
  status: "ok";
  version: string;
  uptimeMs: number;
  capabilities: string[];
  sseClients: number;
}

export interface LocalAgentDevicesResponse {
  ok: true;
  devices: LocalAgentDevice[];
}

export interface LocalAgentBuildRequest {
  projectId?: string;
  projectDir?: string;
  targetChip?: string;
  clean?: boolean;
  extraArgs?: string[];
}

export interface LocalAgentBuildResponse {
  ok: true;
  buildId: string;
  status: "succeeded" | "failed";
  durationMs: number;
  firmwarePath?: string;
  binarySizeBytes?: number;
  warnings: string[];
  errors: string[];
  logs: string[];
}

export interface LocalAgentFlashRequest {
  port: string;
  firmwarePath?: string;
  projectDir?: string;
  baudRate?: number;
  chip?: string;
  verify?: boolean;
}

export interface LocalAgentFlashResponse {
  ok: true;
  flashId: string;
  port: string;
  status: "succeeded" | "failed";
  durationMs: number;
  bytesWritten?: number;
  logs: string[];
}

export interface LocalAgentDebugSyncRequest {
  port?: string;
  sessionId?: string;
  operation:
    | "patch_ui"
    | "set_var"
    | "get_vars"
    | "sync_page"
    | "sync_asset"
    | "heartbeat"
    | string;
  payload: Record<string, unknown>;
}

export interface LocalAgentDebugSyncResponse {
  ok: true;
  sessionId: string;
  operation: string;
  syncedAt: string;
  deviceAck: boolean;
  result?: Record<string, unknown>;
}

export interface LocalAgentEvent {
  id: string;
  type:
    | "connected"
    | "build:progress"
    | "build:done"
    | "flash:progress"
    | "flash:done"
    | "debug:telemetry"
    | "device:changed"
    | string;
  timestamp: string;
  data: Record<string, unknown>;
}

export type LocalAgentEmitEvent = (
  type: LocalAgentEvent["type"],
  data: Record<string, unknown>
) => void;

export interface LocalAgentAdapters {
  listDevices?: () => Promise<LocalAgentDevice[]> | LocalAgentDevice[];
  buildProject?: (
    req: LocalAgentBuildRequest,
    emit: LocalAgentEmitEvent
  ) => Promise<Omit<LocalAgentBuildResponse, "ok">> | Omit<LocalAgentBuildResponse, "ok">;
  flashFirmware?: (
    req: LocalAgentFlashRequest,
    emit: LocalAgentEmitEvent
  ) => Promise<Omit<LocalAgentFlashResponse, "ok">> | Omit<LocalAgentFlashResponse, "ok">;
  syncDebug?: (
    req: LocalAgentDebugSyncRequest,
    emit: LocalAgentEmitEvent
  ) => Promise<Omit<LocalAgentDebugSyncResponse, "ok">> | Omit<LocalAgentDebugSyncResponse, "ok">;
}

export interface LocalAgentErrorPayload {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export class LocalAgentError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "LocalAgentError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface LocalAgentServerOptions {
  /** 默认绑定 127.0.0.1（禁止默认暴露到公网/局域网） */
  host?: string;
  /** 传入 0 可监听随机可用端口 */
  port?: number;
  /** 本地访问鉴权 Token，不传则启动时自动随机生成 */
  token?: string;
  /** 允许跨域访问的浏览器 Origin 白名单 */
  allowedOrigins?: Array<string | RegExp>;
  version?: string;
  maxBodyBytes?: number;
  requireAuthOnHealth?: boolean;
  /** SSE 最大并发连接数，默认 16。超限返回 429 TOO_MANY_SSE_CLIENTS。 */
  maxSseClients?: number;
  /**
   * 是否允许通过 URL 查询参数 `?token=` 鉴权 SSE。
   * 默认 false，仅接受 Authorization: Bearer 或 X-Nexora-Token。
   */
  allowQueryToken?: boolean;
  adapters?: LocalAgentAdapters;
}

export interface LocalAgentStartResult {
  host: string;
  port: number;
  baseUrl: string;
  token: string;
}

export interface LocalAgentClientOptions {
  baseUrl: string;
  token: string;
  fetchFn?: typeof fetch;
  headers?: Record<string, string>;
}

export interface LocalAgentEventSubscription {
  close: () => void;
  done: Promise<void>;
}

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  LocalAgentError,
  type LocalAgentAdapters,
  type LocalAgentBuildRequest,
  type LocalAgentDebugSyncRequest,
  type LocalAgentEmitEvent,
  type LocalAgentErrorPayload,
  type LocalAgentEvent,
  type LocalAgentFlashRequest,
  type LocalAgentHealthResponse,
  type LocalAgentServerOptions,
  type LocalAgentStartResult,
} from "./types.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 47821;
const DEFAULT_VERSION = "0.1.0";
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_ALLOWED_ORIGINS: Array<string | RegExp> = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];

function safeCompareToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function isOriginAllowed(origin: string, allowlist: Array<string | RegExp>): boolean {
  return allowlist.some((rule) =>
    typeof rule === "string" ? rule === origin : rule.test(origin)
  );
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body, "utf8"));
  res.end(body);
}

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  details?: unknown
): void {
  const payload: LocalAgentErrorPayload = {
    ok: false,
    error: details !== undefined ? { code, message, details } : { code, message },
  };
  sendJson(res, status, payload);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(
          new LocalAgentError(
            413,
            "PAYLOAD_TOO_LARGE",
            `请求体超过最大限制 ${maxBytes} 字节`
          )
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("error", (err) => {
      reject(new LocalAgentError(400, "READ_ERROR", `读取请求体失败: ${err.message}`));
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(
          new LocalAgentError(
            400,
            "INVALID_JSON",
            `请求体不是合法 JSON: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    });
  });
}

function formatSseMessage(event: LocalAgentEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * 受控本地 Agent HTTP + SSE 桥接服务（基于 Node 原生 node:http，零额外依赖）。
 */
export class LocalAgentServer {
  private readonly host: string;
  private readonly configuredPort: number;
  private readonly token: string;
  private readonly allowedOrigins: Array<string | RegExp>;
  private readonly version: string;
  private readonly maxBodyBytes: number;
  private readonly requireAuthOnHealth: boolean;
  private readonly adapters: LocalAgentAdapters;
  private readonly sseClients = new Set<ServerResponse>();
  private server: Server | null = null;
  private startedAtMs = 0;
  private eventSeq = 0;
  private activePort = 0;

  constructor(options: LocalAgentServerOptions = {}) {
    this.host = options.host ?? DEFAULT_HOST;
    this.configuredPort = options.port ?? DEFAULT_PORT;
    this.token = options.token ?? randomBytes(24).toString("hex");
    this.allowedOrigins = options.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS;
    this.version = options.version ?? DEFAULT_VERSION;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.requireAuthOnHealth = options.requireAuthOnHealth ?? false;
    this.adapters = options.adapters ?? {};
  }

  getToken(): string {
    return this.token;
  }

  getAddress(): { host: string; port: number; baseUrl: string } | null {
    if (!this.server || !this.activePort) {
      return null;
    }
    return {
      host: this.host,
      port: this.activePort,
      baseUrl: `http://${this.host}:${this.activePort}`,
    };
  }

  async start(): Promise<LocalAgentStartResult> {
    if (this.server) {
      const addr = this.getAddress();
      if (addr) {
        return { ...addr, token: this.token };
      }
    }

    const server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.configuredPort, this.host, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo | null;
    if (!address) {
      server.close();
      throw new Error("无法获取 LocalAgentServer 监听端口");
    }

    this.server = server;
    this.activePort = address.port;
    this.startedAtMs = Date.now();

    return {
      host: this.host,
      port: this.activePort,
      baseUrl: `http://${this.host}:${this.activePort}`,
      token: this.token,
    };
  }

  async stop(): Promise<void> {
    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // 忽略已断开连接
      }
    }
    this.sseClients.clear();

    const server = this.server;
    this.server = null;
    this.activePort = 0;

    if (!server) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  /**
   * 向所有已连接的 SSE 客户端广播事件。
   */
  broadcastEvent(type: LocalAgentEvent["type"], data: Record<string, unknown>): LocalAgentEvent {
    this.eventSeq += 1;
    const event: LocalAgentEvent = {
      id: `evt_${this.eventSeq}`,
      type,
      timestamp: new Date().toISOString(),
      data,
    };
    const frame = formatSseMessage(event);
    for (const client of this.sseClients) {
      if (client.writableEnded || client.destroyed) {
        this.sseClients.delete(client);
        continue;
      }
      client.write(frame);
    }
    return event;
  }

  private extractToken(req: IncomingMessage, url: URL, allowQueryToken: boolean): string | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      return authHeader.slice("Bearer ".length).trim();
    }
    const customHeader = req.headers["x-nexora-token"];
    if (typeof customHeader === "string" && customHeader.trim()) {
      return customHeader.trim();
    }
    if (allowQueryToken) {
      const queryToken = url.searchParams.get("token");
      if (queryToken) {
        return queryToken.trim();
      }
    }
    return null;
  }

  private verifyAuth(req: IncomingMessage, url: URL, allowQueryToken: boolean): boolean {
    const provided = this.extractToken(req, url, allowQueryToken);
    if (!provided) {
      return false;
    }
    return safeCompareToken(provided, this.token);
  }

  private applyCors(req: IncomingMessage, res: ServerResponse): boolean {
    const origin = req.headers.origin;
    if (!origin) {
      return true;
    }
    if (!isOriginAllowed(origin, this.allowedOrigins)) {
      sendError(
        res,
        403,
        "CORS_FORBIDDEN",
        `Origin "${origin}" 不在本地 Agent CORS 白名单内`
      );
      return false;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Nexora-Token");
    res.setHeader("Vary", "Origin");
    return true;
  }

  private getCapabilities(): string[] {
    const caps = ["health", "events"];
    if (this.adapters.listDevices) caps.push("devices");
    if (this.adapters.buildProject) caps.push("build");
    if (this.adapters.flashFirmware) caps.push("flash");
    if (this.adapters.syncDebug) caps.push("debug_sync");
    return caps;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.applyCors(req, res)) {
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${this.host}:${this.activePort || this.configuredPort}`);
    const pathname = url.pathname;

    try {
      if (method === "GET" && pathname === "/health") {
        if (this.requireAuthOnHealth && !this.verifyAuth(req, url, false)) {
          sendError(res, 401, "UNAUTHORIZED", "缺少或无效的本地 Agent 访问令牌");
          return;
        }
        const payload: LocalAgentHealthResponse = {
          ok: true,
          status: "ok",
          version: this.version,
          uptimeMs: this.startedAtMs ? Date.now() - this.startedAtMs : 0,
          capabilities: this.getCapabilities(),
          sseClients: this.sseClients.size,
        };
        sendJson(res, 200, payload);
        return;
      }

      if (method === "GET" && pathname === "/events") {
        if (!this.verifyAuth(req, url, true)) {
          sendError(res, 401, "UNAUTHORIZED", "缺少或无效的本地 Agent 访问令牌");
          return;
        }
        this.handleSse(req, res);
        return;
      }

      // 其余所有受控业务端点强制要求 Token 鉴权
      if (!this.verifyAuth(req, url, false)) {
        sendError(res, 401, "UNAUTHORIZED", "缺少或无效的本地 Agent 访问令牌");
        return;
      }

      const emit: LocalAgentEmitEvent = (type, data) => {
        this.broadcastEvent(type, data);
      };

      if (method === "GET" && pathname === "/devices") {
        const devices = this.adapters.listDevices
          ? await this.adapters.listDevices()
          : [];
        sendJson(res, 200, { ok: true, devices });
        return;
      }

      if (method === "POST" && pathname === "/build") {
        const body = (await readJsonBody(req, this.maxBodyBytes)) as LocalAgentBuildRequest;
        if (
          !body ||
          typeof body !== "object" ||
          (!body.projectDir && !body.projectId)
        ) {
          throw new LocalAgentError(
            400,
            "VALIDATION_ERROR",
            "POST /build 需要提供 projectDir 或 projectId"
          );
        }
        if (!this.adapters.buildProject) {
          throw new LocalAgentError(
            501,
            "ADAPTER_NOT_CONFIGURED",
            "本地 Agent 未配置 buildProject 适配器"
          );
        }
        const result = await this.adapters.buildProject(body, emit);
        this.broadcastEvent("build:done", {
          buildId: result.buildId,
          status: result.status,
          durationMs: result.durationMs,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === "POST" && pathname === "/flash") {
        const body = (await readJsonBody(req, this.maxBodyBytes)) as LocalAgentFlashRequest;
        if (
          !body ||
          typeof body !== "object" ||
          typeof body.port !== "string" ||
          !body.port.trim() ||
          (!body.firmwarePath && !body.projectDir)
        ) {
          throw new LocalAgentError(
            400,
            "VALIDATION_ERROR",
            "POST /flash 需要提供 port 以及 firmwarePath 或 projectDir"
          );
        }
        if (!this.adapters.flashFirmware) {
          throw new LocalAgentError(
            501,
            "ADAPTER_NOT_CONFIGURED",
            "本地 Agent 未配置 flashFirmware 适配器"
          );
        }
        const result = await this.adapters.flashFirmware(body, emit);
        this.broadcastEvent("flash:done", {
          flashId: result.flashId,
          port: result.port,
          status: result.status,
          durationMs: result.durationMs,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === "POST" && pathname === "/debug/sync") {
        const body = (await readJsonBody(req, this.maxBodyBytes)) as LocalAgentDebugSyncRequest;
        if (
          !body ||
          typeof body !== "object" ||
          typeof body.operation !== "string" ||
          !body.operation.trim() ||
          !body.payload ||
          typeof body.payload !== "object"
        ) {
          throw new LocalAgentError(
            400,
            "VALIDATION_ERROR",
            "POST /debug/sync 需要提供 operation 与 payload 对象"
          );
        }
        if (!this.adapters.syncDebug) {
          throw new LocalAgentError(
            501,
            "ADAPTER_NOT_CONFIGURED",
            "本地 Agent 未配置 syncDebug 适配器"
          );
        }
        const result = await this.adapters.syncDebug(body, emit);
        this.broadcastEvent("debug:telemetry", {
          sessionId: result.sessionId,
          operation: result.operation,
          deviceAck: result.deviceAck,
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      sendError(res, 404, "NOT_FOUND", `未知端点: ${method} ${pathname}`);
    } catch (err) {
      if (err instanceof LocalAgentError) {
        sendError(res, err.status, err.code, err.message, err.details);
        return;
      }
      sendError(
        res,
        500,
        "INTERNAL_ERROR",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private handleSse(req: IncomingMessage, res: ServerResponse): void {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    this.sseClients.add(res);
    this.eventSeq += 1;
    const hello: LocalAgentEvent = {
      id: `evt_${this.eventSeq}`,
      type: "connected",
      timestamp: new Date().toISOString(),
      data: { version: this.version },
    };
    res.write(formatSseMessage(hello));

    req.on("close", () => {
      this.sseClients.delete(res);
    });
  }
}

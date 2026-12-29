import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HOST_METHODS,
  type HostDomain,
  type HostEventName,
  type HostResponse,
  type HostTransport,
  type RegisterHostDomain,
  type SecretStore,
  type Unsubscribe,
} from "@nexora/contracts";
import { createHostService, DEFAULT_DOMAINS, type HostService } from "@nexora/host-service";

export const AGENT_DEFAULTS = {
  host: "127.0.0.1",
  port: 47821,
  allowedOrigins: ["http://localhost:8602", "http://127.0.0.1:8602"],
} as const;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB（支持附带项目上下文的 AI/构建调用）
const DEFAULT_MAX_SSE_CLIENTS = 32;
const AGENT_VERSION = "0.2.0";

export interface AgentServerOptions {
  host?: string;
  port?: number;
  allowedOrigins?: ReadonlyArray<string | RegExp>;
  /** 可选 Bearer Token；提供时所有业务接口与事件流均校验 */
  token?: string;
  maxBodyBytes?: number;
  maxSseClients?: number;
  /** 注入已有 HostService（测试或自定义嵌入）；不传时自动创建 */
  hostService?: HostService;
  /** 自动创建 HostService 时的目录路径 */
  paths?: { dataDir: string; buildCacheDir: string };
  domains?: RegisterHostDomain[];
  secretStore?: SecretStore;
}

export interface AgentStartResult {
  host: string;
  port: number;
  baseUrl: string;
  token?: string;
}

export interface AgentServer {
  start(): Promise<AgentStartResult>;
  stop(): Promise<void>;
  getHostService(): HostService | null;
}

function normalizeHostName(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(normalizeHostName(host));
}

function parseHostHeader(hostHeader: string): { hostname: string; port: number | null } | null {
  const raw = hostHeader.trim();
  if (!raw) return null;
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end <= 1) return null;
    const hostname = raw.slice(1, end);
    const rest = raw.slice(end + 1);
    if (!rest) return { hostname, port: null };
    if (!rest.startsWith(":")) return null;
    const port = Number(rest.slice(1));
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { hostname, port };
  }
  const colon = raw.lastIndexOf(":");
  if (colon === -1 || raw.indexOf(":") !== colon) {
    return { hostname: raw, port: null };
  }
  const hostname = raw.slice(0, colon);
  const port = Number(raw.slice(colon + 1));
  if (!hostname || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { hostname, port };
}

function isOriginAllowed(origin: string, allowlist: ReadonlyArray<string | RegExp>): boolean {
  return allowlist.some((rule) => (typeof rule === "string" ? rule === origin : rule.test(origin)));
}

function safeCompareToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body, "utf8"));
  res.end(body);
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        req.destroy();
        fail(Object.assign(new Error(`请求体超过上限 ${maxBytes} 字节`), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", (err) => fail(err));
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error("请求体不是合法 JSON"), { statusCode: 400 }));
      }
    });
  });
}

function defaultAgentPaths(): { dataDir: string; buildCacheDir: string } {
  const base = path.join(os.homedir(), ".nexora");
  return {
    dataDir: path.join(base, "data"),
    buildCacheDir: path.join(base, "build-cache"),
  };
}

function isValidHostDomain(domain: string): domain is HostDomain {
  return Object.prototype.hasOwnProperty.call(HOST_METHODS, domain);
}

/**
 * 创建 Nexora 本地代理服务（仅监听 127.0.0.1 / 回环地址），
 * 允许 http://localhost:8602 CORS，并将 host-service 的所有域方法与事件流桥接为 HTTP + SSE。
 */
export function createAgentServer(options: AgentServerOptions = {}): AgentServer {
  const bindHost = options.host ?? AGENT_DEFAULTS.host;
  if (!isLoopbackHost(bindHost)) {
    throw new Error(`Nexora Agent 仅允许绑定回环地址（127.0.0.1 / ::1 / localhost），已拒绝 "${bindHost}"`);
  }

  const bindPort = options.port ?? AGENT_DEFAULTS.port;
  const allowedOrigins: ReadonlyArray<string | RegExp> = options.allowedOrigins ?? AGENT_DEFAULTS.allowedOrigins;
  const expectedToken = options.token;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const maxSseClients = options.maxSseClients ?? DEFAULT_MAX_SSE_CLIENTS;

  let hostService: HostService | null = options.hostService ?? null;
  const ownsHostService = !options.hostService;
  let server: Server | null = null;
  let unsubHostEvents: Unsubscribe | null = null;
  const sseClients = new Set<ServerResponse>();
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let listeningPort = bindPort;

  const applyCors = (req: IncomingMessage, res: ServerResponse): boolean => {
    const origin = req.headers.origin;
    res.setHeader("Vary", "Origin");
    if (!origin) return true;
    if (!isOriginAllowed(origin, allowedOrigins)) {
      sendJson(res, 403, {
        ok: false,
        error: { code: "UNAUTHORIZED", message: `不允许的 Origin：${origin}` },
      });
      return false;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Nexora-Token");
    res.setHeader("Access-Control-Max-Age", "600");
    return true;
  };

  const checkAuth = (req: IncomingMessage, url: URL): boolean => {
    if (!expectedToken) return true;
    const authHeader = req.headers.authorization;
    let provided = "";
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      provided = authHeader.slice(7).trim();
    } else if (typeof req.headers["x-nexora-token"] === "string") {
      provided = req.headers["x-nexora-token"].trim();
    } else {
      provided = url.searchParams.get("token") ?? "";
    }
    return Boolean(provided) && safeCompareToken(provided, expectedToken);
  };

  const broadcastEvent = (event: HostEventName, payload: unknown): void => {
    if (sseClients.size === 0) return;
    const frame = `event: host\ndata: ${JSON.stringify({ event, payload })}\n\n`;
    for (const client of [...sseClients]) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 1. Host 头校验，防止 DNS Rebinding
    const hostHeader = req.headers.host;
    if (hostHeader) {
      const parsedHost = parseHostHeader(hostHeader);
      if (!parsedHost || !isLoopbackHost(parsedHost.hostname)) {
        sendJson(res, 403, {
          ok: false,
          error: { code: "UNAUTHORIZED", message: "非法 Host 请求头" },
        });
        return;
      }
    }

    // 2. CORS 与预检
    if (!applyCors(req, res)) return;
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${bindHost}:${listeningPort}`);
    const pathname = url.pathname;

    // 3. 健康检查
    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        status: "ok",
        version: AGENT_VERSION,
        host: bindHost,
        port: listeningPort,
        domains: Object.keys(HOST_METHODS),
      });
      return;
    }

    // 4. 可选 Token 鉴权
    if (!checkAuth(req, url)) {
      sendJson(res, 401, {
        ok: false,
        error: { code: "UNAUTHORIZED", message: "缺少或无效的访问令牌" },
      });
      return;
    }

    const svc = hostService;
    if (!svc) {
      sendJson(res, 503, {
        ok: false,
        error: { code: "HOST_UNAVAILABLE", message: "本地服务尚未就绪" },
      });
      return;
    }

    // 5. SSE 事件流：GET /events
    if (req.method === "GET" && pathname === "/events") {
      if (sseClients.size >= maxSseClients) {
        sendJson(res, 429, {
          ok: false,
          error: { code: "BUSY", message: "事件流连接数已达上限" },
        });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, version: AGENT_VERSION })}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    // 6. 统一域调用：POST /invoke { domain, method, req? }
    if (req.method === "POST" && pathname === "/invoke") {
      let body: unknown;
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 400;
        sendJson(res, status, {
          ok: false,
          error: { code: "INVALID_ARGUMENT", message: err instanceof Error ? err.message : "无效请求体" },
        });
        return;
      }
      const payload = body as { domain?: unknown; method?: unknown; req?: unknown };
      if (typeof payload?.domain !== "string" || typeof payload?.method !== "string") {
        sendJson(res, 400, {
          ok: false,
          error: { code: "INVALID_ARGUMENT", message: "请求体必须包含 domain 与 method 字段" },
        });
        return;
      }
      if (!isValidHostDomain(payload.domain)) {
        sendJson(res, 200, {
          ok: false,
          error: { code: "INVALID_ARGUMENT", message: `未知的服务域：${payload.domain}` },
        } satisfies HostResponse);
        return;
      }
      const response = await svc.invoke(payload.domain, payload.method, payload.req);
      sendJson(res, 200, response);
      return;
    }

    // 7. REST 风格别名：POST /api/:domain/:method
    const apiMatch = /^\/api\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)$/.exec(pathname);
    if (req.method === "POST" && apiMatch) {
      const domain = apiMatch[1];
      const method = apiMatch[2];
      let body: unknown;
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode ?? 400;
        sendJson(res, status, {
          ok: false,
          error: { code: "INVALID_ARGUMENT", message: err instanceof Error ? err.message : "无效请求体" },
        });
        return;
      }
      if (!isValidHostDomain(domain)) {
        sendJson(res, 200, {
          ok: false,
          error: { code: "INVALID_ARGUMENT", message: `未知的服务域：${domain}` },
        } satisfies HostResponse);
        return;
      }
      const response = await svc.invoke(domain, method, body);
      sendJson(res, 200, response);
      return;
    }

    sendJson(res, 404, {
      ok: false,
      error: { code: "NOT_FOUND", message: `未知接口：${req.method} ${pathname}` },
    });
  };

  return {
    async start(): Promise<AgentStartResult> {
      if (server) {
        const addr = server.address() as AddressInfo;
        return {
          host: bindHost,
          port: addr.port,
          baseUrl: `http://${bindHost}:${addr.port}`,
          ...(expectedToken ? { token: expectedToken } : {}),
        };
      }
      if (!hostService) {
        hostService = await createHostService(
          options.paths ?? defaultAgentPaths(),
          options.domains ?? DEFAULT_DOMAINS,
          options.secretStore ? { secretStore: options.secretStore } : {}
        );
      }
      unsubHostEvents = hostService.subscribe(broadcastEvent);
      server = createServer((req, res) => {
        void handleRequest(req, res).catch(() => {
          if (!res.headersSent) {
            sendJson(res, 500, {
              ok: false,
              error: { code: "INTERNAL", message: "本地代理内部错误" },
            });
          } else {
            res.end();
          }
        });
      });

      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(bindPort, bindHost, () => {
          server!.off("error", reject);
          resolve();
        });
      });

      const addr = server.address() as AddressInfo;
      listeningPort = addr.port;
      keepaliveTimer = setInterval(() => {
        for (const client of [...sseClients]) {
          try {
            client.write(": keepalive\n\n");
          } catch {
            sseClients.delete(client);
          }
        }
      }, 25000);
      keepaliveTimer.unref?.();

      return {
        host: bindHost,
        port: listeningPort,
        baseUrl: `http://${bindHost}:${listeningPort}`,
        ...(expectedToken ? { token: expectedToken } : {}),
      };
    },

    async stop(): Promise<void> {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      for (const client of [...sseClients]) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();

      if (unsubHostEvents) {
        unsubHostEvents();
        unsubHostEvents = null;
      }

      if (server) {
        const current = server;
        server = null;
        await new Promise<void>((resolve) => {
          current.close(() => resolve());
        });
      }

      if (ownsHostService && hostService) {
        const currentSvc = hostService;
        hostService = null;
        await currentSvc.dispose();
      }
    },

    getHostService(): HostService | null {
      return hostService;
    },
  };
}

export async function startAgentServer(options: AgentServerOptions = {}): Promise<{
  server: AgentServer;
  info: AgentStartResult;
}> {
  const server = createAgentServer(options);
  const info = await server.start();
  return { server, info };
}

export interface HttpHostTransportOptions {
  baseUrl?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  EventSourceImpl?: typeof EventSource;
}

/**
 * 供浏览器前端连接本地 Agent 的 HostTransport 实现，可直接传给 createHostClient()。
 */
export function createHttpHostTransport(options: HttpHostTransportOptions = {}): HostTransport {
  const baseUrl = (options.baseUrl ?? `http://${AGENT_DEFAULTS.host}:${AGENT_DEFAULTS.port}`).replace(/\/+$/, "");
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const EventSourceCtor = options.EventSourceImpl ?? (globalThis as { EventSource?: typeof EventSource }).EventSource;
  const listeners = new Set<(event: HostEventName, payload: unknown) => void>();
  let eventSource: EventSource | null = null;
  let available = true;
  let disposed = false;

  const ensureEventSource = () => {
    if (disposed || eventSource || !EventSourceCtor) return;
    const url = options.token
      ? `${baseUrl}/events?token=${encodeURIComponent(options.token)}`
      : `${baseUrl}/events`;
    eventSource = new EventSourceCtor(url);
    eventSource.addEventListener("host", (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as { event?: HostEventName; payload?: unknown };
        if (!parsed.event) return;
        for (const fn of [...listeners]) fn(parsed.event, parsed.payload);
      } catch {
        // 忽略格式异常的事件帧
      }
    });
  };

  return {
    kind: "http",
    isAvailable: () => !disposed && available,
    async invoke(domain: HostDomain, method: string, req?: unknown): Promise<HostResponse> {
      if (disposed) {
        return { ok: false, error: { code: "HOST_UNAVAILABLE", message: "本地代理连接已关闭" } };
      }
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (options.token) headers.Authorization = `Bearer ${options.token}`;
      try {
        const res = await fetchFn(`${baseUrl}/invoke`, {
          method: "POST",
          headers,
          body: JSON.stringify({ domain, method, req }),
        });
        const json = (await res.json()) as HostResponse;
        available = true;
        return json;
      } catch (err) {
        available = false;
        return {
          ok: false,
          error: {
            code: "HOST_UNAVAILABLE",
            message: `连接本地代理失败：${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
    },
    subscribe(listener: (event: HostEventName, payload: unknown) => void): Unsubscribe {
      listeners.add(listener);
      ensureEventSource();
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      disposed = true;
      listeners.clear();
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    },
  };
}

// 直接通过 node / tsx 运行时启动本地代理
const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const port = process.env.NEXORA_AGENT_PORT ? Number(process.env.NEXORA_AGENT_PORT) : AGENT_DEFAULTS.port;
  const token = process.env.NEXORA_AGENT_TOKEN || undefined;
  void startAgentServer({ host: AGENT_DEFAULTS.host, port, token }).then(({ server, info }) => {
    console.log(`[nexora-agent] listening on ${info.baseUrl}`);
    const shutdown = () => {
      void server.stop().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

/**
 * 本地回环 HTTP 模拟服务（OpenAI 兼容 / Anthropic / Ollama）
 *
 * 仅在 Node / Electron 主进程环境按需通过动态 import("node:http") 加载，
 * 使用变量形式的模块标识符，避免浏览器 / 渲染进程打包器静态解析 node:http。
 * 监听 127.0.0.1:0（由操作系统分配临时端口），以真实分块（chunked）方式逐段写出并带小延迟，
 * 从而在真实 TCP/HTTP 栈上验证增量流式传输。
 */

export interface LoopbackRequestRecord {
  method: string;
  path: string;
  scenario: string;
  hasAuthorization: boolean;
  hasAnthropicKey: boolean;
  model?: string;
  stream?: boolean;
}

export interface AiLoopbackServer {
  /** 形如 http://127.0.0.1:<port> */
  origin: string;
  port: number;
  requests: LoopbackRequestRecord[];
  close(): Promise<void>;
}

export interface AiLoopbackServerOptions {
  /** 相邻流式分块之间的延迟（毫秒），默认 25 */
  chunkDelayMs?: number;
  /** 慢速场景在返回响应头之前的延迟（毫秒），默认 5000 */
  slowDelayMs?: number;
}

export const LOOPBACK_OPENAI_CHUNKS = ["你好，", "我是 ", "Nexora ", "本地回环模型。"] as const;
export const LOOPBACK_ANTHROPIC_CHUNKS = ["Anthropic ", "回环", "流式", "响应"] as const;
export const LOOPBACK_OLLAMA_CHUNKS = ["Ollama ", "本地", "NDJSON", "流"] as const;

export const LOOPBACK_PATCH_OBJECT = {
  id: "patch_loopback_rpm",
  title: "回环回归：新增转速变量",
  description: "通过真实 HTTP SSE 返回的 nexora-patch",
  actions: [
    {
      type: "logic.add_variable",
      variable: {
        id: "var_loopback_rpm",
        name: "loopback_rpm",
        cSymbol: "g_loopback_rpm",
        type: "int32",
        scope: "global",
        initialValue: 800,
        persistent: false,
        debugWatch: true,
      },
    },
  ],
} as const;

export function buildLoopbackPatchMarkdown(): string {
  return [
    "已根据当前工程生成修复补丁，请在预览中确认后应用。",
    "```nexora-patch",
    JSON.stringify(LOOPBACK_PATCH_OBJECT, null, 2),
    "```",
  ].join("\n");
}

type Scenario = "ok" | "slow" | "unauthorized" | "ratelimit" | "patch";

interface MinimalIncomingMessage {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
}

interface MinimalServerResponse {
  statusCode: number;
  writableEnded: boolean;
  destroyed: boolean;
  setHeader(name: string, value: string): unknown;
  write(chunk: string): boolean;
  end(chunk?: string): unknown;
  flushHeaders?(): void;
  on(event: "close", listener: () => void): unknown;
}

interface MinimalServer {
  listen(port: number, host: string, cb: () => void): unknown;
  address(): { port: number } | string | null;
  close(cb: (err?: Error) => void): unknown;
  closeAllConnections?(): void;
  on(event: "error", listener: (err: Error) => void): unknown;
}

function detectScenario(model: string | undefined, authHeader: string | undefined): Scenario {
  const m = (model ?? "").toLowerCase();
  const a = (authHeader ?? "").toLowerCase();
  if (m.includes("slow")) return "slow";
  if (m.includes("unauthorized") || a.includes("invalid")) return "unauthorized";
  if (m.includes("ratelimit") || m.includes("rate-limit") || a.includes("ratelimit")) return "ratelimit";
  if (m.includes("patch")) return "patch";
  return "ok";
}

function splitIntoChunks(text: string, parts: number): string[] {
  const size = Math.max(1, Math.ceil(text.length / parts));
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    out.push(text.slice(i, i + size));
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startAiLoopbackServer(
  options: AiLoopbackServerOptions = {}
): Promise<AiLoopbackServer> {
  const chunkDelayMs = options.chunkDelayMs ?? 25;
  const slowDelayMs = options.slowDelayMs ?? 5000;
  const moduleId = "node:http";
  const http = (await import(/* @vite-ignore */ moduleId)) as {
    createServer(
      handler: (req: MinimalIncomingMessage, res: MinimalServerResponse) => void
    ): MinimalServer;
  };

  const requests: LoopbackRequestRecord[] = [];
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  let closed = false;

  const delayed = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        resolve();
      }, ms);
      pendingTimers.add(t);
    });

  const readBody = (req: MinimalIncomingMessage): Promise<string> =>
    new Promise((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        let total = 0;
        for (const c of chunks) total += c.byteLength;
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        resolve(new TextDecoder().decode(merged));
      });
      req.on("error", reject);
    });

  const sendJson = (res: MinimalServerResponse, status: number, body: unknown): void => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body));
  };

  const sendError = (res: MinimalServerResponse, scenario: Scenario, protocol: string): void => {
    if (scenario === "unauthorized") {
      sendJson(res, 401, {
        error:
          protocol === "ollama"
            ? "unauthorized"
            : { message: "Invalid API key provided (loopback 401)", type: "authentication_error" },
      });
      return;
    }
    sendJson(res, 429, {
      error: { message: "Rate limit exceeded, please retry later (loopback 429)", type: "rate_limit_error" },
    });
  };

  const streamChunks = async (
    res: MinimalServerResponse,
    contentType: string,
    chunks: string[]
  ): Promise<void> => {
    res.statusCode = 200;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Transfer-Encoding", "chunked");
    res.flushHeaders?.();
    for (const chunk of chunks) {
      if (closed || res.destroyed || res.writableEnded) return;
      res.write(chunk);
      await delayed(chunkDelayMs);
    }
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  };

  const sse = (payload: unknown, event?: string): string =>
    (event ? `event: ${event}\n` : "") + `data: ${JSON.stringify(payload)}\n\n`;

  const handler = (req: MinimalIncomingMessage, res: MinimalServerResponse): void => {
    void (async () => {
      const method = req.method ?? "GET";
      const path = (req.url ?? "/").split("?")[0];
      const raw = method === "GET" ? "" : await readBody(req);
      let body: Record<string, unknown> = {};
      if (raw.trim()) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = {};
        }
      }
      const auth = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : undefined;
      const anthropicKey = typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined;
      const model = typeof body.model === "string" ? body.model : undefined;
      const scenario = detectScenario(model, auth ?? anthropicKey);

      requests.push({
        method,
        path,
        scenario,
        hasAuthorization: Boolean(auth),
        hasAnthropicKey: Boolean(anthropicKey),
        model,
        stream: typeof body.stream === "boolean" ? body.stream : undefined,
      });

      if (method === "GET" && path === "/v1/models") {
        if (scenario === "unauthorized" || scenario === "ratelimit") {
          sendError(res, scenario, "openai_compatible");
          return;
        }
        sendJson(res, 200, {
          object: "list",
          data: [
            { id: "loopback-gpt", object: "model" },
            { id: "loopback-patch", object: "model" },
          ],
        });
        return;
      }

      if (method === "POST" && path === "/v1/chat/completions") {
        if (scenario === "unauthorized" || scenario === "ratelimit") {
          sendError(res, scenario, "openai_compatible");
          return;
        }
        if (scenario === "slow") {
          await delayed(slowDelayMs);
          if (closed || res.destroyed) return;
        }
        if (body.stream !== true) {
          sendJson(res, 200, {
            choices: [{ message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
          });
          return;
        }
        const pieces =
          scenario === "patch"
            ? splitIntoChunks(buildLoopbackPatchMarkdown(), 4)
            : [...LOOPBACK_OPENAI_CHUNKS];
        const frames = pieces.map((text) =>
          sse({ choices: [{ delta: { content: text }, finish_reason: null }] })
        );
        frames.push(sse({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 7, total_tokens: 16 } }));
        frames.push("data: [DONE]\n\n");
        await streamChunks(res, "text/event-stream; charset=utf-8", frames);
        return;
      }

      if (method === "POST" && path === "/v1/messages") {
        if (scenario === "unauthorized" || scenario === "ratelimit") {
          sendError(res, scenario, "anthropic");
          return;
        }
        if (scenario === "slow") {
          await delayed(slowDelayMs);
          if (closed || res.destroyed) return;
        }
        if (body.stream !== true) {
          sendJson(res, 200, {
            id: "msg_loopback",
            model: model ?? "loopback-claude",
            content: [{ type: "text", text: "pong" }],
            stop_reason: "end_turn",
          });
          return;
        }
        const frames: string[] = [
          sse({ type: "message_start", message: { usage: { input_tokens: 11 } } }, "message_start"),
          sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start"),
          ...LOOPBACK_ANTHROPIC_CHUNKS.map((text) =>
            sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, "content_block_delta")
          ),
          sse({ type: "content_block_stop", index: 0 }, "content_block_stop"),
          sse({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 6 } }, "message_delta"),
          sse({ type: "message_stop" }, "message_stop"),
        ];
        await streamChunks(res, "text/event-stream; charset=utf-8", frames);
        return;
      }

      if (method === "GET" && path === "/api/tags") {
        sendJson(res, 200, {
          models: [
            { name: "mimo-v2.6:latest", model: "mimo-v2.6:latest" },
            { name: "loopback-coder:latest", model: "loopback-coder:latest" },
          ],
        });
        return;
      }

      if (method === "POST" && path === "/api/chat") {
        if (scenario === "unauthorized" || scenario === "ratelimit") {
          sendError(res, scenario, "ollama");
          return;
        }
        if (scenario === "slow") {
          await delayed(slowDelayMs);
          if (closed || res.destroyed) return;
        }
        if (body.stream === false) {
          sendJson(res, 200, {
            model,
            message: { role: "assistant", content: "pong" },
            done: true,
            done_reason: "stop",
          });
          return;
        }
        const lines = LOOPBACK_OLLAMA_CHUNKS.map(
          (text) => JSON.stringify({ model, message: { role: "assistant", content: text }, done: false }) + "\n"
        );
        lines.push(
          JSON.stringify({
            model,
            message: { role: "assistant", content: "" },
            done: true,
            done_reason: "stop",
            prompt_eval_count: 8,
            eval_count: 5,
          }) + "\n"
        );
        await streamChunks(res, "application/x-ndjson", lines);
        return;
      }

      sendJson(res, 404, { error: { message: `loopback: no route for ${method} ${path}` } });
    })().catch((err: unknown) => {
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 500, { error: { message: err instanceof Error ? err.message : String(err) } });
      }
    });
  };

  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("无法获取本地回环服务端口");
  }
  const port = addr.port;

  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    requests,
    async close() {
      closed = true;
      for (const t of pendingTimers) clearTimeout(t);
      pendingTimers.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/** 供测试使用的短暂等待 */
export async function loopbackSleep(ms: number): Promise<void> {
  await sleep(ms);
}

import {
  LocalAgentError,
  type LocalAgentBuildRequest,
  type LocalAgentBuildResponse,
  type LocalAgentClientOptions,
  type LocalAgentDebugSyncRequest,
  type LocalAgentDebugSyncResponse,
  type LocalAgentDevice,
  type LocalAgentDevicesResponse,
  type LocalAgentErrorPayload,
  type LocalAgentEvent,
  type LocalAgentEventSubscription,
  type LocalAgentFlashRequest,
  type LocalAgentFlashResponse,
  type LocalAgentHealthResponse,
} from "./types.js";

/**
 * 浏览器端 / Web 版 LocalAgentClient
 * 零 Node 依赖，仅使用标准 fetch 与 ReadableStream，供 Web 版把编译、烧录和串口调试转发到本地 Agent。
 */
export class LocalAgentClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;
  private readonly extraHeaders: Record<string, string>;

  constructor(options: LocalAgentClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.extraHeaders = options.headers ?? {};
  }

  private async requestJson<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...this.extraHeaders,
      Authorization: `Bearer ${this.token}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new LocalAgentError(
        0,
        "NETWORK_ERROR",
        `连接本地 Agent 失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errPayload = parsed as Partial<LocalAgentErrorPayload> | null;
      throw new LocalAgentError(
        res.status,
        errPayload?.error?.code ?? "HTTP_ERROR",
        errPayload?.error?.message ?? `本地 Agent 返回 HTTP ${res.status}`,
        errPayload?.error?.details
      );
    }

    return parsed as T;
  }

  async health(): Promise<LocalAgentHealthResponse> {
    return this.requestJson<LocalAgentHealthResponse>("GET", "/health");
  }

  async listDevices(): Promise<LocalAgentDevice[]> {
    const res = await this.requestJson<LocalAgentDevicesResponse>("GET", "/devices");
    return res.devices;
  }

  async build(req: LocalAgentBuildRequest): Promise<LocalAgentBuildResponse> {
    return this.requestJson<LocalAgentBuildResponse>("POST", "/build", req);
  }

  async flash(req: LocalAgentFlashRequest): Promise<LocalAgentFlashResponse> {
    return this.requestJson<LocalAgentFlashResponse>("POST", "/flash", req);
  }

  async syncDebug(req: LocalAgentDebugSyncRequest): Promise<LocalAgentDebugSyncResponse> {
    return this.requestJson<LocalAgentDebugSyncResponse>("POST", "/debug/sync", req);
  }

  /**
   * 订阅本地 Agent SSE 事件流（兼容浏览器与 Node fetch ReadableStream）。
   */
  subscribeEvents(
    onEvent: (event: LocalAgentEvent) => void,
    options?: { signal?: AbortSignal; onError?: (err: Error) => void }
  ): LocalAgentEventSubscription {
    const controller = new AbortController();
    const externalSignal = options?.signal;
    const abortFromExternal = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", abortFromExternal, { once: true });
      }
    }

    const done = (async () => {
      try {
        const res = await this.fetchFn(`${this.baseUrl}/events`, {
          method: "GET",
          headers: {
            ...this.extraHeaders,
            Authorization: `Bearer ${this.token}`,
            Accept: "text/event-stream",
          },
          signal: controller.signal,
        });

        if (!res.ok) {
          throw new LocalAgentError(
            res.status,
            "SSE_CONNECT_FAILED",
            `订阅 SSE 事件失败: HTTP ${res.status}`
          );
        }

        if (!res.body) {
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (true) {
          const { value, done: streamDone } = await reader.read();
          if (streamDone) break;
          buffer += decoder.decode(value, { stream: true });

          let splitIdx = buffer.indexOf("\n\n");
          while (splitIdx !== -1) {
            const rawBlock = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            const dataLines = rawBlock
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice("data:".length).trim());
            if (dataLines.length > 0) {
              try {
                const parsed = JSON.parse(dataLines.join("\n")) as LocalAgentEvent;
                onEvent(parsed);
              } catch {
                // 忽略非 JSON 心跳或注释行
              }
            }
            splitIdx = buffer.indexOf("\n\n");
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        const error = err instanceof Error ? err : new Error(String(err));
        options?.onError?.(error);
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener("abort", abortFromExternal);
        }
      }
    })();

    return {
      close: () => controller.abort(),
      done,
    };
  }
}

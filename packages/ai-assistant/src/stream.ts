import { redactUpstreamErrorText } from "./secrets.js";

/**
 * 零依赖原生流式解析器（SSE 与 NDJSON）及超时控制辅助函数
 */

export interface SseFrame {
  event?: string;
  data: string;
}

/**
 * 逐帧解析 Server-Sent Events (text/event-stream) 字节流。
 * 兼容 CRLF 与 LF 换行，支持多行 data: 拼接及跨 chunk 边界缓冲。
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<SseFrame, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const flushBlock = (block: string): SseFrame | null => {
    const lines = block.split(/\r?\n/);
    let eventName: string | undefined;
    const dataLines: string[] = [];

    for (const rawLine of lines) {
      if (!rawLine || rawLine.startsWith(":")) {
        continue;
      }
      const colonIdx = rawLine.indexOf(":");
      const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : rawLine.slice(colonIdx + 1);
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
      if (field === "event") {
        eventName = value;
      } else if (field === "data") {
        dataLines.push(value);
      }
    }

    if (dataLines.length === 0 && !eventName) {
      return null;
    }
    return {
      event: eventName,
      data: dataLines.join("\n"),
    };
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepMatch: RegExpExecArray | null;
      const sepRegex = /\r?\n\r?\n/;
      while ((sepMatch = sepRegex.exec(buffer)) !== null) {
        const block = buffer.slice(0, sepMatch.index);
        buffer = buffer.slice(sepMatch.index + sepMatch[0].length);
        const frame = flushBlock(block);
        if (frame) {
          yield frame;
        }
      }
    }

    buffer += decoder.decode();
    const trailing = buffer.trim();
    if (trailing.length > 0) {
      const frame = flushBlock(trailing);
      if (frame) {
        yield frame;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * 逐行解析 NDJSON (application/x-ndjson) 字节流（主要用于本地 Ollama /api/chat）。
 */
export async function* parseNdjsonStream<T = Record<string, unknown>>(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<T, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);
        if (line.length > 0) {
          yield JSON.parse(line) as T;
        }
        newlineIdx = buffer.indexOf("\n");
      }
    }

    buffer += decoder.decode();
    const trailing = buffer.trim();
    if (trailing.length > 0) {
      yield JSON.parse(trailing) as T;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface TimeoutAbortHandle {
  signal: AbortSignal;
  cleanup: () => void;
}

/**
 * 合并外部 AbortSignal 与超时定时器，确保请求超时后可靠释放连接。
 */
export function createTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): TimeoutAbortHandle {
  const controller = new AbortController();
  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason ?? new Error("请求已取消"));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? new Error("请求已取消"));
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new Error(`AI 请求超时 (${timeoutMs}ms)`));
  }, Math.max(1000, timeoutMs));

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

/**
 * 规范化 Base URL（去除末尾斜杠）。
 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

/**
 * 读取 HTTP 错误响应体摘要，避免抛出空洞状态码。
 * 返回前统一脱敏服务端可能回显的 API Key、Token 等凭据。
 */
export async function readHttpErrorDetail(
  response: Response,
  knownSecrets: readonly string[] = []
): Promise<string> {
  const redact = (value: string): string => redactUpstreamErrorText(value, knownSecrets);
  const fallback = (): string =>
    redact(`HTTP ${response.status} ${response.statusText}`.trim());
  try {
    const raw = await response.text();
    if (!raw.trim()) {
      return fallback();
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const errObj = parsed.error as Record<string, unknown> | string | undefined;
      if (typeof errObj === "string" && errObj.trim()) {
        return `HTTP ${response.status}: ${redact(errObj)}`;
      }
      if (errObj && typeof errObj === "object" && typeof errObj.message === "string") {
        const errorType =
          typeof errObj.type === "string" && errObj.type.trim()
            ? ` [${redact(errObj.type)}]`
            : "";
        return `HTTP ${response.status}${errorType}: ${redact(errObj.message)}`;
      }
      if (typeof parsed.message === "string") {
        return `HTTP ${response.status}: ${redact(parsed.message)}`;
      }
      // 结构化解析后逐字段脱敏，避免非字符串或嵌套的凭据字段被遗漏
      return `HTTP ${response.status}: ${redact(JSON.stringify(redactErrorJson(parsed, knownSecrets))).slice(0, 300)}`;
    } catch {
      // 非 JSON 错误体直接截取文本
    }
    // 必须先脱敏再截断，避免截断后的部分密钥无法被识别
    return `HTTP ${response.status}: ${redact(raw).slice(0, 300)}`;
  } catch {
    return fallback();
  }
}

const SENSITIVE_ERROR_FIELD =
  /(?:authorization|api[-_]?key|token|secret|password|cookie|credential)/i;

function redactErrorJson(value: unknown, knownSecrets: readonly string[]): unknown {
  if (typeof value === "string") return redactUpstreamErrorText(value, knownSecrets);
  if (Array.isArray(value)) return value.map((v) => redactErrorJson(v, knownSecrets));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      const safe =
        SENSITIVE_ERROR_FIELD.test(key) && val !== null && val !== undefined
          ? "[REDACTED_API_KEY]"
          : redactErrorJson(val, knownSecrets);
      Object.defineProperty(out, key, {
        value: safe,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

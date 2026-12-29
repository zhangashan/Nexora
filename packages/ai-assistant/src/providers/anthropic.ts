import { collectProviderSecrets, withProviderSecurity } from "./security.js";
import type {
  AiConnectivityTestResult,
  AnthropicProfile,
} from "@nexora/core-model";
import {
  createTimeoutSignal,
  normalizeBaseUrl,
  parseSseStream,
  readHttpErrorDetail,
} from "../stream.js";
import type {
  AiChatRequestOptions,
  AiConnectivityProbeOptions,
  AiProviderAdapter,
  AiStreamEvent,
  AiToolCallChunk,
} from "./types.js";

function buildHeaders(
  profile: AnthropicProfile,
  apiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": profile.anthropicVersion || "2023-06-01",
    ...(profile.customHeaders ?? {}),
  };
  if (apiKey && apiKey.trim().length > 0) {
    headers["x-api-key"] = apiKey.trim();
  }
  return headers;
}

function buildMessagesEndpoint(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized.endsWith("/v1")) {
    return `${normalized}/messages`;
  }
  return `${normalized}/v1/messages`;
}

const baseAdapter: AiProviderAdapter<AnthropicProfile> = {
  protocol: "anthropic",

  async *streamChat(
    options: Omit<AiChatRequestOptions, "profile"> & { profile: AnthropicProfile }
  ): AsyncGenerator<AiStreamEvent, void, unknown> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const inference = {
      ...options.profile.inference,
      ...(options.inferenceOverride ?? {}),
    };

    const systemParts: string[] = [];
    const baseSystem = options.systemPrompt ?? inference.systemPrompt;
    if (baseSystem && baseSystem.trim().length > 0) {
      systemParts.push(baseSystem.trim());
    }

    const wireMessages: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const msg of options.messages) {
      if (msg.role === "system") {
        systemParts.push(msg.content);
      } else {
        wireMessages.push({ role: msg.role, content: msg.content });
      }
    }

    const timeout = createTimeoutSignal(inference.timeoutMs, options.signal);
    const url = buildMessagesEndpoint(options.profile.baseUrl);

    const payload: Record<string, unknown> = {
      model: options.profile.model,
      max_tokens: inference.maxTokens,
      temperature: inference.temperature,
      top_p: inference.topP,
      messages: wireMessages,
      stream: true,
    };
    if (systemParts.length > 0) {
      payload.system = systemParts.join("\n\n");
    }

    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(options.profile, options.apiKey),
        body: JSON.stringify(payload),
        signal: timeout.signal,
      });

      if (!response.ok) {
        const detail = await readHttpErrorDetail(response, collectProviderSecrets(options));
        yield { type: "error", error: detail, code: `HTTP_${response.status}` };
        return;
      }

      if (!response.body) {
        const json = (await response.json()) as {
          content?: Array<{ type: string; text?: string }>;
          stop_reason?: string;
        };
        const text = (json.content ?? [])
          .filter((b) => b.type === "text" && typeof b.text === "string")
          .map((b) => b.text)
          .join("");
        if (text) {
          yield { type: "delta", text };
        }
        yield {
          type: "done",
          finishReason: json.stop_reason,
          fullText: text,
          toolCalls: [],
        };
        return;
      }

      let fullText = "";
      let finishReason: string | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      const toolCallsByIndex = new Map<number, AiToolCallChunk>();

      for await (const frame of parseSseStream(response.body)) {
        const data = frame.data.trim();
        if (!data) continue;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }

        const eventType = frame.event ?? (typeof parsed.type === "string" ? parsed.type : "");

        if (eventType === "error") {
          const errObj = parsed.error as { type?: string; message?: string } | undefined;
          yield {
            type: "error",
            error: errObj?.message ?? "Anthropic 流式响应返回错误",
            code: errObj?.type ?? "ANTHROPIC_STREAM_ERROR",
          };
          return;
        }

        if (eventType === "message_start") {
          const msg = parsed.message as { usage?: { input_tokens?: number } } | undefined;
          if (msg?.usage?.input_tokens !== undefined) {
            promptTokens = msg.usage.input_tokens;
          }
        } else if (eventType === "content_block_start") {
          const idx = typeof parsed.index === "number" ? parsed.index : 0;
          const block = parsed.content_block as
            | { type?: string; id?: string; name?: string; text?: string }
            | undefined;
          if (block?.type === "tool_use") {
            toolCallsByIndex.set(idx, {
              id: block.id ?? `tool_${idx}`,
              name: block.name ?? "",
              argumentsJson: "",
            });
          } else if (block?.type === "text" && block.text) {
            fullText += block.text;
            yield { type: "delta", text: block.text };
          }
        } else if (eventType === "content_block_delta") {
          const idx = typeof parsed.index === "number" ? parsed.index : 0;
          const delta = parsed.delta as
            | { type?: string; text?: string; partial_json?: string }
            | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
            fullText += delta.text;
            yield { type: "delta", text: delta.text };
          } else if (delta?.type === "input_json_delta" && typeof delta.partial_json === "string") {
            const existing = toolCallsByIndex.get(idx);
            if (existing) {
              existing.argumentsJson += delta.partial_json;
            }
          }
        } else if (eventType === "message_delta") {
          const delta = parsed.delta as { stop_reason?: string } | undefined;
          if (delta?.stop_reason) {
            finishReason = delta.stop_reason;
          }
          const usage = parsed.usage as { output_tokens?: number } | undefined;
          if (usage?.output_tokens !== undefined) {
            completionTokens = usage.output_tokens;
          }
        } else if (eventType === "message_stop") {
          break;
        }
      }

      if (promptTokens !== undefined || completionTokens !== undefined) {
        yield {
          type: "usage",
          usage: {
            promptTokens,
            completionTokens,
            totalTokens: (promptTokens ?? 0) + (completionTokens ?? 0),
          },
        };
      }

      const toolCalls = Array.from(toolCallsByIndex.values());
      for (const tc of toolCalls) {
        yield { type: "tool_call", toolCall: tc };
      }

      yield {
        type: "done",
        finishReason,
        fullText,
        toolCalls,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      yield { type: "error", error: message, code: "NETWORK_ERROR" };
    } finally {
      timeout.cleanup();
    }
  },

  async testConnection(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: AnthropicProfile }
  ): Promise<AiConnectivityTestResult> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const startedAt = performance.now();
    const testedAt = new Date().toISOString();
    const timeout = createTimeoutSignal(
      Math.min(options.profile.inference.timeoutMs, 15000),
      options.signal
    );

    try {
      const url = buildMessagesEndpoint(options.profile.baseUrl);
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(options.profile, options.apiKey),
        body: JSON.stringify({
          model: options.profile.model,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        }),
        signal: timeout.signal,
      });

      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      if (response.ok) {
        let resolvedModel = options.profile.model;
        try {
          const json = (await response.json()) as { model?: string };
          if (typeof json.model === "string" && json.model.length > 0) {
            resolvedModel = json.model;
          }
        } catch {
          // 忽略非 JSON 响应体
        }
        return {
          profileId: options.profile.id,
          ok: true,
          latencyMs,
          resolvedModel,
          testedAt,
        };
      }

      const detail = await readHttpErrorDetail(response, collectProviderSecrets(options));
      return {
        profileId: options.profile.id,
        ok: false,
        latencyMs,
        errorCode: `HTTP_${response.status}`,
        errorMessage: detail,
        testedAt,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      return {
        profileId: options.profile.id,
        ok: false,
        latencyMs,
        errorCode: "NETWORK_ERROR",
        errorMessage: err instanceof Error ? err.message : String(err),
        testedAt,
      };
    } finally {
      timeout.cleanup();
    }
  },
};

export const anthropicAdapter = withProviderSecurity(baseAdapter);

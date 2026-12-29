import { collectProviderSecrets, withProviderSecurity } from "./security.js";
import {
  DEFAULT_OLLAMA_BASE_URL,
  type AiConnectivityTestResult,
  type OllamaProfile,
} from "@nexora/core-model";
import {
  createTimeoutSignal,
  normalizeBaseUrl,
  parseNdjsonStream,
  readHttpErrorDetail,
} from "../stream.js";
import type {
  AiChatRequestOptions,
  AiConnectivityProbeOptions,
  AiProviderAdapter,
  AiStreamEvent,
  AiToolCallChunk,
} from "./types.js";

function buildHeaders(profile: OllamaProfile): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(profile.customHeaders ?? {}),
  };
}

function getOllamaBaseUrl(profile: OllamaProfile): string {
  return normalizeBaseUrl(profile.baseUrl || DEFAULT_OLLAMA_BASE_URL);
}

interface OllamaChatChunk {
  model?: string;
  message?: {
    role?: string;
    content?: string;
    tool_calls?: Array<{
      function?: {
        name?: string;
        arguments?: Record<string, unknown> | string;
      };
    }>;
  };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

const baseAdapter: AiProviderAdapter<OllamaProfile> = {
  protocol: "ollama",

  async listModels(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: OllamaProfile }
  ): Promise<string[]> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const timeout = createTimeoutSignal(
      Math.min(options.profile.inference.timeoutMs, 15000),
      options.signal
    );
    const url = `${getOllamaBaseUrl(options.profile)}/api/tags`;

    try {
      const response = await fetchFn(url, {
        method: "GET",
        headers: buildHeaders(options.profile),
        signal: timeout.signal,
      });
      if (!response.ok) {
        throw new Error(await readHttpErrorDetail(response, collectProviderSecrets(options)));
      }
      const json = (await response.json()) as {
        models?: Array<{ name?: string; model?: string }>;
      };
      return (json.models ?? [])
        .map((m) => m.name ?? m.model)
        .filter((name): name is string => typeof name === "string" && name.length > 0);
    } finally {
      timeout.cleanup();
    }
  },

  async *streamChat(
    options: Omit<AiChatRequestOptions, "profile"> & { profile: OllamaProfile }
  ): AsyncGenerator<AiStreamEvent, void, unknown> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const inference = {
      ...options.profile.inference,
      ...(options.inferenceOverride ?? {}),
    };
    const effectiveSystemPrompt = options.systemPrompt ?? inference.systemPrompt;

    const wireMessages: Array<{ role: string; content: string }> = [];
    if (effectiveSystemPrompt && effectiveSystemPrompt.trim().length > 0) {
      wireMessages.push({ role: "system", content: effectiveSystemPrompt });
    }
    for (const msg of options.messages) {
      wireMessages.push({ role: msg.role, content: msg.content });
    }

    const timeout = createTimeoutSignal(inference.timeoutMs, options.signal);
    const url = `${getOllamaBaseUrl(options.profile)}/api/chat`;

    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(options.profile),
        body: JSON.stringify({
          model: options.profile.model,
          messages: wireMessages,
          stream: true,
          options: {
            temperature: inference.temperature,
            top_p: inference.topP,
            num_predict: inference.maxTokens,
          },
        }),
        signal: timeout.signal,
      });

      if (!response.ok) {
        const detail = await readHttpErrorDetail(response, collectProviderSecrets(options));
        yield { type: "error", error: detail, code: `HTTP_${response.status}` };
        return;
      }

      if (!response.body) {
        const json = (await response.json()) as OllamaChatChunk;
        const text = json.message?.content ?? "";
        if (text) {
          yield { type: "delta", text };
        }
        yield {
          type: "done",
          finishReason: json.done_reason ?? "stop",
          fullText: text,
          toolCalls: [],
        };
        return;
      }

      let fullText = "";
      let finishReason: string | undefined;
      const toolCalls: AiToolCallChunk[] = [];

      for await (const chunk of parseNdjsonStream<OllamaChatChunk>(response.body)) {
        if (chunk.error) {
          yield { type: "error", error: chunk.error, code: "OLLAMA_ERROR" };
          return;
        }

        const content = chunk.message?.content;
        if (typeof content === "string" && content.length > 0) {
          fullText += content;
          yield { type: "delta", text: content };
        }

        if (Array.isArray(chunk.message?.tool_calls)) {
          chunk.message.tool_calls.forEach((tc, idx) => {
            const rawArgs = tc.function?.arguments;
            const argsJson =
              typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
            const toolCall: AiToolCallChunk = {
              id: `ollama_tool_${toolCalls.length + idx}`,
              name: tc.function?.name ?? "",
              argumentsJson: argsJson,
            };
            toolCalls.push(toolCall);
          });
        }

        if (chunk.done) {
          finishReason = chunk.done_reason ?? "stop";
          if (chunk.prompt_eval_count !== undefined || chunk.eval_count !== undefined) {
            yield {
              type: "usage",
              usage: {
                promptTokens: chunk.prompt_eval_count,
                completionTokens: chunk.eval_count,
                totalTokens: (chunk.prompt_eval_count ?? 0) + (chunk.eval_count ?? 0),
              },
            };
          }
          break;
        }
      }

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
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: OllamaProfile }
  ): Promise<AiConnectivityTestResult> {
    const startedAt = performance.now();
    const testedAt = new Date().toISOString();

    try {
      const availableModels = await this.listModels!(options);
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      const matched = availableModels.find(
        (m) => m === options.profile.model || m.startsWith(`${options.profile.model}:`)
      );

      if (availableModels.length > 0 && !matched) {
        return {
          profileId: options.profile.id,
          ok: false,
          latencyMs,
          availableModels,
          errorCode: "MODEL_NOT_FOUND",
          errorMessage: `本地 Ollama 已连接，但未找到模型 "${options.profile.model}"（可用模型: ${availableModels.join(", ")}）`,
          testedAt,
        };
      }

      return {
        profileId: options.profile.id,
        ok: true,
        latencyMs,
        resolvedModel: matched ?? options.profile.model,
        availableModels,
        testedAt,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      return {
        profileId: options.profile.id,
        ok: false,
        latencyMs,
        errorCode: "OLLAMA_UNREACHABLE",
        errorMessage: err instanceof Error ? err.message : String(err),
        testedAt,
      };
    }
  },
};

export const ollamaAdapter = withProviderSecurity(baseAdapter);

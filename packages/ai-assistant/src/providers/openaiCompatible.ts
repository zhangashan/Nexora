import { collectProviderSecrets, withProviderSecurity } from "./security.js";
import type {
  AiConnectivityTestResult,
  OpenAiCompatibleProfile,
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
  profile: OpenAiCompatibleProfile,
  apiKey?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(profile.customHeaders ?? {}),
  };
  if (apiKey && apiKey.trim().length > 0) {
    headers["Authorization"] = `Bearer ${apiKey.trim()}`;
  }
  if (profile.organization && profile.organization.trim().length > 0) {
    headers["OpenAI-Organization"] = profile.organization.trim();
  }
  return headers;
}

function buildEndpoint(baseUrl: string, suffix: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return `${normalized}${suffix}`;
}

const baseAdapter: AiProviderAdapter<OpenAiCompatibleProfile> = {
  protocol: "openai_compatible",

  async *streamChat(
    options: Omit<AiChatRequestOptions, "profile"> & { profile: OpenAiCompatibleProfile }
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
    const url = buildEndpoint(options.profile.baseUrl, "/chat/completions");

    try {
      const response = await fetchFn(url, {
        method: "POST",
        headers: buildHeaders(options.profile, options.apiKey),
        body: JSON.stringify({
          model: options.profile.model,
          messages: wireMessages,
          temperature: inference.temperature,
          max_tokens: inference.maxTokens,
          top_p: inference.topP,
          stream: true,
        }),
        signal: timeout.signal,
      });

      if (!response.ok) {
        const detail = await readHttpErrorDetail(response, collectProviderSecrets(options));
        yield { type: "error", error: detail, code: `HTTP_${response.status}` };
        return;
      }

      if (!response.body) {
        // 兼容部分网关在非流式回退下返回 JSON
        const json = (await response.json()) as {
          choices?: Array<{
            message?: { content?: string };
            finish_reason?: string;
          }>;
        };
        const text = json.choices?.[0]?.message?.content ?? "";
        if (text) {
          yield { type: "delta", text };
        }
        yield {
          type: "done",
          finishReason: json.choices?.[0]?.finish_reason,
          fullText: text,
          toolCalls: [],
        };
        return;
      }

      let fullText = "";
      let finishReason: string | undefined;
      const toolCallsByIndex = new Map<number, AiToolCallChunk>();

      for await (const frame of parseSseStream(response.body)) {
        const data = frame.data.trim();
        if (!data) continue;
        if (data === "[DONE]") {
          break;
        }

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }

        const usage = parsed.usage as
          | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
          | undefined;
        if (usage) {
          yield {
            type: "usage",
            usage: {
              promptTokens: usage.prompt_tokens,
              completionTokens: usage.completion_tokens,
              totalTokens: usage.total_tokens,
            },
          };
        }

        const choices = parsed.choices as
          | Array<{
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
              finish_reason?: string | null;
            }>
          | undefined;

        const choice = choices?.[0];
        if (!choice) continue;

        if (choice.finish_reason) {
          finishReason = choice.finish_reason;
        }

        const deltaText = choice.delta?.content;
        if (typeof deltaText === "string" && deltaText.length > 0) {
          fullText += deltaText;
          yield { type: "delta", text: deltaText };
        }

        const deltaTools = choice.delta?.tool_calls;
        if (Array.isArray(deltaTools)) {
          for (const tc of deltaTools) {
            const idx = tc.index ?? 0;
            const existing = toolCallsByIndex.get(idx) ?? {
              id: tc.id ?? `tool_${idx}`,
              name: "",
              argumentsJson: "",
            };
            if (tc.id) existing.id = tc.id;
            if (tc.function?.name) existing.name += tc.function.name;
            if (tc.function?.arguments) existing.argumentsJson += tc.function.arguments;
            toolCallsByIndex.set(idx, existing);
          }
        }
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

  async listModels(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: OpenAiCompatibleProfile }
  ): Promise<string[]> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const timeout = createTimeoutSignal(options.profile.inference.timeoutMs, options.signal);
    const url = buildEndpoint(options.profile.baseUrl, "/models");

    try {
      const response = await fetchFn(url, {
        method: "GET",
        headers: buildHeaders(options.profile, options.apiKey),
        signal: timeout.signal,
      });
      if (!response.ok) {
        throw new Error(await readHttpErrorDetail(response, collectProviderSecrets(options)));
      }
      const json = (await response.json()) as { data?: Array<{ id?: string }> };
      return (json.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
    } finally {
      timeout.cleanup();
    }
  },

  async testConnection(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: OpenAiCompatibleProfile }
  ): Promise<AiConnectivityTestResult> {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const startedAt = performance.now();
    const testedAt = new Date().toISOString();
    const timeout = createTimeoutSignal(
      Math.min(options.profile.inference.timeoutMs, 15000),
      options.signal
    );

    try {
      const modelsUrl = buildEndpoint(options.profile.baseUrl, "/models");
      const modelsResp = await fetchFn(modelsUrl, {
        method: "GET",
        headers: buildHeaders(options.profile, options.apiKey),
        signal: timeout.signal,
      });

      if (modelsResp.ok) {
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        let availableModels: string[] = [];
        try {
          const json = (await modelsResp.json()) as { data?: Array<{ id?: string }> };
          availableModels = (json.data ?? [])
            .map((m) => m.id)
            .filter((id): id is string => typeof id === "string" && id.length > 0);
        } catch {
          // 部分自建网关 /models 返回非标准体但 200 OK
        }
        return {
          profileId: options.profile.id,
          ok: true,
          latencyMs,
          resolvedModel: options.profile.model,
          availableModels: availableModels.length > 0 ? availableModels : undefined,
          testedAt,
        };
      }

      // 若网关不支持 /models (404/405/501)，回退到最小 chat/completions 探测
      if (modelsResp.status === 404 || modelsResp.status === 405 || modelsResp.status === 501) {
        const chatUrl = buildEndpoint(options.profile.baseUrl, "/chat/completions");
        const chatResp = await fetchFn(chatUrl, {
          method: "POST",
          headers: buildHeaders(options.profile, options.apiKey),
          body: JSON.stringify({
            model: options.profile.model,
            messages: [{ role: "user", content: "ping" }],
            max_tokens: 1,
            stream: false,
          }),
          signal: timeout.signal,
        });
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        if (chatResp.ok) {
          return {
            profileId: options.profile.id,
            ok: true,
            latencyMs,
            resolvedModel: options.profile.model,
            testedAt,
          };
        }
        const detail = await readHttpErrorDetail(chatResp, collectProviderSecrets(options));
        return {
          profileId: options.profile.id,
          ok: false,
          latencyMs,
          errorCode: `HTTP_${chatResp.status}`,
          errorMessage: detail,
          testedAt,
        };
      }

      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      const detail = await readHttpErrorDetail(modelsResp, collectProviderSecrets(options));
      return {
        profileId: options.profile.id,
        ok: false,
        latencyMs,
        errorCode: `HTTP_${modelsResp.status}`,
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

export const openAiCompatibleAdapter = withProviderSecurity(baseAdapter);

import {
  validateAiProviderProfile,
  type AiProviderProfile,
} from "@nexora/core-model";
import { redactUpstreamErrorText } from "../secrets.js";
import type {
  AiChatRequestOptions,
  AiConnectivityProbeOptions,
  AiProviderAdapter,
  AiStreamEvent,
} from "./types.js";

export class AiProviderError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "AiProviderError";
    this.code = code;
  }
}

type RequestOptions = {
  profile: AiProviderProfile;
  apiKey?: string;
};

/** 收集本次请求携带的 API Key 与敏感自定义请求头，用于错误脱敏。 */
export function collectProviderSecrets(options: RequestOptions): string[] {
  const secrets = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed) return;
    secrets.add(trimmed);
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) secrets.add(encoded);
  };
  add(options.apiKey);
  for (const [name, value] of Object.entries(options.profile.customHeaders ?? {})) {
    if (/auth|key|token|secret|cookie|password|credential/i.test(name)) {
      add(value);
      if (typeof value === "string") {
        const scheme = /^(?:Bearer|Basic)\s+(.+)$/i.exec(value.trim());
        if (scheme) add(scheme[1]);
      }
    }
  }
  return Array.from(secrets);
}

function checkProfile(profile: AiProviderProfile): { code: string; message: string } | null {
  const validation = validateAiProviderProfile(profile);
  if (validation.valid) return null;
  return {
    code: validation.errors.some((e) => e.field === "baseUrl")
      ? "INVALID_BASE_URL"
      : "INVALID_PROFILE",
    message: `AI 配置校验失败: ${validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ")}`,
  };
}

/**
 * 统一在发送请求前校验配置（包括 baseUrl 传输安全），并对所有返回或抛出的错误脱敏。
 */
export function withProviderSecurity<T extends AiProviderProfile>(
  adapter: AiProviderAdapter<T>
): AiProviderAdapter<T> {
  type Probe = Omit<AiConnectivityProbeOptions, "profile"> & { profile: T };
  type Chat = Omit<AiChatRequestOptions, "profile"> & { profile: T };

  const safeText = (options: RequestOptions, value: unknown): string => {
    let text: string;
    try {
      text =
        typeof value === "string"
          ? value
          : value instanceof Error
            ? value.message
            : typeof value === "object" && value !== null
              ? JSON.stringify(value)
              : String(value);
    } catch {
      text = "未知的 AI 服务错误";
    }
    return redactUpstreamErrorText(text, collectProviderSecrets(options));
  };

  const secure: AiProviderAdapter<T> = {
    protocol: adapter.protocol,

    async *streamChat(options: Chat): AsyncGenerator<AiStreamEvent, void, unknown> {
      const invalid = checkProfile(options.profile);
      if (invalid) {
        yield { type: "error", error: safeText(options, invalid.message), code: invalid.code };
        return;
      }
      try {
        for await (const event of adapter.streamChat.call(adapter, options)) {
          if (event.type === "error") {
            yield {
              ...event,
              error: safeText(options, event.error),
              ...(event.code !== undefined ? { code: safeText(options, event.code) } : {}),
            };
          } else {
            yield event;
          }
        }
      } catch (err) {
        throw new AiProviderError(
          safeText(options, err),
          err instanceof AiProviderError ? err.code : undefined
        );
      }
    },

    async testConnection(options: Probe) {
      const invalid = checkProfile(options.profile);
      if (invalid) {
        return {
          profileId: options.profile.id,
          ok: false,
          latencyMs: 0,
          errorCode: invalid.code,
          errorMessage: safeText(options, invalid.message),
          testedAt: new Date().toISOString(),
        };
      }
      try {
        const result = await adapter.testConnection.call(adapter, options);
        if (result.errorMessage === undefined) return result;
        return { ...result, errorMessage: safeText(options, result.errorMessage) };
      } catch (err) {
        return {
          profileId: options.profile.id,
          ok: false,
          latencyMs: 0,
          errorCode: "NETWORK_ERROR",
          errorMessage: safeText(options, err),
          testedAt: new Date().toISOString(),
        };
      }
    },
  };

  if (adapter.listModels) {
    secure.listModels = async (options: Probe): Promise<string[]> => {
      const invalid = checkProfile(options.profile);
      if (invalid) {
        throw new AiProviderError(safeText(options, invalid.message), invalid.code);
      }
      try {
        return await adapter.listModels!.call(adapter, options);
      } catch (err) {
        throw new AiProviderError(
          safeText(options, err),
          err instanceof AiProviderError ? err.code : undefined
        );
      }
    };
  }

  return secure;
}

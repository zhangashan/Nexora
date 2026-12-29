import { createObjectId, isValidObjectId, type AiProfileId } from "./ids.js";

/**
 * AI 大模型提供商与自定义 API 配置类型定义
 * 安全原则：本类型严禁保存明文 apiKey；密钥仅通过 Electron main 进程 safeStorage 按 secretRef 存储。
 */

export const AI_PROVIDER_PROTOCOLS = [
  "openai_compatible",
  "anthropic",
  "ollama",
] as const;

export type AiProviderProtocol = (typeof AI_PROVIDER_PROTOCOLS)[number];

export interface AiInferenceParams {
  temperature: number;
  maxTokens: number;
  topP: number;
  timeoutMs: number;
  systemPrompt?: string;
}

export interface AiProviderProfileBase {
  id: AiProfileId;
  name: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  /**
   * 是否显式允许向非回环地址使用明文 http:// 传输（默认 false）。
   * 仅应在用户信任的内网环境中启用；启用后 API Key 可能以明文传输。
   */
  allowInsecureHttp?: boolean;
  model: string;
  isDefault: boolean;
  /**
   * 指向 Electron safeStorage / 本机安全凭据库的引用键（如 "nexora.ai.key.ai_profile_xxx"）。
   * Ollama 本地部署通常无需密钥，可省略。
   */
  secretRef?: string;
  /** 仅用于前端展示是否已配置密钥的派生状态，非持久化明文 */
  hasApiKey?: boolean;
  customHeaders?: Record<string, string>;
  inference: AiInferenceParams;
  createdAt: string;
  updatedAt: string;
}

export interface OpenAiCompatibleProfile extends AiProviderProfileBase {
  protocol: "openai_compatible";
  organization?: string;
}

export interface AnthropicProfile extends AiProviderProfileBase {
  protocol: "anthropic";
  anthropicVersion: string;
}

export interface OllamaProfile extends AiProviderProfileBase {
  protocol: "ollama";
  availableModels?: string[];
}

export type AiProviderProfile =
  | OpenAiCompatibleProfile
  | AnthropicProfile
  | OllamaProfile;

export interface AiConnectivityTestResult {
  profileId: AiProfileId;
  ok: boolean;
  latencyMs: number;
  resolvedModel?: string;
  availableModels?: string[];
  errorCode?: string;
  errorMessage?: string;
  testedAt: string;
}

export const DEFAULT_AI_INFERENCE_PARAMS: AiInferenceParams = {
  temperature: 0.2,
  maxTokens: 4096,
  topP: 0.95,
  timeoutMs: 60000,
};

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";

export function createAiProviderProfile(input: {
  id?: AiProfileId;
  name: string;
  protocol: AiProviderProtocol;
  baseUrl?: string;
  allowInsecureHttp?: boolean;
  model: string;
  isDefault?: boolean;
  secretRef?: string;
  organization?: string;
  anthropicVersion?: string;
  customHeaders?: Record<string, string>;
  inference?: Partial<AiInferenceParams>;
}): AiProviderProfile {
  const now = new Date().toISOString();
  const id = input.id ?? createObjectId("ai_profile", input.name);
  const inference: AiInferenceParams = {
    ...DEFAULT_AI_INFERENCE_PARAMS,
    ...(input.inference ?? {}),
  };

  if (input.protocol === "anthropic") {
    return {
      id,
      name: input.name,
      protocol: "anthropic",
      baseUrl: input.baseUrl ?? "https://api.anthropic.com",
      model: input.model,
      isDefault: input.isDefault ?? false,
      secretRef: input.secretRef ?? `nexora.ai.key.${id}`,
      anthropicVersion: input.anthropicVersion ?? "2023-06-01",
      ...(input.allowInsecureHttp !== undefined ? { allowInsecureHttp: input.allowInsecureHttp } : {}),
      customHeaders: input.customHeaders,
      inference,
      createdAt: now,
      updatedAt: now,
    };
  }

  if (input.protocol === "ollama") {
    return {
      id,
      name: input.name,
      protocol: "ollama",
      baseUrl: input.baseUrl ?? DEFAULT_OLLAMA_BASE_URL,
      model: input.model,
      isDefault: input.isDefault ?? false,
      ...(input.allowInsecureHttp !== undefined ? { allowInsecureHttp: input.allowInsecureHttp } : {}),
      customHeaders: input.customHeaders,
      inference,
      createdAt: now,
      updatedAt: now,
    };
  }

  return {
    id,
    name: input.name,
    protocol: "openai_compatible",
    baseUrl: input.baseUrl ?? "https://api.openai.com/v1",
    model: input.model,
    isDefault: input.isDefault ?? false,
    secretRef: input.secretRef ?? `nexora.ai.key.${id}`,
    organization: input.organization,
    ...(input.allowInsecureHttp !== undefined ? { allowInsecureHttp: input.allowInsecureHttp } : {}),
    customHeaders: input.customHeaders,
    inference,
    createdAt: now,
    updatedAt: now,
  };
}

export interface AiProfileValidationError {
  field: string;
  message: string;
}

const AI_LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * 校验 AI 服务地址。远程地址默认必须使用 https://，仅回环地址或显式允许时可使用 http://。
 * 返回 null 表示校验通过。
 */
export function getAiBaseUrlValidationError(
  baseUrl: unknown,
  allowInsecureHttp?: unknown
): string | null {
  const invalid = "baseUrl 必须为合法的 http:// 或 https:// 地址";
  if (typeof baseUrl !== "string") return invalid;
  const value = baseUrl.trim();
  if (!/^https?:\/\/[^/\\]/i.test(value)) return invalid;
  // 避免反斜杠、空白和控制字符导致不同 URL 解析器对主机名产生歧义
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return invalid;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    return invalid;
  }
  if (
    url.protocol === "http:" &&
    !AI_LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) &&
    allowInsecureHttp !== true
  ) {
    return "baseUrl 指向远程地址时必须使用 https://；如确需在受信任的内网使用明文 http://，请显式设置 allowInsecureHttp: true";
  }
  return null;
}

/**
 * 校验 AI Profile 元数据合法性，并严格拒绝携带明文 apiKey 的对象。
 */
export function validateAiProviderProfile(
  profile: unknown
): { valid: boolean; errors: AiProfileValidationError[] } {
  const errors: AiProfileValidationError[] = [];
  if (!profile || typeof profile !== "object") {
    return { valid: false, errors: [{ field: "profile", message: "AI 配置必须为对象" }] };
  }
  const obj = profile as Record<string, unknown>;

  // 安全红线：严禁在元数据对象中包含明文 apiKey / token 字段
  if ("apiKey" in obj && obj.apiKey !== undefined && obj.apiKey !== "") {
    errors.push({
      field: "apiKey",
      message: "安全违规：AiProviderProfile 严禁包含明文 apiKey，请通过安全 IPC 通道存储并仅保留 secretRef",
    });
  }

  if (typeof obj.id !== "string" || !isValidObjectId(obj.id, "ai_profile")) {
    errors.push({ field: "id", message: "id 必须为合法的 ai_profile_* 对象 ID" });
  }
  if (typeof obj.name !== "string" || obj.name.trim().length === 0) {
    errors.push({ field: "name", message: "配置名称不能为空" });
  }
  if (
    typeof obj.protocol !== "string" ||
    !(AI_PROVIDER_PROTOCOLS as readonly string[]).includes(obj.protocol)
  ) {
    errors.push({ field: "protocol", message: "不支持的 AI 提供商协议类型" });
  }
  const baseUrlError = getAiBaseUrlValidationError(obj.baseUrl, obj.allowInsecureHttp);
  if (baseUrlError) {
    errors.push({ field: "baseUrl", message: baseUrlError });
  }
  if (obj.allowInsecureHttp !== undefined && typeof obj.allowInsecureHttp !== "boolean") {
    errors.push({ field: "allowInsecureHttp", message: "allowInsecureHttp 必须为布尔值" });
  }
  if (typeof obj.model !== "string" || obj.model.trim().length === 0) {
    errors.push({ field: "model", message: "model 名称不能为空" });
  }

  const inf = obj.inference as Record<string, unknown> | undefined;
  if (!inf || typeof inf !== "object") {
    errors.push({ field: "inference", message: "缺少 inference 推理参数" });
  } else {
    if (typeof inf.temperature !== "number" || inf.temperature < 0 || inf.temperature > 2) {
      errors.push({ field: "inference.temperature", message: "temperature 须在 0~2 之间" });
    }
    if (typeof inf.maxTokens !== "number" || !Number.isInteger(inf.maxTokens) || inf.maxTokens <= 0) {
      errors.push({ field: "inference.maxTokens", message: "maxTokens 须为正整数" });
    }
    if (typeof inf.topP !== "number" || inf.topP <= 0 || inf.topP > 1) {
      errors.push({ field: "inference.topP", message: "topP 须在 (0, 1] 范围内" });
    }
    if (typeof inf.timeoutMs !== "number" || inf.timeoutMs < 1000) {
      errors.push({ field: "inference.timeoutMs", message: "timeoutMs 须不少于 1000 毫秒" });
    }
  }

  if (obj.protocol === "anthropic") {
    if (typeof obj.anthropicVersion !== "string" || obj.anthropicVersion.trim().length === 0) {
      errors.push({ field: "anthropicVersion", message: "Anthropic 协议必须提供 anthropicVersion" });
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * 持久化前清理任何意外混入的明文密钥字段（防御性净化）。
 */
export function sanitizeAiProfileForStorage<T extends AiProviderProfile>(profile: T): T {
  const clone = structuredClone(profile) as T & Record<string, unknown>;
  delete clone.apiKey;
  delete clone.rawApiKey;
  delete clone.secret;
  if ("allowInsecureHttp" in clone && clone.allowInsecureHttp !== undefined) {
    clone.allowInsecureHttp = clone.allowInsecureHttp === true;
  }
  return clone;
}

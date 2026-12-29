import {
  DEFAULT_OLLAMA_BASE_URL,
  createAiProviderProfile,
  createObjectId,
  sanitizeAiProfileForStorage,
  validateAiProviderProfile,
  type AiConnectivityTestResult,
  type AiProfileId,
  type AiProviderConfigService,
  type AiProviderProfile,
  type AiProviderProtocol,
  type NexoraElectronApi,
} from "@nexora/core-model";
import { getProviderAdapter, type AiChatRequestOptions, type AiStreamEvent, type FetchLike } from "./providers/index.js";
import { InMemorySecretStore, type AiSecretStore } from "./secrets.js";

export interface AiProviderPreset {
  id: string;
  label: string;
  protocol: AiProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  requiresApiKey: boolean;
  anthropicVersion?: string;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI 官方",
    protocol: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    requiresApiKey: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai_compatible",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    requiresApiKey: true,
  },
  {
    id: "qwen",
    label: "通义千问 (DashScope)",
    protocol: "openai_compatible",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    requiresApiKey: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    protocol: "openai_compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    requiresApiKey: true,
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
    requiresApiKey: true,
    anthropicVersion: "2023-06-01",
  },
  {
    id: "ollama",
    label: "本地 Ollama",
    protocol: "ollama",
    baseUrl: DEFAULT_OLLAMA_BASE_URL,
    defaultModel: "mimo-v2.6",
    requiresApiKey: false,
  },
] as const;

export interface AiProfileStorageAdapter {
  loadProfiles(): Promise<AiProviderProfile[]>;
  saveProfiles(profiles: AiProviderProfile[]): Promise<void>;
}

export class InMemoryProfileStorage implements AiProfileStorageAdapter {
  private profiles: AiProviderProfile[] = [];

  constructor(initialProfiles: AiProviderProfile[] = []) {
    this.profiles = initialProfiles.map((p) => sanitizeAiProfileForStorage(p));
  }

  async loadProfiles(): Promise<AiProviderProfile[]> {
    return structuredClone(this.profiles);
  }

  async saveProfiles(profiles: AiProviderProfile[]): Promise<void> {
    this.profiles = profiles.map((p) => sanitizeAiProfileForStorage(p));
  }
}

export interface DefaultAiProviderConfigServiceOptions {
  profileStorage?: AiProfileStorageAdapter;
  secretStore?: AiSecretStore;
  fetchImpl?: FetchLike;
}

/**
 * 标准 AI 模型配置管理服务实现（满足 @nexora/core-model 的 AiProviderConfigService 契约）。
 * - 管理多配置方案（新增/更新/删除/复制/切换默认）
 * - 强制校验与净化元数据，严禁明文 API Key 进入持久化配置
 * - 集成三类协议连通性探测与模型列表拉取
 */
export class DefaultAiProviderConfigService implements AiProviderConfigService {
  private readonly profileStorage: AiProfileStorageAdapter;
  private readonly secretStore: AiSecretStore;
  private readonly fetchImpl?: FetchLike;

  constructor(options: DefaultAiProviderConfigServiceOptions = {}) {
    this.profileStorage = options.profileStorage ?? new InMemoryProfileStorage();
    this.secretStore = options.secretStore ?? new InMemorySecretStore();
    this.fetchImpl = options.fetchImpl;
  }

  async listProfiles(): Promise<AiProviderProfile[]> {
    const profiles = await this.profileStorage.loadProfiles();
    const enriched: AiProviderProfile[] = [];
    for (const profile of profiles) {
      const sanitized = sanitizeAiProfileForStorage(profile);
      const hasApiKey = await this.secretStore.hasSecret(sanitized.id);
      enriched.push({ ...sanitized, hasApiKey });
    }
    return enriched;
  }

  async getProfile(profileId: AiProfileId): Promise<AiProviderProfile | null> {
    const profiles = await this.listProfiles();
    return profiles.find((p) => p.id === profileId) ?? null;
  }

  async getDefaultProfile(): Promise<AiProviderProfile | null> {
    const profiles = await this.listProfiles();
    return profiles.find((p) => p.isDefault) ?? profiles[0] ?? null;
  }

  async saveProfile(profile: AiProviderProfile): Promise<AiProviderProfile> {
    // 严格先校验原对象（含明文 apiKey 拦截），再净化后落盘
    const validation = validateAiProviderProfile(profile);
    if (!validation.valid) {
      const detail = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
      throw new Error(`AI 配置校验失败: ${detail}`);
    }

    const sanitized = sanitizeAiProfileForStorage(profile);
    sanitized.updatedAt = new Date().toISOString();

    const profiles = await this.profileStorage.loadProfiles();
    const idx = profiles.findIndex((p) => p.id === sanitized.id);

    if (sanitized.isDefault) {
      for (const p of profiles) {
        if (p.id !== sanitized.id) {
          p.isDefault = false;
        }
      }
    } else if (profiles.length === 0) {
      sanitized.isDefault = true;
    }

    if (idx === -1) {
      profiles.push(sanitized);
    } else {
      profiles[idx] = sanitized;
    }

    await this.profileStorage.saveProfiles(profiles);
    const hasApiKey = await this.secretStore.hasSecret(sanitized.id);
    return { ...structuredClone(sanitized), hasApiKey };
  }

  async deleteProfile(profileId: AiProfileId): Promise<void> {
    const profiles = await this.profileStorage.loadProfiles();
    const filtered = profiles.filter((p) => p.id !== profileId);
    if (filtered.length > 0 && !filtered.some((p) => p.isDefault)) {
      filtered[0].isDefault = true;
    }
    await this.profileStorage.saveProfiles(filtered);
    await this.secretStore.deleteSecret(profileId);
  }

  async setDefaultProfile(profileId: AiProfileId): Promise<AiProviderProfile> {
    const profiles = await this.profileStorage.loadProfiles();
    let target: AiProviderProfile | undefined;
    for (const p of profiles) {
      p.isDefault = p.id === profileId;
      if (p.id === profileId) {
        target = p;
      }
    }
    if (!target) {
      throw new Error(`未找到 AI 配置 "${profileId}"`);
    }
    await this.profileStorage.saveProfiles(profiles);
    const hasApiKey = await this.secretStore.hasSecret(target.id);
    return { ...structuredClone(target), hasApiKey };
  }

  async duplicateProfile(profileId: AiProfileId, newName?: string): Promise<AiProviderProfile> {
    const source = await this.getProfile(profileId);
    if (!source) {
      throw new Error(`未找到待复制的 AI 配置 "${profileId}"`);
    }
    const copyName = newName?.trim() || `${source.name} (副本)`;
    const copyId = createObjectId("ai_profile", copyName);
    const created = createAiProviderProfile({
      id: copyId,
      name: copyName,
      protocol: source.protocol,
      baseUrl: source.baseUrl,
      allowInsecureHttp: source.allowInsecureHttp,
      model: source.model,
      isDefault: false,
      organization: source.protocol === "openai_compatible" ? source.organization : undefined,
      anthropicVersion: source.protocol === "anthropic" ? source.anthropicVersion : undefined,
      customHeaders: source.customHeaders ? { ...source.customHeaders } : undefined,
      inference: { ...source.inference },
    });
    return this.saveProfile(created);
  }

  async setApiKey(profileId: AiProfileId, apiKey: string): Promise<void> {
    await this.secretStore.setSecret(profileId, apiKey);
  }

  async hasApiKey(profileId: AiProfileId): Promise<boolean> {
    return this.secretStore.hasSecret(profileId);
  }

  async deleteApiKey(profileId: AiProfileId): Promise<void> {
    await this.secretStore.deleteSecret(profileId);
  }

  async listModels(profileId: AiProfileId, signal?: AbortSignal): Promise<string[]> {
    const profile = await this.getProfile(profileId);
    if (!profile) {
      throw new Error(`未找到 AI 配置 "${profileId}"`);
    }
    const adapter = getProviderAdapter(profile.protocol);
    if (!adapter.listModels) {
      return [profile.model];
    }
    const apiKey = this.secretStore.getSecret
      ? await this.secretStore.getSecret(profileId)
      : undefined;
    const models = await adapter.listModels({
      profile,
      apiKey,
      signal,
      fetchImpl: this.fetchImpl,
    });
    if (profile.protocol === "ollama") {
      await this.saveProfile({ ...profile, availableModels: models });
    }
    return models;
  }

  async testConnection(
    profileId: AiProfileId,
    signal?: AbortSignal
  ): Promise<AiConnectivityTestResult> {
    const profile = await this.getProfile(profileId);
    if (!profile) {
      return {
        profileId,
        ok: false,
        latencyMs: 0,
        errorCode: "PROFILE_NOT_FOUND",
        errorMessage: `未找到 AI 配置 "${profileId}"`,
        testedAt: new Date().toISOString(),
      };
    }

    const apiKey = this.secretStore.getSecret
      ? await this.secretStore.getSecret(profileId)
      : undefined;

    if (profile.protocol !== "ollama" && (!apiKey || apiKey.trim().length === 0)) {
      return {
        profileId,
        ok: false,
        latencyMs: 0,
        errorCode: "MISSING_API_KEY",
        errorMessage: "尚未配置 API Key，请先填写并保存密钥后再测试连通性",
        testedAt: new Date().toISOString(),
      };
    }

    const adapter = getProviderAdapter(profile.protocol);
    return adapter.testConnection({
      profile,
      apiKey,
      signal,
      fetchImpl: this.fetchImpl,
    });
  }

  async *streamChat(
    profileId: AiProfileId,
    options: Omit<AiChatRequestOptions, "profile" | "apiKey" | "fetchImpl">
  ): AsyncGenerator<AiStreamEvent, void, unknown> {
    const profile = await this.getProfile(profileId);
    if (!profile) {
      yield {
        type: "error",
        error: `未找到 AI 配置 "${profileId}"`,
        code: "PROFILE_NOT_FOUND",
      };
      return;
    }

    const apiKey = this.secretStore.getSecret
      ? await this.secretStore.getSecret(profileId)
      : undefined;

    if (profile.protocol !== "ollama" && (!apiKey || apiKey.trim().length === 0)) {
      yield {
        type: "error",
        error: "尚未配置 API Key，请先在 AI 模型配置中保存密钥",
        code: "MISSING_API_KEY",
      };
      return;
    }

    const adapter = getProviderAdapter(profile.protocol);
    yield* adapter.streamChat({
      ...options,
      profile,
      apiKey,
      fetchImpl: this.fetchImpl,
    });
  }
}

/**
 * Electron 渲染进程专用 AiProviderConfigService 实现，所有操作转发至主进程安全 IPC。
 */
export class ElectronIpcAiProviderConfigService implements AiProviderConfigService {
  constructor(private readonly api: NexoraElectronApi) {}

  async listProfiles(): Promise<AiProviderProfile[]> {
    return this.api.invoke("ai:getProfiles", undefined);
  }

  async saveProfile(profile: AiProviderProfile): Promise<AiProviderProfile> {
    const validation = validateAiProviderProfile(profile);
    if (!validation.valid) {
      const detail = validation.errors.map((e) => `${e.field}: ${e.message}`).join("; ");
      throw new Error(`AI 配置校验失败: ${detail}`);
    }
    return this.api.invoke("ai:saveProfile", {
      profile: sanitizeAiProfileForStorage(profile),
    });
  }

  async deleteProfile(profileId: AiProfileId): Promise<void> {
    await this.api.invoke("ai:deleteProfile", { profileId });
  }

  async setApiKey(profileId: AiProfileId, apiKey: string): Promise<void> {
    await this.api.invoke("ai:setApiKey", { profileId, apiKey });
  }

  async hasApiKey(profileId: AiProfileId): Promise<boolean> {
    const res = await this.api.invoke("ai:hasApiKey", { profileId });
    return res.hasKey;
  }

  async deleteApiKey(profileId: AiProfileId): Promise<void> {
    await this.api.invoke("ai:deleteApiKey", { profileId });
  }

  async testConnection(profileId: AiProfileId): Promise<AiConnectivityTestResult> {
    return this.api.invoke("ai:testConnection", { profileId });
  }
}

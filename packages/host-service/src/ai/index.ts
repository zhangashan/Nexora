import type { AiChatRequest, AiHostService, HostRegistrar } from "@nexora/contracts";
import type { AiProfileId, AiProviderProfile } from "@nexora/core-model";
import {
  DefaultAiProviderConfigService,
  InMemoryProfileStorage,
  buildEmbeddedSystemPrompt,
  getProviderAdapter,
  parseAiPatchResponse,
  redactSecretsInText,
  sanitizeAiProfileForStorage,
  validateAiProviderProfile,
  type AiProfileStorageAdapter,
  type AiSecretStore,
  type InMemorySecretStore,
} from "@nexora/ai-assistant";
import { InMemorySecretStore as MemorySecretStore } from "@nexora/ai-assistant";

/**
 * host-service ai 域：实现契约 AiHostService（packages/contracts/src/ai.ts）。
 * - 模型请求由本机服务端发起，渲染进程不直接持有明文密钥。
 * - 密钥只写不读：setKey / hasKey / deleteKey；优先使用架构提供的内部 secretStore（safeStorage），未提供时退回内存。
 * - Profile 持久化默认内存，可由架构注入文件存储（不得包含明文密钥）。
 * - chat 立即返回 requestId，内容经 ai.chunk / ai.done 推送；AI 只返回 proposedPatch，由前端预览确认后应用。
 */

export interface AiHostServiceOptions {
  profileStorage?: AiProfileStorageAdapter;
  fetchImpl?: typeof fetch;
}

type SecretBackend = {
  get(id: string): Promise<string | null | undefined>;
  set(id: string, value: string): Promise<void>;
  delete(id: string): Promise<void>;
};

const secretRef = (id: string) => `nexora.ai.key.${id}`;

function createSecretStore(host: HostRegistrar): AiSecretStore {
  let internal: SecretBackend | null = null;
  try {
    internal = host.getInternal("secretStore") as unknown as SecretBackend;
  } catch {
    internal = null;
  }
  const memory: InMemorySecretStore = new MemorySecretStore();
  if (!internal) return memory;
  const backend = internal;
  return {
    setSecret: (id, key) => (key.trim() ? backend.set(secretRef(id), key.trim()) : backend.delete(secretRef(id))),
    hasSecret: async (id) => Boolean(await backend.get(secretRef(id))),
    deleteSecret: (id) => backend.delete(secretRef(id)),
    getSecret: async (id) => (await backend.get(secretRef(id))) ?? undefined,
  };
}

export function createAiHostService(host: HostRegistrar, options: AiHostServiceOptions = {}): AiHostService {
  const secrets = createSecretStore(host);
  const config = new DefaultAiProviderConfigService({
    profileStorage: options.profileStorage ?? new InMemoryProfileStorage(),
    secretStore: secrets,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const running = new Map<string, AbortController>();
  let seq = 0;
  const knownSecrets = async (id: AiProfileId): Promise<string[]> => {
    const k = secrets.getSecret ? await secrets.getSecret(id) : undefined;
    return k ? [k] : [];
  };

  const service: AiHostService = {
    profiles: {
      list: async () => {
        const list = await config.listProfiles();
        return Promise.all(list.map(async (p) => ({ ...sanitizeAiProfileForStorage(p), hasApiKey: await secrets.hasSecret(p.id) })));
      },
      save: async ({ profile }) => {
        const clean = sanitizeAiProfileForStorage({ ...(profile as AiProviderProfile & { apiKey?: string }) });
        delete (clean as { apiKey?: string }).apiKey;
        const check = validateAiProviderProfile(clean);
        if (!check.valid) throw new Error(check.errors.map((e) => `${e.field}: ${e.message}`).join("；"));
        const saved = await config.saveProfile(clean);
        return { ...sanitizeAiProfileForStorage(saved), hasApiKey: await secrets.hasSecret(saved.id) };
      },
      remove: async ({ profileId }) => {
        await config.deleteProfile(profileId);
        await secrets.deleteSecret(profileId);
      },
    },
    setKey: async ({ profileId, apiKey }) => {
      await secrets.setSecret(profileId, apiKey);
    },
    hasKey: ({ profileId }) => secrets.hasSecret(profileId),
    deleteKey: ({ profileId }) => secrets.deleteSecret(profileId),
    test: async ({ profileId }) => {
      const result = await config.testConnection(profileId);
      const known = await knownSecrets(profileId);
      return result.errorMessage ? { ...result, errorMessage: redactSecretsInText(result.errorMessage, known) } : result;
    },
    chat: async (req: AiChatRequest) => {
      const profile = await config.getProfile(req.profileId);
      if (!profile) throw new Error("未配置 AI 模型");
      seq += 1;
      const requestId = `ai_req_${Date.now().toString(36)}_${seq}`;
      const controller = new AbortController();
      running.set(requestId, controller);
      void (async () => {
        const known = await knownSecrets(profile.id);
        let fullText = "";
        const toolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
        try {
          const adapter = getProviderAdapter(profile.protocol);
          const apiKey = secrets.getSecret ? await secrets.getSecret(profile.id) : undefined;
          const stream = adapter.streamChat({
            profile,
            apiKey,
            messages: req.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })),
            systemPrompt: buildEmbeddedSystemPrompt(profile.inference?.systemPrompt),
            signal: controller.signal,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          });
          for await (const ev of stream) {
            if (ev.type === "delta") {
              fullText += ev.text;
              host.emit("ai.chunk", { requestId, delta: ev.text });
            } else if (ev.type === "tool_call") {
              toolCalls.push(ev.toolCall);
            } else if (ev.type === "done") {
              if (!fullText && ev.fullText) fullText = ev.fullText;
              for (const tc of ev.toolCalls ?? []) if (!toolCalls.some((t) => t.id === tc.id)) toolCalls.push(tc);
            } else if (ev.type === "error") {
              throw new Error(ev.error);
            }
          }
          running.delete(requestId);
          if (controller.signal.aborted) {
            host.emit("ai.done", { requestId, status: "aborted" });
            return;
          }
          const parsed = parseAiPatchResponse(fullText, toolCalls);
          const proposedPatch = parsed.patch ? (parsed.patch as unknown as NonNullable<Parameters<typeof host.emit<"ai.done">>[1]["proposedPatch"]>) : undefined;
          host.emit("ai.done", {
            requestId,
            status: "done",
            message: { id: `${requestId}_msg`, role: "assistant", content: redactSecretsInText(fullText, known), createdAt: new Date().toISOString() },
            ...(proposedPatch ? { proposedPatch } : {}),
          });
        } catch (e) {
          const aborted = controller.signal.aborted;
          running.delete(requestId);
          if (aborted) {
            host.emit("ai.done", { requestId, status: "aborted" });
            return;
          }
          const message = redactSecretsInText(e instanceof Error ? e.message : String(e), known);
          host.emit("ai.done", { requestId, status: "error", error: { code: "INTERNAL", message } });
        }
      })();
      return { requestId };
    },
    abort: async ({ requestId }) => {
      running.get(requestId)?.abort();
    },
  };
  return service;
}

/** ai 域注册入口。负责人：Nexora-AI对话开发工程师。 */
export function register(host: HostRegistrar): void {
  host.provide("ai", createAiHostService(host));
}

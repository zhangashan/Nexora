import {
  DATA_STORE_KEYS,
  HostError,
  type AiChatRequest,
  type AiHostService,
  type DataStore,
  type HostRegistrar,
} from "@nexora/contracts";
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
 * - Profile 优先持久化到 host 内部 dataStore（DATA_STORE_KEYS.aiProfiles），未提供时退回内存（绝不保存明文密钥）。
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

function createProfileStorage(host: HostRegistrar): AiProfileStorageAdapter {
  let dataStore: DataStore | null = null;
  try {
    dataStore = host.getInternal("dataStore");
  } catch {
    dataStore = null;
  }
  if (!dataStore) return new InMemoryProfileStorage();
  const store = dataStore;
  return {
    async loadProfiles(): Promise<AiProviderProfile[]> {
      const saved = await store.read<AiProviderProfile[]>(DATA_STORE_KEYS.aiProfiles);
      if (!Array.isArray(saved)) return [];
      return saved.map((p) => sanitizeAiProfileForStorage(p));
    },
    async saveProfiles(profiles: AiProviderProfile[]): Promise<void> {
      const sanitized = profiles.map((p) => sanitizeAiProfileForStorage(p));
      await store.write(DATA_STORE_KEYS.aiProfiles, sanitized);
    },
  };
}

function buildProjectContextPrompt(req: AiChatRequest): string {
  const sections: string[] = [];
  const project = req.project;
  const opts = req.context ?? { ui: true, blocks: true, hardware: true, variables: true };

  if (project) {
    const metaName = project.meta?.name ?? "未命名项目";
    sections.push(`项目名称：${metaName}`);

    if (opts.ui && project.ui?.pages) {
      const pagesSummary = project.ui.pages.map((p) => ({
        id: p.id,
        name: p.name,
        widgets: (p.widgets ?? []).slice(0, 40).map((w) => ({
          id: w.id,
          name: w.name,
          type: w.type,
          x: w.x,
          y: w.y,
          width: w.width,
          height: w.height,
          props: w.props,
        })),
      }));
      sections.push(`UI 页面与控件：\n${JSON.stringify(pagesSummary)}`);
    }

    if (opts.hardware && project.hardware) {
      sections.push(`硬件配置：\n${JSON.stringify({
        board: project.hardware.board,
        display: project.hardware.display,
        peripherals: project.hardware.peripherals,
      })}`);
    }

    if (opts.variables && project.logic?.variables) {
      sections.push(`变量列表：\n${JSON.stringify(project.logic.variables)}`);
    }

    if (opts.blocks && project.logic?.events) {
      sections.push(`事件与积木数量：events=${project.logic.events.length}`);
    }
  }

  if (req.recentDiagnostics && req.recentDiagnostics.length > 0) {
    const diags = req.recentDiagnostics.slice(0, 20).map((d) => ({
      severity: d.severity,
      code: d.code,
      message: d.message,
      file: d.file,
      line: d.line,
    }));
    sections.push(`近期诊断与编译报错：\n${JSON.stringify(diags)}`);
  }

  if (!sections.length) return "";
  return `\n\n[当前项目上下文]\n${sections.join("\n\n")}`;
}

export function createAiHostService(host: HostRegistrar, options: AiHostServiceOptions = {}): AiHostService {
  const secrets = createSecretStore(host);
  const config = new DefaultAiProviderConfigService({
    profileStorage: options.profileStorage ?? createProfileStorage(host),
    secretStore: secrets,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const running = new Map<string, AbortController>();
  let seq = 0;
  const knownSecrets = async (id: AiProfileId): Promise<string[]> => {
    const k = secrets.getSecret ? await secrets.getSecret(id) : undefined;
    return k ? [k] : [];
  };

  host.onDispose?.(() => {
    for (const controller of running.values()) controller.abort();
    running.clear();
  });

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
        if (!check.valid) {
          throw new HostError("INVALID_ARGUMENT", check.errors.map((e) => `${e.field}: ${e.message}`).join("；"));
        }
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
      if (!profile) throw new HostError("AI_NOT_CONFIGURED", "未配置 AI 模型");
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
          const baseSystemPrompt = buildEmbeddedSystemPrompt(profile.inference?.systemPrompt);
          const contextSnippet = redactSecretsInText(buildProjectContextPrompt(req), known);
          const stream = adapter.streamChat({
            profile,
            apiKey,
            messages: req.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt })),
            systemPrompt: baseSystemPrompt + contextSnippet,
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

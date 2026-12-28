import type { AiProfileId, NexoraElectronApi } from "@nexora/core-model";

/**
 * AI API Key 安全存储抽象层
 * 安全红线：明文密钥严禁写入 AiProviderProfile、project.json 或任何工程目录。
 * 桌面端通过 Electron main 进程 safeStorage IPC 通道读写；单测/内存场景可使用 InMemorySecretStore。
 */
export interface AiSecretStore {
  setSecret(profileId: AiProfileId, apiKey: string): Promise<void>;
  hasSecret(profileId: AiProfileId): Promise<boolean>;
  deleteSecret(profileId: AiProfileId): Promise<void>;
  /**
   * 仅限受信任的请求执行端（如主进程或本地适配器）读取明文以构造 Authorization Header。
   * 渲染进程 IPC 通道永远不暴露明文读取能力，返回 undefined。
   */
  getSecret?(profileId: AiProfileId): Promise<string | undefined>;
}

/**
 * 内存安全存储实现（用于 Node 侧单元测试、非持久化会话或主进程注入）。
 */
export class InMemorySecretStore implements AiSecretStore {
  private readonly store = new Map<AiProfileId, string>();

  async setSecret(profileId: AiProfileId, apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      this.store.delete(profileId);
      return;
    }
    this.store.set(profileId, trimmed);
  }

  async hasSecret(profileId: AiProfileId): Promise<boolean> {
    return this.store.has(profileId);
  }

  async deleteSecret(profileId: AiProfileId): Promise<void> {
    this.store.delete(profileId);
  }

  async getSecret(profileId: AiProfileId): Promise<string | undefined> {
    return this.store.get(profileId);
  }
}

/**
 * Electron 渲染进程安全存储桥接：严格仅调用白名单 IPC 通道，永不在渲染进程持有明文密钥。
 */
export class ElectronIpcSecretStore implements AiSecretStore {
  constructor(private readonly api: NexoraElectronApi) {}

  async setSecret(profileId: AiProfileId, apiKey: string): Promise<void> {
    await this.api.invoke("ai:setApiKey", { profileId, apiKey });
  }

  async hasSecret(profileId: AiProfileId): Promise<boolean> {
    const res = await this.api.invoke("ai:hasApiKey", { profileId });
    return res.hasKey;
  }

  async deleteSecret(profileId: AiProfileId): Promise<void> {
    await this.api.invoke("ai:deleteApiKey", { profileId });
  }
}

const SENSITIVE_KEY_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{16,}/g,
  /sk-ant-[a-zA-Z0-9_-]{16,}/g,
  /Bearer\s+[a-zA-Z0-9._-]{16,}/gi,
];

/**
 * 对待持久化的文本（如会话日志、报错信息）进行密钥脱敏，防止明文 API Key 意外泄露。
 */
export function redactSecretsInText(text: string, knownSecrets: readonly string[] = []): string {
  let result = text;
  for (const secret of knownSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6) {
      result = result.split(trimmed).join("[REDACTED_API_KEY]");
    }
  }
  for (const pattern of SENSITIVE_KEY_PATTERNS) {
    result = result.replace(pattern, "[REDACTED_API_KEY]");
  }
  return result;
}

/**
 * 断言给定 JSON 序列化结果中不包含明文 apiKey 字段或已知明文密钥。
 * 用于防止密钥写入 project.json 或工程文件。
 */
export function assertNoPlaintextSecrets(
  payload: unknown,
  knownSecrets: readonly string[] = []
): { safe: boolean; violations: string[] } {
  const violations: string[] = [];

  const walk = (node: unknown, path: string): void => {
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      for (const secret of knownSecrets) {
        if (secret.trim().length >= 6 && node.includes(secret.trim())) {
          violations.push(`路径 "${path}" 包含已知明文 API Key`);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (typeof node === "object") {
      for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
        const lower = key.toLowerCase();
        if (
          (lower === "apikey" || lower === "api_key" || lower === "rawapikey" || lower === "aiapikey") &&
          typeof val === "string" &&
          val.trim().length > 0
        ) {
          violations.push(`路径 "${path}.${key}" 包含非空明文密钥字段`);
        }
        walk(val, path ? `${path}.${key}` : key);
      }
    }
  };

  walk(payload, "root");
  return { safe: violations.length === 0, violations };
}

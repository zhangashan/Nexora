import type { AiChatMessage, AiProfileId } from "@nexora/core-model";
import { redactSecretsInText } from "./secrets.js";

export interface AiChatSession {
  id: string;
  projectId: string;
  title: string;
  profileId?: AiProfileId;
  messages: AiChatMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AiSessionStorageAdapter {
  loadAll(projectId: string): Promise<AiChatSession[]>;
  saveAll(projectId: string, sessions: AiChatSession[]): Promise<void>;
}

/**
 * 内存会话存储（适用于单元测试与无持久化场景）。
 */
export class InMemorySessionStorage implements AiSessionStorageAdapter {
  private readonly map = new Map<string, AiChatSession[]>();

  async loadAll(projectId: string): Promise<AiChatSession[]> {
    return structuredClone(this.map.get(projectId) ?? []);
  }

  async saveAll(projectId: string, sessions: AiChatSession[]): Promise<void> {
    this.map.set(projectId, structuredClone(sessions));
  }
}

/**
 * 浏览器 localStorage 按项目隔离的会话存储（桌面渲染进程默认可用）。
 */
export class LocalStorageSessionStorage implements AiSessionStorageAdapter {
  constructor(private readonly keyPrefix = "nexora.ai.sessions.") {}

  private key(projectId: string): string {
    return `${this.keyPrefix}${projectId}`;
  }

  async loadAll(projectId: string): Promise<AiChatSession[]> {
    if (typeof globalThis.localStorage === "undefined") {
      return [];
    }
    try {
      const raw = globalThis.localStorage.getItem(this.key(projectId));
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as AiChatSession[]) : [];
    } catch {
      return [];
    }
  }

  async saveAll(projectId: string, sessions: AiChatSession[]): Promise<void> {
    if (typeof globalThis.localStorage === "undefined") {
      return;
    }
    globalThis.localStorage.setItem(this.key(projectId), JSON.stringify(sessions));
  }
}

function sanitizeMessage(msg: AiChatMessage, knownSecrets: readonly string[] = []): AiChatMessage {
  return {
    ...structuredClone(msg),
    content: redactSecretsInText(msg.content, knownSecrets),
  };
}

/**
 * 按项目持久化多会话管理器，落盘前自动执行密钥脱敏。
 */
export class AiSessionManager {
  constructor(
    private readonly storage: AiSessionStorageAdapter = new InMemorySessionStorage()
  ) {}

  async listSessions(projectId: string): Promise<AiChatSession[]> {
    const sessions = await this.storage.loadAll(projectId);
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getSession(projectId: string, sessionId: string): Promise<AiChatSession | null> {
    const sessions = await this.storage.loadAll(projectId);
    return sessions.find((s) => s.id === sessionId) ?? null;
  }

  async createSession(
    projectId: string,
    title = "新对话",
    profileId?: AiProfileId
  ): Promise<AiChatSession> {
    const now = new Date().toISOString();
    const session: AiChatSession = {
      id: `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      projectId,
      title: title.trim() || "新对话",
      profileId,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    const sessions = await this.storage.loadAll(projectId);
    sessions.unshift(session);
    await this.storage.saveAll(projectId, sessions);
    return structuredClone(session);
  }

  async appendMessage(
    projectId: string,
    sessionId: string,
    message: AiChatMessage,
    knownSecrets: readonly string[] = []
  ): Promise<AiChatSession> {
    const sessions = await this.storage.loadAll(projectId);
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) {
      throw new Error(`未找到会话 "${sessionId}"`);
    }
    const clean = sanitizeMessage(message, knownSecrets);
    target.messages.push(clean);
    if (target.messages.length === 1 && clean.role === "user" && target.title === "新对话") {
      target.title = clean.content.slice(0, 24) + (clean.content.length > 24 ? "..." : "");
    }
    target.updatedAt = new Date().toISOString();
    await this.storage.saveAll(projectId, sessions);
    return structuredClone(target);
  }

  async updateMessage(
    projectId: string,
    sessionId: string,
    messageId: string,
    patch: Partial<Pick<AiChatMessage, "content" | "proposedPatch">>,
    knownSecrets: readonly string[] = []
  ): Promise<AiChatSession> {
    const sessions = await this.storage.loadAll(projectId);
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) {
      throw new Error(`未找到会话 "${sessionId}"`);
    }
    const msg = target.messages.find((m) => m.id === messageId);
    if (!msg) {
      throw new Error(`未找到消息 "${messageId}"`);
    }
    if (patch.content !== undefined) {
      msg.content = redactSecretsInText(patch.content, knownSecrets);
    }
    if (patch.proposedPatch !== undefined) {
      msg.proposedPatch = structuredClone(patch.proposedPatch);
    }
    target.updatedAt = new Date().toISOString();
    await this.storage.saveAll(projectId, sessions);
    return structuredClone(target);
  }

  async renameSession(projectId: string, sessionId: string, title: string): Promise<AiChatSession> {
    const sessions = await this.storage.loadAll(projectId);
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) {
      throw new Error(`未找到会话 "${sessionId}"`);
    }
    target.title = title.trim() || target.title;
    target.updatedAt = new Date().toISOString();
    await this.storage.saveAll(projectId, sessions);
    return structuredClone(target);
  }

  async deleteSession(projectId: string, sessionId: string): Promise<void> {
    const sessions = await this.storage.loadAll(projectId);
    const filtered = sessions.filter((s) => s.id !== sessionId);
    await this.storage.saveAll(projectId, filtered);
  }
}

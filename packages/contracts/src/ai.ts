import type { AiConnectivityTestResult, AiProfileId, AiProviderProfile } from "@nexora/core-model";
import type { Diagnostic, HostErrorInfo } from "./common.js";
import type { NexoraProjectV2 } from "./model.js";
import type { ProjectPatchV2 } from "./patch.js";

export interface AiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface AiContextOptions {
  ui: boolean;
  blocks: boolean;
  hardware: boolean;
  variables: boolean;
}

export interface AiChatRequest {
  profileId: AiProfileId;
  sessionId: string;
  messages: AiMessage[];
  /** 上下文由服务端按 options 裁剪并脱敏 */
  project?: NexoraProjectV2;
  context?: AiContextOptions;
  recentDiagnostics?: Diagnostic[];
}

export interface AiHostService {
  profiles: {
    list(): Promise<AiProviderProfile[]>;
    save(req: { profile: AiProviderProfile }): Promise<AiProviderProfile>;
    remove(req: { profileId: AiProfileId }): Promise<void>;
  };
  /** 密钥只写不读 */
  setKey(req: { profileId: AiProfileId; apiKey: string }): Promise<void>;
  hasKey(req: { profileId: AiProfileId }): Promise<boolean>;
  deleteKey(req: { profileId: AiProfileId }): Promise<void>;
  test(req: { profileId: AiProfileId }): Promise<AiConnectivityTestResult>;
  /** 立即返回 requestId，内容经 ai.chunk / ai.done 推送 */
  chat(req: AiChatRequest): Promise<{ requestId: string }>;
  abort(req: { requestId: string }): Promise<void>;
}

export interface AiEvents {
  "ai.chunk": { requestId: string; delta: string };
  "ai.done": {
    requestId: string;
    status: "done" | "aborted" | "error";
    message?: AiMessage;
    /** 仅提议，须经用户预览确认后由前端 dispatchPatch */
    proposedPatch?: ProjectPatchV2;
    error?: HostErrorInfo;
  };
}

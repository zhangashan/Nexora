import type {
  AiChatMessage,
  AiConnectivityTestResult,
  AiInferenceParams,
  AiProviderProfile,
  AiProviderProtocol,
} from "@nexora/core-model";

export type FetchLike = typeof fetch;

export interface AiToolCallChunk {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface AiTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export type AiStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_call"; toolCall: AiToolCallChunk }
  | { type: "usage"; usage: AiTokenUsage }
  | { type: "done"; finishReason?: string; fullText: string; toolCalls: AiToolCallChunk[] }
  | { type: "error"; error: string; code?: string };

export interface AiChatRequestOptions {
  profile: AiProviderProfile;
  apiKey?: string;
  messages: AiChatMessage[];
  systemPrompt?: string;
  inferenceOverride?: Partial<AiInferenceParams>;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

export interface AiConnectivityProbeOptions {
  profile: AiProviderProfile;
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
}

export interface AiProviderAdapter<TProfile extends AiProviderProfile = AiProviderProfile> {
  readonly protocol: AiProviderProtocol;
  streamChat(
    options: Omit<AiChatRequestOptions, "profile"> & { profile: TProfile }
  ): AsyncGenerator<AiStreamEvent, void, unknown>;
  testConnection(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: TProfile }
  ): Promise<AiConnectivityTestResult>;
  listModels?(
    options: Omit<AiConnectivityProbeOptions, "profile"> & { profile: TProfile }
  ): Promise<string[]>;
}

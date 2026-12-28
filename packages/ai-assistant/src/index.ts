export {
  AI_PROVIDER_PROTOCOLS,
  DEFAULT_AI_INFERENCE_PARAMS,
  DEFAULT_OLLAMA_BASE_URL,
  applyProjectPatch,
  createAiProviderProfile,
  createPatchHistory,
  previewProjectPatch,
  rollbackProjectPatch,
  sanitizeAiProfileForStorage,
  validateAiProviderProfile,
} from "@nexora/core-model";
export type {
  AiAssistantService,
  AiChatMessage,
  AiConnectivityTestResult,
  AiInferenceParams,
  AiProjectContextSummary,
  AiProviderConfigService,
  AiProviderProfile,
  AiProviderProtocol,
  AnthropicProfile,
  ModelAction,
  OllamaProfile,
  OpenAiCompatibleProfile,
  PatchApplyOptions,
  PatchApplyResult,
  PatchHistoryEntry,
  PatchHistoryStack,
  PatchPreviewItem,
  PatchPreviewResult,
  ProjectPatch,
} from "@nexora/core-model";

export * from "./secrets.js";
export * from "./stream.js";
export * from "./providers/index.js";
export * from "./configService.js";
export * from "./contextBuilder.js";
export * from "./patchEngine.js";
export * from "./sessionStore.js";
export * from "./markdown.js";

export const PACKAGE_NAME = "@nexora/ai-assistant" as const;

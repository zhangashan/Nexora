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
  ModelAction,
  PatchApplyResult,
  PatchHistoryStack,
  PatchPreviewResult,
  ProjectPatch,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/ai-assistant" as const;

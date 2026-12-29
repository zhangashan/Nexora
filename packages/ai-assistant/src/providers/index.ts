import type { AiProviderProfile, AiProviderProtocol } from "@nexora/core-model";
import { anthropicAdapter } from "./anthropic.js";
import { ollamaAdapter } from "./ollama.js";
import { openAiCompatibleAdapter } from "./openaiCompatible.js";
import type { AiProviderAdapter } from "./types.js";

export * from "./types.js";
export { openAiCompatibleAdapter } from "./openaiCompatible.js";
export { anthropicAdapter } from "./anthropic.js";
export { ollamaAdapter } from "./ollama.js";

export function getProviderAdapter(protocol: AiProviderProtocol): AiProviderAdapter<AiProviderProfile> {
  switch (protocol) {
    case "openai_compatible":
      return openAiCompatibleAdapter as AiProviderAdapter<AiProviderProfile>;
    case "anthropic":
      return anthropicAdapter as AiProviderAdapter<AiProviderProfile>;
    case "ollama":
      return ollamaAdapter as AiProviderAdapter<AiProviderProfile>;
  }
}
export { AiProviderError } from "./security.js";

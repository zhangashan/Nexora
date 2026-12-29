/// <reference types="vite/client" />
import type { NexoraElectronApi } from "@nexora/core-model";

type DesktopSecretsApi = {
  isAvailable: () => Promise<boolean>;
  set: (key: string, value: string) => Promise<void>;
  get: (key: string) => Promise<string | null>;
  delete: (key: string) => Promise<void>;
};

type NexoraDesktopBridge = NexoraElectronApi & {
  isElectron?: boolean;
  invokeRaw?: (channel: string, payload?: unknown) => Promise<unknown>;
  secrets?: DesktopSecretsApi;
};

declare global {
  interface Window {
    nexora?: NexoraDesktopBridge;
    nexoraElectron?: NexoraDesktopBridge;
  }
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

declare module "@nexora/blockly-editor/components/BlocklyWorkspace.vue";
declare module "@nexora/code-editor/components/CodeEditorWorkspace.vue";
declare module "@nexora/code-editor/components/ConflictMergeDialog.vue";
declare module "@nexora/hardware-config/vue";
declare module "@nexora/ai-assistant/AiChatPanel.vue";
declare module "@nexora/ai-assistant/AiProviderSettings.vue";
declare module "@nexora/device-service/components/SerialMonitorPanel.vue";
declare module "@nexora/live-debug/components/LiveDebugPanel.vue";

export {};

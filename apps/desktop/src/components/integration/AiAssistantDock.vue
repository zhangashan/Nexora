<script setup lang="ts">
import { onMounted, ref } from "vue";
import type { PatchApplyResult, ProjectPatch } from "@nexora/core-model";
import AiChatPanel from "@nexora/ai-assistant/AiChatPanel.vue";
import AiProviderSettings from "@nexora/ai-assistant/AiProviderSettings.vue";
import {
  createDesktopAiAssistant,
  createDesktopAiConfigService,
} from "../../services/desktopIntegration";
import { useProjectStore } from "../../stores/projectStore";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const tab = ref<"chat" | "settings">("chat");
const configService = createDesktopAiConfigService();
const assistantService = createDesktopAiAssistant(configService);

onMounted(() => {
  // Warm profiles list; Electron uses safeStorage, browser uses in-memory
  void configService.listProfiles().catch(() => undefined);
});

function onApplyPatch(payload: { patch: ProjectPatch; result: PatchApplyResult }) {
  if (!payload.result.applied) {
    const applied = store.applyPatch(payload.patch);
    store.statusMessage = applied.applied ? `AI 补丁已应用: ${payload.patch.title}` : "AI 补丁未应用";
  } else {
    // Already applied inside assistant; refresh local history mirror by re-applying noop? keep status only.
    store.statusMessage = `AI 补丁已应用: ${payload.patch.title}`;
  }
}
</script>

<template>
  <div class="ai-dock">
    <div class="ai-tabs">
      <button :class="{ active: tab === 'chat' }" @click="tab = 'chat'">对话</button>
      <button :class="{ active: tab === 'settings' }" @click="tab = 'settings'">模型配置</button>
      <NxBadge tone="info">密钥不落盘到工程</NxBadge>
    </div>
    <div class="ai-body">
      <AiChatPanel
        v-if="tab === 'chat'"
        :project="store.project"
        :assistant-service="(assistantService as any)"
        :config-service="(configService as any)"
        :active-page-id="store.activePageId ?? undefined"
        :selected-widget-id="store.selectedWidgetIds[0]"
        :recent-diagnostics="store.validationReport.diagnostics"
        :can-undo="store.canUndo"
        :can-redo="store.canRedo"
        @apply-patch="onApplyPatch"
        @undo="store.undo()"
        @redo="store.redo()"
        @open-settings="tab = 'settings'"
      />
      <AiProviderSettings
        v-else
        :config-service="configService"
        @close="tab = 'chat'"
      />
    </div>
  </div>
</template>

<style scoped>
.ai-dock { display: flex; flex-direction: column; height: 100%; }
.ai-tabs { display: flex; gap: 4px; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--nx-color-border-subtle); }
.ai-tabs button { border: none; background: transparent; color: var(--nx-color-text-muted); font-size: 12px; padding: 4px 8px; border-radius: var(--nx-radius-sm); cursor: pointer; }
.ai-tabs button.active { background: var(--nx-color-primary-muted); color: var(--nx-color-primary); font-weight: 500; }
.ai-body { flex: 1; min-height: 0; overflow: auto; }
</style>

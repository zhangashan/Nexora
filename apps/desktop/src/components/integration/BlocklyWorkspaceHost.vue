<script setup lang="ts">
import { ref } from "vue";
import type { NexoraProject } from "@nexora/core-model";
import BlocklyWorkspace from "@nexora/blockly-editor/components/BlocklyWorkspace.vue";
import { createDesktopIrSyncEngine } from "../../services/desktopIntegration";
import { useProjectStore } from "../../stores/projectStore";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const irSync = createDesktopIrSyncEngine();
const syncLabel = ref("idle");

function onWorkspaceChange(state: NexoraProject["logic"]["blockly"]) {
  // Mirror blockly workspace into project model via shallow assign + revision bump
  store.project.logic.blockly = state;
  store.statusMessage = "图形化工作区已更新";
}

function requestSync() {
  const result = irSync.syncGraphicalToIr(store.project);
  syncLabel.value = result.status.state;
  store.statusMessage = `图形化 → IR 同步: ${result.status.state} (冲突 ${result.conflicts.length})`;
}
</script>

<template>
  <div class="blockly-host">
    <div class="bar">
      <NxBadge tone="primary">图形化编程</NxBadge>
      <button class="btn" @click="requestSync">同步到 IR / 代码</button>
      <span class="meta">同步状态: {{ syncLabel }}</span>
    </div>
    <BlocklyWorkspace
      :project="store.project"
      :sync-status="store.project.logic.ir.syncStatus"
      @workspace-change="onWorkspaceChange"
      @request-sync="requestSync"
    />
  </div>
</template>

<style scoped>
.blockly-host { display: flex; flex-direction: column; height: 100%; }
.bar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--nx-color-border-subtle); background: var(--nx-color-background-elevated); }
.btn { height: 26px; padding: 0 10px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm); background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; cursor: pointer; }
.meta { font-size: 11px; color: var(--nx-color-text-muted); }
</style>

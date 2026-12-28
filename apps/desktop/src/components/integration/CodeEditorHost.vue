<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { CodeEditorDocument, SyncConflict } from "@nexora/core-model";
import CodeEditorWorkspace from "@nexora/code-editor/components/CodeEditorWorkspace.vue";
import ConflictMergeDialog from "@nexora/code-editor/components/ConflictMergeDialog.vue";
import {
  createDesktopIrSyncEngine,
  generateCodeDocuments,
} from "../../services/desktopIntegration";
import { useProjectStore } from "../../stores/projectStore";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const irSync = createDesktopIrSyncEngine();
const documents = ref<CodeEditorDocument[]>([]);
const syncState = ref(store.project.logic.ir.syncStatus);
const conflictOpen = ref(false);
const activeConflict = ref<{
  conflictId: string;
  filePath: string;
  hunks: Array<{
    id: string;
    kind: "equal" | "graphical_only" | "code_only" | "conflict";
    startLine: number;
    endLine: number;
    graphicalLines: string[];
    codeLines: string[];
  }>;
} | null>(null);

function refreshFromGraphical() {
  const { documents: docs, sync } = generateCodeDocuments(store.project, irSync);
  documents.value = docs;
  syncState.value = sync.status;
  store.statusMessage = `代码视图已从图形化刷新 (${docs.length} 文件)`;
}

watch(
  () => store.project.logic.blockly,
  () => refreshFromGraphical(),
  { immediate: true, deep: true }
);

function onChange(payload: { filePath: string; content: string }) {
  const idx = documents.value.findIndex((d) => d.filePath === payload.filePath);
  if (idx >= 0 && !documents.value[idx].readOnly) {
    documents.value[idx] = { ...documents.value[idx], content: payload.content };
  }
}

function requestSyncBack() {
  const modified: Record<string, string> = {};
  for (const d of documents.value) {
    if (d.zone === "user" || !d.readOnly) modified[d.filePath] = d.content;
  }
  // Also include generated logic if user somehow edited (should be read-only)
  for (const d of documents.value) {
    if (d.zone === "generated") modified[d.filePath] = d.content;
  }
  const result = irSync.syncCodeToIr(store.project, modified);
  syncState.value = result.status;
  if (result.conflicts.length > 0) {
    openConflict(result.conflicts[0]);
  }
  store.statusMessage = `代码 → IR 同步: ${result.status.state}`;
}

function openConflict(conflict: SyncConflict) {
  const diff = irSync.getThreeWayDiff(conflict.id);
  activeConflict.value = {
    conflictId: conflict.id,
    filePath: conflict.codeFile ?? "generated/logic/nexora_logic.c",
    hunks: (diff?.hunks ?? []).map((h) => ({
      id: h.id,
      kind: h.kind,
      startLine: h.startLine,
      endLine: h.endLine,
      graphicalLines: h.graphicalLines,
      codeLines: h.codeLines,
    })),
  };
  conflictOpen.value = true;
}

function resolveConflict(payload: {
  conflictId: string;
  resolution: "keep_graphical" | "keep_code" | "manual_merge";
}) {
  const result = irSync.resolveConflict(store.project, payload.conflictId, payload.resolution);
  syncState.value = result.status;
  conflictOpen.value = false;
  refreshFromGraphical();
  store.statusMessage = `冲突已解决: ${payload.resolution}`;
}

const diagMap = computed(() => {
  const map: Record<string, typeof store.validationReport.diagnostics> = {};
  for (const d of store.validationReport.diagnostics) {
    const fp = d.path ?? "project";
    (map[fp] ??= []).push(d);
  }
  return map;
});
</script>

<template>
  <div class="code-host">
    <div class="bar">
      <NxBadge tone="primary">代码模式</NxBadge>
      <button class="btn" @click="refreshFromGraphical">从图形化重新生成</button>
      <button class="btn" @click="requestSyncBack">回写同步到 IR</button>
      <span class="meta">状态: {{ syncState.state }} · 冲突 {{ syncState.conflicts.length }}</span>
    </div>
    <CodeEditorWorkspace
      :project="store.project"
      :documents="documents"
      :diagnostics="diagMap"
      :sync-status="syncState"
      @change="onChange"
      @request-sync-back="requestSyncBack"
      @open-conflict-merge="() => syncState.conflicts[0] && openConflict(syncState.conflicts[0])"
    />
    <ConflictMergeDialog
      v-if="conflictOpen && activeConflict"
      :conflict-id="activeConflict.conflictId"
      :file-path="activeConflict.filePath"
      :hunks="activeConflict.hunks"
      @resolve="resolveConflict"
      @cancel="conflictOpen = false"
    />
  </div>
</template>

<style scoped>
.code-host { display: flex; flex-direction: column; height: 100%; position: relative; }
.bar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--nx-color-border-subtle); background: var(--nx-color-background-elevated); }
.btn { height: 26px; padding: 0 10px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm); background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; cursor: pointer; }
.meta { font-size: 11px; color: var(--nx-color-text-muted); }
</style>

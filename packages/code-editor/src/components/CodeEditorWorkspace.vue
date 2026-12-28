<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  CodeEditorDocument,
  NexoraProject,
  ProjectDiagnostic,
  SyncStatus,
} from "@nexora/core-model";
import { createCodeEditorController } from "../controller.js";
import { buildProjectFileTree, getZoneBadge } from "../file-tree.js";
import { getCompletionSuggestions, tokenizeCCode } from "../language.js";
import { replaceAcrossDocuments, searchAcrossDocuments } from "../search.js";

const props = defineProps<{
  project: NexoraProject;
  documents: CodeEditorDocument[];
  diagnostics?: Record<string, ProjectDiagnostic[]>;
  syncStatus?: SyncStatus;
}>();

const emit = defineEmits<{
  (e: "change", payload: { filePath: string; content: string }): void;
  (e: "request-sync-back"): void;
  (e: "open-conflict-merge"): void;
}>();

const controller = createCodeEditorController();
const version = ref(0);
const searchQuery = ref("");
const replaceText = ref("");
const caseSensitive = ref(false);
const useRegex = ref(false);
const showSearch = ref(false);
const readOnlyNotice = ref<string | null>(null);
const completionPrefix = ref("");

watch(
  () => props.documents,
  (docs) => {
    for (const d of docs) {
      controller.openDocument(d);
    }
    version.value += 1;
  },
  { immediate: true, deep: true }
);

watch(
  () => props.diagnostics,
  (diagMap) => {
    if (!diagMap) return;
    for (const [fp, list] of Object.entries(diagMap)) {
      controller.setDiagnostics(fp, list);
    }
    version.value += 1;
  },
  { immediate: true, deep: true }
);

const fileTree = computed(() => {
  void version.value;
  return buildProjectFileTree(controller.listDocuments());
});

const openTabs = computed(() => {
  void version.value;
  return controller.getOpenTabs();
});

const activeDoc = computed(() => {
  void version.value;
  return controller.getActiveDocument();
});

const highlightedLines = computed(() => {
  if (!activeDoc.value) return [];
  return tokenizeCCode(activeDoc.value.content);
});

const searchResults = computed(() => {
  void version.value;
  if (!searchQuery.value) return [];
  return searchAcrossDocuments(controller.listDocuments(), searchQuery.value, {
    caseSensitive: caseSensitive.value,
    useRegex: useRegex.value,
  });
});

const completions = computed(() => {
  if (!completionPrefix.value) return [];
  return getCompletionSuggestions(props.project, completionPrefix.value).slice(0, 8);
});

const activeDiagnostics = computed(() => {
  void version.value;
  if (!activeDoc.value) return [];
  return controller.getDiagnostics(activeDoc.value.filePath);
});

function handleSelectFile(filePath: string) {
  controller.switchTab(filePath);
  readOnlyNotice.value = null;
  version.value += 1;
}

function handleInput(nextContent: string) {
  if (!activeDoc.value) return;
  const res = controller.updateDocumentContent(activeDoc.value.filePath, nextContent);
  if (!res.ok) {
    readOnlyNotice.value = res.reason ?? "只读文件禁止编辑";
    return;
  }
  readOnlyNotice.value = null;
  version.value += 1;
  emit("change", { filePath: activeDoc.value.filePath, content: nextContent });
}

function handleFormat() {
  const res = controller.formatActiveDocument(2);
  if (!res.ok) {
    readOnlyNotice.value = res.reason ?? "无法格式化";
    return;
  }
  version.value += 1;
  if (activeDoc.value) {
    emit("change", { filePath: activeDoc.value.filePath, content: activeDoc.value.content });
  }
}

function handleReplaceAll() {
  const res = replaceAcrossDocuments(
    controller.listDocuments(),
    searchQuery.value,
    replaceText.value,
    { caseSensitive: caseSensitive.value, useRegex: useRegex.value }
  );
  for (const item of res.results) {
    if (!item.blocked && item.replacedCount > 0) {
      controller.updateDocumentContent(item.filePath, item.content);
      emit("change", { filePath: item.filePath, content: item.content });
    }
  }
  if (res.skippedReadOnlyFiles.length > 0) {
    readOnlyNotice.value = `已自动跳过 ${res.skippedReadOnlyFiles.length} 个只读框架文件`;
  }
  version.value += 1;
}
</script>

<template>
  <div class="nexora-code-editor">
    <aside class="file-tree-pane">
      <div class="pane-title">工程文件树</div>
      <div v-for="group in fileTree" :key="group.path" class="tree-group">
        <div class="tree-group-header">
          <span>{{ group.name }}</span>
          <span class="zone-pill" :data-zone="group.zone">{{ group.badge }}</span>
        </div>
        <button
          v-for="file in group.children"
          :key="file.path"
          type="button"
          class="tree-file-item"
          :class="{ active: activeDoc?.filePath === file.path, readonly: file.readOnly }"
          :title="file.readOnlyReason ?? file.path"
          @click="handleSelectFile(file.path)"
        >
          <span>{{ file.readOnly ? "🔒 " : "" }}{{ file.name }}</span>
        </button>
      </div>
    </aside>

    <section class="editor-main">
      <header class="editor-tabs-bar">
        <div class="tabs-list">
          <button
            v-for="tab in openTabs"
            :key="tab.filePath"
            type="button"
            class="tab-item"
            :class="{ active: activeDoc?.filePath === tab.filePath }"
            @click="handleSelectFile(tab.filePath)"
          >
            <span>{{ tab.readOnly ? "🔒 " : "" }}{{ tab.title }}{{ tab.dirty ? " ●" : "" }}</span>
            <span class="tab-close" @click.stop="controller.closeTab(tab.filePath); version += 1">×</span>
          </button>
        </div>
        <div class="editor-actions">
          <button type="button" @click="showSearch = !showSearch">搜索/替换</button>
          <button type="button" @click="handleFormat">格式化</button>
          <button
            v-if="syncStatus?.state === 'conflict'"
            type="button"
            class="conflict-btn"
            @click="emit('open-conflict-merge')"
          >
            解决同步冲突 ({{ syncStatus.conflicts.length }})
          </button>
          <button type="button" @click="emit('request-sync-back')">回写到图形化</button>
        </div>
      </header>

      <div v-if="activeDoc" class="breadcrumbs-bar">
        <span>{{ activeDoc.filePath }}</span>
        <span class="zone-pill" :data-zone="activeDoc.zone">{{ getZoneBadge(activeDoc.zone).badge }}</span>
        <span v-if="readOnlyNotice" class="readonly-warning">{{ readOnlyNotice }}</span>
      </div>

      <div v-if="showSearch" class="search-panel">
        <input v-model="searchQuery" type="text" placeholder="搜索内容..." />
        <input v-model="replaceText" type="text" placeholder="替换为..." />
        <label><input v-model="caseSensitive" type="checkbox" /> 区分大小写</label>
        <label><input v-model="useRegex" type="checkbox" /> 正则</label>
        <button type="button" @click="handleReplaceAll">跨文件全部替换</button>
        <span class="match-count">匹配: {{ searchResults.length }}</span>
      </div>

      <div v-if="activeDoc" class="code-surface">
        <textarea
          class="code-textarea"
          :value="activeDoc.content"
          :readonly="activeDoc.readOnly || activeDoc.zone === 'framework'"
          spellcheck="false"
          @input="handleInput(($event.target as HTMLTextAreaElement).value)"
        />
        <pre class="highlight-preview" aria-hidden="true"><div v-for="(lineTokens, idx) in highlightedLines" :key="idx" class="code-line"><span class="line-num">{{ idx + 1 }}</span><span v-for="(tok, tIdx) in lineTokens" :key="tIdx" :class="'tok-' + tok.kind">{{ tok.text }}</span></div></pre>
      </div>

      <div v-if="completions.length > 0" class="completion-popup">
        <div v-for="c in completions" :key="c.label" class="completion-item">
          <strong>{{ c.label }}</strong>
          <small>{{ c.detail }}</small>
        </div>
      </div>

      <footer v-if="activeDiagnostics.length > 0" class="diagnostics-pane">
        <div v-for="(d, idx) in activeDiagnostics" :key="idx" class="diag-row" :data-severity="d.severity">
          <span>[{{ d.code }}] {{ d.message }}</span>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.nexora-code-editor { display: flex; height: 100%; background: #0b1120; color: #e2e8f0; font-family: monospace; }
.file-tree-pane { width: 250px; border-right: 1px solid #1e293b; padding: 10px; overflow-y: auto; }
.pane-title { font-weight: 700; font-size: 13px; margin-bottom: 8px; }
.tree-group { margin-bottom: 12px; }
.tree-group-header { display: flex; justify-content: space-between; font-size: 11px; color: #94a3b8; margin-bottom: 4px; }
.tree-file-item { width: 100%; text-align: left; padding: 5px 8px; background: transparent; color: #cbd5e1; border: none; border-radius: 4px; cursor: pointer; font-size: 12px; }
.tree-file-item.active { background: #1e293b; color: #fff; }
.tree-file-item.readonly { color: #64748b; }
.editor-main { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.editor-tabs-bar { display: flex; justify-content: space-between; align-items: center; background: #111827; border-bottom: 1px solid #1e293b; padding: 4px 8px; }
.tabs-list, .editor-actions { display: flex; gap: 6px; align-items: center; }
.tab-item { display: flex; gap: 6px; align-items: center; padding: 4px 10px; background: #1e293b; color: #cbd5e1; border: none; border-radius: 4px; cursor: pointer; font-size: 12px; }
.tab-item.active { background: #334155; color: #fff; }
.breadcrumbs-bar { display: flex; gap: 10px; align-items: center; padding: 4px 10px; font-size: 11px; background: #0f172a; border-bottom: 1px solid #1e293b; }
.readonly-warning { color: #fbbf24; }
.search-panel { display: flex; gap: 8px; align-items: center; padding: 6px 10px; background: #1e293b; font-size: 12px; }
.code-surface { flex: 1; display: grid; grid-template-columns: 1fr 1fr; overflow: auto; }
.code-textarea { width: 100%; height: 100%; background: #0b1120; color: #e2e8f0; border: none; padding: 10px; font-family: monospace; font-size: 13px; resize: none; }
.highlight-preview { margin: 0; padding: 10px; background: #0f172a; border-left: 1px solid #1e293b; overflow: auto; font-size: 13px; }
.line-num { display: inline-block; width: 32px; color: #475569; user-select: none; }
.tok-keyword { color: #c084fc; }
.tok-type { color: #38bdf8; }
.tok-string { color: #4ade80; }
.tok-comment { color: #64748b; }
.tok-number { color: #fb923c; }
.tok-preprocessor { color: #f472b6; }
.tok-macro { color: #facc15; }
.diagnostics-pane { border-top: 1px solid #1e293b; padding: 6px 10px; max-height: 120px; overflow-y: auto; font-size: 12px; }
</style>

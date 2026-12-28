<script setup lang="ts">
import { ref } from "vue";

export interface ConflictHunkItem {
  id: string;
  kind: "equal" | "graphical_only" | "code_only" | "conflict";
  startLine: number;
  endLine: number;
  graphicalLines: string[];
  codeLines: string[];
}

const props = defineProps<{
  conflictId: string;
  filePath: string;
  hunks: ConflictHunkItem[];
}>();

const emit = defineEmits<{
  (e: "resolve", payload: {
    conflictId: string;
    resolution: "keep_graphical" | "keep_code" | "manual_merge";
    hunkChoices?: Record<string, { side: "graphical" | "code" }>;
  }): void;
  (e: "cancel"): void;
}>();

const choices = ref<Record<string, { side: "graphical" | "code" }>>({});

function selectSide(hunkId: string, side: "graphical" | "code") {
  choices.value = { ...choices.value, [hunkId]: { side } };
}
</script>

<template>
  <div class="conflict-merge-dialog">
    <header class="dialog-header">
      <h3>双向同步冲突对比 — {{ props.filePath }}</h3>
      <button type="button" @click="emit('cancel')">关闭</button>
    </header>
    <div class="hunks-list">
      <div v-for="h in props.hunks" :key="h.id" class="hunk-row" :data-kind="h.kind">
        <div class="hunk-meta">
          <span>行 {{ h.startLine }}~{{ h.endLine }} ({{ h.kind }})</span>
          <div v-if="h.kind === 'conflict'" class="hunk-btns">
            <button type="button" @click="selectSide(h.id, 'graphical')">采用图形化</button>
            <button type="button" @click="selectSide(h.id, 'code')">采用代码</button>
          </div>
        </div>
        <div class="hunk-columns">
          <pre class="col-graphical">{{ h.graphicalLines.join("\n") }}</pre>
          <pre class="col-code">{{ h.codeLines.join("\n") }}</pre>
        </div>
      </div>
    </div>
    <footer class="dialog-footer">
      <button type="button" @click="emit('resolve', { conflictId: props.conflictId, resolution: 'keep_graphical' })">
        全部保留图形化版本
      </button>
      <button type="button" @click="emit('resolve', { conflictId: props.conflictId, resolution: 'keep_code' })">
        全部保留代码版本
      </button>
      <button
        type="button"
        @click="emit('resolve', { conflictId: props.conflictId, resolution: 'manual_merge', hunkChoices: choices })"
      >
        应用手动合并
      </button>
    </footer>
  </div>
</template>

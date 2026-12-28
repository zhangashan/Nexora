<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { NexoraProject, SyncStatus } from "@nexora/core-model";
import {
  BLOCK_CATEGORIES,
  getBlockDefinition,
  searchToolboxBlocks,
  type BlockCategoryId,
} from "../toolbox.js";
import {
  buildProjectReferenceOptions,
  resolveWidgetDisplayLabel,
  type WorkspaceBlockNode,
} from "../linkers.js";
import { createBlocklyEditorController } from "../controller.js";

const props = defineProps<{
  project: NexoraProject;
  syncStatus?: SyncStatus;
}>();

const emit = defineEmits<{
  (e: "workspace-change", state: NexoraProject["logic"]["blockly"]): void;
  (e: "request-sync"): void;
}>();

const controller = createBlocklyEditorController();
const activeCategory = ref<BlockCategoryId>("events");
const searchQuery = ref("");
const zoom = ref(1);
const selectedBlockId = ref<string | null>(null);
const renderVersion = ref(0);

controller.onWorkspaceChanged((state) => {
  renderVersion.value += 1;
  emit("workspace-change", state);
});

watch(
  () => props.project,
  (proj) => {
    controller.loadFromProject(proj);
    renderVersion.value += 1;
  },
  { immediate: true }
);

const toolboxBlocks = computed(() =>
  searchToolboxBlocks(searchQuery.value, searchQuery.value ? undefined : activeCategory.value)
);

const refOptions = computed(() => {
  void renderVersion.value;
  return buildProjectReferenceOptions(props.project);
});

const topBlocks = computed<WorkspaceBlockNode[]>(() => {
  void renderVersion.value;
  return controller.getTopBlocks();
});

function flattenChain(head?: WorkspaceBlockNode): WorkspaceBlockNode[] {
  const list: WorkspaceBlockNode[] = [];
  let curr = head;
  while (curr) {
    list.push(curr);
    curr = curr.next?.block;
  }
  return list;
}

function getCategoryColor(type: string): string {
  const def = getBlockDefinition(type);
  const cat = BLOCK_CATEGORIES.find((c) => c.id === def?.category);
  return cat?.color ?? "#64748B";
}

function handleAddBlock(type: string) {
  if (selectedBlockId.value) {
    const added = controller.insertBlockAfter(selectedBlockId.value, type);
    if (added) {
      selectedBlockId.value = added.id;
      return;
    }
  }
  const top = controller.addTopBlock(type);
  selectedBlockId.value = top.id;
}

function handleFieldChange(blockId: string, fieldName: string, value: string | number | boolean) {
  controller.updateBlockFields(blockId, { [fieldName]: value });
}

function handleDelete(blockId: string) {
  controller.deleteBlock(blockId);
  if (selectedBlockId.value === blockId) {
    selectedBlockId.value = null;
  }
}

function adjustZoom(delta: number) {
  controller.setZoom(zoom.value + delta);
  zoom.value = controller.getZoom();
}
</script>

<template>
  <div class="nexora-blockly-workspace">
    <aside class="nexora-blockly-toolbox">
      <div class="toolbox-search">
        <input
          v-model="searchQuery"
          type="text"
          placeholder="搜索积木（如 GPIO、Wi-Fi、延时）..."
          class="toolbox-search-input"
        />
      </div>
      <div class="toolbox-categories">
        <button
          v-for="cat in BLOCK_CATEGORIES"
          :key="cat.id"
          type="button"
          class="category-pill"
          :class="{ active: activeCategory === cat.id && !searchQuery }"
          :style="{ borderLeftColor: cat.color }"
          @click="activeCategory = cat.id; searchQuery = ''"
        >
          <span class="cat-dot" :style="{ backgroundColor: cat.color }" />
          <span>{{ cat.name }}</span>
        </button>
      </div>
      <div class="toolbox-items">
        <button
          v-for="blk in toolboxBlocks"
          :key="blk.type"
          type="button"
          class="toolbox-block-btn"
          :style="{ borderLeftColor: getCategoryColor(blk.type) }"
          @click="handleAddBlock(blk.type)"
        >
          <strong>{{ blk.label }}</strong>
          <small>{{ blk.description }}</small>
        </button>
      </div>
    </aside>

    <section class="nexora-blockly-canvas-wrap">
      <header class="workspace-toolbar">
        <div class="toolbar-group">
          <button type="button" :disabled="!controller.canUndo()" @click="controller.undo()">撤销</button>
          <button type="button" :disabled="!controller.canRedo()" @click="controller.redo()">重做</button>
          <button type="button" @click="adjustZoom(-0.1)">-</button>
          <span>{{ Math.round(zoom * 100) }}%</span>
          <button type="button" @click="adjustZoom(0.1)">+</button>
        </div>
        <div class="toolbar-status">
          <span class="sync-badge" :data-state="syncStatus?.state ?? 'synced'">
            同步状态: {{ syncStatus?.state ?? "synced" }}
          </span>
          <button type="button" class="sync-btn" @click="emit('request-sync')">同步到 IR / C 代码</button>
        </div>
      </header>

      <div class="workspace-canvas" :style="{ transform: `scale(${zoom})`, transformOrigin: '0 0' }">
        <div v-for="root in topBlocks" :key="root.id" class="block-stack">
          <div
            v-for="blk in flattenChain(root)"
            :key="blk.id"
            class="block-card"
            :class="{ selected: selectedBlockId === blk.id }"
            :style="{ borderLeftColor: getCategoryColor(blk.type) }"
            @click.stop="selectedBlockId = blk.id"
          >
            <div class="block-header">
              <span class="block-title">{{ getBlockDefinition(blk.type)?.label ?? blk.type }}</span>
              <span v-if="blk.type === 'nexora_on_widget_event' && blk.fields?.WIDGET_ID" class="widget-tag">
                {{ resolveWidgetDisplayLabel(project, String(blk.fields.WIDGET_ID)) }}
              </span>
              <button type="button" class="delete-btn" @click.stop="handleDelete(blk.id)">×</button>
            </div>
            <div v-if="blk.fields" class="block-fields">
              <label v-for="(val, key) in blk.fields" :key="key" class="field-item">
                <span>{{ key }}</span>
                <select
                  v-if="key === 'WIDGET_ID' || key === 'LABEL_ID' || key === 'LED_ID'"
                  :value="String(val)"
                  @change="handleFieldChange(blk.id, String(key), ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="opt in refOptions.widgets" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <select
                  v-else-if="key === 'PERIPH_ID'"
                  :value="String(val)"
                  @change="handleFieldChange(blk.id, String(key), ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="opt in refOptions.peripherals" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <select
                  v-else-if="key === 'VAR_ID'"
                  :value="String(val)"
                  @change="handleFieldChange(blk.id, String(key), ($event.target as HTMLSelectElement).value)"
                >
                  <option v-for="opt in refOptions.variables" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </option>
                </select>
                <input
                  v-else
                  :value="String(val)"
                  @input="handleFieldChange(blk.id, String(key), ($event.target as HTMLInputElement).value)"
                />
              </label>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.nexora-blockly-workspace { display: flex; height: 100%; background: #0f172a; color: #e2e8f0; font-family: sans-serif; }
.nexora-blockly-toolbox { width: 280px; border-right: 1px solid #1e293b; display: flex; flex-direction: column; padding: 10px; gap: 8px; }
.toolbox-search-input { width: 100%; padding: 6px 8px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; }
.toolbox-categories { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.category-pill { display: flex; align-items: center; gap: 6px; padding: 6px 8px; background: #1e293b; color: #cbd5e1; border: none; border-left: 3px solid transparent; border-radius: 6px; cursor: pointer; font-size: 12px; }
.category-pill.active { background: #334155; color: #fff; }
.cat-dot { width: 8px; height: 8px; border-radius: 999px; }
.toolbox-items { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
.toolbox-block-btn { text-align: left; padding: 8px; background: #1e293b; color: #f1f5f9; border: none; border-left: 4px solid #64748b; border-radius: 6px; cursor: pointer; display: flex; flex-direction: column; gap: 2px; }
.toolbox-block-btn small { color: #94a3b8; font-size: 11px; }
.nexora-blockly-canvas-wrap { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
.workspace-toolbar { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; border-bottom: 1px solid #1e293b; background: #111827; }
.toolbar-group, .toolbar-status { display: flex; align-items: center; gap: 8px; }
.workspace-canvas { flex: 1; overflow: auto; padding: 16px; display: flex; flex-wrap: wrap; gap: 20px; align-content: flex-start; }
.block-stack { display: flex; flex-direction: column; gap: 4px; min-width: 300px; }
.block-card { background: #1e293b; border-left: 5px solid #3b82f6; border-radius: 8px; padding: 10px; cursor: pointer; }
.block-card.selected { outline: 2px solid #60a5fa; }
.block-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.block-title { font-weight: 600; font-size: 13px; }
.widget-tag { font-size: 11px; background: #334155; padding: 2px 6px; border-radius: 4px; }
.block-fields { display: flex; flex-wrap: wrap; gap: 8px; }
.field-item { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: #94a3b8; }
.field-item input, .field-item select { background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 4px; padding: 3px 6px; font-size: 12px; }
</style>

<script setup lang="ts">
import { computed, ref } from "vue";
import type { UiWidget, WidgetId } from "@nexora/core-model";
import { buildTreeHierarchy } from "@nexora/design-system";
import {
  buildSetWidgetsLockPatch,
  buildSetWidgetsVisibilityPatch,
} from "@nexora/ui-designer";
import { useProjectStore } from "../../stores/projectStore";
import NxIcon from "../ds/NxIcon.vue";

const store = useProjectStore();
const expandedIds = ref<Set<string>>(new Set());

const widgetMap = computed(() => {
  const map = new Map<WidgetId, UiWidget>();
  for (const w of store.activePage?.widgets ?? []) {
    map.set(w.id, w);
  }
  return map;
});

const treeNodes = computed(() => {
  const widgets = [...(store.activePage?.widgets ?? [])].sort((a, b) => b.zIndex - a.zIndex);
  return buildTreeHierarchy(
    widgets,
    expandedIds.value,
    new Set(store.selectedWidgetIds),
    (w) => ({
      id: w.id,
      label: w.name,
      sublabel: w.type,
      parentId: w.parentId,
      locked: w.locked,
      visible: w.visible,
    })
  );
});

function toggleExpand(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

function handleSelect(ev: MouseEvent, id: string) {
  store.toggleWidgetSelection(id as WidgetId, ev.shiftKey || ev.metaKey || ev.ctrlKey);
}

function toggleLock(id: string) {
  const w = widgetMap.value.get(id as WidgetId);
  if (!w) return;
  store.applyPatch(buildSetWidgetsLockPatch([w.id], !w.locked));
}

function toggleVisible(id: string) {
  const w = widgetMap.value.get(id as WidgetId);
  if (!w) return;
  store.applyPatch(buildSetWidgetsVisibilityPatch([w.id], !w.visible));
}
</script>

<template>
  <div class="tree-panel">
    <div class="tree-header">
      <span>控件树 ({{ store.activePage?.widgets.length ?? 0 }})</span>
      <span class="hint">双向选中同步</span>
    </div>
    <div class="tree-list">
      <div
        v-for="node in treeNodes"
        :key="node.id"
        class="tree-row"
        :class="{ selected: node.selected, hidden: node.visible === false }"
        :style="{ paddingLeft: (8 + node.depth * 14) + 'px' }"
        @click="handleSelect($event, node.id)"
      >
        <button
          v-if="node.hasChildren"
          class="icon-btn"
          @click.stop="toggleExpand(node.id)"
        >
          <NxIcon :name="node.expanded ? 'chevronDown' : 'chevronRight'" :size="12" />
        </button>
        <span v-else class="indent-dot" />

        <span class="node-label">{{ node.label }}</span>
        <span class="node-type">{{ node.sublabel }}</span>

        <div class="row-actions" @click.stop>
          <button
            class="icon-btn"
            :class="{ active: node.locked }"
            title="锁定/解锁"
            @click="toggleLock(node.id)"
          >
            <NxIcon :name="node.locked ? 'lock' : 'unlock'" :size="12" />
          </button>
          <button
            class="icon-btn"
            :class="{ active: node.visible === false }"
            title="显示/隐藏"
            @click="toggleVisible(node.id)"
          >
            <NxIcon :name="node.visible === false ? 'eyeOff' : 'eye'" :size="12" />
          </button>
        </div>
      </div>
      <div v-if="treeNodes.length === 0" class="empty-tip">当前页面暂无控件，请从组件库添加</div>
    </div>
  </div>
</template>

<style scoped>
.tree-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.tree-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--nx-color-text-muted);
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.hint {
  font-weight: 400;
  font-size: 10px;
}
.tree-list {
  flex: 1;
  overflow: auto;
  padding: 4px 0;
}
.tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding-right: 6px;
  cursor: pointer;
  font-size: 12px;
  color: var(--nx-color-text-secondary);
}
.tree-row:hover {
  background: var(--nx-color-surface-hover);
}
.tree-row.selected {
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-text);
}
.tree-row.hidden {
  opacity: 0.5;
}
.indent-dot {
  width: 12px;
  flex-shrink: 0;
}
.node-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.node-type {
  font-size: 10px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
}
.row-actions {
  display: flex;
  gap: 2px;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--nx-color-text-muted);
  cursor: pointer;
}
.icon-btn:hover {
  background: var(--nx-color-surface-active);
  color: var(--nx-color-text);
}
.icon-btn.active {
  color: var(--nx-color-warning);
}
.empty-tip {
  padding: 16px 12px;
  font-size: 12px;
  color: var(--nx-color-text-muted);
  text-align: center;
}
</style>

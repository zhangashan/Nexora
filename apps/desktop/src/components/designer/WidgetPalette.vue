<script setup lang="ts">
import { computed, ref } from "vue";
import {
  WIDGET_CATALOG,
  WIDGET_CATEGORIES,
  createWidgetFromCatalog,
  type WidgetCatalogItem,
} from "@nexora/ui-designer";
import { useProjectStore } from "../../stores/projectStore";

const store = useProjectStore();
const search = ref("");

const grouped = computed(() => {
  const q = search.value.trim().toLowerCase();
  return WIDGET_CATEGORIES.map((cat) => ({
    ...cat,
    items: WIDGET_CATALOG.filter(
      (item) =>
        item.category === cat.id &&
        (!q ||
          item.label.toLowerCase().includes(q) ||
          item.type.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q))
    ),
  })).filter((g) => g.items.length > 0);
});

function handleAddClick(item: WidgetCatalogItem) {
  const page = store.activePage;
  if (!page) return;
  const maxZ = page.widgets.reduce((acc, w) => Math.max(acc, w.zIndex), 0);
  const w = createWidgetFromCatalog(page.id, item.id, {
    x: Math.max(0, Math.round((page.width - item.defaultWidth) / 2)),
    y: Math.max(0, Math.round((page.height - item.defaultHeight) / 2)),
    zIndex: maxZ + 1,
  });
  store.uiDesigner.addWidget(page.id, w);
}

function handleDragStart(ev: DragEvent, item: WidgetCatalogItem) {
  ev.dataTransfer?.setData("application/x-nexora-widget", item.id);
  ev.dataTransfer?.setDragImage?.(ev.target as Element, 10, 10);
}
</script>

<template>
  <div class="palette">
    <div class="palette-search">
      <input v-model="search" type="text" placeholder="搜索控件（按钮、图表、开关...）" />
    </div>
    <div class="palette-list">
      <section v-for="group in grouped" :key="group.id" class="cat-section">
        <div class="cat-title">{{ group.label }} ({{ group.items.length }})</div>
        <div class="widget-grid">
          <button
            v-for="item in group.items"
            :key="item.id"
            class="widget-card"
            draggable="true"
            :title="item.description + '（点击添加或拖入画布）'"
            @click="handleAddClick(item)"
            @dragstart="handleDragStart($event, item)"
          >
            <span class="w-name">{{ item.label.split(' ')[0] }}</span>
            <span class="w-type">{{ item.type }}</span>
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.palette {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.palette-search {
  padding: 8px;
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.palette-search input {
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 12px;
}
.palette-list {
  flex: 1;
  overflow: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.cat-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--nx-color-text-muted);
  margin-bottom: 6px;
}
.widget-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.widget-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 8px;
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  cursor: grab;
  text-align: left;
}
.widget-card:hover {
  border-color: var(--nx-color-primary);
  background: var(--nx-color-surface-hover);
}
.w-name {
  font-size: 12px;
  font-weight: 500;
}
.w-type {
  font-size: 10px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
}
</style>

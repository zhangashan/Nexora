<script setup lang="ts">
import { ref } from "vue";
import type { UiPage } from "@nexora/core-model";
import {
  buildAddPagePatch,
  buildDeletePagePatch,
  buildDuplicatePagePatch,
  buildUpdatePagePatch,
  toggleResolutionOrientation,
} from "@nexora/ui-designer";
import { useProjectStore } from "../../stores/projectStore";
import NxIcon from "../ds/NxIcon.vue";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const editingPageId = ref<string | null>(null);
const editingName = ref("");

const RESOLUTION_PRESETS = [
  { label: "240×320 (ST7789 竖屏)", width: 240, height: 320 },
  { label: "320×240 (ST7789 横屏)", width: 320, height: 240 },
  { label: "320×480 (ILI9488 竖屏)", width: 320, height: 480 },
  { label: "480×320 (ILI9488 横屏)", width: 480, height: 320 },
];

function handleAddPage() {
  const disp = store.project.hardware.display;
  const order = store.project.ui.pages.length;
  const { patch, page } = buildAddPagePatch({
    name: `页面 ${order + 1}`,
    width: disp.width,
    height: disp.height,
    order,
  });
  if (store.applyPatch(patch).applied) {
    store.selectPage(page.id);
  }
}

function handleDuplicatePage(page: UiPage) {
  const { patch, page: copy } = buildDuplicatePagePatch(page, store.project.ui.pages.length);
  if (store.applyPatch(patch).applied) {
    store.selectPage(copy.id);
  }
}

function handleDeletePage(page: UiPage) {
  if (store.project.ui.pages.length <= 1) return;
  store.applyPatch(buildDeletePagePatch(page.id));
  const fallback = store.project.ui.pages[0];
  if (fallback) store.selectPage(fallback.id);
}

function startRename(page: UiPage) {
  editingPageId.value = page.id;
  editingName.value = page.name;
}

function commitRename(page: UiPage) {
  const next = editingName.value.trim();
  if (next && next !== page.name) {
    store.applyPatch(buildUpdatePagePatch(page.id, { name: next }));
  }
  editingPageId.value = null;
}

function applyResolution(width: number, height: number) {
  store.uiDesigner.resizeActivePageWithLayout(width, height);
}

function toggleOrientation() {
  if (!store.activePage) return;
  const next = toggleResolutionOrientation(store.activePage.width, store.activePage.height);
  store.uiDesigner.resizeActivePageWithLayout(next.width, next.height);
}
</script>

<template>
  <div class="page-mgr">
    <div class="section-head">
      <span>页面列表 ({{ store.project.ui.pages.length }})</span>
      <button class="small-btn" @click="handleAddPage">
        <NxIcon name="plus" :size="12" /> 新增
      </button>
    </div>

    <div class="page-list">
      <div
        v-for="p in store.project.ui.pages"
        :key="p.id"
        class="page-item"
        :class="{ active: store.activePage?.id === p.id }"
        @click="store.selectPage(p.id)"
      >
        <div class="page-info">
          <input
            v-if="editingPageId === p.id"
            v-model="editingName"
            class="rename-input"
            @blur="commitRename(p)"
            @keydown.enter="commitRename(p)"
            @click.stop
          />
          <span v-else class="page-name" @dblclick.stop="startRename(p)">{{ p.name }}</span>
          <span class="page-meta">{{ p.width }}×{{ p.height }} · {{ p.widgets.length }} 控件</span>
        </div>
        <div class="page-actions" @click.stop>
          <NxBadge v-if="p.isEntryPage" tone="primary">入口</NxBadge>
          <button class="icon-btn" title="复制页面" @click="handleDuplicatePage(p)">
            <NxIcon name="copy" :size="12" />
          </button>
          <button
            class="icon-btn"
            title="删除页面"
            :disabled="store.project.ui.pages.length <= 1"
            @click="handleDeletePage(p)"
          >
            <NxIcon name="trash" :size="12" />
          </button>
        </div>
      </div>
    </div>

    <div v-if="store.activePage" class="res-box">
      <div class="res-title">当前页面分辨率与方向（自适应重算）</div>
      <div class="res-presets">
        <button
          v-for="preset in RESOLUTION_PRESETS"
          :key="preset.label"
          class="preset-btn"
          :class="{
            active:
              store.activePage.width === preset.width && store.activePage.height === preset.height,
          }"
          @click="applyResolution(preset.width, preset.height)"
        >
          {{ preset.label }}
        </button>
      </div>
      <button class="orient-btn" @click="toggleOrientation">
        <NxIcon name="rotate" :size="13" /> 一键切换横竖屏
      </button>
    </div>
  </div>
</template>

<style scoped>
.page-mgr {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--nx-color-text-muted);
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.small-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 8px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 11px;
  cursor: pointer;
}
.page-list {
  flex: 1;
  overflow: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.page-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: var(--nx-radius-sm);
  cursor: pointer;
}
.page-item:hover {
  background: var(--nx-color-surface-hover);
}
.page-item.active {
  background: var(--nx-color-primary-muted);
  border-color: var(--nx-color-primary);
}
.page-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.page-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--nx-color-text);
}
.page-meta {
  font-size: 10px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
}
.rename-input {
  height: 22px;
  padding: 0 5px;
  font-size: 12px;
  border: 1px solid var(--nx-color-primary);
  border-radius: 3px;
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
}
.page-actions {
  display: flex;
  align-items: center;
  gap: 3px;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--nx-color-text-muted);
  cursor: pointer;
}
.icon-btn:hover:not(:disabled) {
  background: var(--nx-color-surface-active);
  color: var(--nx-color-text);
}
.icon-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.res-box {
  padding: 10px;
  border-top: 1px solid var(--nx-color-border-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.res-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--nx-color-text-muted);
}
.res-presets {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.preset-btn,
.orient-btn {
  padding: 5px 8px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text-secondary);
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}
.preset-btn.active {
  border-color: var(--nx-color-primary);
  color: var(--nx-color-primary);
  background: var(--nx-color-primary-muted);
}
.orient-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin-top: 2px;
}
</style>

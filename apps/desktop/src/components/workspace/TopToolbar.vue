<script setup lang="ts">
import type { EditorMode } from "@nexora/core-model";
import { useProjectStore } from "../../stores/projectStore";
import { useLayoutStore } from "../../stores/layoutStore";
import type { CenterWorkspaceView } from "../../types/workspaceSlots";
import NxIcon from "../ds/NxIcon.vue";
import NxBadge from "../ds/NxBadge.vue";

const projectStore = useProjectStore();
const layout = useLayoutStore();

const emit = defineEmits<{
  (e: "trigger-build"): void;
  (e: "trigger-flash"): void;
  (e: "trigger-debug"): void;
}>();

const viewTabs: Array<{ id: CenterWorkspaceView; label: string; icon: "screen" | "blocks" | "code" | "cpu" | "image" | "layers" }> = [
  { id: "design", label: "设计模式", icon: "screen" },
  { id: "blockly", label: "图形化编程", icon: "blocks" },
  { id: "code", label: "代码模式", icon: "code" },
  { id: "hardware", label: "硬件配置", icon: "cpu" },
  { id: "assets", label: "资源管理", icon: "image" },
  { id: "extensions", label: "扩展中心", icon: "layers" },
];

function selectView(view: CenterWorkspaceView) {
  layout.centerView = view;
  if (view === "design" || view === "blockly" || view === "code") {
    projectStore.setMode(view as EditorMode);
  }
}

function toggleAiPanel() {
  if (layout.rightOpen && layout.rightTab === "ai") {
    layout.rightTab = "inspector";
  } else {
    layout.rightOpen = true;
    layout.rightTab = "ai";
  }
}
</script>

<template>
  <header class="top-toolbar">
    <div class="tb-left">
      <div class="brand">
        <span class="brand-dot" />
        <strong>Nexora</strong>
        <span class="project-name">{{ projectStore.project.meta.name }}</span>
      </div>
      <div class="history-btns">
        <button class="tb-btn" :disabled="!projectStore.canUndo" title="撤销 (Ctrl+Z)" @click="projectStore.undo()">
          <NxIcon name="undo" :size="14" />
        </button>
        <button class="tb-btn" :disabled="!projectStore.canRedo" title="重做 (Ctrl+Y)" @click="projectStore.redo()">
          <NxIcon name="redo" :size="14" />
        </button>
      </div>
    </div>

    <nav class="mode-switcher" aria-label="工作模式切换">
      <button
        v-for="tab in viewTabs"
        :key="tab.id"
        class="mode-btn"
        :class="{ active: layout.centerView === tab.id }"
        @click="selectView(tab.id)"
      >
        <NxIcon :name="tab.icon" :size="14" />
        <span>{{ tab.label }}</span>
      </button>
    </nav>

    <div class="tb-right">
      <NxBadge :tone="projectStore.validationReport.valid ? 'success' : 'danger'">
        {{ projectStore.validationReport.valid ? '模型校验通过' : `${projectStore.validationReport.errorCount} 错误` }}
      </NxBadge>
      <button class="tb-btn" title="编译固件" @click="emit('trigger-build')">
        <NxIcon name="build" :size="14" /> <span>编译</span>
      </button>
      <button class="tb-btn" title="烧录设备" @click="emit('trigger-flash')">
        <NxIcon name="flash" :size="14" /> <span>烧录</span>
      </button>
      <button class="tb-btn" title="在线真机调试" @click="emit('trigger-debug')">
        <NxIcon name="debug" :size="14" /> <span>调试</span>
      </button>
      <span class="tb-sep" />
      <button
        class="tb-btn"
        :class="{ active: layout.rightOpen && layout.rightTab === 'ai' }"
        title="AI 对话式开发助手"
        @click="toggleAiPanel"
      >
        <NxIcon name="sparkles" :size="14" /> <span>AI</span>
      </button>
      <button class="tb-btn" title="切换浅色/深色主题" @click="layout.toggleTheme()">
        <NxIcon :name="layout.theme === 'dark' ? 'sun' : 'moon'" :size="14" />
      </button>
      <button class="tb-btn" title="恢复默认布局" @click="layout.resetDefaultLayout()">
        <NxIcon name="layoutReset" :size="14" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.top-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 44px;
  padding: 0 12px;
  background: var(--nx-color-background-elevated);
  border-bottom: 1px solid var(--nx-color-border-subtle);
  flex-shrink: 0;
  user-select: none;
}
.tb-left,
.tb-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.brand-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--nx-color-primary);
}
.project-name {
  color: var(--nx-color-text-muted);
  font-size: 12px;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.history-btns {
  display: flex;
  gap: 2px;
  margin-left: 6px;
}
.mode-switcher {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border-radius: var(--nx-radius-md);
  background: var(--nx-color-background);
  border: 1px solid var(--nx-color-border-subtle);
}
.mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: transparent;
  color: var(--nx-color-text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.mode-btn:hover {
  color: var(--nx-color-text);
  background: var(--nx-color-surface-hover);
}
.mode-btn.active {
  background: var(--nx-color-primary);
  color: #fff;
  font-weight: 500;
}
.tb-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.tb-btn:hover:not(:disabled) {
  background: var(--nx-color-surface-hover);
  color: var(--nx-color-text);
}
.tb-btn.active {
  border-color: var(--nx-color-primary);
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
}
.tb-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.tb-sep {
  width: 1px;
  height: 18px;
  background: var(--nx-color-border);
}
</style>

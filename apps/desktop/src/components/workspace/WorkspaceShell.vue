<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useProjectStore } from "../../stores/projectStore";
import { useLayoutStore } from "../../stores/layoutStore";
import type { LeftNavTab, WorkspaceSlotContext, WorkspaceSlots } from "../../types/workspaceSlots";
import TopToolbar from "./TopToolbar.vue";
import BottomPanel from "./BottomPanel.vue";
import DesignerCanvas from "../designer/DesignerCanvas.vue";
import WidgetPalette from "../designer/WidgetPalette.vue";
import WidgetTree from "../designer/WidgetTree.vue";
import PageManager from "../designer/PageManager.vue";
import PropertyInspector from "../designer/PropertyInspector.vue";
import AssetManagerView from "../assets/AssetManagerView.vue";
import BlocklyWorkspaceHost from "../integration/BlocklyWorkspaceHost.vue";
import CodeEditorHost from "../integration/CodeEditorHost.vue";
import HardwareConfigHost from "../integration/HardwareConfigHost.vue";
import AiAssistantDock from "../integration/AiAssistantDock.vue";
import BuildToolchainPanel from "../integration/BuildToolchainPanel.vue";
import SerialMonitorPanel from "@nexora/device-service/components/SerialMonitorPanel.vue";
import LiveDebugPanel from "@nexora/live-debug/components/LiveDebugPanel.vue";
import PluginManagerPanel from "../extensions/PluginManagerPanel.vue";
import JtagDebugPanel from "../extensions/JtagDebugPanel.vue";
import LocalAgentSettingsPanel from "../extensions/LocalAgentSettingsPanel.vue";
import NxIcon from "../ds/NxIcon.vue";

const props = defineProps<{
  slots?: WorkspaceSlots;
}>();

const projectStore = useProjectStore();
const layout = useLayoutStore();
const buildPanelRef = ref<InstanceType<typeof BuildToolchainPanel> | null>(null);
const extensionsTab = ref<"plugins" | "agent">("plugins");

const slotContext = computed<WorkspaceSlotContext>(() => ({
  project: projectStore.project,
  activeView: layout.centerView,
  validationReport: projectStore.validationReport,
  applyPatch: projectStore.applyPatch,
  setView: (view) => {
    layout.centerView = view;
  },
}));

const leftTabs: Array<{ id: LeftNavTab; label: string; icon: "folder" | "screen" | "layers" | "widget" | "image" | "sparkles" }> = [
  { id: "project", label: "项目", icon: "folder" },
  { id: "pages", label: "页面", icon: "screen" },
  { id: "tree", label: "控件树", icon: "layers" },
  { id: "widgets", label: "组件库", icon: "widget" },
  { id: "assets", label: "资源", icon: "image" },
  { id: "extensions", label: "扩展", icon: "sparkles" },
];

function startResize(side: "left" | "right" | "bottom", startEvent: MouseEvent) {
  startEvent.preventDefault();
  const startX = startEvent.clientX;
  const startY = startEvent.clientY;
  const initLeft = layout.leftWidth;
  const initRight = layout.rightWidth;
  const initBottom = layout.bottomHeight;

  const onMove = (ev: MouseEvent) => {
    if (side === "left") layout.setLeftWidth(initLeft + (ev.clientX - startX));
    else if (side === "right") layout.setRightWidth(initRight - (ev.clientX - startX));
    else layout.setBottomHeight(initBottom - (ev.clientY - startY));
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

function handleGlobalShortcuts(ev: KeyboardEvent) {
  const target = ev.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
    return;
  }
  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === "z" && !ev.shiftKey) {
    ev.preventDefault();
    projectStore.undo();
  } else if ((mod && ev.key.toLowerCase() === "y") || (mod && ev.shiftKey && ev.key.toLowerCase() === "z")) {
    ev.preventDefault();
    projectStore.redo();
  } else if (layout.centerView === "design" && (ev.key === "Delete" || ev.key === "Backspace")) {
    if (projectStore.selectedWidgetIds.length > 0) {
      ev.preventDefault();
      projectStore.uiDesigner.deleteWidgets(projectStore.selectedWidgetIds);
    }
  } else if (layout.centerView === "design" && mod && ev.key.toLowerCase() === "c") {
    projectStore.uiDesigner.copySelectedWidgets();
  } else if (layout.centerView === "design" && mod && ev.key.toLowerCase() === "v") {
    projectStore.uiDesigner.pasteClipboard();
  }
}

function onTriggerBuild() {
  layout.bottomOpen = true;
  layout.bottomTab = "build";
  void buildPanelRef.value?.runPrecheck?.();
  void buildPanelRef.value?.runBuild?.();
}

function onTriggerFlash() {
  layout.bottomOpen = true;
  layout.bottomTab = "build";
  void buildPanelRef.value?.runFlash?.();
}

function onTriggerDebug() {
  layout.bottomOpen = true;
  layout.bottomTab = "debug";
}

onMounted(() => window.addEventListener("keydown", handleGlobalShortcuts));
onUnmounted(() => window.removeEventListener("keydown", handleGlobalShortcuts));
</script>

<template>
  <div class="nexora-shell">
    <TopToolbar
      @trigger-build="onTriggerBuild"
      @trigger-flash="onTriggerFlash"
      @trigger-debug="onTriggerDebug"
    />

    <div class="shell-main">
      <aside class="left-rail">
        <button
          v-for="t in leftTabs"
          :key="t.id"
          class="rail-btn"
          :class="{ active: layout.leftOpen && layout.leftTab === t.id }"
          :title="t.label"
          @click="() => { if (layout.leftOpen && layout.leftTab === t.id) { layout.leftOpen = false; } else { layout.leftOpen = true; layout.leftTab = t.id; } }"
        >
          <NxIcon :name="t.icon" :size="16" />
          <span>{{ t.label }}</span>
        </button>
      </aside>

      <aside v-if="layout.leftOpen" class="left-panel" :style="{ width: layout.leftWidth + 'px' }">
        <div v-if="layout.leftTab === 'project'" class="proj-overview">
          <h4>工程结构</h4>
          <div class="meta-item"><span>目标芯片</span><strong>{{ projectStore.project.hardware.board.chip }}</strong></div>
          <div class="meta-item"><span>开发板</span><strong>{{ projectStore.project.hardware.board.boardName }}</strong></div>
          <div class="meta-item"><span>屏幕</span><strong>{{ projectStore.project.hardware.display.driverIc }} {{ projectStore.project.hardware.display.width }}×{{ projectStore.project.hardware.display.height }}</strong></div>
          <div class="meta-item"><span>变量数</span><strong>{{ projectStore.project.logic.variables.length }}</strong></div>
          <div class="meta-item"><span>事件数</span><strong>{{ projectStore.project.logic.events.length }}</strong></div>
          <div class="meta-item"><span>资源数</span><strong>{{ projectStore.project.assets.entries.length }}</strong></div>
        </div>
        <PageManager v-else-if="layout.leftTab === 'pages'" />
        <WidgetTree v-else-if="layout.leftTab === 'tree'" />
        <WidgetPalette v-else-if="layout.leftTab === 'widgets'" />
        <div v-else-if="layout.leftTab === 'assets'" class="proj-overview">
          <h4>项目资源 ({{ projectStore.project.assets.entries.length }})</h4>
          <button class="open-assets-btn" @click="layout.centerView = 'assets'">打开完整资源管理器</button>
          <ul class="mini-asset-list">
            <li v-for="a in projectStore.project.assets.entries" :key="a.id">
              {{ a.name }} ({{ a.kind }})
            </li>
          </ul>
        </div>
        <div v-else-if="layout.leftTab === 'extensions'" class="proj-overview">
          <h4>扩展能力</h4>
          <button class="open-assets-btn" @click="() => { layout.centerView = 'extensions'; extensionsTab = 'plugins'; }">插件管理器</button>
          <button class="open-assets-btn secondary-btn" @click="() => { layout.centerView = 'extensions'; extensionsTab = 'agent'; }">Local Agent 设置</button>
          <button class="open-assets-btn secondary-btn" @click="() => { layout.bottomOpen = true; layout.bottomTab = 'jtag'; }">打开 JTAG/GDB 面板</button>
        </div>
      </aside>
      <div v-if="layout.leftOpen" class="splitter-v" @mousedown="startResize('left', $event)" />

      <div class="center-column">
        <main class="center-workspace">
          <DesignerCanvas v-if="layout.centerView === 'design'" />
          <AssetManagerView v-else-if="layout.centerView === 'assets'" />

          <template v-else-if="layout.centerView === 'blockly'">
            <slot name="blockly-workspace" :context="slotContext">
              <component :is="props.slots?.blockly" v-if="props.slots?.blockly" :context="slotContext" />
              <BlocklyWorkspaceHost v-else />
            </slot>
          </template>

          <template v-else-if="layout.centerView === 'code'">
            <slot name="code-workspace" :context="slotContext">
              <component :is="props.slots?.code" v-if="props.slots?.code" :context="slotContext" />
              <CodeEditorHost v-else />
            </slot>
          </template>

          <template v-else-if="layout.centerView === 'hardware'">
            <slot name="hardware-workspace" :context="slotContext">
              <component :is="props.slots?.hardware" v-if="props.slots?.hardware" :context="slotContext" />
              <HardwareConfigHost v-else />
            </slot>
          </template>

          <div v-else-if="layout.centerView === 'extensions'" class="extensions-host">
            <div class="ext-tabs">
              <button :class="{ active: extensionsTab === 'plugins' }" @click="extensionsTab = 'plugins'">插件管理</button>
              <button :class="{ active: extensionsTab === 'agent' }" @click="extensionsTab = 'agent'">Local Agent</button>
              <button class="linkish" @click="() => { layout.bottomOpen = true; layout.bottomTab = 'jtag'; }">打开底部 JTAG/GDB</button>
            </div>
            <div class="ext-body">
              <PluginManagerPanel v-if="extensionsTab === 'plugins'" />
              <LocalAgentSettingsPanel v-else />
            </div>
          </div>
        </main>

        <div v-if="layout.bottomOpen" class="splitter-h" @mousedown="startResize('bottom', $event)" />
        <div v-if="layout.bottomOpen" class="bottom-dock" :style="{ height: layout.bottomHeight + 'px' }">
          <BottomPanel :slots-registry="props.slots" :slot-context="slotContext">
            <template #bottom-build="slotProps">
              <slot name="bottom-build" v-bind="slotProps">
                <component :is="props.slots?.buildOutput" v-if="props.slots?.buildOutput" :context="slotContext" />
                <BuildToolchainPanel v-else ref="buildPanelRef" />
              </slot>
            </template>
            <template #bottom-serial="slotProps">
              <slot name="bottom-serial" v-bind="slotProps">
                <component :is="props.slots?.serialMonitor" v-if="props.slots?.serialMonitor" :context="slotContext" />
                <SerialMonitorPanel
                  v-else
                  :device-service="(projectStore.deviceStack.deviceService as any)"
                  :monitor-service="(projectStore.deviceStack.monitorService as any)"
                />
              </slot>
            </template>
            <template #bottom-debug="slotProps">
              <slot name="bottom-debug" v-bind="slotProps">
                <component :is="props.slots?.debugConsole" v-if="props.slots?.debugConsole" :context="slotContext" />
                <LiveDebugPanel
                  v-else
                  :live-debug="(projectStore.deviceStack.liveDebug as any)"
                  :project="projectStore.project"
                  :port="projectStore.deviceStack.defaultPort"
                />
              </slot>
            </template>
            <template #bottom-jtag="slotProps">
              <slot name="bottom-jtag" v-bind="slotProps">
                <JtagDebugPanel />
              </slot>
            </template>
          </BottomPanel>
        </div>
        <div v-else class="bottom-collapsed-bar">
          <button @click="layout.bottomOpen = true">展开底部面板（编译 / 串口 / 调试 / 问题 / 资源）</button>
        </div>
      </div>

      <div v-if="layout.rightOpen" class="splitter-v" @mousedown="startResize('right', $event)" />
      <aside v-if="layout.rightOpen" class="right-panel" :style="{ width: layout.rightWidth + 'px' }">
        <div class="right-tabs">
          <button :class="{ active: layout.rightTab === 'inspector' }" @click="layout.rightTab = 'inspector'">
            属性检查器
          </button>
          <button :class="{ active: layout.rightTab === 'ai' }" @click="layout.rightTab = 'ai'">
            AI 助手
          </button>
          <button class="close-right" title="折叠右侧栏" @click="layout.rightOpen = false">×</button>
        </div>

        <div class="right-body">
          <PropertyInspector v-if="layout.rightTab === 'inspector'" />
          <template v-else>
            <slot name="ai-panel" :context="slotContext">
              <component :is="props.slots?.aiAssistant" v-if="props.slots?.aiAssistant" :context="slotContext" />
              <AiAssistantDock v-else />
            </slot>
          </template>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.nexora-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--nx-color-background);
  color: var(--nx-color-text);
}
.shell-main {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
}
.left-rail {
  width: 52px;
  background: var(--nx-color-background-elevated);
  border-right: 1px solid var(--nx-color-border-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 6px 4px;
  gap: 4px;
  flex-shrink: 0;
}
.rail-btn {
  width: 44px;
  padding: 6px 2px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: transparent;
  color: var(--nx-color-text-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  cursor: pointer;
}
.rail-btn:hover {
  background: var(--nx-color-surface-hover);
  color: var(--nx-color-text);
}
.rail-btn.active {
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
}
.left-panel,
.right-panel {
  background: var(--nx-color-background-elevated);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  min-height: 0;
  overflow: hidden;
}
.splitter-v {
  width: 4px;
  cursor: col-resize;
  background: var(--nx-color-border-subtle);
  flex-shrink: 0;
}
.splitter-v:hover {
  background: var(--nx-color-primary);
}
.splitter-h {
  height: 4px;
  cursor: row-resize;
  background: var(--nx-color-border-subtle);
  flex-shrink: 0;
}
.splitter-h:hover {
  background: var(--nx-color-primary);
}
.center-column {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.center-workspace {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.extensions-host {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--nx-color-background);
}
.ext-tabs {
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 6px 10px;
  border-bottom: 1px solid var(--nx-color-border-subtle);
  background: var(--nx-color-background-elevated);
}
.ext-tabs button {
  border: none;
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 12px;
  padding: 5px 10px;
  border-radius: var(--nx-radius-sm);
  cursor: pointer;
}
.ext-tabs button.active {
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
  font-weight: 500;
}
.ext-tabs .linkish {
  margin-left: auto;
  color: var(--nx-color-primary);
}
.ext-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.secondary-btn {
  margin-top: 6px;
  background: var(--nx-color-surface) !important;
  color: var(--nx-color-text) !important;
  border: 1px solid var(--nx-color-border) !important;
}
.bottom-dock {
  flex-shrink: 0;
  min-height: 0;
}
.bottom-collapsed-bar {
  height: 26px;
  background: var(--nx-color-background-elevated);
  border-top: 1px solid var(--nx-color-border-subtle);
  display: flex;
  align-items: center;
  padding: 0 10px;
}
.bottom-collapsed-bar button {
  border: none;
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 11px;
  cursor: pointer;
}
.right-tabs {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--nx-color-border-subtle);
  padding: 0 6px;
  height: 34px;
  gap: 4px;
}
.right-tabs button {
  border: none;
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 12px;
  padding: 5px 8px;
  border-radius: var(--nx-radius-sm);
  cursor: pointer;
}
.right-tabs button.active {
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
  font-weight: 500;
}
.close-right {
  margin-left: auto;
  font-size: 16px;
}
.right-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.proj-overview {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}
.proj-overview h4 {
  margin: 0;
  font-size: 12px;
  color: var(--nx-color-text-muted);
}
.meta-item {
  display: flex;
  justify-content: space-between;
  padding: 4px 0;
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.open-assets-btn {
  padding: 6px 10px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-primary);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.mini-asset-list {
  margin: 0;
  padding-left: 16px;
  color: var(--nx-color-text-secondary);
}
</style>

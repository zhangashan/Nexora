<script setup lang="ts">
import { computed } from "vue";
import { RESOURCE_BUDGET_DISCLAIMER, formatBytes } from "@nexora/asset-manager";
import { useProjectStore } from "../../stores/projectStore";
import { useLayoutStore } from "../../stores/layoutStore";
import type { BottomPanelTab, WorkspaceSlotContext, WorkspaceSlots } from "../../types/workspaceSlots";
import NxBadge from "../ds/NxBadge.vue";

defineProps<{
  slotsRegistry?: WorkspaceSlots;
  slotContext: WorkspaceSlotContext;
}>();

const projectStore = useProjectStore();
const layout = useLayoutStore();

const tabs = computed<Array<{ id: BottomPanelTab; label: string; count?: number }>>(() => [
  { id: "build", label: "编译输出" },
  { id: "serial", label: "串口监视" },
  { id: "debug", label: "在线调试" },
  { id: "jtag", label: "JTAG/GDB" },
  { id: "problems", label: "问题", count: projectStore.combinedDiagnostics.length },
  { id: "resources", label: "资源占用" },
]);
</script>

<template>
  <section class="bottom-panel">
    <div class="bottom-header">
      <div class="bottom-tabs">
        <button
          v-for="t in tabs"
          :key="t.id"
          :class="{ active: layout.bottomTab === t.id }"
          @click="layout.bottomTab = t.id"
        >
          <span>{{ t.label }}</span>
          <NxBadge
            v-if="t.count !== undefined"
            :tone="projectStore.validationReport.errorCount > 0 ? 'danger' : 'neutral'"
          >
            {{ t.count }}
          </NxBadge>
        </button>
      </div>
      <div class="bottom-actions">
        <span class="status-msg">{{ projectStore.statusMessage }}</span>
        <button class="collapse-btn" @click="layout.bottomOpen = false">收起</button>
      </div>
    </div>

    <div class="bottom-body">
      <!-- 编译输出插槽 -->
      <template v-if="layout.bottomTab === 'build'">
        <slot name="bottom-build" :context="slotContext">
          <component :is="slotsRegistry?.buildOutput" v-if="slotsRegistry?.buildOutput" :context="slotContext" />
          <div v-else class="slot-placeholder">编译面板由 WorkspaceShell 默认挂载 BuildToolchainPanel。</div>
        </slot>
      </template>

      <!-- 串口监视插槽 -->
      <template v-else-if="layout.bottomTab === 'serial'">
        <slot name="bottom-serial" :context="slotContext">
          <component :is="slotsRegistry?.serialMonitor" v-if="slotsRegistry?.serialMonitor" :context="slotContext" />
          <div v-else class="slot-placeholder">串口监视器由 WorkspaceShell 默认挂载 SerialMonitorPanel。</div>
        </slot>
      </template>

      <!-- 在线调试插槽 -->
      <template v-else-if="layout.bottomTab === 'debug'">
        <slot name="bottom-debug" :context="slotContext">
          <component :is="slotsRegistry?.debugConsole" v-if="slotsRegistry?.debugConsole" :context="slotContext" />
          <div v-else class="slot-placeholder">在线调试由 WorkspaceShell 默认挂载 LiveDebugPanel。</div>
        </slot>
      </template>

      <!-- JTAG / GDB-MI 源码级调试 -->
      <template v-else-if="layout.bottomTab === 'jtag'">
        <slot name="bottom-jtag" :context="slotContext">
          <div class="slot-placeholder">JTAG 面板由 WorkspaceShell 默认挂载 JtagDebugPanel。</div>
        </slot>
      </template>

      <!-- 问题列表（实时接入 core-model validateProjectModel） -->
      <template v-else-if="layout.bottomTab === 'problems'">
        <div v-if="projectStore.combinedDiagnostics.length === 0" class="ok-line">
          模型与硬件校验通过：0 错误，0 警告。
        </div>
        <div v-else class="diag-list">
          <div
            v-for="(d, idx) in projectStore.combinedDiagnostics"
            :key="idx"
            class="diag-row"
          >
            <NxBadge :tone="d.severity === 'error' ? 'danger' : d.severity === 'warning' ? 'warning' : 'info'">
              {{ d.severity.toUpperCase() }}
            </NxBadge>
            <span class="diag-code">{{ d.code }}</span>
            <span class="diag-msg">{{ d.message }}</span>
            <span v-if="d.path" class="diag-path">{{ d.path }}</span>
          </div>
        </div>
      </template>

      <!-- 资源占用（实时接入 asset-manager estimateResourceBudget，明确标注估算值） -->
      <template v-else-if="layout.bottomTab === 'resources'">
        <div class="res-summary">
          <div class="res-row">
            <NxBadge tone="warning">估算值（非实测）</NxBadge>
            <span>Flash: <strong>{{ formatBytes(projectStore.resourceBudget.flash.usedBytes) }}</strong> / {{ formatBytes(projectStore.resourceBudget.flash.limitBytes) }} ({{ projectStore.resourceBudget.flash.utilizationPercent }}%)</span>
            <span>内部 RAM: <strong>{{ formatBytes(projectStore.resourceBudget.ram.usedBytes) }}</strong> / {{ formatBytes(projectStore.resourceBudget.ram.limitBytes) }} ({{ projectStore.resourceBudget.ram.utilizationPercent }}%)</span>
            <span>PSRAM: <strong>{{ formatBytes(projectStore.resourceBudget.psram.usedBytes) }}</strong> / {{ formatBytes(projectStore.resourceBudget.psram.limitBytes) }}</span>
            <span>LVGL 缓冲: <strong>{{ formatBytes(projectStore.resourceBudget.lvglBufferBytes) }}</strong></span>
          </div>
          <div class="res-disclaimer">{{ RESOURCE_BUDGET_DISCLAIMER }}</div>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.bottom-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--nx-color-background-elevated);
  border-top: 1px solid var(--nx-color-border-subtle);
}
.bottom-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 32px;
  padding: 0 10px;
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.bottom-tabs {
  display: flex;
  gap: 4px;
}
.bottom-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 12px;
  cursor: pointer;
}
.bottom-tabs button.active {
  background: var(--nx-color-surface-active);
  color: var(--nx-color-text);
  font-weight: 500;
}
.bottom-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.status-msg {
  font-size: 11px;
  color: var(--nx-color-text-muted);
}
.collapse-btn {
  border: none;
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 11px;
  cursor: pointer;
}
.bottom-body {
  flex: 1;
  overflow: auto;
  padding: 8px 12px;
  font-size: 12px;
}
.slot-placeholder {
  color: var(--nx-color-text-muted);
  font-family: var(--nx-font-mono);
  font-size: 12px;
}
.ok-line {
  color: var(--nx-color-success);
}
.diag-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.diag-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.diag-code,
.diag-path {
  font-family: var(--nx-font-mono);
  font-size: 11px;
  color: var(--nx-color-text-muted);
}
.res-summary {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.res-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}
.res-disclaimer {
  font-size: 11px;
  color: var(--nx-color-warning);
}
</style>

<script setup lang="ts">
import { ref } from "vue";
import type { HardwareModel } from "@nexora/core-model";
import HardwareConfigPanel from "@nexora/hardware-config/vue";
import type { PinConflictReport } from "@nexora/hardware-config";
import { useProjectStore } from "../../stores/projectStore";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const lastReport = ref<PinConflictReport | null>(null);

function onUpdateHardware(next: HardwareModel) {
  store.project = {
    ...store.project,
    hardware: next,
  };
  store.statusMessage = "硬件配置已更新";
}

function onValidate(report: PinConflictReport) {
  lastReport.value = report;
  store.setHardwarePinReport?.(report);
  store.statusMessage = report.valid
    ? "引脚检查通过"
    : `引脚冲突: ${report.hardConflicts.length} 硬冲突 / ${report.unacknowledgedRisks.length} 未确认风险`;
}
</script>

<template>
  <div class="hw-host">
    <div class="bar">
      <NxBadge tone="primary">硬件配置</NxBadge>
      <NxBadge v-if="lastReport" :tone="lastReport.valid ? 'success' : 'danger'">
        {{ lastReport.valid ? "无硬冲突" : `硬冲突 ${lastReport.hardConflicts.length}` }}
      </NxBadge>
      <span class="meta">{{ store.project.hardware.board.boardName }} · {{ store.project.hardware.display.model }}</span>
    </div>
    <HardwareConfigPanel
      :hardware="store.project.hardware"
      @update:hardware="onUpdateHardware"
      @validate="onValidate"
    />
  </div>
</template>

<style scoped>
.hw-host { display: flex; flex-direction: column; height: 100%; overflow: auto; }
.bar { display: flex; gap: 8px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--nx-color-border-subtle); background: var(--nx-color-background-elevated); }
.meta { font-size: 11px; color: var(--nx-color-text-muted); }
</style>

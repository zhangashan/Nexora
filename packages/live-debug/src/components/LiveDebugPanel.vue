<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { DebugSessionState, NexoraProject } from "@nexora/core-model";
import type { RuntimeDiagnosticsSnapshot } from "../diagnostics.js";
import type { NexoraLiveDebugService } from "../liveDebugService.js";
import type { VersionCompatibilityReport } from "../versioning.js";

const props = defineProps<{
  liveDebug: NexoraLiveDebugService;
  project: NexoraProject;
  port: string;
}>();

const session = ref<DebugSessionState>(props.liveDebug.getSessionState());
const diagnostics = ref<RuntimeDiagnosticsSnapshot>(
  props.liveDebug.getDiagnosticsStore().getSnapshot()
);
const versionReport = ref<VersionCompatibilityReport | null>(
  props.liveDebug.getLastVersionReport()
);
const lastTouch = ref<string>("暂无触摸事件");
const errorMessage = ref<string>("");

let offSession: (() => void) | null = null;
let offDiag: (() => void) | null = null;
let offTouch: (() => void) | null = null;

async function toggleConnect(): Promise<void> {
  errorMessage.value = "";
  try {
    if (session.value.connected) {
      await props.liveDebug.disconnect();
    } else {
      await props.liveDebug.connect(props.port, props.project);
      versionReport.value = props.liveDebug.getLastVersionReport();
    }
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

async function switchMode(mode: "design_sync" | "normal_run"): Promise<void> {
  errorMessage.value = "";
  try {
    await props.liveDebug.setSyncMode(mode);
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

async function runFullSync(): Promise<void> {
  errorMessage.value = "";
  try {
    await props.liveDebug.fullSyncUi(props.project);
    versionReport.value = props.liveDebug.getLastVersionReport();
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

onMounted(() => {
  offSession = props.liveDebug.onSessionStateChanged((s) => {
    session.value = s;
  });
  offDiag = props.liveDebug.getDiagnosticsStore().onChanged((snap) => {
    diagnostics.value = snap;
  });
  offTouch = props.liveDebug.onTouchFeedback((ev) => {
    lastTouch.value = `${ev.widgetId} -> ${ev.eventType}${ev.value !== undefined ? ` (${ev.value})` : ""}`;
  });
});

onBeforeUnmount(() => {
  offSession?.();
  offDiag?.();
  offTouch?.();
});
</script>

<template>
  <section class="nexora-live-debug-panel">
    <header class="debug-toolbar">
      <strong>在线调试与真实屏幕同步</strong>
      <span>端口: {{ port || "未选择" }}</span>
      <span>固件: {{ session.firmwareVersion || "-" }}</span>
      <button type="button" @click="toggleConnect">
        {{ session.connected ? "断开调试" : "连接设备" }}
      </button>
      <button
        type="button"
        :disabled="!session.connected"
        @click="switchMode(session.syncMode === 'design_sync' ? 'normal_run' : 'design_sync')"
      >
        模式: {{ session.syncMode === "design_sync" ? "设计同步模式" : "正常运行模式" }}
      </button>
      <button
        v-if="versionReport && !versionReport.matched"
        type="button"
        :disabled="!session.connected"
        @click="runFullSync"
      >
        执行全量同步恢复
      </button>
    </header>

    <p v-if="errorMessage" class="error-banner">{{ errorMessage }}</p>
    <p v-if="versionReport" class="version-banner" :data-matched="versionReport.matched">
      版本核对: {{ versionReport.summary }}
    </p>

    <div class="touch-bar">真实触摸回传: {{ lastTouch }}</div>

    <div class="diag-grid">
      <div class="diag-card">
        <h4>变量实时监视 ({{ diagnostics.variables.length }})</h4>
        <ul>
          <li v-for="v in diagnostics.variables" :key="v.variableId">
            <code>{{ v.variableId }}</code> = {{ JSON.stringify(v.value) }}
          </li>
        </ul>
      </div>

      <div class="diag-card">
        <h4>内存与重启原因</h4>
        <div v-if="diagnostics.memory">
          <p>Heap 空闲: {{ diagnostics.memory.heapFreeBytes }} / {{ diagnostics.memory.heapTotalBytes }} B</p>
          <p>PSRAM 空闲: {{ diagnostics.memory.psramFreeBytes }} / {{ diagnostics.memory.psramTotalBytes }} B</p>
          <p>Flash 已用: {{ diagnostics.memory.flashUsedBytes }} / {{ diagnostics.memory.flashTotalBytes }} B</p>
          <p>任务数: {{ diagnostics.memory.taskCount }} | 定时器: {{ diagnostics.memory.timerCount }}</p>
          <p>重启原因: {{ diagnostics.resetReasonLabel }}</p>
        </div>
        <p v-else>等待设备遥测上报...</p>
      </div>

      <div class="diag-card">
        <h4>控件运行时状态 ({{ diagnostics.widgets.length }})</h4>
        <ul>
          <li v-for="w in diagnostics.widgets" :key="w.widgetId">
            <code>{{ w.widgetId }}</code> {{ w.pressed ? "[按下]" : "" }}
          </li>
        </ul>
      </div>

      <div class="diag-card">
        <h4>崩溃与异常报告 ({{ diagnostics.crashes.length }})</h4>
        <ul>
          <li v-for="(c, idx) in diagnostics.crashes" :key="idx">
            {{ c.resetReasonLabel }} @ 0x{{ c.pc.toString(16) }} — {{ c.backtrace }}
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

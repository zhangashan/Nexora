<script setup lang="ts">
import { computed, ref } from "vue";
import type { BuildLogEvent } from "@nexora/core-model";
import { useProjectStore } from "../../stores/projectStore";
import {
  getElectronApi,
  isElectronRuntime,
  runBrowserSafeBuildPipeline,
  runBrowserSafeFlash,
  createDesktopHardwareService,
  type BrowserBuildResult,
} from "../../services/desktopIntegration";
import NxBadge from "../ds/NxBadge.vue";
import NxIcon from "../ds/NxIcon.vue";

const store = useProjectStore();
const logs = ref<BuildLogEvent[]>([]);
const running = ref(false);
const lastBuild = ref<BrowserBuildResult | null>(null);
const flashPort = ref("COM_SIM_ESP32S3");
const flashPercent = ref(0);
const flashMessage = ref("");
const detectInfo = ref<string>("未探测");

const envLabel = computed(() => (isElectronRuntime() ? "Electron IPC" : "浏览器仿真"));

function pushLog(line: string, stream: "stdout" | "stderr" = "stdout") {
  logs.value.push({ timestamp: new Date().toISOString(), stream, line });
}

async function detectToolchain() {
  const api = getElectronApi();
  if (api) {
    const res = await api.invoke("toolchain:detect", undefined as never);
    detectInfo.value = res.espIdfAvailable
      ? `ESP-IDF ${res.espIdfVersion ?? "?"} @ ${res.idfPath ?? "(未知路径)"}; esptool=${res.esptoolAvailable}`
      : "未检测到 ESP-IDF（将使用仿真模式）";
    pushLog(`[detect] ${detectInfo.value}`);
    return;
  }
  detectInfo.value = "浏览器模式：使用仿真工具链";
  pushLog(`[detect] ${detectInfo.value}`);
}

async function runPrecheck() {
  const api = getElectronApi();
  if (api?.invokeRaw) {
    const res = (await api.invokeRaw("toolchain:precheck", { project: store.project })) as {
      ok: boolean;
      errorCount: number;
      warningCount: number;
      diagnostics: Array<{ severity: string; message: string; code: string }>;
    };
    pushLog(`[precheck] ok=${res.ok} errors=${res.errorCount} warnings=${res.warningCount}`);
    for (const d of res.diagnostics.slice(0, 20)) {
      pushLog(`  [${d.severity}] ${d.code}: ${d.message}`, d.severity === "error" ? "stderr" : "stdout");
    }
    store.statusMessage = res.ok ? "预检通过" : `预检失败 (${res.errorCount} 错误)`;
    return;
  }
  const hw = createDesktopHardwareService();
  const report = hw.validateHardware(store.project.hardware);
  pushLog(`[precheck/sim] valid=${report.valid} errors=${report.errorCount} warnings=${report.warningCount}`);
}

async function runBuild() {
  if (running.value) return;
  running.value = true;
  logs.value = [];
  flashPercent.value = 0;
  flashMessage.value = "";
  try {
    const api = getElectronApi();
    if (api) {
      const off = api.on("toolchain:build-log", (ev) => {
        logs.value.push(ev as BuildLogEvent);
      });
      pushLog("[build] 通过 Electron IPC 调用 toolchain:build ...");
      // Prefer project dir from last open; fall back to simulated path
      const projectDir = (store as { projectDir?: string }).projectDir ?? "/tmp/nexora-project";
      try {
        if (api.invokeRaw) {
          await api.invokeRaw("codegen:generate", {
            project: store.project,
            projectDir,
          });
          pushLog("[codegen] ESP-IDF 工程已生成");
        }
      } catch (err) {
        pushLog(`[codegen] ${err instanceof Error ? err.message : String(err)}`, "stderr");
      }
      const result = await api.invoke("toolchain:build", { projectDir });
      off();
      lastBuild.value = {
        success: result.success,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        firmwareBinPath: result.firmwareBinPath,
        flashUsedBytes: result.flashUsedBytes,
        ramUsedBytes: result.ramUsedBytes,
        diagnostics: result.diagnostics,
        simulated: true,
        generatedFileCount: 0,
        precheck: {
          ok: result.success,
          errorCount: result.diagnostics.filter((d) => d.severity === "error").length,
          warningCount: result.diagnostics.filter((d) => d.severity === "warning").length,
          diagnostics: result.diagnostics,
        },
      };
      store.statusMessage = result.success ? "编译成功" : "编译失败";
      return;
    }

    const result = await runBrowserSafeBuildPipeline(store.project, (ev) => logs.value.push(ev));
    lastBuild.value = result;
    store.statusMessage = result.success ? "仿真编译成功" : "仿真编译失败（预检未通过）";
  } catch (err) {
    pushLog(err instanceof Error ? err.message : String(err), "stderr");
    store.statusMessage = "编译异常";
  } finally {
    running.value = false;
  }
}

async function runFlash() {
  if (running.value) return;
  running.value = true;
  try {
    const api = getElectronApi();
    const projectDir = (store as { projectDir?: string }).projectDir ?? "/tmp/nexora-project";
    if (api) {
      const off = api.on("toolchain:flash-progress", (payload) => {
        const p = payload as { percent: number; message: string };
        flashPercent.value = p.percent;
        flashMessage.value = p.message;
      });
      const res = await api.invoke("toolchain:flash", {
        projectDir,
        port: flashPort.value,
        baudRate: 921600,
        chip: store.project.hardware.board.chip,
      });
      off();
      pushLog(res.success ? `[flash] 成功 → ${res.port}` : `[flash] 失败: ${res.errorMessage ?? ""}`, res.success ? "stdout" : "stderr");
      store.statusMessage = res.success ? "烧录成功" : "烧录失败";
      return;
    }
    const res = await runBrowserSafeFlash(
      {
        projectDir,
        port: flashPort.value,
        baudRate: 921600,
        chip: store.project.hardware.board.chip,
      },
      (percent, message) => {
        flashPercent.value = percent;
        flashMessage.value = message;
      }
    );
    pushLog(`[flash/sim] 成功 → ${res.port} (${res.durationMs}ms)`);
    store.statusMessage = "仿真烧录成功";
  } catch (err) {
    pushLog(err instanceof Error ? err.message : String(err), "stderr");
  } finally {
    running.value = false;
  }
}

defineExpose({ runBuild, runFlash, runPrecheck, detectToolchain });
</script>

<template>
  <div class="build-panel">
    <div class="toolbar">
      <NxBadge :tone="isElectronRuntime() ? 'primary' : 'warning'">{{ envLabel }}</NxBadge>
      <button class="btn" :disabled="running" @click="detectToolchain">探测工具链</button>
      <button class="btn" :disabled="running" @click="runPrecheck">预检</button>
      <button class="btn primary" :disabled="running" @click="runBuild">
        <NxIcon name="build" :size="13" /> 编译
      </button>
      <input v-model="flashPort" class="port" placeholder="串口" />
      <button class="btn" :disabled="running" @click="runFlash">
        <NxIcon name="flash" :size="13" /> 烧录
      </button>
      <span class="hint">{{ detectInfo }}</span>
    </div>

    <div v-if="flashPercent > 0" class="flash-bar">
      <div class="bar"><div class="fill" :style="{ width: flashPercent + '%' }" /></div>
      <span>{{ flashPercent }}% {{ flashMessage }}</span>
    </div>

    <div v-if="lastBuild" class="summary">
      <NxBadge :tone="lastBuild.success ? 'success' : 'danger'">
        {{ lastBuild.success ? "成功" : "失败" }}
      </NxBadge>
      <span>耗时 {{ lastBuild.durationMs }} ms</span>
      <span v-if="lastBuild.flashUsedBytes">Flash {{ lastBuild.flashUsedBytes }} B</span>
      <span v-if="lastBuild.ramUsedBytes">RAM {{ lastBuild.ramUsedBytes }} B</span>
      <span v-if="lastBuild.generatedFileCount">生成文件 {{ lastBuild.generatedFileCount }}</span>
    </div>

    <pre class="log"><code v-for="(l, i) in logs" :key="i" :class="l.stream">{{ l.line }}
</code></pre>
  </div>
</template>

<style scoped>
.build-panel { display: flex; flex-direction: column; height: 100%; gap: 6px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.btn { height: 26px; padding: 0 8px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm); background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.btn.primary { background: var(--nx-color-primary); border-color: var(--nx-color-primary); color: #fff; }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.port { width: 140px; height: 26px; padding: 0 6px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm); background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; font-family: var(--nx-font-mono); }
.hint { font-size: 11px; color: var(--nx-color-text-muted); }
.flash-bar { display: flex; align-items: center; gap: 8px; font-size: 11px; }
.bar { flex: 1; height: 6px; background: var(--nx-color-surface-active); border-radius: 3px; overflow: hidden; }
.fill { height: 100%; background: var(--nx-color-primary); }
.summary { display: flex; gap: 10px; align-items: center; font-size: 12px; }
.log { flex: 1; margin: 0; overflow: auto; background: var(--nx-color-canvas-backdrop); border: 1px solid var(--nx-color-border-subtle); border-radius: var(--nx-radius-sm); padding: 8px; font-family: var(--nx-font-mono); font-size: 11px; color: var(--nx-color-text-secondary); }
.log .stderr { color: var(--nx-color-danger); }
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import NxBadge from "../ds/NxBadge.vue";
import NxIcon from "../ds/NxIcon.vue";
import {
  createDesktopJtagController,
  type GdbStackFrame,
  type JtagBreakpoint,
  type JtagExecutionState,
  type JtagRegisterValue,
} from "../../services/jtagDebugService";

const controller = createDesktopJtagController();
const state = ref<JtagExecutionState>(controller.getState());
const breakpoints = ref<JtagBreakpoint[]>([]);
const frames = ref<GdbStackFrame[]>([]);
const registers = ref<JtagRegisterValue[]>([]);
const lastStop = ref("尚未触发断点");
const statusMsg = ref("仿真模式：InMemoryGdbMiServer（无需真实 OpenOCD / 硬件）");
const statusTone = ref<"info" | "success" | "danger" | "warning">("info");
const busy = ref(false);

const bpFile = ref("main/app_main.c");
const bpLine = ref(42);
const elfPath = ref("generated/firmware/build/nexora_app.elf");

let offState: (() => void) | null = null;
let offStopped: (() => void) | null = null;

const stateTone = computed(() => {
  switch (state.value) {
    case "halted":
      return "warning" as const;
    case "running":
      return "success" as const;
    case "error":
      return "danger" as const;
    default:
      return "neutral" as const;
  }
});

async function refreshDebugViews() {
  try {
    breakpoints.value = await controller.session.listBreakpoints();
  } catch {
    breakpoints.value = [];
  }
  if (state.value === "halted") {
    try {
      frames.value = await controller.session.getStackFrames(0, 15);
    } catch {
      frames.value = [];
    }
    try {
      registers.value = await controller.session.readRegisters();
    } catch {
      registers.value = [];
    }
  }
}

onMounted(() => {
  offState = controller.session.onStateChanged((s, reason) => {
    state.value = s;
    if (reason) {
      statusMsg.value = reason;
      statusTone.value = s === "error" ? "danger" : "info";
    }
  });
  offStopped = controller.session.onStopped((ev) => {
    lastStop.value = `${ev.reason}${ev.breakpointId ? " @ bp#" + ev.breakpointId : ""}${
      ev.frame?.func ? " · " + ev.frame.func : ""
    }${ev.frame?.file ? " (" + ev.frame.file + ":" + (ev.frame.line ?? "?") + ")" : ""}`;
    void refreshDebugViews();
  });
});

onBeforeUnmount(() => {
  offState?.();
  offStopped?.();
  void controller.disconnect().catch(() => undefined);
});

async function connect() {
  busy.value = true;
  try {
    await controller.connect({ elfPath: elfPath.value });
    state.value = controller.getState();
    statusTone.value = "success";
    statusMsg.value = "已连接仿真 GDB/MI（OpenOCD 端口 3333）";
    await refreshDebugViews();
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
    state.value = controller.getState();
  } finally {
    busy.value = false;
  }
}

async function disconnect() {
  busy.value = true;
  try {
    await controller.disconnect();
    state.value = controller.getState();
    frames.value = [];
    registers.value = [];
    breakpoints.value = [];
    statusTone.value = "info";
    statusMsg.value = "已断开仿真会话";
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function addBreakpoint() {
  if (state.value === "disconnected") {
    statusTone.value = "warning";
    statusMsg.value = "请先连接仿真会话";
    return;
  }
  busy.value = true;
  try {
    await controller.session.setBreakpoint(bpFile.value.trim() || "main.c", Math.max(1, Number(bpLine.value) || 1));
    await refreshDebugViews();
    statusTone.value = "success";
    statusMsg.value = `已添加断点 ${bpFile.value}:${bpLine.value}`;
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function removeBreakpoint(id: string) {
  busy.value = true;
  try {
    await controller.session.removeBreakpoint(id);
    await refreshDebugViews();
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function run(cmd: "continue" | "halt" | "stepOver" | "stepInto" | "stepOut" | "reset") {
  if (state.value === "disconnected") {
    statusTone.value = "warning";
    statusMsg.value = "请先连接仿真会话";
    return;
  }
  busy.value = true;
  try {
    if (cmd === "continue") await controller.session.continueExecution();
    else if (cmd === "halt") await controller.session.halt();
    else if (cmd === "stepOver") await controller.session.stepOver();
    else if (cmd === "stepInto") await controller.session.stepInto();
    else if (cmd === "stepOut") await controller.stepOut();
    else await controller.reset();
    state.value = controller.getState();
    await refreshDebugViews();
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="jtag-panel">
    <div class="head">
      <div>
        <h3>JTAG / GDB-MI 源码级调试</h3>
        <p class="sub">@nexora/live-debug · GdbMiSession + InMemoryGdbMiServer 仿真后端</p>
      </div>
      <div class="head-badges">
        <NxBadge tone="info">仿真模式</NxBadge>
        <NxBadge :tone="stateTone">{{ state }}</NxBadge>
      </div>
    </div>

    <div class="status" :class="'tone-' + statusTone">
      <NxBadge :tone="statusTone">状态</NxBadge>
      <span>{{ statusMsg }}</span>
      <span class="sep">|</span>
      <span>最近停驻：{{ lastStop }}</span>
    </div>

    <div class="toolbar">
      <label class="field grow">
        <span>ELF</span>
        <input v-model="elfPath" />
      </label>
      <button class="btn primary" :disabled="busy || state !== 'disconnected'" @click="connect">
        <NxIcon name="debug" :size="13" /> 连接
      </button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="disconnect">断开</button>
      <span class="divider" />
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('continue')">
        <NxIcon name="play" :size="13" /> Continue
      </button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('halt')">Halt</button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('stepOver')">Step Over</button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('stepInto')">Step Into</button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('stepOut')">Step Out</button>
      <button class="btn" :disabled="busy || state === 'disconnected'" @click="run('reset')">Reset</button>
    </div>

    <div class="grid">
      <section class="card">
        <div class="card-title">断点</div>
        <div class="bp-add">
          <input v-model="bpFile" placeholder="file.c" />
          <input v-model.number="bpLine" type="number" min="1" class="line" />
          <button class="btn" :disabled="busy" @click="addBreakpoint">
            <NxIcon name="plus" :size="13" /> 添加
          </button>
        </div>
        <div v-if="breakpoints.length === 0" class="empty">暂无断点</div>
        <div v-for="bp in breakpoints" :key="bp.id" class="row">
          <div>
            <strong>{{ bp.file }}:{{ bp.line }}</strong>
            <div class="muted">#{{ bp.id }} · {{ bp.verified ? 'verified' : 'pending' }}</div>
          </div>
          <button class="btn danger" :disabled="busy" @click="removeBreakpoint(bp.id)">移除</button>
        </div>
      </section>

      <section class="card">
        <div class="card-title">Call Stack</div>
        <div v-if="frames.length === 0" class="empty">停驻后显示调用栈</div>
        <div v-for="f in frames" :key="f.level" class="row stack">
          <span class="lvl">#{{ f.level }}</span>
          <div>
            <strong>{{ f.func || '??' }}</strong>
            <div class="muted">{{ f.file || f.fullname || '?' }}:{{ f.line ?? '?' }} · {{ f.addr }}</div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-title">CPU 寄存器</div>
        <div v-if="registers.length === 0" class="empty">停驻后读取寄存器</div>
        <table v-else class="regs">
          <thead><tr><th>Name</th><th>Value</th></tr></thead>
          <tbody>
            <tr v-for="r in registers" :key="r.name">
              <td>{{ r.name }}</td>
              <td class="mono">{{ r.valueHex }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>
  </div>
</template>

<style scoped>
.jtag-panel {
  display: flex; flex-direction: column; gap: 10px; height: 100%;
  padding: 10px 12px; overflow: auto; background: var(--nx-color-background); color: var(--nx-color-text);
}
.head { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.head h3 { margin: 0; font-size: 14px; }
.sub { margin: 3px 0 0; font-size: 11px; color: var(--nx-color-text-muted); }
.head-badges { display: flex; gap: 6px; }
.status {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 12px;
  padding: 7px 10px; border-radius: var(--nx-radius-sm); border: 1px solid var(--nx-color-border-subtle);
  background: var(--nx-color-surface);
}
.sep { color: var(--nx-color-text-muted); }
.toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.field { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--nx-color-text-muted); }
.field.grow { flex: 1; min-width: 180px; }
.field input, .bp-add input {
  height: 28px; padding: 0 8px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; font-family: var(--nx-font-mono);
}
.field.grow input { width: 100%; }
.bp-add { display: flex; gap: 6px; }
.bp-add .line { width: 72px; }
.divider { width: 1px; height: 18px; background: var(--nx-color-border); margin: 0 2px; }
.btn {
  height: 28px; padding: 0 10px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
}
.btn.primary { background: var(--nx-color-primary); border-color: var(--nx-color-primary); color: #fff; }
.btn.danger:hover { color: var(--nx-color-danger); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.grid {
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; min-height: 0;
}
.card {
  background: var(--nx-color-background-elevated); border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md); padding: 8px; display: flex; flex-direction: column; gap: 6px;
  min-height: 160px; overflow: auto;
}
.card-title { font-size: 11px; font-weight: 600; color: var(--nx-color-text-muted); }
.row { display: flex; justify-content: space-between; gap: 8px; align-items: center; padding: 6px 4px; border-bottom: 1px solid var(--nx-color-border-subtle); font-size: 12px; }
.row.stack { justify-content: flex-start; }
.lvl { font-family: var(--nx-font-mono); color: var(--nx-color-text-muted); width: 28px; }
.muted { font-size: 11px; color: var(--nx-color-text-muted); font-family: var(--nx-font-mono); }
.empty { font-size: 12px; color: var(--nx-color-text-muted); padding: 12px 4px; }
.regs { width: 100%; border-collapse: collapse; font-size: 12px; }
.regs th, .regs td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--nx-color-border-subtle); }
.mono { font-family: var(--nx-font-mono); }
@media (max-width: 1100px) {
  .grid { grid-template-columns: 1fr; }
}
</style>

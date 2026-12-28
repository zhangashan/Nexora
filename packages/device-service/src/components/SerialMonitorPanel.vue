<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { DeviceDescriptor } from "@nexora/core-model";
import type { UnifiedDeviceService } from "../deviceManager.js";
import {
  SerialMonitorService,
  type SerialDisplayMode,
  type SerialExportFormat,
  type SerialLineEnding,
  type SerialLogLevel,
  type SerialMonitorEntry,
} from "../serialMonitor.js";

const props = defineProps<{
  deviceService: UnifiedDeviceService;
  monitorService?: SerialMonitorService;
}>();

const emit = defineEmits<{
  (e: "export", payload: { format: SerialExportFormat; content: string }): void;
}>();

const monitor = props.monitorService ?? new SerialMonitorService(props.deviceService);

const BAUD_RATES = [9600, 57600, 115200, 230400, 460800, 921600];
const ALL_LEVELS: SerialLogLevel[] = ["ERROR", "WARN", "INFO", "DEBUG", "RAW"];

const devices = ref<DeviceDescriptor[]>([]);
const selectedPort = ref<string>("");
const baudRate = ref<number>(monitor.getState().baudRate);
const connected = ref<boolean>(monitor.getState().connected);
const displayMode = ref<SerialDisplayMode>(monitor.getState().displayMode);
const showTimestamps = ref<boolean>(monitor.getState().showTimestamps);
const autoScroll = ref<boolean>(monitor.getState().autoScroll);
const lineEnding = ref<SerialLineEnding>(monitor.getState().lineEnding);
const activeLevels = ref<SerialLogLevel[]>([...ALL_LEVELS]);
const keyword = ref<string>("");
const txInput = ref<string>("");
const txHexMode = ref<boolean>(false);
const errorMessage = ref<string>("");
const entries = ref<SerialMonitorEntry[]>(monitor.getEntries());
const logViewport = ref<HTMLElement | null>(null);

const filteredEntries = computed(() =>
  monitor.getEntries({
    levels: activeLevels.value,
    keyword: keyword.value,
  })
);

let offDevices: (() => void) | null = null;
let offEntry: (() => void) | null = null;
let offState: (() => void) | null = null;

async function refreshDevices(): Promise<void> {
  devices.value = await props.deviceService.listDevices();
  if (!selectedPort.value && devices.value.length > 0) {
    selectedPort.value = devices.value[0].port;
  }
}

async function toggleConnect(): Promise<void> {
  errorMessage.value = "";
  try {
    if (connected.value) {
      await monitor.disconnect();
    } else if (selectedPort.value) {
      await monitor.connect(selectedPort.value, baudRate.value);
    }
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleSend(): Promise<void> {
  errorMessage.value = "";
  if (!txInput.value.trim()) return;
  try {
    if (txHexMode.value) {
      await monitor.sendHex(txInput.value);
    } else {
      await monitor.sendText(txInput.value, lineEnding.value);
    }
    txInput.value = "";
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

function toggleLevel(level: SerialLogLevel): void {
  if (activeLevels.value.includes(level)) {
    activeLevels.value = activeLevels.value.filter((l) => l !== level);
  } else {
    activeLevels.value = [...activeLevels.value, level];
  }
}

function clearLogs(): void {
  monitor.clear();
  entries.value = [];
}

function handleExport(format: SerialExportFormat): void {
  const content = monitor.exportLogs(format, {
    levels: activeLevels.value,
    keyword: keyword.value,
  });
  emit("export", { format, content });
}

watch([displayMode, showTimestamps, autoScroll, lineEnding, baudRate], () => {
  monitor.updateConfig({
    displayMode: displayMode.value,
    showTimestamps: showTimestamps.value,
    autoScroll: autoScroll.value,
    lineEnding: lineEnding.value,
    baudRate: baudRate.value,
  });
});

onMounted(async () => {
  await refreshDevices();
  offDevices = props.deviceService.onDevicesChanged((list) => {
    devices.value = list;
  });
  offEntry = monitor.onEntry(() => {
    entries.value = monitor.getEntries();
    if (autoScroll.value) {
      void nextTick(() => {
        if (logViewport.value) {
          logViewport.value.scrollTop = logViewport.value.scrollHeight;
        }
      });
    }
  });
  offState = monitor.onStateChanged((st) => {
    connected.value = st.connected;
    baudRate.value = st.baudRate;
  });
});

onBeforeUnmount(() => {
  offDevices?.();
  offEntry?.();
  offState?.();
});
</script>

<template>
  <section class="nexora-serial-monitor">
    <header class="toolbar">
      <select v-model="selectedPort" :disabled="connected" aria-label="串口设备">
        <option v-for="d in devices" :key="d.port" :value="d.port">
          {{ d.label }} {{ d.leasedBy ? `[${d.leasedBy}]` : "" }}
        </option>
      </select>
      <select v-model.number="baudRate" :disabled="connected" aria-label="波特率">
        <option v-for="b in BAUD_RATES" :key="b" :value="b">{{ b }}</option>
      </select>
      <button type="button" @click="toggleConnect">
        {{ connected ? "断开" : "连接" }}
      </button>
      <button type="button" @click="displayMode = displayMode === 'ascii' ? 'hex' : 'ascii'">
        显示: {{ displayMode.toUpperCase() }}
      </button>
      <label><input v-model="showTimestamps" type="checkbox" /> 时间戳</label>
      <label><input v-model="autoScroll" type="checkbox" /> 自动滚动</label>
      <button type="button" @click="clearLogs">清空</button>
      <button type="button" @click="handleExport('txt')">导出 TXT</button>
      <button type="button" @click="handleExport('csv')">导出 CSV</button>
    </header>

    <div class="filters">
      <button
        v-for="lvl in ALL_LEVELS"
        :key="lvl"
        type="button"
        :class="{ active: activeLevels.includes(lvl) }"
        @click="toggleLevel(lvl)"
      >
        {{ lvl }}
      </button>
      <input v-model="keyword" type="search" placeholder="关键字筛选..." />
    </div>

    <p v-if="errorMessage" class="error-banner">{{ errorMessage }}</p>

    <div ref="logViewport" class="log-viewport">
      <div
        v-for="item in filteredEntries"
        :key="item.id"
        class="log-line"
        :data-level="item.level"
      >
        {{ monitor.formatEntry(item) }}
      </div>
    </div>

    <footer class="tx-bar">
      <label><input v-model="txHexMode" type="checkbox" /> HEX 发送</label>
      <select v-if="!txHexMode" v-model="lineEnding" aria-label="换行符">
        <option value="">无换行</option>
        <option value="
">LF (
)</option>
        <option value="
">CRLF (
)</option>
      </select>
      <input
        v-model="txInput"
        type="text"
        :placeholder="txHexMode ? '例如: AA 55 01 00' : '输入发送文本...'"
        @keydown.enter="handleSend"
      />
      <button type="button" :disabled="!connected" @click="handleSend">发送</button>
    </footer>
  </section>
</template>

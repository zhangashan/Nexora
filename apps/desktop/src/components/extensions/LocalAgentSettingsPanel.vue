<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import NxBadge from "../ds/NxBadge.vue";
import NxIcon from "../ds/NxIcon.vue";
import {
  DEFAULT_LOCAL_AGENT_SETTINGS,
  hydrateLocalAgentToken,
  loadLocalAgentSettings,
  persistTokenSecurely,
  saveLocalAgentSettings,
  testLocalAgentHealth,
  type LocalAgentHealthResponse,
  type LocalAgentUiSettings,
} from "../../services/localAgentService";

const settings = ref<LocalAgentUiSettings>({ ...DEFAULT_LOCAL_AGENT_SETTINGS });
const busy = ref(false);
const lastLatency = ref<number | null>(null);
const health = ref<LocalAgentHealthResponse | null>(null);
const errorMsg = ref("");
const ok = ref<boolean | null>(null);
const tokenBackend = ref<"safeStorage" | "session" | "memory" | "unknown">("unknown");

const tokenHint = computed(() => {
  switch (tokenBackend.value) {
    case "safeStorage":
      return "Token 已通过 Electron safeStorage 加密保存（不写入 localStorage）";
    case "session":
      return "浏览器回退：Token 仅存 sessionStorage / 内存，刷新标签页后可能丢失";
    case "memory":
      return "Token 仅保存在内存中，不会写入 localStorage";
    default:
      return "Token 不会写入 localStorage；Electron 下优先 safeStorage";
  }
});

onMounted(async () => {
  settings.value = loadLocalAgentSettings();
  const hydrated = await hydrateLocalAgentToken();
  settings.value = { ...settings.value, token: hydrated };
  tokenBackend.value = (window.nexoraElectron ?? window.nexora)?.secrets ? "safeStorage" : "session";
});

async function persist() {
  saveLocalAgentSettings(settings.value);
  tokenBackend.value = await persistTokenSecurely(settings.value.token);
}

async function runHealthCheck() {
  busy.value = true;
  errorMsg.value = "";
  health.value = null;
  ok.value = null;
  await persist();
  try {
    const result = await testLocalAgentHealth(settings.value);
    lastLatency.value = result.latencyMs;
    if (result.ok) {
      ok.value = true;
      health.value = result.health;
    } else {
      ok.value = false;
      errorMsg.value = result.code ? `[${result.code}] ${result.error}` : result.error;
    }
  } finally {
    busy.value = false;
  }
}

async function resetDefaults() {
  settings.value = { ...DEFAULT_LOCAL_AGENT_SETTINGS };
  await persist();
  health.value = null;
  ok.value = null;
  errorMsg.value = "";
  lastLatency.value = null;
}
</script>

<template>
  <div class="agent-panel">
    <div class="head">
      <div>
        <h3>Web / Local Agent 桥接设置</h3>
        <p class="sub">@nexora/local-agent LocalAgentClient · Token 不落盘到 localStorage（SEC-19）</p>
      </div>
      <NxBadge :tone="ok === true ? 'success' : ok === false ? 'danger' : 'neutral'">
        {{ ok === true ? '连通' : ok === false ? '失败' : '未测试' }}
      </NxBadge>
    </div>

    <section class="card">
      <div class="card-title">连接参数</div>
      <label class="field">
        <span>Base URL</span>
        <input v-model="settings.baseUrl" placeholder="http://127.0.0.1:47890" @change="persist" />
      </label>
      <label class="field">
        <span>Auth Token</span>
        <input
          v-model="settings.token"
          type="password"
          placeholder="本地 Agent Token（加密 / 会话存储，不写 localStorage）"
          @change="persist"
        />
      </label>
      <p class="hint">{{ tokenHint }}</p>
      <div class="actions">
        <button class="btn primary" :disabled="busy" @click="runHealthCheck">
          <NxIcon name="check" :size="13" /> 测试 /health
        </button>
        <button class="btn" :disabled="busy" @click="resetDefaults">恢复默认</button>
        <span v-if="lastLatency !== null" class="latency">延迟 {{ lastLatency }} ms</span>
      </div>
    </section>

    <section v-if="health" class="card">
      <div class="card-title">健康检查结果</div>
      <div class="kv"><span>版本</span><strong>{{ health.version }}</strong></div>
      <div class="kv"><span>运行时长</span><strong>{{ Math.round(health.uptimeMs / 1000) }} s</strong></div>
      <div class="kv"><span>SSE 客户端</span><strong>{{ health.sseClients }}</strong></div>
      <div class="caps">
        <NxBadge v-for="c in health.capabilities" :key="c" tone="info">{{ c }}</NxBadge>
      </div>
    </section>

    <section v-if="errorMsg" class="card error">
      <div class="card-title">错误</div>
      <p>{{ errorMsg }}</p>
      <p class="hint">请确认本机已启动 Nexora Local Agent，且 Token / 端口匹配。纯浏览器预览下无 Agent 时测试会失败，属预期行为。</p>
    </section>
  </div>
</template>

<style scoped>
.agent-panel {
  display: flex; flex-direction: column; gap: 10px; height: 100%;
  padding: 12px; overflow: auto; background: var(--nx-color-background); color: var(--nx-color-text);
}
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.head h3 { margin: 0; font-size: 15px; }
.sub { margin: 4px 0 0; font-size: 11px; color: var(--nx-color-text-muted); }
.card {
  background: var(--nx-color-background-elevated); border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md); padding: 12px; display: flex; flex-direction: column; gap: 8px;
}
.card.error { border-color: var(--nx-color-danger); }
.card-title { font-size: 12px; font-weight: 600; color: var(--nx-color-text-muted); }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--nx-color-text-secondary); }
.field input {
  height: 30px; padding: 0 8px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; font-family: var(--nx-font-mono);
}
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.btn {
  height: 28px; padding: 0 10px; border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface); color: var(--nx-color-text); font-size: 12px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
}
.btn.primary { background: var(--nx-color-primary); border-color: var(--nx-color-primary); color: #fff; }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.latency { font-size: 11px; color: var(--nx-color-text-muted); font-family: var(--nx-font-mono); }
.kv { display: flex; justify-content: space-between; font-size: 12px; padding: 4px 0; border-bottom: 1px solid var(--nx-color-border-subtle); }
.caps { display: flex; flex-wrap: wrap; gap: 4px; }
.hint { font-size: 11px; color: var(--nx-color-text-muted); margin: 0; }
</style>

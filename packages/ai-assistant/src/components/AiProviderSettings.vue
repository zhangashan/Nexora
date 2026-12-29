<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import {
  DEFAULT_AI_INFERENCE_PARAMS,
  DEFAULT_OLLAMA_BASE_URL,
  createAiProviderProfile,
  type AiConnectivityTestResult,
  type AiProfileId,
  type AiProviderConfigService,
  type AiProviderProfile,
  type AiProviderProtocol,
} from "@nexora/core-model";
import { AI_PROVIDER_PRESETS, type AiProviderPreset } from "../configService.js";

type ExtendedConfigService = AiProviderConfigService & {
  duplicateProfile?: (profileId: AiProfileId, newName?: string) => Promise<AiProviderProfile>;
  setDefaultProfile?: (profileId: AiProfileId) => Promise<AiProviderProfile>;
  listModels?: (profileId: AiProfileId) => Promise<string[]>;
};

const props = defineProps<{
  configService: ExtendedConfigService;
}>();

const emit = defineEmits<{
  (e: "profiles-changed", profiles: AiProviderProfile[]): void;
  (e: "close"): void;
}>();

const profiles = ref<AiProviderProfile[]>([]);
const editingId = ref<AiProfileId | null>(null);
const apiKeyInput = ref("");
const hasStoredKey = ref(false);
const availableOllamaModels = ref<string[]>([]);
const isTesting = ref(false);
const isFetchingModels = ref(false);
const statusMessage = ref<string | null>(null);
const errorMessage = ref<string | null>(null);
const testResult = ref<AiConnectivityTestResult | null>(null);

interface HeaderRow {
  key: string;
  value: string;
}

const form = reactive({
  name: "默认 AI 模型",
  protocol: "openai_compatible" as AiProviderProtocol,
  baseUrl: "https://api.openai.com/v1",
  allowInsecureHttp: false,
  model: "gpt-4.1",
  isDefault: true,
  organization: "",
  anthropicVersion: "2023-06-01",
  temperature: DEFAULT_AI_INFERENCE_PARAMS.temperature,
  maxTokens: DEFAULT_AI_INFERENCE_PARAMS.maxTokens,
  topP: DEFAULT_AI_INFERENCE_PARAMS.topP,
  timeoutMs: DEFAULT_AI_INFERENCE_PARAMS.timeoutMs,
  systemPrompt: "",
  customHeaders: [] as HeaderRow[],
});

const needsApiKey = computed(() => form.protocol !== "ollama");

function loadProfileIntoForm(profile: AiProviderProfile): void {
  editingId.value = profile.id;
  form.name = profile.name;
  form.protocol = profile.protocol;
  form.baseUrl = profile.baseUrl;
  form.allowInsecureHttp = profile.allowInsecureHttp === true;
  form.model = profile.model;
  form.isDefault = profile.isDefault;
  form.organization =
    profile.protocol === "openai_compatible" ? (profile.organization ?? "") : "";
  form.anthropicVersion =
    profile.protocol === "anthropic" ? profile.anthropicVersion : "2023-06-01";
  form.temperature = profile.inference.temperature;
  form.maxTokens = profile.inference.maxTokens;
  form.topP = profile.inference.topP;
  form.timeoutMs = profile.inference.timeoutMs;
  form.systemPrompt = profile.inference.systemPrompt ?? "";
  form.customHeaders = Object.entries(profile.customHeaders ?? {}).map(([key, value]) => ({
    key,
    value,
  }));
  availableOllamaModels.value =
    profile.protocol === "ollama" ? [...(profile.availableModels ?? [])] : [];
  apiKeyInput.value = "";
  hasStoredKey.value = Boolean(profile.hasApiKey);
  testResult.value = null;
  errorMessage.value = null;
  statusMessage.value = null;
}

function startNewProfile(preset?: AiProviderPreset): void {
  editingId.value = null;
  const chosen = preset ?? AI_PROVIDER_PRESETS[0];
  form.name = chosen.label;
  form.protocol = chosen.protocol;
  form.baseUrl = chosen.baseUrl;
  form.allowInsecureHttp = false;
  form.model = chosen.defaultModel;
  form.isDefault = profiles.value.length === 0;
  form.organization = "";
  form.anthropicVersion = chosen.anthropicVersion ?? "2023-06-01";
  form.temperature = DEFAULT_AI_INFERENCE_PARAMS.temperature;
  form.maxTokens = DEFAULT_AI_INFERENCE_PARAMS.maxTokens;
  form.topP = DEFAULT_AI_INFERENCE_PARAMS.topP;
  form.timeoutMs = DEFAULT_AI_INFERENCE_PARAMS.timeoutMs;
  form.systemPrompt = "";
  form.customHeaders = [];
  apiKeyInput.value = "";
  hasStoredKey.value = false;
  availableOllamaModels.value = [];
  testResult.value = null;
  errorMessage.value = null;
  statusMessage.value = null;
}

function applyPreset(preset: AiProviderPreset): void {
  form.protocol = preset.protocol;
  form.baseUrl = preset.baseUrl;
  form.model = preset.defaultModel;
  if (preset.anthropicVersion) {
    form.anthropicVersion = preset.anthropicVersion;
  }
  if (!editingId.value) {
    form.name = preset.label;
  }
}

function onProtocolChanged(): void {
  if (form.protocol === "ollama" && !form.baseUrl.includes("11434")) {
    form.baseUrl = DEFAULT_OLLAMA_BASE_URL;
    if (!form.model) form.model = "mimo-v2.6";
  } else if (form.protocol === "anthropic" && form.baseUrl.includes("11434")) {
    form.baseUrl = "https://api.anthropic.com";
  }
}

function addHeaderRow(): void {
  form.customHeaders.push({ key: "", value: "" });
}

function removeHeaderRow(index: number): void {
  form.customHeaders.splice(index, 1);
}

async function refreshList(): Promise<void> {
  profiles.value = await props.configService.listProfiles();
  emit("profiles-changed", profiles.value);
}

async function handleSave(): Promise<void> {
  errorMessage.value = null;
  statusMessage.value = null;

  const headersRecord: Record<string, string> = {};
  for (const row of form.customHeaders) {
    if (row.key.trim()) {
      headersRecord[row.key.trim()] = row.value.trim();
    }
  }

  try {
    const profileObj = createAiProviderProfile({
      id: editingId.value ?? undefined,
      name: form.name.trim(),
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      ...(form.allowInsecureHttp ? { allowInsecureHttp: true } : {}),
      model: form.model.trim(),
      isDefault: form.isDefault,
      organization:
        form.protocol === "openai_compatible" && form.organization.trim()
          ? form.organization.trim()
          : undefined,
      anthropicVersion:
        form.protocol === "anthropic" ? form.anthropicVersion.trim() : undefined,
      customHeaders: Object.keys(headersRecord).length > 0 ? headersRecord : undefined,
      inference: {
        temperature: Number(form.temperature),
        maxTokens: Math.trunc(Number(form.maxTokens)),
        topP: Number(form.topP),
        timeoutMs: Math.trunc(Number(form.timeoutMs)),
        systemPrompt: form.systemPrompt.trim() || undefined,
      },
    });

    const saved = await props.configService.saveProfile(profileObj);
    editingId.value = saved.id;

    // 明文 API Key 严格通过安全存储接口写入，绝不进入 AiProviderProfile 或 project.json
    if (apiKeyInput.value.trim().length > 0) {
      await props.configService.setApiKey(saved.id, apiKeyInput.value.trim());
      apiKeyInput.value = "";
      hasStoredKey.value = true;
    }

    await refreshList();
    statusMessage.value = "配置已安全保存（API Key 仅存于本机安全存储，不会写入工程文件）。";
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleClearApiKey(): Promise<void> {
  if (!editingId.value) return;
  await props.configService.deleteApiKey(editingId.value);
  hasStoredKey.value = false;
  await refreshList();
  statusMessage.value = "已清除该配置的安全存储 API Key。";
}

async function handleDelete(profileId: AiProfileId): Promise<void> {
  await props.configService.deleteProfile(profileId);
  await refreshList();
  if (editingId.value === profileId) {
    if (profiles.value.length > 0) {
      loadProfileIntoForm(profiles.value[0]);
    } else {
      startNewProfile();
    }
  }
}

async function handleDuplicate(profileId: AiProfileId): Promise<void> {
  if (!props.configService.duplicateProfile) return;
  const copy = await props.configService.duplicateProfile(profileId);
  await refreshList();
  loadProfileIntoForm(copy);
}

async function handleSetDefault(profileId: AiProfileId): Promise<void> {
  if (props.configService.setDefaultProfile) {
    await props.configService.setDefaultProfile(profileId);
  } else {
    const target = profiles.value.find((p) => p.id === profileId);
    if (target) {
      await props.configService.saveProfile({ ...target, isDefault: true });
    }
  }
  await refreshList();
}

async function handleTestConnection(): Promise<void> {
  if (!editingId.value) {
    await handleSave();
  }
  if (!editingId.value) return;
  isTesting.value = true;
  testResult.value = null;
  try {
    const res = await props.configService.testConnection(editingId.value);
    testResult.value = res;
    if (res.availableModels && res.availableModels.length > 0) {
      availableOllamaModels.value = res.availableModels;
    }
  } finally {
    isTesting.value = false;
  }
}

async function handleFetchModels(): Promise<void> {
  if (!editingId.value) {
    await handleSave();
  }
  if (!editingId.value || !props.configService.listModels) return;
  isFetchingModels.value = true;
  errorMessage.value = null;
  try {
    const models = await props.configService.listModels(editingId.value);
    availableOllamaModels.value = models;
    if (models.length > 0 && !models.includes(form.model)) {
      form.model = models[0];
    }
    statusMessage.value = `已拉取 ${models.length} 个可用模型。`;
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : String(err);
  } finally {
    isFetchingModels.value = false;
  }
}

onMounted(async () => {
  await refreshList();
  if (profiles.value.length > 0) {
    const def = profiles.value.find((p) => p.isDefault) ?? profiles.value[0];
    loadProfileIntoForm(def);
  } else {
    startNewProfile();
  }
});
</script>

<template>
  <section class="nexora-ai-settings">
    <aside class="profile-sidebar">
      <div class="sidebar-header">
        <strong>AI 模型配置</strong>
        <button type="button" class="btn-primary-sm" @click="startNewProfile()">+ 新增</button>
      </div>

      <ul class="profile-list">
        <li
          v-for="p in profiles"
          :key="p.id"
          class="profile-item"
          :class="{ active: editingId === p.id }"
          @click="loadProfileIntoForm(p)"
        >
          <div class="profile-title">
            <span>{{ p.name }}</span>
            <span v-if="p.isDefault" class="default-badge">默认</span>
          </div>
          <div class="profile-sub">{{ p.protocol }} · {{ p.model }}</div>
          <div class="profile-ops">
            <button
              v-if="!p.isDefault"
              type="button"
              class="btn-mini"
              @click.stop="handleSetDefault(p.id)"
            >
              设为默认
            </button>
            <button type="button" class="btn-mini" @click.stop="handleDuplicate(p.id)">
              复制
            </button>
            <button type="button" class="btn-mini danger" @click.stop="handleDelete(p.id)">
              删除
            </button>
          </div>
        </li>
      </ul>
    </aside>

    <div class="profile-editor">
      <div class="editor-header">
        <h3>{{ editingId ? "编辑模型配置" : "新建模型配置" }}</h3>
        <button type="button" class="btn-ghost" @click="emit('close')">关闭</button>
      </div>

      <div class="preset-bar">
        <span class="preset-label">快捷预设：</span>
        <button
          v-for="preset in AI_PROVIDER_PRESETS"
          :key="preset.id"
          type="button"
          class="btn-mini"
          @click="applyPreset(preset)"
        >
          {{ preset.label }}
        </button>
      </div>

      <div class="form-grid">
        <label class="field">
          <span>配置名称</span>
          <input v-model="form.name" type="text" placeholder="例如：本地 Ollama mimo-v2.6" />
        </label>

        <label class="field">
          <span>协议类型</span>
          <select v-model="form.protocol" @change="onProtocolChanged">
            <option value="openai_compatible">OpenAI 兼容接口 (OpenAI/DeepSeek/Qwen/OpenRouter)</option>
            <option value="anthropic">Anthropic (Claude)</option>
            <option value="ollama">本地 Ollama</option>
          </select>
        </label>

        <label class="field full">
          <span>Base URL</span>
          <input v-model="form.baseUrl" type="url" placeholder="https://api.openai.com/v1" />
          <span>
            <input v-model="form.allowInsecureHttp" type="checkbox" />
            允许远程 HTTP（非加密，可能泄露 API Key；远程地址默认必须使用 HTTPS）
          </span>
        </label>

        <label class="field full">
          <span>模型名称 (Model)</span>
          <div class="inline-row">
            <input v-model="form.model" type="text" placeholder="gpt-4.1 / claude-sonnet-4 / mimo-v2.6" />
            <button
              v-if="form.protocol === 'ollama' || form.protocol === 'openai_compatible'"
              type="button"
              class="btn-ghost"
              :disabled="isFetchingModels"
              @click="handleFetchModels"
            >
              {{ isFetchingModels ? "拉取中..." : "拉取模型列表" }}
            </button>
          </div>
          <select
            v-if="availableOllamaModels.length > 0"
            v-model="form.model"
            class="model-select"
          >
            <option v-for="m in availableOllamaModels" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>

        <label v-if="needsApiKey" class="field full">
          <span>
            API Key
            <em class="key-badge">{{ hasStoredKey ? "已安全存储" : "未配置" }}</em>
          </span>
          <div class="inline-row">
            <input
              v-model="apiKeyInput"
              type="password"
              autocomplete="off"
              :placeholder="hasStoredKey ? '已保存（留空则保持不变，输入新值可更新）' : '输入 API Key（仅存本机安全凭据库）'"
            />
            <button
              v-if="hasStoredKey && editingId"
              type="button"
              class="btn-mini danger"
              @click="handleClearApiKey"
            >
              清除密钥
            </button>
          </div>
        </label>

        <label v-if="form.protocol === 'openai_compatible'" class="field">
          <span>Organization (可选)</span>
          <input v-model="form.organization" type="text" placeholder="org-..." />
        </label>

        <label v-if="form.protocol === 'anthropic'" class="field">
          <span>Anthropic Version</span>
          <input v-model="form.anthropicVersion" type="text" placeholder="2023-06-01" />
        </label>

        <label class="field">
          <span>Temperature (0 ~ 2)</span>
          <input v-model.number="form.temperature" type="number" step="0.05" min="0" max="2" />
        </label>

        <label class="field">
          <span>Max Tokens</span>
          <input v-model.number="form.maxTokens" type="number" step="256" min="64" />
        </label>

        <label class="field">
          <span>Top P (0 ~ 1]</span>
          <input v-model.number="form.topP" type="number" step="0.05" min="0.05" max="1" />
        </label>

        <label class="field">
          <span>超时时间 (ms)</span>
          <input v-model.number="form.timeoutMs" type="number" step="1000" min="1000" />
        </label>

        <label class="field full">
          <span>自定义系统提示词 (可选)</span>
          <textarea
            v-model="form.systemPrompt"
            rows="3"
            placeholder="附加到 Nexora 嵌入式系统提示词之后的个性化指令..."
          />
        </label>

        <div class="field full">
          <div class="inline-row">
            <span>自定义请求头 (Custom Headers)</span>
            <button type="button" class="btn-mini" @click="addHeaderRow">+ 添加 Header</button>
          </div>
          <div v-for="(row, idx) in form.customHeaders" :key="idx" class="inline-row header-kv">
            <input v-model="row.key" type="text" placeholder="Header 名称" />
            <input v-model="row.value" type="text" placeholder="Header 值" />
            <button type="button" class="btn-mini danger" @click="removeHeaderRow(idx)">删除</button>
          </div>
        </div>

        <label class="checkbox-field full">
          <input v-model="form.isDefault" type="checkbox" />
          设为默认 AI 模型配置
        </label>
      </div>

      <div class="editor-footer">
        <button type="button" class="btn-primary" @click="handleSave">保存配置</button>
        <button
          type="button"
          class="btn-ghost"
          :disabled="isTesting"
          @click="handleTestConnection"
        >
          {{ isTesting ? "探测中..." : "测试连通性" }}
        </button>
      </div>

      <p v-if="statusMessage" class="status-ok">{{ statusMessage }}</p>
      <p v-if="errorMessage" class="status-err">{{ errorMessage }}</p>

      <div v-if="testResult" class="probe-card" :class="testResult.ok ? 'ok' : 'err'">
        <strong>{{ testResult.ok ? "连通性正常" : "连通性失败" }}</strong>
        <span>延迟：{{ testResult.latencyMs }} ms</span>
        <span v-if="testResult.resolvedModel">模型：{{ testResult.resolvedModel }}</span>
        <p v-if="testResult.errorMessage">{{ testResult.errorMessage }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.nexora-ai-settings { display: grid; grid-template-columns: 240px 1fr; height: 100%; background: #0f172a; color: #f8fafc; font-size: 13px; }
.profile-sidebar { border-right: 1px solid #334155; padding: 12px; background: #111827; overflow-y: auto; }
.sidebar-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.profile-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.profile-item { padding: 8px; background: #1e293b; border: 1px solid #334155; border-radius: 6px; cursor: pointer; }
.profile-item.active { border-color: #3b82f6; }
.profile-title { display: flex; justify-content: space-between; font-weight: 600; }
.default-badge { background: #1d4ed8; color: #dbeafe; font-size: 10px; padding: 1px 5px; border-radius: 4px; }
.profile-sub { font-size: 11px; color: #94a3b8; margin: 4px 0; }
.profile-ops { display: flex; gap: 4px; }
.profile-editor { padding: 16px; overflow-y: auto; }
.editor-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.preset-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 14px; }
.preset-label { font-size: 12px; color: #94a3b8; }
.form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field.full { grid-column: 1 / -1; }
.field input, .field select, .field textarea { background: #1e293b; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 6px 8px; }
.inline-row { display: flex; gap: 6px; align-items: center; }
.inline-row input { flex: 1; }
.header-kv { margin-top: 4px; }
.model-select { margin-top: 4px; }
.key-badge { font-style: normal; font-size: 11px; margin-left: 6px; color: #86efac; }
.checkbox-field { display: flex; align-items: center; gap: 6px; }
.editor-footer { margin-top: 14px; display: flex; gap: 8px; }
.status-ok { color: #86efac; margin-top: 8px; }
.status-err { color: #fca5a5; margin-top: 8px; }
.probe-card { margin-top: 10px; padding: 10px; border-radius: 6px; display: flex; flex-direction: column; gap: 4px; }
.probe-card.ok { background: #052e16; border: 1px solid #22c55e; }
.probe-card.err { background: #450a0a; border: 1px solid #ef4444; }
.btn-primary, .btn-primary-sm { background: #3b82f6; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
.btn-primary-sm { padding: 4px 8px; font-size: 12px; }
.btn-ghost { background: #334155; color: #f8fafc; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
.btn-mini { background: #334155; color: #f8fafc; border: none; border-radius: 4px; padding: 3px 6px; font-size: 11px; cursor: pointer; }
.btn-mini.danger { background: #7f1d1d; color: #fecaca; }
</style>

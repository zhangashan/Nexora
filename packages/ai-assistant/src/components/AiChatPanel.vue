<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import type {
  AiChatMessage,
  AiProfileId,
  AiProviderConfigService,
  AiProviderProfile,
  NexoraProject,
  PageId,
  PatchApplyResult,
  ProjectDiagnostic,
  ProjectPatch,
  WidgetId,
} from "@nexora/core-model";
import {
  DEFAULT_AI_CONTEXT_ATTACHMENTS,
  type AiContextAttachments,
} from "../contextBuilder.js";
import { parseMarkdownBlocks, renderInlineMarkdownToHtml } from "../markdown.js";
import {
  buildPatchDiffPreview,
  DefaultAiAssistantService,
  type AiPatchDiffPreview,
} from "../patchEngine.js";
import {
  AiSessionManager,
  LocalStorageSessionStorage,
  type AiChatSession,
} from "../sessionStore.js";

const props = withDefaults(
  defineProps<{
    project: NexoraProject;
    assistantService: DefaultAiAssistantService;
    configService: AiProviderConfigService;
    sessionManager?: AiSessionManager;
    activePageId?: PageId;
    selectedWidgetId?: WidgetId;
    recentDiagnostics?: ProjectDiagnostic[];
    compileErrors?: string[];
    serialLogs?: string[];
    canUndo?: boolean;
    canRedo?: boolean;
  }>(),
  {
    recentDiagnostics: () => [],
    compileErrors: () => [],
    serialLogs: () => [],
    canUndo: false,
    canRedo: false,
  }
);

const emit = defineEmits<{
  (e: "apply-patch", payload: { patch: ProjectPatch; result: PatchApplyResult }): void;
  (e: "undo"): void;
  (e: "redo"): void;
  (e: "open-settings"): void;
}>();

const manager = computed(
  () => props.sessionManager ?? new AiSessionManager(new LocalStorageSessionStorage())
);

const profiles = ref<AiProviderProfile[]>([]);
const selectedProfileId = ref<AiProfileId | "">("");
const sessions = ref<AiChatSession[]>([]);
const activeSessionId = ref<string>("");
const promptInput = ref("");
const isStreaming = ref(false);
const streamError = ref<string | null>(null);
const abortController = ref<AbortController | null>(null);

const attachments = reactive<AiContextAttachments>({
  ...DEFAULT_AI_CONTEXT_ATTACHMENTS,
});

// 每条消息对应的补丁预览与局部采纳勾选状态
const patchPreviews = reactive<Record<string, AiPatchDiffPreview>>({});
const selectedActionsByMsg = reactive<Record<string, number[]>>({});
const appliedMessageIds = reactive<Record<string, boolean>>({});
const applyFeedbackByMsg = reactive<Record<string, string>>({});

const activeSession = computed(
  () => sessions.value.find((s) => s.id === activeSessionId.value) ?? null
);

async function loadProfiles(): Promise<void> {
  profiles.value = await props.configService.listProfiles();
  if (!selectedProfileId.value && profiles.value.length > 0) {
    const def = profiles.value.find((p) => p.isDefault) ?? profiles.value[0];
    selectedProfileId.value = def.id;
  }
}

async function loadSessions(): Promise<void> {
  const list = await manager.value.listSessions(props.project.meta.id);
  if (list.length === 0) {
    const created = await manager.value.createSession(
      props.project.meta.id,
      "新对话",
      selectedProfileId.value || undefined
    );
    sessions.value = [created];
    activeSessionId.value = created.id;
  } else {
    sessions.value = list;
    if (!list.some((s) => s.id === activeSessionId.value)) {
      activeSessionId.value = list[0].id;
    }
  }
  refreshPreviewsForActiveSession();
}

function refreshPreviewsForActiveSession(): void {
  const sess = activeSession.value;
  if (!sess) return;
  for (const msg of sess.messages) {
    if (msg.proposedPatch) {
      const diff = buildPatchDiffPreview(props.project, msg.proposedPatch);
      patchPreviews[msg.id] = diff;
      if (!selectedActionsByMsg[msg.id]) {
        selectedActionsByMsg[msg.id] = msg.proposedPatch.actions.map((_, idx) => idx);
      }
    }
  }
}

async function createNewSession(): Promise<void> {
  const created = await manager.value.createSession(
    props.project.meta.id,
    "新对话",
    selectedProfileId.value || undefined
  );
  sessions.value = [created, ...sessions.value];
  activeSessionId.value = created.id;
}

async function removeSession(sessionId: string): Promise<void> {
  await manager.value.deleteSession(props.project.meta.id, sessionId);
  await loadSessions();
}

function toggleActionSelection(messageId: string, actionIndex: number): void {
  const current = selectedActionsByMsg[messageId] ?? [];
  if (current.includes(actionIndex)) {
    selectedActionsByMsg[messageId] = current.filter((i) => i !== actionIndex);
  } else {
    selectedActionsByMsg[messageId] = [...current, actionIndex].sort((a, b) => a - b);
  }
}

function stopStreaming(): void {
  abortController.value?.abort();
  abortController.value = null;
  isStreaming.value = false;
}

async function sendMessage(): Promise<void> {
  const text = promptInput.value.trim();
  if (!text || isStreaming.value) return;
  if (!selectedProfileId.value) {
    streamError.value = "请先在「AI 模型配置」中添加并选择默认模型。";
    return;
  }
  if (!activeSession.value) {
    await createNewSession();
  }
  const sess = activeSession.value;
  if (!sess) return;

  streamError.value = null;
  promptInput.value = "";

  const userMsg: AiChatMessage = {
    id: `msg_u_${Date.now().toString(36)}`,
    role: "user",
    content: text,
    createdAt: new Date().toISOString(),
  };
  const updatedAfterUser = await manager.value.appendMessage(
    props.project.meta.id,
    sess.id,
    userMsg
  );
  sessions.value = sessions.value.map((s) => (s.id === sess.id ? updatedAfterUser : s));

  const assistantMsgId = `msg_a_${Date.now().toString(36)}`;
  const assistantMsg: AiChatMessage = {
    id: assistantMsgId,
    role: "assistant",
    content: "",
    createdAt: new Date().toISOString(),
  };
  const updatedAfterAssistant = await manager.value.appendMessage(
    props.project.meta.id,
    sess.id,
    assistantMsg
  );
  sessions.value = sessions.value.map((s) => (s.id === sess.id ? updatedAfterAssistant : s));

  isStreaming.value = true;
  const controller = new AbortController();
  abortController.value = controller;

  let accumulatedText = "";
  let extractedPatch: ProjectPatch | undefined;

  try {
    const historyForModel = updatedAfterUser.messages.filter((m) => m.id !== assistantMsgId);
    for await (const ev of props.assistantService.streamChatWithProject({
      profileId: selectedProfileId.value,
      messages: historyForModel,
      contextInput: {
        project: props.project,
        activePageId: props.activePageId,
        selectedWidgetId: props.selectedWidgetId,
        recentDiagnostics: props.recentDiagnostics,
        compileErrors: props.compileErrors,
        serialLogs: props.serialLogs,
        attachments: { ...attachments },
      },
      signal: controller.signal,
    })) {
      if (ev.type === "delta") {
        accumulatedText += ev.text;
        const currentSess = sessions.value.find((s) => s.id === sess.id);
        const liveMsg = currentSess?.messages.find((m) => m.id === assistantMsgId);
        if (liveMsg) {
          liveMsg.content = accumulatedText;
        }
      } else if (ev.type === "patch_extracted" && ev.parsed.patch) {
        extractedPatch = ev.parsed.patch;
        const diff =
          ev.diffPreview ?? buildPatchDiffPreview(props.project, ev.parsed.patch);
        patchPreviews[assistantMsgId] = diff;
        selectedActionsByMsg[assistantMsgId] = ev.parsed.patch.actions.map((_, idx) => idx);
      } else if (ev.type === "error") {
        streamError.value = ev.error;
      }
    }

    const saved = await manager.value.updateMessage(
      props.project.meta.id,
      sess.id,
      assistantMsgId,
      {
        content: accumulatedText || (streamError.value ? `[请求失败] ${streamError.value}` : ""),
        proposedPatch: extractedPatch,
      }
    );
    sessions.value = sessions.value.map((s) => (s.id === sess.id ? saved : s));
  } catch (err) {
    streamError.value = err instanceof Error ? err.message : String(err);
  } finally {
    isStreaming.value = false;
    abortController.value = null;
  }
}

function handleApplyPatch(messageId: string, patch: ProjectPatch): void {
  const accepted = selectedActionsByMsg[messageId] ?? patch.actions.map((_, i) => i);
  if (accepted.length === 0) {
    applyFeedbackByMsg[messageId] = "请至少勾选一条变更动作后再应用。";
    return;
  }
  const result = props.assistantService.applySelectedActions(
    props.project,
    patch,
    accepted
  );
  if (result.applied) {
    appliedMessageIds[messageId] = true;
    applyFeedbackByMsg[messageId] = `已原子应用 ${result.appliedActionCount} 条变更（可随时撤销）。`;
    emit("apply-patch", { patch, result });
  } else {
    const reasons = [
      ...result.executionErrors,
      ...result.validation.diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => d.message),
    ];
    applyFeedbackByMsg[messageId] = `应用被拦截：${reasons.join("；") || "模型校验未通过"}`;
  }
}

onMounted(async () => {
  await loadProfiles();
  await loadSessions();
});

watch(
  () => props.project.meta.id,
  async () => {
    await loadSessions();
  }
);

watch(
  () => props.project,
  () => {
    refreshPreviewsForActiveSession();
  },
  { deep: false }
);
</script>

<template>
  <section class="nexora-ai-chat">
    <header class="chat-header">
      <div class="header-row">
        <strong class="title">AI 对话式开发助手</strong>
        <div class="header-actions">
          <button type="button" class="btn-ghost" :disabled="!canUndo" @click="emit('undo')">
            撤销
          </button>
          <button type="button" class="btn-ghost" :disabled="!canRedo" @click="emit('redo')">
            重做
          </button>
          <button type="button" class="btn-ghost" @click="emit('open-settings')">
            模型配置
          </button>
        </div>
      </div>

      <div class="header-row controls-row">
        <select v-model="selectedProfileId" class="select-input" aria-label="选择 AI 模型配置">
          <option value="" disabled>请选择 AI 模型配置</option>
          <option v-for="p in profiles" :key="p.id" :value="p.id">
            {{ p.name }} ({{ p.model }}){{ p.isDefault ? " ★" : "" }}
          </option>
        </select>
        <button type="button" class="btn-primary-sm" @click="createNewSession">+ 新会话</button>
      </div>

      <div class="session-tabs" role="tablist">
        <div
          v-for="s in sessions"
          :key="s.id"
          class="session-tab"
          :class="{ active: s.id === activeSessionId }"
          @click="activeSessionId = s.id"
        >
          <span class="tab-label">{{ s.title }}</span>
          <button
            v-if="sessions.length > 1"
            type="button"
            class="tab-close"
            title="删除会话"
            @click.stop="removeSession(s.id)"
          >
            ×
          </button>
        </div>
      </div>

      <div class="context-toggles">
        <label><input v-model="attachments.includeUi" type="checkbox" /> UI 控件树</label>
        <label><input v-model="attachments.includeHardware" type="checkbox" /> 硬件/GPIO</label>
        <label><input v-model="attachments.includeLogic" type="checkbox" /> 变量/Blockly</label>
        <label><input v-model="attachments.includeUserCode" type="checkbox" /> user/ 代码</label>
        <label><input v-model="attachments.includeDiagnostics" type="checkbox" /> 报错诊断</label>
        <label><input v-model="attachments.includeSerialLogs" type="checkbox" /> 串口日志</label>
      </div>
    </header>

    <div class="chat-messages">
      <div v-if="!activeSession || activeSession.messages.length === 0" class="empty-hint">
        可尝试用自然语言描述需求，例如：
        <ul>
          <li>「在主页面新增一个电机转速滑块，绑定到 var_motor_speed 变量」</li>
          <li>「检查当前 ESP32-S3 引脚配置是否有冲突并给出修复补丁」</li>
          <li>「在 user/src/ 下生成一个简单的滤波驱动模块」</li>
        </ul>
      </div>

      <article
        v-for="msg in activeSession?.messages ?? []"
        :key="msg.id"
        class="chat-bubble"
        :class="msg.role"
      >
        <div class="bubble-meta">
          <span>{{ msg.role === "user" ? "开发者" : "Nexora AI" }}</span>
        </div>

        <div class="bubble-body">
          <template v-for="(block, bIdx) in parseMarkdownBlocks(msg.content)" :key="bIdx">
            <pre v-if="block.type === 'code'" class="code-block">
              <div class="code-lang">{{ block.language }}</div>
              <code>{{ block.code }}</code>
            </pre>
            <h4 v-else-if="block.type === 'heading'" class="md-heading">{{ block.text }}</h4>
            <ul v-else-if="block.type === 'list'" class="md-list">
              <li
                v-for="(item, iIdx) in block.items"
                :key="iIdx"
                v-html="renderInlineMarkdownToHtml(item)"
              />
            </ul>
            <p
              v-else
              class="md-paragraph"
              v-html="renderInlineMarkdownToHtml(block.text)"
            />
          </template>
        </div>

        <div v-if="msg.proposedPatch && patchPreviews[msg.id]" class="patch-card">
          <div class="patch-header">
            <div>
              <strong>变更预览：{{ msg.proposedPatch.title }}</strong>
              <span class="badge" :class="patchPreviews[msg.id].canApply ? 'ok' : 'err'">
                {{ patchPreviews[msg.id].canApply ? "校验通过" : "存在冲突/拦截" }}
              </span>
            </div>
            <span class="affected-count">
              受影响对象 {{ patchPreviews[msg.id].allAffectedObjectIds.length }} 个
            </span>
          </div>

          <div
            v-if="patchPreviews[msg.id].safety.requiresOverwriteConfirmation"
            class="safety-banner warning"
          >
            注意：该补丁将修改已有 <code>user/</code> 用户自定义代码，严禁静默覆写，请逐项核对后应用。
          </div>

          <div v-if="!patchPreviews[msg.id].safety.safe" class="safety-banner error">
            <div v-for="(err, idx) in patchPreviews[msg.id].safety.errors" :key="idx">
              {{ err }}
            </div>
          </div>

          <ul class="diff-list">
            <li v-for="diff in patchPreviews[msg.id].diffs" :key="diff.actionIndex" class="diff-item">
              <label class="diff-row">
                <input
                  type="checkbox"
                  :checked="(selectedActionsByMsg[msg.id] ?? []).includes(diff.actionIndex)"
                  :disabled="appliedMessageIds[msg.id]"
                  @change="toggleActionSelection(msg.id, diff.actionIndex)"
                />
                <span class="cat-tag">{{ diff.category }}</span>
                <span class="op-tag" :class="diff.operation">{{ diff.operation }}</span>
                <span class="diff-summary">{{ diff.summary }}</span>
              </label>
              <div v-if="diff.changedFields.length > 0" class="diff-fields">
                变更字段：{{ diff.changedFields.join(", ") }}
              </div>
              <div v-for="(w, wIdx) in diff.warnings" :key="wIdx" class="diff-warning">
                ⚠ {{ w }}
              </div>
            </li>
          </ul>

          <div class="patch-actions">
            <button
              type="button"
              class="btn-apply"
              :disabled="!patchPreviews[msg.id].canApply || appliedMessageIds[msg.id]"
              @click="handleApplyPatch(msg.id, msg.proposedPatch)"
            >
              {{ appliedMessageIds[msg.id] ? "已应用" : "一键应用已选变更" }}
            </button>
            <button
              v-if="appliedMessageIds[msg.id]"
              type="button"
              class="btn-ghost"
              :disabled="!canUndo"
              @click="emit('undo')"
            >
              撤销此变更
            </button>
          </div>
          <p v-if="applyFeedbackByMsg[msg.id]" class="apply-feedback">
            {{ applyFeedbackByMsg[msg.id] }}
          </p>
        </div>
      </article>
    </div>

    <footer class="chat-composer">
      <p v-if="streamError" class="error-text">{{ streamError }}</p>
      <textarea
        v-model="promptInput"
        class="composer-input"
        rows="3"
        placeholder="输入自然语言开发指令（Ctrl+Enter 发送）..."
        :disabled="isStreaming"
        @keydown.ctrl.enter.prevent="sendMessage"
      />
      <div class="composer-bar">
        <span class="hint">已开启 generated/ 与 user/ 隔离保护</span>
        <div>
          <button v-if="isStreaming" type="button" class="btn-danger" @click="stopStreaming">
            停止生成
          </button>
          <button
            v-else
            type="button"
            class="btn-primary"
            :disabled="!promptInput.trim()"
            @click="sendMessage"
          >
            发送
          </button>
        </div>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.nexora-ai-chat { display: flex; flex-direction: column; height: 100%; background: #0f172a; color: #f8fafc; font-size: 13px; }
.chat-header { padding: 10px 12px; background: #1e293b; border-bottom: 1px solid #334155; display: flex; flex-direction: column; gap: 8px; }
.header-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.header-actions { display: flex; gap: 6px; }
.select-input { flex: 1; background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 5px 8px; }
.session-tabs { display: flex; gap: 6px; overflow-x: auto; }
.session-tab { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; cursor: pointer; white-space: nowrap; }
.session-tab.active { border-color: #3b82f6; background: #1d4ed8; }
.tab-close { background: transparent; border: none; color: #cbd5e1; cursor: pointer; padding: 0 2px; }
.context-toggles { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12px; color: #cbd5e1; }
.chat-messages { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.empty-hint { color: #94a3b8; background: #111827; padding: 12px; border-radius: 8px; border: 1px dashed #334155; }
.chat-bubble { padding: 10px 12px; border-radius: 8px; background: #1e293b; border: 1px solid #334155; }
.chat-bubble.user { background: #172554; border-color: #1d4ed8; }
.bubble-meta { font-size: 11px; color: #94a3b8; margin-bottom: 4px; }
.code-block { background: #020617; border: 1px solid #334155; border-radius: 6px; padding: 8px; overflow-x: auto; margin: 6px 0; }
.code-lang { font-size: 10px; color: #64748b; margin-bottom: 4px; }
.patch-card { margin-top: 10px; padding: 10px; background: #0b1220; border: 1px solid #334155; border-radius: 8px; }
.patch-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.badge { margin-left: 8px; padding: 2px 6px; border-radius: 4px; font-size: 11px; }
.badge.ok { background: #14532d; color: #86efac; }
.badge.err { background: #7f1d1d; color: #fca5a5; }
.safety-banner { padding: 6px 8px; border-radius: 6px; margin-bottom: 8px; font-size: 12px; }
.safety-banner.warning { background: #451a03; color: #fde68a; border: 1px solid #f59e0b; }
.safety-banner.error { background: #450a0a; color: #fecaca; border: 1px solid #ef4444; }
.diff-list { list-style: none; padding: 0; margin: 0 0 8px 0; display: flex; flex-direction: column; gap: 6px; }
.diff-item { padding: 6px; background: #111827; border-radius: 6px; border: 1px solid #1f2937; }
.diff-row { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.cat-tag, .op-tag { font-size: 10px; padding: 1px 5px; border-radius: 4px; background: #334155; }
.op-tag.add { background: #065f46; }
.op-tag.remove { background: #7f1d1d; }
.diff-fields { font-size: 11px; color: #94a3b8; margin-top: 3px; padding-left: 20px; }
.diff-warning { font-size: 11px; color: #fbbf24; margin-top: 3px; padding-left: 20px; }
.patch-actions { display: flex; gap: 8px; }
.apply-feedback { margin: 6px 0 0 0; font-size: 12px; color: #93c5fd; }
.chat-composer { padding: 10px 12px; background: #1e293b; border-top: 1px solid #334155; display: flex; flex-direction: column; gap: 6px; }
.composer-input { width: 100%; resize: vertical; background: #0f172a; color: #f8fafc; border: 1px solid #334155; border-radius: 6px; padding: 8px; box-sizing: border-box; }
.composer-bar { display: flex; justify-content: space-between; align-items: center; }
.hint { font-size: 11px; color: #94a3b8; }
.error-text { color: #fca5a5; margin: 0; font-size: 12px; }
.btn-primary, .btn-primary-sm, .btn-apply { background: #3b82f6; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
.btn-primary-sm { padding: 5px 10px; font-size: 12px; }
.btn-apply { background: #10b981; }
.btn-ghost { background: #334155; color: #f8fafc; border: none; border-radius: 6px; padding: 5px 10px; cursor: pointer; }
.btn-danger { background: #ef4444; color: #fff; border: none; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
</style>

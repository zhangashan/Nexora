import {
  applyProjectPatch,
  createObjectId,
  createPatchHistory,
  previewProjectPatch,
  rollbackProjectPatch,
  type AiAssistantService,
  type AiChatMessage,
  type AiProfileId,
  type AiProjectContextSummary,
  type ModelAction,
  type NexoraProject,
  type PatchApplyOptions,
  type PatchApplyResult,
  type PatchHistoryStack,
  type PatchPreviewItem,
  type PatchPreviewResult,
  type ProjectDiagnostic,
  type ProjectPatch,
} from "@nexora/core-model";
import type { DefaultAiProviderConfigService } from "./configService.js";
import {
  buildEmbeddedSystemPrompt,
  buildProjectContextSummary,
  buildRichProjectContext,
  formatProjectContextForPrompt,
  type AiContextBuildInput,
} from "./contextBuilder.js";
import type { AiStreamEvent, AiToolCallChunk } from "./providers/types.js";
import { assertNoPlaintextSecrets } from "./secrets.js";

export const VALID_MODEL_ACTION_TYPES: ReadonlySet<ModelAction["type"]> = new Set([
  "ui.add_page",
  "ui.update_page",
  "ui.remove_page",
  "ui.add_widget",
  "ui.update_widget",
  "ui.remove_widget",
  "logic.add_variable",
  "logic.update_variable",
  "logic.remove_variable",
  "logic.add_event",
  "logic.update_event",
  "logic.remove_event",
  "logic.set_blockly_state",
  "logic.upsert_ir_node",
  "logic.remove_ir_node",
  "hardware.update_display",
  "hardware.upsert_pin",
  "hardware.remove_pin",
  "hardware.upsert_peripheral",
  "hardware.remove_peripheral",
  "user.upsert_custom_code_node",
  "user.remove_custom_code_node",
]);

export interface ParsedAiPatchResult {
  patch: ProjectPatch | null;
  explanationText: string;
  parseErrors: string[];
}

export interface AiPatchSafetyReport {
  safe: boolean;
  errors: string[];
  warnings: string[];
  requiresOverwriteConfirmation: boolean;
}

export interface AiPatchActionDiff {
  actionIndex: number;
  actionType: ModelAction["type"];
  category: "ui" | "logic" | "hardware" | "user_code";
  operation: "add" | "update" | "remove";
  targetId: string;
  summary: string;
  affectedObjectIds: string[];
  before?: unknown;
  after?: unknown;
  changedFields: string[];
  warnings: string[];
  overwritesExistingUserCode: boolean;
}

export interface AiPatchDiffPreview {
  patch: ProjectPatch;
  preview: PatchPreviewResult;
  safety: AiPatchSafetyReport;
  canApply: boolean;
  diffs: AiPatchActionDiff[];
  allAffectedObjectIds: string[];
}

function normalizeUserRelativePath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, "/");
}

function isAllowedUserCodeFilePath(rawPath: string): { ok: boolean; reason?: string } {
  const normalized = normalizeUserRelativePath(rawPath);
  if (!normalized) {
    return { ok: false, reason: "自定义代码路径不能为空" };
  }
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return { ok: false, reason: `严禁使用绝对路径: "${rawPath}"` };
  }
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".." || seg === ".")) {
    return { ok: false, reason: `检测到非法目录穿越路径: "${rawPath}"` };
  }
  const lower = normalized.toLowerCase();
  if (lower.startsWith("generated/") || lower === "generated" || lower.includes("/generated/")) {
    return {
      ok: false,
      reason: `违反 generated/ 与 user/ 隔离原则：AI 补丁严禁写入 generated/ 路径 ("${rawPath}")`,
    };
  }
  if (lower === "project.json" || lower.endsWith("/project.json")) {
    return { ok: false, reason: `严禁通过自定义代码节点覆盖 project.json ("${rawPath}")` };
  }
  if (!/\.(c|cpp|cc|cxx|h|hpp|hh)$/i.test(normalized)) {
    return {
      ok: false,
      reason: `user/ 自定义代码仅允许 C/C++ 源文件或头文件 (.c/.cpp/.h/.hpp)，收到: "${rawPath}"`,
    };
  }
  return { ok: true };
}

/**
 * 校验 AI 生成补丁的安全性：
 * 1. 严守 generated/ 与 user/ 隔离，拦截路径穿越、绝对路径与非 C/C++ 文件写入
 * 2. 修改已有 user/ 自定义代码节点时显式告警并标记 requiresOverwriteConfirmation，防止静默覆写
 * 3. 拦截补丁中意外混入的明文 API Key
 */
export function validateAiPatchSafety(
  project: NexoraProject,
  patch: ProjectPatch,
  knownSecrets: readonly string[] = []
): AiPatchSafetyReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  let requiresOverwriteConfirmation = false;

  const secretCheck = assertNoPlaintextSecrets(patch, knownSecrets);
  if (!secretCheck.safe) {
    errors.push(...secretCheck.violations);
  }

  if (!Array.isArray(patch.actions) || patch.actions.length === 0) {
    errors.push("ProjectPatch 至少需要包含一条 ModelAction");
  }

  for (let i = 0; i < patch.actions.length; i++) {
    const action = patch.actions[i];
    if (!action || !VALID_MODEL_ACTION_TYPES.has(action.type)) {
      errors.push(`动作 #${i} 包含不支持的类型: ${String((action as { type?: unknown })?.type)}`);
      continue;
    }

    if (action.type === "user.upsert_custom_code_node") {
      const pathCheck = isAllowedUserCodeFilePath(action.node.filePath);
      if (!pathCheck.ok) {
        errors.push(`动作 #${i}: ${pathCheck.reason}`);
        continue;
      }

      const normPath = normalizeUserRelativePath(action.node.filePath);
      const existing = project.user.customNodes.find(
        (n) => n.id === action.node.id || normalizeUserRelativePath(n.filePath) === normPath
      );
      if (existing) {
        requiresOverwriteConfirmation = true;
        warnings.push(
          `动作 #${i} 将修改已有用户手写代码节点 user/${existing.filePath} (${existing.id})，应用前请核对变更预览`
        );
      }
    }

    if (action.type === "user.remove_custom_code_node") {
      const existing = project.user.customNodes.find((n) => n.id === action.codeNodeId);
      if (existing) {
        requiresOverwriteConfirmation = true;
        warnings.push(
          `动作 #${i} 将移除用户自定义代码节点 user/${existing.filePath} (${existing.id})，请谨慎确认`
        );
      }
    }
  }

  return {
    safe: errors.length === 0,
    errors,
    warnings,
    requiresOverwriteConfirmation,
  };
}

function coercePatchObject(raw: unknown): { patch?: ProjectPatch; error?: string } {
  if (!raw || typeof raw !== "object") {
    return { error: "补丁 JSON 必须为对象" };
  }
  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.patch && typeof obj.patch === "object" ? (obj.patch as Record<string, unknown>) : obj;

  if (!Array.isArray(candidate.actions)) {
    return { error: "补丁对象缺少 actions 数组" };
  }

  const actions: ModelAction[] = [];
  for (let i = 0; i < candidate.actions.length; i++) {
    const act = candidate.actions[i] as Record<string, unknown> | null;
    if (!act || typeof act !== "object" || typeof act.type !== "string") {
      return { error: `actions[${i}] 缺少合法的 type 字段` };
    }
    if (!VALID_MODEL_ACTION_TYPES.has(act.type as ModelAction["type"])) {
      return { error: `actions[${i}] 类型 "${act.type}" 不在 ModelAction 契约范围内` };
    }
    actions.push(act as unknown as ModelAction);
  }

  const title =
    typeof candidate.title === "string" && candidate.title.trim().length > 0
      ? candidate.title.trim()
      : "AI 建议的项目变更";

  const rawId = typeof candidate.id === "string" ? candidate.id : "";
  const id = /^patch_[a-z0-9][a-z0-9_-]{0,63}$/.test(rawId)
    ? (rawId as ProjectPatch["id"])
    : createObjectId("patch", title);

  return {
    patch: {
      id,
      title,
      description: typeof candidate.description === "string" ? candidate.description : undefined,
      source: "ai",
      createdAt:
        typeof candidate.createdAt === "string" && candidate.createdAt.length > 0
          ? candidate.createdAt
          : new Date().toISOString(),
      actions,
    },
  };
}

/**
 * 从 AI 自然语言响应或结构化 Tool Call 中提取并校验 ProjectPatch。
 * 支持：
 * 1. OpenAI/Anthropic/Ollama 结构化 tool_call (apply_project_patch / propose_project_patch)
 * 2. Markdown 围栏代码块 (```nexora-patch 或 ```json)
 * 3. 纯 JSON 响应体
 */
export function parseAiPatchResponse(
  rawText: string,
  toolCalls: readonly AiToolCallChunk[] = []
): ParsedAiPatchResult {
  const parseErrors: string[] = [];

  // 1. 优先解析结构化 tool_call
  for (const tc of toolCalls) {
    if (
      tc.name === "apply_project_patch" ||
      tc.name === "propose_project_patch" ||
      tc.name === "project_patch"
    ) {
      try {
        const parsed = JSON.parse(tc.argumentsJson);
        const coerced = coercePatchObject(parsed);
        if (coerced.patch) {
          return {
            patch: coerced.patch,
            explanationText: rawText.trim(),
            parseErrors: [],
          };
        }
        if (coerced.error) parseErrors.push(coerced.error);
      } catch (err) {
        parseErrors.push(
          `工具调用 ${tc.name} 参数 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // 2. 提取 ```nexora-patch 或 ```json 代码块
  const fenceRegex = /```(?:nexora-patch|json)\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(rawText)) !== null) {
    const blockBody = match[1].trim();
    try {
      const parsed = JSON.parse(blockBody);
      const coerced = coercePatchObject(parsed);
      if (coerced.patch) {
        const explanationText = rawText.replace(match[0], "").trim();
        return {
          patch: coerced.patch,
          explanationText,
          parseErrors: [],
        };
      }
      if (coerced.error && match[0].toLowerCase().startsWith("```nexora-patch")) {
        parseErrors.push(coerced.error);
      }
    } catch (err) {
      if (match[0].toLowerCase().startsWith("```nexora-patch")) {
        parseErrors.push(
          `nexora-patch 代码块 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  // 3. 尝试将整段响应作为纯 JSON 解析
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      const coerced = coercePatchObject(parsed);
      if (coerced.patch) {
        return {
          patch: coerced.patch,
          explanationText: coerced.patch.description ?? coerced.patch.title,
          parseErrors: [],
        };
      }
    } catch {
      // 普通自然语言文本，不作为错误
    }
  }

  return {
    patch: null,
    explanationText: rawText.trim(),
    parseErrors,
  };
}

function classifyAction(action: ModelAction): {
  category: AiPatchActionDiff["category"];
  operation: AiPatchActionDiff["operation"];
} {
  const [prefix, op] = action.type.split(".") as [string, string];
  const category: AiPatchActionDiff["category"] =
    prefix === "ui"
      ? "ui"
      : prefix === "logic"
        ? "logic"
        : prefix === "hardware"
          ? "hardware"
          : "user_code";

  const operation: AiPatchActionDiff["operation"] = op.startsWith("add")
    ? "add"
    : op.startsWith("remove")
      ? "remove"
      : "update";

  return { category, operation };
}

function snapshotTargetBefore(project: NexoraProject, action: ModelAction): unknown {
  switch (action.type) {
    case "ui.add_page":
      return undefined;
    case "ui.update_page":
    case "ui.remove_page":
      return project.ui.pages.find((p) => p.id === action.pageId);
    case "ui.add_widget":
      return undefined;
    case "ui.update_widget":
    case "ui.remove_widget":
      for (const page of project.ui.pages) {
        const found = page.widgets.find((w) => w.id === action.widgetId);
        if (found) return found;
      }
      return undefined;
    case "logic.add_variable":
      return undefined;
    case "logic.update_variable":
    case "logic.remove_variable":
      return project.logic.variables.find((v) => v.id === action.variableId);
    case "logic.add_event":
      return undefined;
    case "logic.update_event":
    case "logic.remove_event":
      return project.logic.events.find((e) => e.id === action.eventId);
    case "logic.set_blockly_state":
      return project.logic.blockly;
    case "logic.upsert_ir_node":
      return project.logic.ir.nodes.find((n) => n.id === action.node.id);
    case "logic.remove_ir_node":
      return project.logic.ir.nodes.find((n) => n.id === action.nodeId);
    case "hardware.update_display":
      return project.hardware.display;
    case "hardware.upsert_pin":
      return project.hardware.pins.find((p) => p.id === action.pin.id);
    case "hardware.remove_pin":
      return project.hardware.pins.find((p) => p.id === action.pinId);
    case "hardware.upsert_peripheral":
      return project.hardware.peripherals.find((p) => p.id === action.peripheral.id);
    case "hardware.remove_peripheral":
      return project.hardware.peripherals.find((p) => p.id === action.peripheralId);
    case "user.upsert_custom_code_node":
      return project.user.customNodes.find((c) => c.id === action.node.id);
    case "user.remove_custom_code_node":
      return project.user.customNodes.find((c) => c.id === action.codeNodeId);
  }
}

function snapshotTargetAfter(
  previewProject: NexoraProject | undefined,
  action: ModelAction
): unknown {
  if (!previewProject) return undefined;
  switch (action.type) {
    case "ui.add_page":
      return previewProject.ui.pages.find((p) => p.id === action.page.id);
    case "ui.update_page":
      return previewProject.ui.pages.find((p) => p.id === action.pageId);
    case "ui.remove_page":
      return undefined;
    case "ui.add_widget":
      return previewProject.ui.pages
        .find((p) => p.id === action.pageId)
        ?.widgets.find((w) => w.id === action.widget.id);
    case "ui.update_widget":
      for (const page of previewProject.ui.pages) {
        const found = page.widgets.find((w) => w.id === action.widgetId);
        if (found) return found;
      }
      return undefined;
    case "ui.remove_widget":
      return undefined;
    case "logic.add_variable":
      return previewProject.logic.variables.find((v) => v.id === action.variable.id);
    case "logic.update_variable":
      return previewProject.logic.variables.find((v) => v.id === action.variableId);
    case "logic.remove_variable":
      return undefined;
    case "logic.add_event":
      return previewProject.logic.events.find((e) => e.id === action.event.id);
    case "logic.update_event":
      return previewProject.logic.events.find((e) => e.id === action.eventId);
    case "logic.remove_event":
      return undefined;
    case "logic.set_blockly_state":
      return previewProject.logic.blockly;
    case "logic.upsert_ir_node":
      return previewProject.logic.ir.nodes.find((n) => n.id === action.node.id);
    case "logic.remove_ir_node":
      return undefined;
    case "hardware.update_display":
      return previewProject.hardware.display;
    case "hardware.upsert_pin":
      return previewProject.hardware.pins.find((p) => p.id === action.pin.id);
    case "hardware.remove_pin":
      return undefined;
    case "hardware.upsert_peripheral":
      return previewProject.hardware.peripherals.find((p) => p.id === action.peripheral.id);
    case "hardware.remove_peripheral":
      return undefined;
    case "user.upsert_custom_code_node":
      return previewProject.user.customNodes.find((c) => c.id === action.node.id);
    case "user.remove_custom_code_node":
      return undefined;
  }
}

function extractChangedFields(before: unknown, after: unknown): string[] {
  if (!before && after && typeof after === "object") {
    return Object.keys(after as Record<string, unknown>);
  }
  if (before && !after && typeof before === "object") {
    return Object.keys(before as Record<string, unknown>);
  }
  if (before && after && typeof before === "object" && typeof after === "object") {
    const bObj = before as Record<string, unknown>;
    const aObj = after as Record<string, unknown>;
    const keys = new Set([...Object.keys(bObj), ...Object.keys(aObj)]);
    const changed: string[] = [];
    for (const key of keys) {
      if (JSON.stringify(bObj[key]) !== JSON.stringify(aObj[key])) {
        changed.push(key);
      }
    }
    return changed;
  }
  return [];
}

/**
 * 构造完整变更预览：结合 @nexora/core-model 的 previewProjectPatch 与安全隔离检查，
 * 输出每条动作的 Diff、受影响对象清单与用户代码覆写提示。
 */
export function buildPatchDiffPreview(
  project: NexoraProject,
  patch: ProjectPatch,
  knownSecrets: readonly string[] = []
): AiPatchDiffPreview {
  const safety = validateAiPatchSafety(project, patch, knownSecrets);
  const preview = previewProjectPatch(project, patch);

  const affectedSet = new Set<string>();
  const diffs: AiPatchActionDiff[] = patch.actions.map((action, index) => {
    const previewItem: PatchPreviewItem | undefined = preview.items[index];
    const { category, operation } = classifyAction(action);
    const before = snapshotTargetBefore(project, action);
    const after = snapshotTargetAfter(preview.previewProject, action);
    const affectedObjectIds = previewItem?.affectedObjectIds ?? [];
    for (const id of affectedObjectIds) {
      affectedSet.add(id);
    }

    const overwritesExistingUserCode =
      action.type === "user.upsert_custom_code_node" && before !== undefined;

    const warnings = [...(previewItem?.warnings ?? [])];
    if (overwritesExistingUserCode) {
      warnings.push("将更新已有的 user/ 用户自定义代码文件，请核对内容变更");
    }

    return {
      actionIndex: index,
      actionType: action.type,
      category,
      operation: before !== undefined && action.type.includes("upsert") ? "update" : operation,
      targetId: previewItem?.targetId ?? "",
      summary: previewItem?.summary ?? action.type,
      affectedObjectIds,
      before,
      after,
      changedFields: extractChangedFields(before, after),
      warnings,
      overwritesExistingUserCode,
    };
  });

  return {
    patch,
    preview,
    safety,
    canApply: safety.safe && preview.valid,
    diffs,
    allAffectedObjectIds: Array.from(affectedSet),
  };
}

/**
 * 局部采纳/拒绝：根据用户勾选的动作索引过滤生成子补丁。
 */
export function filterPatchByAcceptedActions(
  patch: ProjectPatch,
  acceptedActionIndices: readonly number[]
): ProjectPatch {
  const acceptedSet = new Set(acceptedActionIndices);
  const filteredActions = patch.actions.filter((_, idx) => acceptedSet.has(idx));
  return {
    ...structuredClone(patch),
    id: createObjectId("patch", `${patch.title}_partial`),
    actions: filteredActions,
  };
}

export interface AiAssistantChatStreamOptions {
  profileId: AiProfileId;
  messages: AiChatMessage[];
  contextInput?: AiContextBuildInput;
  customSystemPrompt?: string;
  signal?: AbortSignal;
}

export type AiAssistantStreamEvent =
  | AiStreamEvent
  | {
      type: "patch_extracted";
      parsed: ParsedAiPatchResult;
      diffPreview?: AiPatchDiffPreview;
    };

/**
 * 嵌入式对话式开发引擎标准实现（满足 @nexora/core-model 的 AiAssistantService 契约）。
 */
export class DefaultAiAssistantService implements AiAssistantService {
  constructor(private readonly configService?: DefaultAiProviderConfigService) {}

  buildProjectContext(
    project: NexoraProject,
    recentDiagnostics?: ProjectDiagnostic[]
  ): AiProjectContextSummary {
    return buildProjectContextSummary(project, recentDiagnostics);
  }

  previewPatch(project: NexoraProject, patch: ProjectPatch): PatchPreviewResult {
    return previewProjectPatch(project, patch);
  }

  previewPatchWithDiff(project: NexoraProject, patch: ProjectPatch): AiPatchDiffPreview {
    return buildPatchDiffPreview(project, patch);
  }

  applyPatch(
    project: NexoraProject,
    patch: ProjectPatch,
    options?: PatchApplyOptions
  ): PatchApplyResult {
    const safety = validateAiPatchSafety(project, patch);
    if (!safety.safe) {
      const beforeSnapshot = structuredClone(project);
      const preview = previewProjectPatch(project, patch);
      return {
        applied: false,
        patchId: patch.id,
        project: beforeSnapshot,
        beforeSnapshot,
        executionErrors: [...safety.errors, ...preview.executionErrors],
        validation: preview.validation,
        integrity: preview.integrity,
        appliedActionCount: 0,
      };
    }
    return applyProjectPatch(project, patch, options);
  }

  applySelectedActions(
    project: NexoraProject,
    patch: ProjectPatch,
    acceptedActionIndices: readonly number[],
    options?: PatchApplyOptions
  ): PatchApplyResult {
    const partial = filterPatchByAcceptedActions(patch, acceptedActionIndices);
    return this.applyPatch(project, partial, options);
  }

  rollbackPatch(applyResult: PatchApplyResult): NexoraProject {
    return rollbackProjectPatch(applyResult);
  }

  createHistory(initialProject: NexoraProject): PatchHistoryStack {
    return createPatchHistory(initialProject);
  }

  /**
   * 端到端流式对话：自动注入当前项目上下文、转发流式 Delta，并在响应结束时自动解析与预览 ProjectPatch。
   */
  async *streamChatWithProject(
    options: AiAssistantChatStreamOptions
  ): AsyncGenerator<AiAssistantStreamEvent, void, unknown> {
    if (!this.configService) {
      yield {
        type: "error",
        error: "未注入 DefaultAiProviderConfigService，无法发起模型对话请求",
        code: "SERVICE_NOT_CONFIGURED",
      };
      return;
    }

    const systemParts = [buildEmbeddedSystemPrompt(options.customSystemPrompt)];
    if (options.contextInput) {
      const richCtx = buildRichProjectContext(options.contextInput);
      systemParts.push(formatProjectContextForPrompt(richCtx));
    }
    const systemPrompt = systemParts.join("\n\n");

    let finalFullText = "";
    let finalToolCalls: AiToolCallChunk[] = [];

    for await (const event of this.configService.streamChat(options.profileId, {
      messages: options.messages,
      systemPrompt,
      signal: options.signal,
    })) {
      yield event;
      if (event.type === "done") {
        finalFullText = event.fullText;
        finalToolCalls = event.toolCalls;
      }
    }

    if (finalFullText.length > 0 || finalToolCalls.length > 0) {
      const parsed = parseAiPatchResponse(finalFullText, finalToolCalls);
      if (parsed.patch) {
        const diffPreview = options.contextInput
          ? buildPatchDiffPreview(options.contextInput.project, parsed.patch)
          : undefined;
        yield {
          type: "patch_extracted",
          parsed,
          diffPreview,
        };
      }
    }
  }
}

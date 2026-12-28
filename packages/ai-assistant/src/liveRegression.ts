import {
  DEFAULT_OLLAMA_BASE_URL,
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  type AiConnectivityTestResult,
  type AiProviderProfile,
  type AiProviderProtocol,
  type NexoraProject,
  type ProjectPatch,
} from "@nexora/core-model";
import { DefaultAiProviderConfigService } from "./configService.js";
import {
  LOOPBACK_PATCH_OBJECT,
  startAiLoopbackServer,
  type AiLoopbackServer,
} from "./loopbackServer.js";
import {
  DefaultAiAssistantService,
  parseAiPatchResponse,
  type AiPatchDiffPreview,
} from "./patchEngine.js";
import type { AiStreamEvent, AiToolCallChunk } from "./providers/types.js";
import { assertNoPlaintextSecrets, redactSecretsInText } from "./secrets.js";

export type LiveRegressionMode = "auto" | "loopback" | "live";

export interface LiveRegressionEnv {
  OLLAMA_BASE_URL?: string;
  OLLAMA_MODEL?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  ANTHROPIC_BASE_URL?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  [key: string]: string | undefined;
}

export interface LiveProviderRegressionOptions {
  /** auto：存在外部提供商配置时走 live，否则走 loopback；loopback：强制本地回环；live：强制真实提供商 */
  mode?: LiveRegressionMode;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  openaiBaseUrl?: string;
  openaiApiKey?: string;
  openaiModel?: string;
  anthropicBaseUrl?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  /** 覆盖环境变量来源（默认读取 process.env，浏览器环境视为空） */
  env?: LiveRegressionEnv;
  /** 单次请求超时（毫秒），默认 30000 */
  timeoutMs?: number;
  /** 流式对话提示词 */
  prompt?: string;
  /** 每个流式文本增量回调 */
  onToken?: (token: string, index: number, protocol: AiProviderProtocol) => void;
  /** 每个流式文本增量回调（与 onToken 同步触发，便于按 chunk 统计） */
  onChunk?: (chunk: string, index: number, protocol: AiProviderProtocol) => void;
}

export interface LiveRegressionConnectivity {
  ok: boolean;
  latencyMs: number;
  resolvedModel?: string;
  availableModels?: string[];
  errorCode?: string;
  errorMessage?: string;
}

export interface LiveRegressionStream {
  ok: boolean;
  /** 收到的文本增量（delta）数量 */
  chunkCount: number;
  /** 各文本增量到达的相对时间（毫秒） */
  chunkArrivalMs: number[];
  fullText: string;
  finishReason?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface LiveRegressionPatchCheck {
  /** 补丁来源：模型真实返回 / 回环服务返回 / 模型未返回补丁时使用的内置校验夹具 */
  source: "model" | "loopback" | "fixture";
  parsed: boolean;
  previewValid: boolean;
  diffCount: number;
  affectedObjectIds: string[];
  applied: boolean;
  rolledBack: boolean;
  restoredOriginal: boolean;
  error?: string;
}

export interface LiveProviderCheckResult {
  protocol: AiProviderProtocol;
  baseUrl: string;
  model: string;
  ok: boolean;
  connectivity: LiveRegressionConnectivity;
  stream: LiveRegressionStream;
  patch: LiveRegressionPatchCheck;
  errors: string[];
}

export interface LiveProviderRegressionReport {
  mode: "loopback" | "live";
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  loopbackOrigin?: string;
  providers: LiveProviderCheckResult[];
  errors: string[];
}

interface ResolvedProvider {
  protocol: AiProviderProtocol;
  baseUrl: string;
  model?: string;
  apiKey?: string;
}

const PATCH_PROMPT =
  "请只返回一个 nexora-patch 代码块，内容为合法 ProjectPatch JSON，新增一个变量 var_loopback_rpm（int32，初始值 800），不要输出其他解释。";

function readProcessEnv(): LiveRegressionEnv {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return (g.process?.env ?? {}) as LiveRegressionEnv;
}

function pick(...values: Array<string | undefined>): string | undefined {
  for (const v of values) {
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

function resolveExternalProviders(options: LiveProviderRegressionOptions): ResolvedProvider[] {
  const env = options.env ?? readProcessEnv();
  const out: ResolvedProvider[] = [];

  const ollamaBase = pick(options.ollamaBaseUrl, env.OLLAMA_BASE_URL);
  const ollamaModel = pick(options.ollamaModel, env.OLLAMA_MODEL);
  if (ollamaBase || ollamaModel) {
    out.push({
      protocol: "ollama",
      baseUrl: ollamaBase ?? DEFAULT_OLLAMA_BASE_URL,
      model: ollamaModel,
    });
  }

  const openaiKey = pick(options.openaiApiKey, env.OPENAI_API_KEY);
  const openaiBase = pick(options.openaiBaseUrl, env.OPENAI_BASE_URL);
  if (openaiKey || openaiBase) {
    out.push({
      protocol: "openai_compatible",
      baseUrl: openaiBase ?? "https://api.openai.com/v1",
      model: pick(options.openaiModel, env.OPENAI_MODEL) ?? "gpt-4.1",
      apiKey: openaiKey,
    });
  }

  const anthropicKey = pick(options.anthropicApiKey, env.ANTHROPIC_API_KEY);
  const anthropicBase = pick(options.anthropicBaseUrl, env.ANTHROPIC_BASE_URL);
  if (anthropicKey || anthropicBase) {
    out.push({
      protocol: "anthropic",
      baseUrl: anthropicBase ?? "https://api.anthropic.com",
      model: pick(options.anthropicModel, env.ANTHROPIC_MODEL) ?? "claude-sonnet-4-20250514",
      apiKey: anthropicKey,
    });
  }

  return out;
}

function makeProfile(p: ResolvedProvider, model: string, timeoutMs: number): AiProviderProfile {
  return createAiProviderProfile({
    name: `live-regression-${p.protocol}`,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    model,
    isDefault: true,
    inference: { timeoutMs },
  });
}

function scrub<T>(value: T, secrets: readonly string[]): T {
  const json = JSON.stringify(value);
  return JSON.parse(redactSecretsInText(json, secrets)) as T;
}

function toConnectivity(r: AiConnectivityTestResult): LiveRegressionConnectivity {
  return {
    ok: r.ok,
    latencyMs: r.latencyMs,
    resolvedModel: r.resolvedModel,
    availableModels: r.availableModels,
    errorCode: r.errorCode,
    errorMessage: r.errorMessage,
  };
}

/**
 * 消费一次流式对话，统计文本增量数量与到达时间，并触发 onToken / onChunk 回调。
 */
export async function collectLiveStream(
  service: DefaultAiProviderConfigService,
  profileId: AiProviderProfile["id"],
  prompt: string,
  callbacks: {
    onToken?: (token: string, index: number) => void;
    onChunk?: (chunk: string, index: number) => void;
  } = {}
): Promise<LiveRegressionStream & { toolCalls: AiToolCallChunk[] }> {
  const started = performance.now();
  const arrivals: number[] = [];
  let assembled = "";
  let fullText = "";
  let finishReason: string | undefined;
  let errorCode: string | undefined;
  let errorMessage: string | undefined;
  let toolCalls: AiToolCallChunk[] = [];
  let done = false;

  for await (const ev of service.streamChat(profileId, {
    messages: [{ id: "msg_live_regression", role: "user", content: prompt, createdAt: new Date().toISOString() }],
  }) as AsyncGenerator<AiStreamEvent, void, unknown>) {
    if (ev.type === "delta") {
      const index = arrivals.length;
      arrivals.push(Math.round((performance.now() - started) * 100) / 100);
      assembled += ev.text;
      callbacks.onToken?.(ev.text, index);
      callbacks.onChunk?.(ev.text, index);
    } else if (ev.type === "done") {
      done = true;
      fullText = ev.fullText;
      finishReason = ev.finishReason;
      toolCalls = ev.toolCalls;
    } else if (ev.type === "error") {
      errorCode = ev.code ?? "STREAM_ERROR";
      errorMessage = ev.error;
    }
  }

  const text = fullText || assembled;
  return {
    ok: done && !errorMessage && text.length > 0,
    chunkCount: arrivals.length,
    chunkArrivalMs: arrivals,
    fullText: text,
    finishReason,
    errorCode,
    errorMessage,
    toolCalls,
  };
}

/**
 * 对 ProjectPatch 执行 解析 → 预览 Diff → 原子应用 → 撤销/回滚，并核对是否恢复到原始工程状态。
 */
export function verifyPatchLifecycle(
  project: NexoraProject,
  responseText: string,
  toolCalls: readonly AiToolCallChunk[],
  source: LiveRegressionPatchCheck["source"]
): LiveRegressionPatchCheck {
  const assistant = new DefaultAiAssistantService();
  const original = JSON.stringify(project);
  const parsed = parseAiPatchResponse(responseText, toolCalls);
  if (!parsed.patch) {
    return {
      source,
      parsed: false,
      previewValid: false,
      diffCount: 0,
      affectedObjectIds: [],
      applied: false,
      rolledBack: false,
      restoredOriginal: false,
      error: parsed.parseErrors.join("; ") || "响应中未找到 ProjectPatch",
    };
  }
  const patch: ProjectPatch = parsed.patch;
  const preview: AiPatchDiffPreview = assistant.previewPatchWithDiff(project, patch);
  const history = assistant.createHistory(project);
  const applied = history.apply(patch);
  const changed = JSON.stringify(history.getCurrent()) !== original;
  const undone = applied.applied ? history.undo() : null;
  const rolledBack = undone !== null && JSON.stringify(undone) === original;
  const restored = JSON.stringify(assistant.rollbackPatch(applied)) === original;

  return {
    source,
    parsed: true,
    previewValid: preview.canApply,
    diffCount: preview.diffs.length,
    affectedObjectIds: preview.allAffectedObjectIds,
    applied: applied.applied && changed,
    rolledBack,
    restoredOriginal: restored,
  };
}

async function checkProvider(
  provider: ResolvedProvider,
  mode: "loopback" | "live",
  options: LiveProviderRegressionOptions,
  timeoutMs: number
): Promise<LiveProviderCheckResult> {
  const errors: string[] = [];
  const service = new DefaultAiProviderConfigService();

  let model = provider.model;
  if (provider.protocol === "ollama" && !model) {
    try {
      const probeProfile = makeProfile(provider, "mimo-v2.6", timeoutMs);
      const saved = await service.saveProfile(probeProfile);
      const models = await service.listModels(saved.id);
      model = models.find((m) => m === "mimo-v2.6" || m.startsWith("mimo-v2.6:")) ?? models[0] ?? "mimo-v2.6";
      await service.deleteProfile(saved.id);
    } catch {
      model = "mimo-v2.6";
    }
  }
  model = model ?? "mimo-v2.6";

  const profile = await service.saveProfile(makeProfile(provider, model, timeoutMs));
  if (provider.apiKey) {
    await service.setApiKey(profile.id, provider.apiKey);
  }

  const connectivity = toConnectivity(await service.testConnection(profile.id));
  if (!connectivity.ok) {
    errors.push(`连通性探测失败: ${connectivity.errorCode ?? ""} ${connectivity.errorMessage ?? ""}`.trim());
  }

  const streamPrompt =
    options.prompt ?? (mode === "loopback" ? "请用一句话介绍你自己。" : "请用一句话回复：Nexora 回归测试。");
  const stream = await collectLiveStream(service, profile.id, streamPrompt, {
    onToken: options.onToken ? (t, i) => options.onToken!(t, i, provider.protocol) : undefined,
    onChunk: options.onChunk ? (c, i) => options.onChunk!(c, i, provider.protocol) : undefined,
  });
  if (!stream.ok) {
    errors.push(`流式对话失败: ${stream.errorCode ?? ""} ${stream.errorMessage ?? "未收到文本"}`.trim());
  }

  const project = createEsp32S3MotorDemoProject();
  let patch: LiveRegressionPatchCheck;
  if (mode === "loopback" && provider.protocol === "openai_compatible") {
    const patchStream = await collectLiveStream(service, profile.id, "请返回 nexora-patch");
    // 回环 OpenAI 模型名含 patch 时才返回补丁；此处通过专用 profile 触发
    patch = verifyPatchLifecycle(project, patchStream.fullText, patchStream.toolCalls, "loopback");
  } else if (mode === "loopback") {
    patch = verifyPatchLifecycle(
      project,
      ["内置回环补丁校验", "```nexora-patch", JSON.stringify(LOOPBACK_PATCH_OBJECT), "```"].join("\n"),
      [],
      "loopback"
    );
  } else {
    const patchStream = await collectLiveStream(service, profile.id, PATCH_PROMPT);
    const fromModel = verifyPatchLifecycle(project, patchStream.fullText, patchStream.toolCalls, "model");
    patch = fromModel.parsed
      ? fromModel
      : verifyPatchLifecycle(
          project,
          ["模型未返回补丁，使用内置夹具校验补丁链路", "```nexora-patch", JSON.stringify(LOOPBACK_PATCH_OBJECT), "```"].join("\n"),
          [],
          "fixture"
        );
  }

  const patchOk =
    patch.parsed && patch.previewValid && patch.applied && patch.rolledBack && patch.restoredOriginal;
  if (!patchOk) {
    errors.push(`ProjectPatch 链路校验失败: ${patch.error ?? JSON.stringify({ ...patch, affectedObjectIds: undefined })}`);
  }

  await service.deleteProfile(profile.id);

  const { toolCalls: _toolCalls, ...streamPublic } = stream;
  return {
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    model,
    ok: connectivity.ok && stream.ok && patchOk,
    connectivity,
    stream: streamPublic,
    patch,
    errors,
  };
}

/**
 * 真实 HTTP 回归：
 * - 未提供外部提供商配置（或 mode="loopback"）时，启动临时本地 node:http 回环服务，
 *   通过真实 globalThis.fetch 验证 OpenAI 兼容 / Anthropic / Ollama 的连通性、流式输出与 ProjectPatch 链路。
 * - 提供环境变量或选项时，对真实配置的提供商执行同样的验证。
 * 返回的报告不包含任何 API Key 明文。
 */
export async function runLiveProviderRegression(
  options: LiveProviderRegressionOptions = {}
): Promise<LiveProviderRegressionReport> {
  const startedAt = new Date().toISOString();
  const startedMs = performance.now();
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 30000);
  const requested = options.mode ?? "auto";
  const external = requested === "loopback" ? [] : resolveExternalProviders(options);
  const mode: "loopback" | "live" = requested === "loopback" || (requested === "auto" && external.length === 0) ? "loopback" : "live";

  const secrets = [options.openaiApiKey, options.anthropicApiKey].filter(
    (s): s is string => typeof s === "string" && s.length > 0
  );
  const env = options.env ?? readProcessEnv();
  for (const k of [env.OPENAI_API_KEY, env.ANTHROPIC_API_KEY]) {
    if (k) secrets.push(k);
  }

  const providers: LiveProviderCheckResult[] = [];
  const errors: string[] = [];
  let server: AiLoopbackServer | undefined;

  try {
    if (mode === "live") {
      if (external.length === 0) {
        errors.push("mode=live 但未提供任何外部提供商配置（OLLAMA_* / OPENAI_* / ANTHROPIC_*）");
      }
      for (const p of external) {
        try {
          providers.push(await checkProvider(p, "live", options, timeoutMs));
        } catch (err) {
          errors.push(`${p.protocol} 回归异常: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } else {
      server = await startAiLoopbackServer();
      const loopbackProviders: ResolvedProvider[] = [
        { protocol: "openai_compatible", baseUrl: `${server.origin}/v1`, model: "loopback-gpt", apiKey: "loopback-key" },
        { protocol: "anthropic", baseUrl: server.origin, model: "loopback-claude", apiKey: "loopback-key" },
        { protocol: "ollama", baseUrl: server.origin, model: "mimo-v2.6" },
      ];
      for (const p of loopbackProviders) {
        try {
          if (p.protocol === "openai_compatible") {
            providers.push(await checkLoopbackOpenAi(p, server, options, timeoutMs));
          } else {
            providers.push(await checkProvider(p, "loopback", options, timeoutMs));
          }
        } catch (err) {
          errors.push(`${p.protocol} 回环回归异常: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } finally {
    if (server) {
      await server.close();
    }
  }

  const report: LiveProviderRegressionReport = {
    mode,
    ok: errors.length === 0 && providers.length > 0 && providers.every((p) => p.ok),
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - startedMs),
    loopbackOrigin: server?.origin,
    providers,
    errors,
  };

  const safe = scrub(report, secrets);
  const leak = assertNoPlaintextSecrets(safe, secrets);
  if (!leak.safe) {
    safe.ok = false;
    safe.errors.push("报告中检测到疑似明文密钥，已阻止输出");
    safe.providers = [];
  }
  return safe;
}

/**
 * 回环模式下的 OpenAI 兼容检查：流式文本使用普通模型，补丁链路使用名称含 patch 的模型，
 * 使回环服务通过真实 SSE 返回 nexora-patch。
 */
async function checkLoopbackOpenAi(
  provider: ResolvedProvider,
  server: AiLoopbackServer,
  options: LiveProviderRegressionOptions,
  timeoutMs: number
): Promise<LiveProviderCheckResult> {
  const base = await checkProvider(provider, "loopback", options, timeoutMs);
  const service = new DefaultAiProviderConfigService();
  const patchProfile = await service.saveProfile(
    makeProfile({ ...provider, baseUrl: `${server.origin}/v1` }, "loopback-patch", timeoutMs)
  );
  await service.setApiKey(patchProfile.id, provider.apiKey ?? "loopback-key");
  const patchStream = await collectLiveStream(service, patchProfile.id, "请返回 nexora-patch");
  await service.deleteProfile(patchProfile.id);

  const patch = verifyPatchLifecycle(
    createEsp32S3MotorDemoProject(),
    patchStream.fullText,
    patchStream.toolCalls,
    "loopback"
  );
  const patchOk = patch.parsed && patch.previewValid && patch.applied && patch.rolledBack && patch.restoredOriginal;
  const errors = base.errors.filter((e) => !e.startsWith("ProjectPatch"));
  if (!patchOk) {
    errors.push(`ProjectPatch 链路校验失败: ${patch.error ?? "预览/应用/回滚未全部通过"}`);
  }
  return {
    ...base,
    patch,
    errors,
    ok: base.connectivity.ok && base.stream.ok && patchOk,
  };
}

function isDirectCliRun(): boolean {
  const g = globalThis as { process?: { argv?: string[] } };
  const entry = g.process?.argv?.[1];
  if (!entry) return false;
  return /liveRegression\.(ts|js|mjs)$/.test(entry);
}

async function runCli(): Promise<void> {
  const report = await runLiveProviderRegression();
  console.log(JSON.stringify(report, null, 2));
  const g = globalThis as { process?: { exitCode?: number } };
  if (g.process && !report.ok) {
    g.process.exitCode = 1;
  }
}

if (isDirectCliRun()) {
  void runCli();
}

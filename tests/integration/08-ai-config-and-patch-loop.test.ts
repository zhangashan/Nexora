import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyProjectPatch,
  checkReferentialIntegrity,
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  createPatchHistory,
  rollbackProjectPatch,
  saveProjectToDir,
  validateProjectModel,
  type AnthropicProfile,
  type OllamaProfile,
  type OpenAiCompatibleProfile,
} from "@nexora/core-model";
import {
  DefaultAiAssistantService,
  DefaultAiProviderConfigService,
  InMemoryProfileStorage,
  InMemorySecretStore,
  anthropicAdapter,
  assertNoPlaintextSecrets,
  buildPatchDiffPreview,
  buildProjectContextSummary,
  ollamaAdapter,
  openAiCompatibleAdapter,
  parseAiPatchResponse,
} from "../../packages/ai-assistant/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-ai-loop-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function makeStreamResponse(chunks: string[], contentType = "text/event-stream"): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(c));
      ctrl.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": contentType } });
}

describe("⑧ AI 大模型自定义 API 配置（多协议）、密钥隔离与 ProjectPatch 闭环", () => {
  it("支持 OpenAI 兼容 / Anthropic / Ollama 三种协议流式响应与连通性测试（Mock Fetch 仿真）", async () => {
    // 1. OpenAI 兼容
    const openaiProfile = createAiProviderProfile({
      name: "OpenAI Compat",
      protocol: "openai_compatible",
      baseUrl: "https://api.example.com/v1",
      model: "gpt-4.1",
    }) as OpenAiCompatibleProfile;
    const openaiFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "gpt-4.1" }] }), { status: 200 }))
      .mockResolvedValueOnce(
        makeStreamResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "OpenAI-" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] })}\n\n`,
          "data: [DONE]\n\n",
        ])
      );
    const openaiConn = await openAiCompatibleAdapter.testConnection({ profile: openaiProfile, apiKey: "sk-test-openai", fetchImpl: openaiFetch });
    expect(openaiConn.ok).toBe(true);
    let openaiText = "";
    for await (const ev of openAiCompatibleAdapter.streamChat({ profile: openaiProfile, apiKey: "sk-test-openai", messages: [{ role: "user", content: "hi" }], fetchImpl: openaiFetch })) {
      if (ev.type === "delta") openaiText += ev.text;
    }
    expect(openaiText).toBe("OpenAI-OK");

    // 2. Anthropic
    const anthropicProfile = createAiProviderProfile({
      name: "Anthropic",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-20250514",
    }) as AnthropicProfile;
    const anthFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "msg_1", content: [{ type: "text", text: "pong" }] }), { status: 200 }))
      .mockResolvedValueOnce(
        makeStreamResponse([
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Claude-OK" } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ])
      );
    const anthConn = await anthropicAdapter.testConnection({ profile: anthropicProfile, apiKey: "sk-ant-test", fetchImpl: anthFetch });
    expect(anthConn.ok).toBe(true);
    let anthText = "";
    for await (const ev of anthropicAdapter.streamChat({ profile: anthropicProfile, apiKey: "sk-ant-test", messages: [{ role: "user", content: "hi" }], fetchImpl: anthFetch })) {
      if (ev.type === "delta") anthText += ev.text;
    }
    expect(anthText).toBe("Claude-OK");

    // 3. 本地 Ollama
    const ollamaProfile = createAiProviderProfile({
      name: "Local Ollama",
      protocol: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "mimo-v2.6",
    }) as OllamaProfile;
    const ollamaFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: "mimo-v2.6" }] }), { status: 200 }))
      .mockResolvedValueOnce(
        makeStreamResponse(
          [
            `${JSON.stringify({ message: { role: "assistant", content: "Ollama-OK" }, done: false })}\n`,
            `${JSON.stringify({ message: { role: "assistant", content: "" }, done: true })}\n`,
          ],
          "application/x-ndjson"
        )
      );
    const ollamaConn = await ollamaAdapter.testConnection({ profile: ollamaProfile, fetchImpl: ollamaFetch });
    expect(ollamaConn.ok).toBe(true);
    let ollamaText = "";
    for await (const ev of ollamaAdapter.streamChat({ profile: ollamaProfile, messages: [{ role: "user", content: "hi" }], fetchImpl: ollamaFetch })) {
      if (ev.type === "delta") ollamaText += ev.text;
    }
    expect(ollamaText).toBe("Ollama-OK");
  });

  it("严格隔离明文 API Key：保存配置与落盘 project.json 绝不包含任何明文密钥", async () => {
    const secret = "sk-nexora-strict-secret-key-987654321";
    const profileStorage = new InMemoryProfileStorage();
    const secretStore = new InMemorySecretStore();
    const configService = new DefaultAiProviderConfigService({ profileStorage, secretStore });

    const profile = createAiProviderProfile({
      name: "DeepSeek",
      protocol: "openai_compatible",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      isDefault: true,
    });
    await configService.saveProfile(profile);
    await configService.setApiKey(profile.id, secret);

    const project = createEsp32S3MotorDemoProject();
    const dir = await makeTempDir();
    await saveProjectToDir(project, dir);

    const diskProjectJson = await readFile(path.join(dir, "project.json"), "utf8");
    expect(diskProjectJson).not.toContain(secret);
    expect(assertNoPlaintextSecrets(JSON.parse(diskProjectJson), [secret]).safe).toBe(true);

    const storedProfiles = await profileStorage.loadProfiles();
    expect(JSON.stringify(storedProfiles)).not.toContain(secret);
  });

  it("对话生成 ProjectPatch -> Diff 预览 -> 原子应用 -> 校验 -> 撤销回滚完整闭环", async () => {
    const project = createEsp32S3MotorDemoProject();
    const originalBtnText = project.ui.pages[0]!.widgets.find((w) => w.id === "widget_btn_start")!.props.text;

    const patchPayload = {
      title: "更新启动按钮文本与样式",
      description: "将启动按钮改为绿色一键启停样式",
      actions: [
        {
          type: "ui.update_widget",
          widgetId: "widget_btn_start",
          patch: {
            props: { text: "AI一键启停" },
            style: { backgroundColor: "#10B981" },
          },
        },
      ],
    };

    const aiMarkdown = ["已为您生成修改方案：", "", "```nexora-patch", JSON.stringify(patchPayload, null, 2), "```"].join("\n");
    const parsed = parseAiPatchResponse(aiMarkdown);
    expect(parsed.patch).not.toBeNull();

    // 预览 Diff
    const diff = buildPatchDiffPreview(project, parsed.patch!);
    expect(diff.preview.valid).toBe(true);
    expect(diff.diffs).toHaveLength(1);

    // 原子应用并记录历史
    const history = createPatchHistory(project);
    const applied = history.apply(parsed.patch!);
    expect(applied.applied).toBe(true);
    expect(history.canUndo()).toBe(true);

    const updatedBtn = applied.project.ui.pages[0]!.widgets.find((w) => w.id === "widget_btn_start")!;
    expect(updatedBtn.props.text).toBe("AI一键启停");
    expect(updatedBtn.style.backgroundColor).toBe("#10B981");
    expect(validateProjectModel(applied.project).valid).toBe(true);
    expect(checkReferentialIntegrity(applied.project).valid).toBe(true);

    // 撤销回滚恢复原状
    const undone = history.undo();
    expect(undone).not.toBeNull();
    const rolledDirect = rollbackProjectPatch(applied);
    const restoredBtn = undone!.ui.pages[0]!.widgets.find((w) => w.id === "widget_btn_start")!;
    expect(rolledDirect.ui.pages[0]!.widgets.find((w) => w.id === "widget_btn_start")!.props.text).toBe(originalBtnText);
    expect(restoredBtn.props.text).toBe(originalBtnText);

    // 验证 DefaultAiAssistantService 也能构建上下文
    const configService = new DefaultAiProviderConfigService({
      profileStorage: new InMemoryProfileStorage(),
      secretStore: new InMemorySecretStore(),
    });
    const assistant = new DefaultAiAssistantService({ configService });
    expect(assistant).toBeDefined();
    const summary = buildProjectContextSummary(project);
    expect(summary.chip).toBe("esp32s3");
  });
});

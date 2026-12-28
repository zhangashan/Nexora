import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  type AiProviderProfile,
} from "@nexora/core-model";
import {
  DefaultAiProviderConfigService,
  LOOPBACK_ANTHROPIC_CHUNKS,
  LOOPBACK_OLLAMA_CHUNKS,
  LOOPBACK_OPENAI_CHUNKS,
  collectLiveStream,
  runLiveProviderRegression,
  startAiLoopbackServer,
  verifyPatchLifecycle,
  type AiLoopbackServer,
} from "../src/index.js";

let server: AiLoopbackServer;

beforeAll(async () => {
  server = await startAiLoopbackServer({ chunkDelayMs: 30, slowDelayMs: 6000 });
});

afterAll(async () => {
  await server?.close();
});

async function setup(
  protocol: AiProviderProfile["protocol"],
  model: string,
  timeoutMs = 10000,
  apiKey = "loopback-valid-key"
): Promise<{ service: DefaultAiProviderConfigService; profile: AiProviderProfile }> {
  const service = new DefaultAiProviderConfigService();
  const baseUrl = protocol === "openai_compatible" ? `${server.origin}/v1` : server.origin;
  const profile = await service.saveProfile(
    createAiProviderProfile({
      name: `live-${protocol}-${model}`,
      protocol,
      baseUrl,
      model,
      inference: { timeoutMs },
    })
  );
  if (protocol !== "ollama") {
    await service.setApiKey(profile.id, apiKey);
  }
  return { service, profile };
}

describe("real local HTTP streaming regression (node:http loopback, no fetch mock)", () => {
  it("uses the real global fetch implementation", () => {
    expect(typeof globalThis.fetch).toBe("function");
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("OpenAI-compatible: incremental SSE chunks over real TCP, probe latency and model list", async () => {
    const { service, profile } = await setup("openai_compatible", "loopback-gpt");
    const tokens: string[] = [];
    const chunks: string[] = [];
    const stream = await collectLiveStream(service, profile.id, "你好", {
      onToken: (t) => tokens.push(t),
      onChunk: (c) => chunks.push(c),
    });

    expect(stream.ok).toBe(true);
    expect(stream.chunkCount).toBeGreaterThanOrEqual(2);
    expect(tokens).toEqual([...LOOPBACK_OPENAI_CHUNKS]);
    expect(chunks).toEqual([...LOOPBACK_OPENAI_CHUNKS]);
    expect(stream.fullText).toBe(LOOPBACK_OPENAI_CHUNKS.join(""));
    // 服务端分块间隔 30ms，首尾增量到达时间应明显拉开，证明是增量而非一次性返回
    const span = stream.chunkArrivalMs[stream.chunkArrivalMs.length - 1] - stream.chunkArrivalMs[0];
    expect(span).toBeGreaterThan(20);

    const probe = await service.testConnection(profile.id);
    expect(probe.ok).toBe(true);
    expect(typeof probe.latencyMs).toBe("number");
    expect(probe.latencyMs).toBeGreaterThanOrEqual(0);
    expect(probe.availableModels).toEqual(["loopback-gpt", "loopback-patch"]);

    const hit = server.requests.find((r) => r.path === "/v1/chat/completions" && r.model === "loopback-gpt");
    expect(hit?.hasAuthorization).toBe(true);
    expect(hit?.stream).toBe(true);
  });

  it("Anthropic: incremental SSE events over real TCP and probe latency", async () => {
    const { service, profile } = await setup("anthropic", "loopback-claude");
    const chunks: string[] = [];
    const stream = await collectLiveStream(service, profile.id, "你好", {
      onChunk: (c) => chunks.push(c),
    });
    expect(stream.ok).toBe(true);
    expect(chunks).toEqual([...LOOPBACK_ANTHROPIC_CHUNKS]);
    expect(stream.fullText).toBe(LOOPBACK_ANTHROPIC_CHUNKS.join(""));
    expect(stream.finishReason).toBe("end_turn");

    const probe = await service.testConnection(profile.id);
    expect(probe.ok).toBe(true);
    expect(probe.latencyMs).toBeGreaterThanOrEqual(0);
    expect(probe.resolvedModel).toBe("loopback-claude");
    expect(server.requests.some((r) => r.path === "/v1/messages" && r.hasAnthropicKey)).toBe(true);
  });

  it("Ollama: incremental NDJSON chunks over real TCP, /api/tags model list and probe", async () => {
    const { service, profile } = await setup("ollama", "mimo-v2.6");
    const chunks: string[] = [];
    const stream = await collectLiveStream(service, profile.id, "你好", {
      onChunk: (c) => chunks.push(c),
    });
    expect(stream.ok).toBe(true);
    expect(chunks).toEqual([...LOOPBACK_OLLAMA_CHUNKS]);
    expect(stream.fullText).toBe(LOOPBACK_OLLAMA_CHUNKS.join(""));

    const models = await service.listModels(profile.id);
    expect(models).toContain("mimo-v2.6:latest");

    const probe = await service.testConnection(profile.id);
    expect(probe.ok).toBe(true);
    expect(probe.latencyMs).toBeGreaterThanOrEqual(0);
    expect(probe.availableModels).toContain("mimo-v2.6:latest");
  });

  it("interrupts a deliberately slow endpoint via timeoutMs and via AbortController", async () => {
    const { service, profile } = await setup("openai_compatible", "slow-model", 1000);
    const t0 = performance.now();
    const timed = await collectLiveStream(service, profile.id, "slow");
    const elapsed = performance.now() - t0;
    expect(timed.ok).toBe(false);
    expect(timed.errorCode).toBe("NETWORK_ERROR");
    expect(timed.errorMessage ?? "").toMatch(/超时|abort/i);
    expect(elapsed).toBeLessThan(4000);

    const anthropic = await setup("anthropic", "slow-claude", 10000);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const events: string[] = [];
    const t1 = performance.now();
    for await (const ev of anthropic.service.streamChat(anthropic.profile.id, {
      messages: [{ id: "m", role: "user", content: "slow", createdAt: new Date().toISOString() }],
      signal: controller.signal,
    })) {
      events.push(ev.type);
    }
    expect(events).toContain("error");
    expect(events).not.toContain("done");
    expect(performance.now() - t1).toBeLessThan(4000);

    const ollama = await setup("ollama", "slow-ollama", 1000);
    const slowOllama = await collectLiveStream(ollama.service, ollama.profile.id, "slow");
    expect(slowOllama.ok).toBe(false);
    expect(slowOllama.errorCode).toBe("NETWORK_ERROR");
  });

  it("reports structured HTTP 401 and 429 errors for streaming and connectivity probe", async () => {
    const unauthorized = await setup("openai_compatible", "loopback-gpt", 10000, "invalid-key");
    const s401 = await collectLiveStream(unauthorized.service, unauthorized.profile.id, "hi");
    expect(s401.ok).toBe(false);
    expect(s401.errorCode).toBe("HTTP_401");
    expect(s401.errorMessage).toContain("HTTP 401");
    expect(s401.errorMessage).toContain("Invalid API key");
    const p401 = await unauthorized.service.testConnection(unauthorized.profile.id);
    expect(p401.ok).toBe(false);
    expect(p401.errorCode).toBe("HTTP_401");
    expect(p401.errorMessage).toContain("Invalid API key");

    const limited = await setup("anthropic", "ratelimit-claude");
    const s429 = await collectLiveStream(limited.service, limited.profile.id, "hi");
    expect(s429.ok).toBe(false);
    expect(s429.errorCode).toBe("HTTP_429");
    expect(s429.errorMessage).toContain("Rate limit exceeded");
    const p429 = await limited.service.testConnection(limited.profile.id);
    expect(p429.ok).toBe(false);
    expect(p429.errorCode).toBe("HTTP_429");

    const ollamaLimited = await setup("ollama", "ratelimit-ollama");
    const o429 = await collectLiveStream(ollamaLimited.service, ollamaLimited.profile.id, "hi");
    expect(o429.errorCode).toBe("HTTP_429");
    expect(o429.errorMessage).toContain("Rate limit exceeded");
  });

  it("end-to-end: nexora-patch over real HTTP SSE -> parse -> preview diff -> atomic apply -> undo/rollback", async () => {
    const { service, profile } = await setup("openai_compatible", "loopback-patch");
    const chunks: string[] = [];
    const stream = await collectLiveStream(service, profile.id, "请返回补丁", {
      onChunk: (c) => chunks.push(c),
    });
    expect(stream.ok).toBe(true);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(stream.fullText).toContain("```nexora-patch");

    const project = createEsp32S3MotorDemoProject();
    const before = JSON.stringify(project);
    const check = verifyPatchLifecycle(project, stream.fullText, stream.toolCalls, "loopback");
    expect(check.parsed).toBe(true);
    expect(check.previewValid).toBe(true);
    expect(check.diffCount).toBe(1);
    expect(check.affectedObjectIds).toContain("var_loopback_rpm");
    expect(check.applied).toBe(true);
    expect(check.rolledBack).toBe(true);
    expect(check.restoredOriginal).toBe(true);
    expect(JSON.stringify(project)).toBe(before);
  });

  it("runLiveProviderRegression() in loopback mode runs real HTTP checks and closes its server", async () => {
    const tokens: string[] = [];
    const report = await runLiveProviderRegression({
      mode: "loopback",
      onToken: (t) => tokens.push(t),
    });
    expect(report.mode).toBe("loopback");
    expect(report.ok).toBe(true);
    expect(report.providers.map((p) => p.protocol).sort()).toEqual([
      "anthropic",
      "ollama",
      "openai_compatible",
    ]);
    for (const p of report.providers) {
      expect(p.connectivity.ok).toBe(true);
      expect(p.connectivity.latencyMs).toBeGreaterThanOrEqual(0);
      expect(p.stream.chunkCount).toBeGreaterThanOrEqual(2);
      expect(p.patch.parsed).toBe(true);
      expect(p.patch.applied).toBe(true);
      expect(p.patch.rolledBack).toBe(true);
    }
    expect(tokens.length).toBeGreaterThanOrEqual(6);
    expect(report.loopbackOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // 回环服务已关闭：再次访问应连接失败
    await expect(globalThis.fetch(`${report.loopbackOrigin}/api/tags`)).rejects.toThrow();
  });

  it("runLiveProviderRegression() auto mode without provider config falls back to loopback and never leaks keys", async () => {
    const report = await runLiveProviderRegression({
      env: { OPENAI_API_KEY: "", OLLAMA_BASE_URL: "" },
    });
    expect(report.mode).toBe("loopback");
    expect(report.ok).toBe(true);
    expect(JSON.stringify(report)).not.toContain("loopback-key");
  });
});

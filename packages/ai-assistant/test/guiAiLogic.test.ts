import { describe, expect, it } from "vitest";
// GUI 侧纯逻辑（apps/gui 的单测目录不归 AI 模块，故在此通过相对路径测试）
import { MOCK_REPLY_TEXT, createStreamPlayer, tokenize } from "../../../apps/gui/src/nexora/ai/chatMock.js";
import {
  createMemorySecretStore,
  createProfileDraft,
  hasErrors,
  maskSecret,
  mockProbe,
  toStoredProfile,
  validateBaseUrl,
  validateProfileDraft,
} from "../../../apps/gui/src/nexora/ai/settingsModel.js";

function fakeTimers() {
  let next = 1;
  const queue = new Map<number, () => void>();
  return {
    schedule: (fn: () => void) => { const id = next++; queue.set(id, fn); return id; },
    cancel: (id: number) => { queue.delete(id); },
    flushOne: () => { const first = [...queue.entries()][0]; if (first) { queue.delete(first[0]); first[1](); } },
    pending: () => queue.size,
  };
}

describe("AI chat streaming mock", () => {
  it("tokenizes and rejoins to the original text", () => {
    const tokens = tokenize(MOCK_REPLY_TEXT);
    expect(tokens.length).toBeGreaterThan(20);
    expect(tokens.join("")).toBe(MOCK_REPLY_TEXT);
  });

  it("emits tokens incrementally and finishes", () => {
    const t = fakeTimers();
    const seen: string[] = [];
    let done: any = null;
    const p = createStreamPlayer({ tokens: ["a", "b", "c"], schedule: t.schedule, cancel: t.cancel, onToken: (x: string) => seen.push(x), onDone: (d: any) => { done = d; } });
    p.start();
    expect(seen).toEqual([]);
    t.flushOne();
    expect(seen).toEqual(["a"]);
    expect(p.isRunning()).toBe(true);
    t.flushOne();
    t.flushOne();
    expect(seen.join("")).toBe("abc");
    expect(done).toEqual({ stopped: false, emitted: 3 });
    expect(p.isRunning()).toBe(false);
  });

  it("stop halts streaming and reports stopped", () => {
    const t = fakeTimers();
    const seen: string[] = [];
    let done: any = null;
    const p = createStreamPlayer({ tokens: ["a", "b", "c", "d"], schedule: t.schedule, cancel: t.cancel, onToken: (x: string) => seen.push(x), onDone: (d: any) => { done = d; } });
    p.start();
    t.flushOne();
    t.flushOne();
    p.stop();
    expect(seen).toEqual(["a", "b"]);
    expect(done).toEqual({ stopped: true, emitted: 2 });
    expect(t.pending()).toBe(0);
    t.flushOne();
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("AI settings validation and secrets", () => {
  it("creates protocol defaults", () => {
    expect(createProfileDraft("ollama").baseUrl).toBe("http://localhost:11434");
    expect(createProfileDraft("anthropic").baseUrl).toBe("https://api.anthropic.com");
    expect(createProfileDraft("openai_compatible").protocol).toBe("openai_compatible");
  });

  it("applies SEC-18: remote plain http rejected unless allowInsecureHttp", () => {
    expect(validateBaseUrl("http://localhost:11434", false)).toBeNull();
    expect(validateBaseUrl("http://127.0.0.1:1234/v1", false)).toBeNull();
    expect(validateBaseUrl("http://[::1]:11434", false)).toBeNull();
    expect(validateBaseUrl("https://api.deepseek.com/v1", false)).toBeNull();
    expect(validateBaseUrl("http://192.168.1.10:8000/v1", false)).toContain("https://");
    expect(validateBaseUrl("http://api.example.com/v1", true)).toBeNull();
    expect(validateBaseUrl("ftp://example.com", false)).toBeTruthy();
    expect(validateBaseUrl("https://user:pw@example.com", false)).toContain("密码");
    expect(validateBaseUrl("", false)).toBeTruthy();
  });

  it("validates required fields and inference params", () => {
    const d = createProfileDraft("openai_compatible");
    expect(hasErrors(validateProfileDraft(d))).toBe(false);
    const bad = { ...d, name: "", model: " ", inference: { ...d.inference, temperature: 3, maxTokens: 0 } };
    const errors = validateProfileDraft(bad);
    expect(Object.keys(errors).sort()).toEqual(["maxTokens", "model", "name", "temperature"]);
  });

  it("never stores plaintext API key in the persisted profile", async () => {
    const store = createMemorySecretStore();
    const d = { ...createProfileDraft("openai_compatible"), apiKey: "sk-verysecretkey123456" };
    await store.setKey(d.id, d.apiKey);
    const stored = toStoredProfile(d, await store.hasKey(d.id));
    const json = JSON.stringify(stored);
    expect(json).not.toContain("sk-verysecretkey123456");
    expect(json).not.toContain("apiKey\"");
    expect(stored.secretRef).toBe(`nexora.ai.key.${d.id}`);
    expect(stored.hasApiKey).toBe(true);
    expect(await store.hasKey(d.id)).toBe(true);
    await store.deleteKey(d.id);
    expect(await store.hasKey(d.id)).toBe(false);
  });

  it("masks secrets for display", () => {
    expect(maskSecret("")).toBe("");
    expect(maskSecret("short")).toBe("••••••••");
    expect(maskSecret("sk-abcdefghijkl")).toBe("sk-••••kl");
  });

  it("mock probe returns latency or a clear error", async () => {
    const ok = await mockProbe(createProfileDraft("ollama"));
    expect(ok.ok).toBe(true);
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);
    const bad = await mockProbe({ ...createProfileDraft("openai_compatible"), baseUrl: "https://invalid.example.com/v1" });
    expect(bad.ok).toBe(false);
    expect(bad.errorMessage).toBeTruthy();
  });
});

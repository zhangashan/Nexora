import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAiHostService } from "../../host-service/src/ai/index.js";

type Listener = (e: string, p: any) => void;

function fakeRegistrar(secretStore?: any) {
  const listeners = new Set<Listener>();
  const events: Array<{ event: string; payload: any }> = [];
  const host: any = {
    paths: { dataDir: "/tmp", buildCacheDir: "/tmp" },
    provide: () => {},
    emit: (event: string, payload: any) => { events.push({ event, payload }); for (const l of listeners) l(event, payload); },
    provideInternal: () => {},
    getInternal: (k: string) => {
      if (k === "secretStore" && secretStore) return secretStore;
      throw new Error("内部服务未提供：" + k);
    },
  };
  const waitDone = (requestId: string) => new Promise<any>((resolve) => {
    const found = events.find((e) => e.event === "ai.done" && e.payload.requestId === requestId);
    if (found) return resolve(found.payload);
    const l: Listener = (e, p) => { if (e === "ai.done" && p.requestId === requestId) { listeners.delete(l); resolve(p); } };
    listeners.add(l);
  });
  return { host, events, waitDone };
}

let server: Server;
let base = "";
const seenAuth: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seenAuth.push(String(req.headers.authorization ?? ""));
    if (req.headers.authorization !== "Bearer sk-host-secret-123456") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key Bearer sk-host-secret-123456" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const parts = ["你好", "，这是", "流式回复"];
    let i = 0;
    const timer = setInterval(() => {
      if (i < parts.length) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i] } }] })}\n\n`);
        i += 1;
      } else {
        clearInterval(timer);
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, 15);
    req.on("close", () => clearInterval(timer));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const profile = (id: string, baseUrl: string) => ({
  id, name: "测试", protocol: "openai_compatible", baseUrl, model: "test-model", isDefault: true,
  inference: { temperature: 0.2, maxTokens: 256, topP: 0.95, timeoutMs: 5000 },
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

describe("host-service ai domain", () => {
  it("stores keys write-only and never returns plaintext in profiles", async () => {
    const { host } = fakeRegistrar();
    const svc = createAiHostService(host);
    const saved = await svc.profiles.save({ profile: { ...profile("ai_profile_h1", base), apiKey: "sk-host-secret-123456" } as any });
    expect(JSON.stringify(saved)).not.toContain("sk-host-secret-123456");
    await svc.setKey({ profileId: "ai_profile_h1" as any, apiKey: "sk-host-secret-123456" });
    expect(await svc.hasKey({ profileId: "ai_profile_h1" as any })).toBe(true);
    const list = await svc.profiles.list();
    expect(JSON.stringify(list)).not.toContain("sk-host-secret-123456");
    expect(list[0].hasApiKey).toBe(true);
  });

  it("rejects remote plain http profiles (SEC-18)", async () => {
    const { host } = fakeRegistrar();
    const svc = createAiHostService(host);
    await expect(svc.profiles.save({ profile: profile("ai_profile_h2", "http://api.example.com/v1") as any })).rejects.toThrow(/https/);
  });

  it("uses the architecture secretStore when provided", async () => {
    const data = new Map<string, string>();
    const store = { get: async (r: string) => data.get(r) ?? null, set: async (r: string, v: string) => void data.set(r, v), delete: async (r: string) => void data.delete(r) };
    const { host } = fakeRegistrar(store);
    const svc = createAiHostService(host);
    await svc.setKey({ profileId: "ai_profile_h3" as any, apiKey: "abc123456" });
    expect(data.get("nexora.ai.key.ai_profile_h3")).toBe("abc123456");
    expect(await svc.hasKey({ profileId: "ai_profile_h3" as any })).toBe(true);
  });

  it("streams chat over real HTTP and emits ai.chunk / ai.done", async () => {
    const { host, events, waitDone } = fakeRegistrar();
    const svc = createAiHostService(host);
    await svc.profiles.save({ profile: profile("ai_profile_h4", base) as any });
    await svc.setKey({ profileId: "ai_profile_h4" as any, apiKey: "sk-host-secret-123456" });
    const { requestId } = await svc.chat({ profileId: "ai_profile_h4" as any, sessionId: "s", messages: [{ id: "m1", role: "user", content: "你好", createdAt: "" }] });
    const done = await waitDone(requestId);
    expect(done.status).toBe("done");
    const chunks = events.filter((e) => e.event === "ai.chunk" && e.payload.requestId === requestId);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(done.message.content).toBe("你好，这是流式回复");
  });

  it("redacts secrets in upstream errors and supports abort", async () => {
    const { host, waitDone } = fakeRegistrar();
    const svc = createAiHostService(host);
    await svc.profiles.save({ profile: profile("ai_profile_h5", base) as any });
    await svc.setKey({ profileId: "ai_profile_h5" as any, apiKey: "sk-wrong-key-000000000" });
    const test = await svc.test({ profileId: "ai_profile_h5" as any });
    expect(test.ok).toBe(false);
    const { requestId } = await svc.chat({ profileId: "ai_profile_h5" as any, sessionId: "s", messages: [{ id: "m1", role: "user", content: "hi", createdAt: "" }] });
    const done = await waitDone(requestId);
    expect(done.status).toBe("error");
    expect(JSON.stringify(done)).not.toContain("sk-host-secret-123456");
    expect(JSON.stringify(done)).not.toContain("sk-wrong-key-000000000");

    await svc.setKey({ profileId: "ai_profile_h5" as any, apiKey: "sk-host-secret-123456" });
    const second = await svc.chat({ profileId: "ai_profile_h5" as any, sessionId: "s", messages: [{ id: "m2", role: "user", content: "hi", createdAt: "" }] });
    await svc.abort({ requestId: second.requestId });
    const aborted = await waitDone(second.requestId);
    expect(["aborted", "done"]).toContain(aborted.status);
  });
});

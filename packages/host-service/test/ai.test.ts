import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHostService } from "../src/index.js";
import { register as registerAi } from "../src/ai/index.js";

let server: Server;
let baseUrl = "";
let lastRequestBody: any = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        lastRequestBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        lastRequestBody = null;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "好的，已生成变更：" } }] })}\n\n`);
      const patchJson = JSON.stringify({
        title: "添加温度标签",
        summary: "在主页面新增温度标签",
        actions: [
          {
            type: "ui.add_widget",
            pageId: "page_main",
            widget: {
              id: "w_temp",
              pageId: "page_main",
              name: "温度标签",
              type: "label",
              x: 10,
              y: 20,
              width: 120,
              height: 24,
              zIndex: 1,
              visible: true,
              locked: false,
              disabled: false,
              style: {},
              props: { text: "25C" },
              bindings: [],
              assetRefs: [],
            },
          },
        ],
      });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "\n```nexora-patch\n" + patchJson + "\n```" } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

describe("host-service ai domain persistence & context", () => {
  it("persists AI profiles via dataStore across host restarts and injects project context", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nexora-host-ai-"));
    const paths = { dataDir: path.join(dir, "data"), buildCacheDir: path.join(dir, "cache") };
    const profile = {
      id: "ai_profile_persist_1",
      name: "本地兼容接口",
      protocol: "openai_compatible",
      baseUrl,
      model: "gpt-test",
      isDefault: true,
      inference: { temperature: 0.2, maxTokens: 512, topP: 0.95, timeoutMs: 5000 },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    try {
      // 第一次启动：保存配置
      const host1 = await createHostService(paths, [registerAi]);
      const saveRes = await host1.invoke("ai", "profiles.save", { profile });
      expect(saveRes.ok).toBe(true);
      await host1.dispose();

      // 第二次启动：配置仍从 dataStore 加载
      const host2 = await createHostService(paths, [registerAi]);
      const listRes = await host2.invoke("ai", "profiles.list");
      expect(listRes.ok).toBe(true);
      const list = (listRes as { ok: true; result: any[] }).result;
      expect(list).toHaveLength(1);
      expect(list[0].id).toBe("ai_profile_persist_1");

      // 未配置 profileId 时返回 AI_NOT_CONFIGURED
      const missingRes = await host2.invoke("ai", "chat", {
        profileId: "nonexistent",
        sessionId: "s1",
        messages: [{ id: "m1", role: "user", content: "hi", createdAt: "" }],
      });
      expect(missingRes.ok).toBe(false);
      if (!missingRes.ok) expect(missingRes.error.code).toBe("AI_NOT_CONFIGURED");

      // 带项目上下文的流式对话 + proposedPatch 解析
      await host2.invoke("ai", "setKey", { profileId: "ai_profile_persist_1", apiKey: "sk-test-123456" });
      const donePromise = new Promise<any>((resolve) => {
        const off = host2.subscribe((event, payload: any) => {
          if (event === "ai.done") {
            off();
            resolve(payload);
          }
        });
      });

      const chatRes = await host2.invoke("ai", "chat", {
        profileId: "ai_profile_persist_1",
        sessionId: "s1",
        messages: [{ id: "m1", role: "user", content: "加一个温度标签", createdAt: "" }],
        project: {
          meta: { name: "温湿度监测仪" },
          ui: { pages: [{ id: "page_main", name: "主页面", widgets: [] }] },
          hardware: { board: "esp32s3", display: { driver: "st7789" }, peripherals: [] },
          logic: { variables: [{ id: "v1", name: "temp", type: "number" }], events: [] },
        },
        context: { ui: true, blocks: true, hardware: true, variables: true },
      });
      expect(chatRes.ok).toBe(true);

      const done = await donePromise;
      expect(done.status).toBe("done");
      expect(done.proposedPatch).toBeDefined();
      expect(done.proposedPatch.actions).toHaveLength(1);
      expect(done.proposedPatch.actions[0].type).toBe("ui.add_widget");
      expect(lastRequestBody?.messages?.[0]?.content).toContain("温湿度监测仪");
      await host2.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

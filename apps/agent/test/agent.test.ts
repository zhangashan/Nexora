import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createHostClient } from "@nexora/contracts";
import { InMemorySerialTransport, MockSerialRegistry, SerialPortLock } from "@nexora/device-service";
import { createHostService } from "@nexora/host-service";
import { createDeviceHostService } from "../../../packages/host-service/src/device/index.js";
import { register as registerAi } from "../../../packages/host-service/src/ai/index.js";
import { AGENT_DEFAULTS, createAgentServer, createHttpHostTransport } from "../src/index.js";

describe("apps/agent local proxy server", () => {
  it("exposes expected defaults and rejects non-loopback bind host", () => {
    expect(AGENT_DEFAULTS.host).toBe("127.0.0.1");
    expect(AGENT_DEFAULTS.allowedOrigins).toContain("http://localhost:8602");
    expect(() => createAgentServer({ host: "0.0.0.0" })).toThrow(/回环地址/);
  });

  it("enforces CORS for http://localhost:8602, handles OPTIONS preflight, and bridges host-service domains + SSE", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nexora-agent-test-"));
    const paths = { dataDir: path.join(dir, "data"), buildCacheDir: path.join(dir, "cache") };
    const registry = new MockSerialRegistry();
    registry.attachDevice({ descriptor: { port: "/dev/ttyACM1", vendorId: "303a", productId: "1001" } });
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();

    const hostService = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", { acquire: async () => async () => {}, ownerOf: () => null, lock });
        registrar.provide("device", createDeviceHostService(registrar, { transport }));
      },
      registerAi,
    ]);

    const agent = createAgentServer({ host: "127.0.0.1", port: 0, hostService });
    const info = await agent.start();

    try {
      // 1. OPTIONS 预检允许 http://localhost:8602
      const preflight = await fetch(`${info.baseUrl}/invoke`, {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:8602" },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("http://localhost:8602");

      // 2. 拒绝未在白名单的 Origin
      const forbidden = await fetch(`${info.baseUrl}/health`, {
        headers: { Origin: "https://evil.example.com" },
      });
      expect(forbidden.status).toBe(403);

      // 3. 健康检查
      const health = await fetch(`${info.baseUrl}/health`, {
        headers: { Origin: "http://localhost:8602" },
      });
      expect(health.status).toBe(200);
      const healthJson = (await health.json()) as any;
      expect(healthJson.ok).toBe(true);
      expect(healthJson.host).toBe("127.0.0.1");
      expect(healthJson.domains).toContain("device");
      expect(healthJson.domains).toContain("ai");

      // 4. 通过 createHttpHostTransport + createHostClient 调用 device 与 ai 域
      const client = createHostClient(createHttpHostTransport({ baseUrl: info.baseUrl }));
      const devices = await client.device.list();
      expect(devices).toHaveLength(1);
      expect(devices[0].port).toBe("/dev/ttyACM1");

      const profiles = await client.ai.profiles.list();
      expect(Array.isArray(profiles)).toBe(true);

      // 5. SSE 事件流接收真实 device.data
      const sseController = new AbortController();
      const sseRes = await fetch(`${info.baseUrl}/events`, {
        headers: { Origin: "http://localhost:8602" },
        signal: sseController.signal,
      });
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

      await client.device.open({ port: "/dev/ttyACM1", baudRate: 115200 });
      registry.injectRx("/dev/ttyACM1", new TextEncoder().encode("HELLO_SSE\n"));

      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (let i = 0; i < 6; i++) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        if (buf.includes("HELLO_SSE")) break;
      }
      sseController.abort();
      expect(buf).toContain("event: ready");
      expect(buf).toContain("HELLO_SSE");

      await client.device.close({ port: "/dev/ttyACM1" });
      client.dispose();
    } finally {
      await agent.stop();
      await hostService.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("enforces optional Bearer token when configured", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "nexora-agent-auth-"));
    const paths = { dataDir: path.join(dir, "data"), buildCacheDir: path.join(dir, "cache") };
    const agent = createAgentServer({ host: "127.0.0.1", port: 0, token: "secret-tok-123", paths, domains: [registerAi] });
    const info = await agent.start();

    try {
      const noAuth = await fetch(`${info.baseUrl}/invoke`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: "ai", method: "profiles.list" }),
      });
      expect(noAuth.status).toBe(401);

      const withAuth = await fetch(`${info.baseUrl}/api/ai/profiles.list`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer secret-tok-123" },
        body: "{}",
      });
      expect(withAuth.status).toBe(200);
      const json = (await withAuth.json()) as any;
      expect(json.ok).toBe(true);
    } finally {
      await agent.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalAgentClient,
  LocalAgentError,
  LocalAgentServer,
  type LocalAgentEvent,
} from "../src/index.js";

const servers: LocalAgentServer[] = [];

async function startTestServer(
  options: ConstructorParameters<typeof LocalAgentServer>[0] = {}
) {
  const server = new LocalAgentServer({
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: ["http://localhost:5173", /^https:\/\/web\.nexora\.local$/],
    adapters: {
      listDevices: () => [
        {
          port: "COM7",
          manufacturer: "Espressif",
          product: "ESP32-S3 USB JTAG/serial",
          vid: "303A",
          pid: "1001",
          chipGuess: "esp32-s3",
          connected: true,
        },
      ],
      buildProject: async (req, emit) => {
        emit("build:progress", { step: "cmake", percent: 50, projectDir: req.projectDir });
        return {
          buildId: "build_001",
          status: "succeeded",
          durationMs: 1200,
          firmwarePath: "/tmp/nexora-demo.bin",
          binarySizeBytes: 512000,
          warnings: [],
          errors: [],
          logs: ["idf.py build ok"],
        };
      },
      flashFirmware: async (req, emit) => {
        emit("flash:progress", { port: req.port, percent: 100 });
        return {
          flashId: "flash_001",
          port: req.port,
          status: "succeeded",
          durationMs: 850,
          bytesWritten: 512000,
          logs: ["esptool write_flash ok"],
        };
      },
      syncDebug: async (req, emit) => {
        emit("debug:telemetry", { operation: req.operation, ok: true });
        return {
          sessionId: req.sessionId ?? "sess_001",
          operation: req.operation,
          syncedAt: "2026-12-29T00:00:00Z",
          deviceAck: true,
          result: { applied: true, echo: req.payload },
        };
      },
    },
    ...options,
  });
  servers.push(server);
  const started = await server.start();
  return { server, ...started };
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) {
      await srv.stop();
    }
  }
});

describe("LocalAgentServer 与 LocalAgentClient", () => {
  it("执行本地 Token 鉴权（缺失/错误返回 401，Bearer 与 X-Nexora-Token 放行）", async () => {
    const { baseUrl, token } = await startTestServer();

    // /health 默认可访问
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { ok: boolean; status: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.status).toBe("ok");

    // 缺少 Token -> 401
    const noTokenRes = await fetch(`${baseUrl}/devices`);
    expect(noTokenRes.status).toBe(401);

    // 错误 Token -> 401
    const badClient = new LocalAgentClient({ baseUrl, token: "wrong-token" });
    await expect(badClient.listDevices()).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHORIZED",
    });

    // X-Nexora-Token 头鉴权通过
    const headerRes = await fetch(`${baseUrl}/devices`, {
      headers: { "X-Nexora-Token": token },
    });
    expect(headerRes.status).toBe(200);
  });

  it("严格校验 CORS 白名单（放行白名单 Origin，拒绝非法 Origin）", async () => {
    const { baseUrl, token } = await startTestServer();

    // 白名单预检请求 -> 204 + Access-Control-Allow-Origin
    const preflightOk = await fetch(`${baseUrl}/build`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(preflightOk.status).toBe(204);
    expect(preflightOk.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

    // 正则白名单放行
    const regexOk = await fetch(`${baseUrl}/devices`, {
      headers: {
        Origin: "https://web.nexora.local",
        Authorization: `Bearer ${token}`,
      },
    });
    expect(regexOk.status).toBe(200);
    expect(regexOk.headers.get("access-control-allow-origin")).toBe("https://web.nexora.local");

    // 非白名单 Origin -> 403
    const forbidden = await fetch(`${baseUrl}/devices`, {
      headers: {
        Origin: "https://evil.example.com",
        Authorization: `Bearer ${token}`,
      },
    });
    expect(forbidden.status).toBe(403);
    const errBody = (await forbidden.json()) as { ok: boolean; error: { code: string } };
    expect(errBody.error.code).toBe("CORS_FORBIDDEN");
  });

  it("通过 LocalAgentClient 完整打通 /health、/devices、/build、/flash、/debug/sync 与 SSE /events", async () => {
    const { baseUrl, token } = await startTestServer();
    const client = new LocalAgentClient({ baseUrl, token });

    const receivedEvents: LocalAgentEvent[] = [];
    let resolveConnected!: () => void;
    const connectedPromise = new Promise<void>((resolve) => {
      resolveConnected = resolve;
    });
    let resolveBuildDone!: () => void;
    const buildDonePromise = new Promise<void>((resolve) => {
      resolveBuildDone = resolve;
    });

    const sub = client.subscribeEvents((evt) => {
      receivedEvents.push(evt);
      if (evt.type === "connected") resolveConnected();
      if (evt.type === "build:done") resolveBuildDone();
    });

    await connectedPromise;

    const health = await client.health();
    expect(health.capabilities).toEqual(
      expect.arrayContaining(["health", "events", "devices", "build", "flash", "debug_sync"])
    );
    expect(health.sseClients).toBe(1);

    const devices = await client.listDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0].port).toBe("COM7");
    expect(devices[0].chipGuess).toBe("esp32-s3");

    const buildRes = await client.build({
      projectDir: "F:\\嵌入式\\demo",
      targetChip: "esp32-s3",
    });
    expect(buildRes.status).toBe("succeeded");
    expect(buildRes.firmwarePath).toBe("/tmp/nexora-demo.bin");

    await buildDonePromise;

    const flashRes = await client.flash({
      port: "COM7",
      firmwarePath: buildRes.firmwarePath,
      baudRate: 460800,
    });
    expect(flashRes.status).toBe("succeeded");
    expect(flashRes.bytesWritten).toBe(512000);

    const debugRes = await client.syncDebug({
      port: "COM7",
      operation: "patch_ui",
      payload: { widgetId: "widget_lbl_status", text: "运行中" },
    });
    expect(debugRes.deviceAck).toBe(true);
    expect(debugRes.result).toMatchObject({ applied: true });

    sub.close();
    await sub.done;

    const eventTypes = receivedEvents.map((e) => e.type);
    expect(eventTypes).toContain("connected");
    expect(eventTypes).toContain("build:progress");
    expect(eventTypes).toContain("build:done");
  });

  it("正确处理非法 JSON (400)、缺少必填参数 (400)、未知路由 (404) 与适配器异常 (500)", async () => {
    const { baseUrl, token } = await startTestServer({
      adapters: {
        buildProject: async () => {
          throw new Error("ESP-IDF 工具链未安装");
        },
      },
    });
    const client = new LocalAgentClient({ baseUrl, token });

    // 非法 JSON -> 400
    const badJsonRes = await fetch(`${baseUrl}/build`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{bad json",
    });
    expect(badJsonRes.status).toBe(400);
    const badJsonBody = (await badJsonRes.json()) as { error: { code: string } };
    expect(badJsonBody.error.code).toBe("INVALID_JSON");

    // 缺少必填参数 -> 400
    await expect(client.build({})).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.flash({ port: "" })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    // 未知路由 -> 404
    const notFoundRes = await fetch(`${baseUrl}/unknown-route`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(notFoundRes.status).toBe(404);

    // 适配器抛错 -> 500 映射为 LocalAgentError
    let caught: unknown;
    try {
      await client.build({ projectDir: "/tmp/demo" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LocalAgentError);
    expect((caught as LocalAgentError).status).toBe(500);
    expect((caught as LocalAgentError).code).toBe("INTERNAL_ERROR");
    expect((caught as LocalAgentError).message).toBe("Internal server error");
    expect((caught as LocalAgentError).message).not.toContain("ESP-IDF 工具链未安装");
  });
});

describe("SEC-08 / SEC-09 / SEC-10 本地 Agent 加固", () => {
  it("拒绝绑定非回环地址", () => {
    expect(() => new LocalAgentServer({ host: "0.0.0.0", port: 0 })).toThrow(/回环/);
    expect(() => new LocalAgentServer({ host: "192.168.1.10", port: 0 })).toThrow(/回环/);
    expect(() => new LocalAgentServer({ host: "::", port: 0 })).toThrow(/回环/);
  });

  it("伪造 Host 头返回 403 HOST_NOT_ALLOWED", async () => {
    const { baseUrl, port } = await startTestServer();
    const spoofed = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/health",
          method: "GET",
          headers: { Host: `evil.com:${port}` },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c as Buffer));
          res.on("end", () => {
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
          });
        }
      );
      req.on("error", reject);
      req.end();
    });
    expect(spoofed.status).toBe(403);
    const body = JSON.parse(spoofed.body) as { error: { code: string } };
    expect(body.error.code).toBe("HOST_NOT_ALLOWED");
    void baseUrl;
  });

  it("适配器抛出含内部路径的异常时，500 响应不泄露路径或原始错误", async () => {
    const { baseUrl, token } = await startTestServer({
      adapters: {
        buildProject: async () => {
          throw new Error("ENOENT: no such file or directory, open '/secret/path/foo.ts'");
        },
      },
    });
    const res = await fetch(`${baseUrl}/build`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ projectDir: "/tmp/demo" }),
    });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("/secret/path/foo.ts");
    expect(text).not.toContain("ENOENT");
    const body = JSON.parse(text) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(body.error.message).toBe("Internal server error");
  });

  it("超过 maxSseClients 时新的 /events 返回 429", async () => {
    const { baseUrl, token } = await startTestServer({ maxSseClients: 1 });
    const first = await fetch(`${baseUrl}/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(first.status).toBe(200);
    const second = await fetch(`${baseUrl}/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(second.status).toBe(429);
    const body = (await second.json()) as { error: { code: string } };
    expect(body.error.code).toBe("TOO_MANY_SSE_CLIENTS");
    await first.body?.cancel();
  });

  it("默认拒绝 SSE 查询参数 Token，Header Token 放行，显式 allowQueryToken 才接受查询参数", async () => {
    const { baseUrl, token } = await startTestServer();
    const queryDenied = await fetch(`${baseUrl}/events?token=${encodeURIComponent(token)}`);
    expect(queryDenied.status).toBe(401);

    const headerOk = await fetch(`${baseUrl}/events`, {
      headers: { "X-Nexora-Token": token },
    });
    expect(headerOk.status).toBe(200);
    await headerOk.body?.cancel();

    const bearerOk = await fetch(`${baseUrl}/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bearerOk.status).toBe(200);
    await bearerOk.body?.cancel();

    const enabled = await startTestServer({ allowQueryToken: true });
    const queryOk = await fetch(`${enabled.baseUrl}/events?token=${encodeURIComponent(enabled.token)}`);
    expect(queryOk.status).toBe(200);
    await queryOk.body?.cancel();
  });

  it("未鉴权 /health 只返回最小存活信息，携带 Token 时返回完整信息", async () => {
    const { baseUrl, token } = await startTestServer();
    const anon = await fetch(`${baseUrl}/health`);
    expect(anon.status).toBe(200);
    const anonBody = (await anon.json()) as Record<string, unknown>;
    expect(anonBody).toEqual({ ok: true, status: "ok" });
    expect(anonBody.version).toBeUndefined();
    expect(anonBody.capabilities).toBeUndefined();
    expect(anonBody.sseClients).toBeUndefined();
    expect(anonBody.uptimeMs).toBeUndefined();

    const authed = await fetch(`${baseUrl}/health`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(authed.status).toBe(200);
    const authedBody = (await authed.json()) as {
      ok: boolean;
      version: string;
      capabilities: string[];
      sseClients: number;
    };
    expect(authedBody.ok).toBe(true);
    expect(authedBody.version).toBeTruthy();
    expect(authedBody.capabilities).toContain("health");
    expect(typeof authedBody.sseClients).toBe("number");
  });

  it("LocalAgentClient.subscribeEvents 通过 Header 发送 Token，而不是查询参数", async () => {
    const { baseUrl, token } = await startTestServer();
    const seen: string[] = [];
    const client = new LocalAgentClient({
      baseUrl,
      token,
      fetchFn: async (input, init) => {
        seen.push(String(input));
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe(`Bearer ${token}`);
        return fetch(input, init);
      },
    });
    const sub = client.subscribeEvents(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 80));
    sub.close();
    await sub.done;
    expect(seen.some((url) => url.includes("/events"))).toBe(true);
    expect(seen.every((url) => !url.includes("token="))).toBe(true);
  });
});

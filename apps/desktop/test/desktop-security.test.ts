import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as path from "node:path";
import {
  assertAllowedEventChannel,
  assertSafeIpcPath,
  buildDesktopCspHeader,
  buildDesktopCspMeta,
  isAllowedEventChannel,
  isAllowedInvokeChannel,
  isAllowedNavigationUrl,
  UnsafeIpcPathError,
  validateIpcPath,
} from "../electron/security.js";
import {
  evaluatePluginPermissionApproval,
  HIGH_RISK_PLUGIN_PERMISSIONS,
  SAFE_PLUGIN_PERMISSIONS,
  createHighRiskSamplePluginManifest,
  createSamplePluginManifest,
  getDesktopPluginManager,
  isHighRiskPermission,
  partitionPluginPermissions,
  resetDesktopPluginManager,
  setPluginPermissionConfirm,
} from "../src/services/pluginManagerService.js";
import { __resetMemoryFs } from "../src/shims/nodeFsPromises.js";
import {
  DEFAULT_LOCAL_AGENT_SETTINGS,
  hydrateLocalAgentToken,
  loadLocalAgentSettings,
  persistTokenSecurely,
  resetLocalAgentTokenMemory,
  saveLocalAgentSettings,
  serializeLocalAgentPublicSettings,
  TOKEN_SECRET_KEY,
} from "../src/services/localAgentService.js";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
}

describe("SEC-06 CSP & navigation guards", () => {
  it("builds a strict production CSP with object-src none, base-uri self, frame-ancestors none", () => {
    const header = buildDesktopCspHeader({ mode: "production" });
    expect(header).toContain("default-src 'self'");
    expect(header).toContain("script-src 'self'");
    expect(header).toContain("object-src 'none'");
    expect(header).toContain("base-uri 'self'");
    expect(header).toContain("frame-ancestors 'none'");
    expect(header).not.toContain("'unsafe-eval'");
  });

  it("meta CSP omits frame-ancestors but keeps object-src / base-uri", () => {
    const meta = buildDesktopCspMeta({ mode: "production" });
    expect(meta).toContain("object-src 'none'");
    expect(meta).toContain("base-uri 'self'");
    expect(meta).not.toContain("frame-ancestors");
  });

  it("development CSP allows Vite origin + unsafe-eval for HMR", () => {
    const header = buildDesktopCspHeader({
      mode: "development",
      devServerOrigin: "http://127.0.0.1:5173",
    });
    expect(header).toContain("http://127.0.0.1:5173");
    expect(header).toContain("'unsafe-eval'");
    expect(header).toContain("object-src 'none'");
    expect(header).toContain("frame-ancestors 'none'");
  });

  it("blocks external navigation in production; allows only file:/app:", () => {
    expect(isAllowedNavigationUrl("https://evil.example", { mode: "production" })).toBe(false);
    expect(isAllowedNavigationUrl("http://127.0.0.1:5173/", { mode: "production" })).toBe(false);
    expect(isAllowedNavigationUrl("file:///tmp/app/index.html", { mode: "production" })).toBe(true);
    expect(isAllowedNavigationUrl("app://./index.html", { mode: "production" })).toBe(true);
  });

  it("development navigation only allows the Vite origin", () => {
    const policy = { mode: "development" as const, allowedOrigin: "http://127.0.0.1:5173" };
    expect(isAllowedNavigationUrl("http://127.0.0.1:5173/src/main.ts", policy)).toBe(true);
    expect(isAllowedNavigationUrl("http://localhost:5173/", policy)).toBe(false);
    expect(isAllowedNavigationUrl("https://evil.example", policy)).toBe(false);
    expect(isAllowedNavigationUrl("file:///etc/passwd", policy)).toBe(false);
  });
});

describe("SEC-07 IPC path validator & event allowlist", () => {
  it("rejects non-strings, empty, null bytes, and control chars", () => {
    expect(validateIpcPath(null).ok).toBe(false);
    expect(validateIpcPath(123).ok).toBe(false);
    expect(validateIpcPath("").ok).toBe(false);
    expect(validateIpcPath("   ").ok).toBe(false);
    expect(validateIpcPath("/tmp/ok\0evil").ok).toBe(false);
    expect(validateIpcPath("/tmp/ok\u0001x").ok).toBe(false);
  });

  it("accepts absolute paths and rejects traversal outside allowed roots", () => {
    const root = path.resolve("/tmp/nexora-projects");
    const ok = validateIpcPath(path.join(root, "demo"), { allowedRoots: [root] });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.path).toBe(path.resolve(root, "demo"));

    const escape = validateIpcPath(path.join(root, "..", "outside"), { allowedRoots: [root] });
    expect(escape.ok).toBe(false);

    expect(() => assertSafeIpcPath("/tmp/bad\0path")).toThrow(UnsafeIpcPathError);
    expect(() =>
      assertSafeIpcPath(path.join(root, "..", "outside"), { allowedRoots: [root] })
    ).toThrow(UnsafeIpcPathError);
    expect(() => assertSafeIpcPath(path.join(root, "a"), { allowedRoots: [root] })).not.toThrow();
  });

  it("event channel allowlist throws on disallowed channels and allows known ones", () => {
    expect(isAllowedEventChannel("toolchain:build-log")).toBe(true);
    expect(isAllowedEventChannel("ai:chat-stream")).toBe(true);
    expect(isAllowedEventChannel("device:data")).toBe(true);
    expect(isAllowedEventChannel("evil:pwn")).toBe(false);
    expect(isAllowedEventChannel("")).toBe(false);
    expect(() => assertAllowedEventChannel("evil:pwn")).toThrow(/未授权的事件订阅通道/);
    expect(() => assertAllowedEventChannel("toolchain:flash-progress")).not.toThrow();
  });

  it("invoke channel allowlist includes secrets:* and rejects unknown", () => {
    expect(isAllowedInvokeChannel("project:open")).toBe(true);
    expect(isAllowedInvokeChannel("secrets:set")).toBe(true);
    expect(isAllowedInvokeChannel("secrets:get")).toBe(true);
    expect(isAllowedInvokeChannel("not-a-channel")).toBe(false);
  });
});

describe("SEC-11 plugin high-risk permission policy", () => {
  beforeEach(() => {
    __resetMemoryFs();
    resetDesktopPluginManager();
    (globalThis as { localStorage?: Storage }).localStorage = new MemoryStorage();
  });

  it("classifies shell:exec / fs:write / network:access as high-risk", () => {
    for (const p of HIGH_RISK_PLUGIN_PERMISSIONS) {
      expect(isHighRiskPermission(p)).toBe(true);
    }
    for (const p of SAFE_PLUGIN_PERMISSIONS) {
      expect(isHighRiskPermission(p)).toBe(false);
    }
    const parts = partitionPluginPermissions(["ui:register", "shell:exec", "fs:write"]);
    expect(parts.highRisk).toEqual(["shell:exec", "fs:write"]);
    expect(parts.safe).toEqual(["ui:register"]);
  });

  it("auto-approves least-privilege permissions and default-denies high-risk without confirm", async () => {
    const safe = createSamplePluginManifest();
    expect(await evaluatePluginPermissionApproval(safe, safe.permissions)).toBe(true);

    const risky = createHighRiskSamplePluginManifest();
    expect(await evaluatePluginPermissionApproval(risky, risky.permissions)).toBe(false);
  });

  it("respects explicit confirmPermission callback for high-risk installs", async () => {
    const risky = createHighRiskSamplePluginManifest();
    const denied = await evaluatePluginPermissionApproval(risky, risky.permissions, async () => false);
    expect(denied).toBe(false);
    const allowed = await evaluatePluginPermissionApproval(risky, risky.permissions, async (req) => {
      expect(req.highRisk).toContain("shell:exec");
      return true;
    });
    expect(allowed).toBe(true);
  });

  it("PluginPackageManager install rejects high-risk without confirmation", async () => {
    setPluginPermissionConfirm(undefined);
    const mgr = getDesktopPluginManager();
    const risky = createHighRiskSamplePluginManifest();
    await expect(mgr.installFromManifest(risky)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });

    setPluginPermissionConfirm(async () => true);
    const mgr2 = getDesktopPluginManager();
    const installed = await mgr2.installFromManifest(risky);
    expect(installed.manifest.id).toBe(risky.id);
  });
});

describe("SEC-19 Local Agent token must not use localStorage", () => {
  let local: MemoryStorage;
  let session: MemoryStorage;

  beforeEach(() => {
    local = new MemoryStorage();
    session = new MemoryStorage();
    (globalThis as { localStorage?: Storage; sessionStorage?: Storage; window?: unknown }).localStorage =
      local;
    (globalThis as { sessionStorage?: Storage }).sessionStorage = session;
    (globalThis as { window?: unknown }).window = globalThis;
    resetLocalAgentTokenMemory();
    delete (globalThis as { nexoraElectron?: unknown }).nexoraElectron;
    delete (globalThis as { nexora?: unknown }).nexora;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saveLocalAgentSettings never writes token into localStorage", () => {
    saveLocalAgentSettings({
      baseUrl: "http://127.0.0.1:47890/",
      token: "super-secret-token",
    });
    const raw = local.getItem("nexora.desktop.localAgent.v1");
    expect(raw).toBeTruthy();
    expect(raw).not.toContain("super-secret-token");
    expect(raw).not.toContain('"token"');
    const parsed = JSON.parse(raw!);
    expect(parsed.baseUrl).toBe("http://127.0.0.1:47890");
    expect(parsed.token).toBeUndefined();

    const publicJson = serializeLocalAgentPublicSettings({
      baseUrl: "http://127.0.0.1:47890",
      token: "should-not-appear",
    });
    expect(publicJson).not.toContain("should-not-appear");
    expect(publicJson).not.toContain("token");
  });

  it("strips legacy token field when reading localStorage", () => {
    local.setItem(
      "nexora.desktop.localAgent.v1",
      JSON.stringify({ baseUrl: "http://127.0.0.1:47890", token: "legacy-leaked" })
    );
    const loaded = loadLocalAgentSettings();
    expect(loaded.baseUrl).toBe("http://127.0.0.1:47890");
    // legacy token must not be re-hydrated from localStorage
    expect(loaded.token).not.toBe("legacy-leaked");
    const after = JSON.parse(local.getItem("nexora.desktop.localAgent.v1")!);
    expect(after.token).toBeUndefined();
  });

  it("browser fallback stores token in sessionStorage / memory only", async () => {
    saveLocalAgentSettings({
      baseUrl: DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
      token: "session-only-token",
    });
    const backend = await persistTokenSecurely("session-only-token");
    expect(["session", "memory"]).toContain(backend);
    expect(local.getItem("nexora.desktop.localAgent.v1")).not.toContain("session-only-token");
    expect(session.getItem("nexora.desktop.localAgent.token.session") === "session-only-token" || backend === "memory").toBe(
      true
    );
  });

  it("uses Electron secrets bridge (safeStorage IPC) when available", async () => {
    const store = new Map<string, string>();
    const secrets = {
      isAvailable: vi.fn(async () => true),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      delete: vi.fn(async (key: string) => {
        store.delete(key);
      }),
    };
    (globalThis as { nexoraElectron?: unknown }).nexoraElectron = {
      isElectron: true,
      secrets,
    };

    const backend = await persistTokenSecurely("electron-secret");
    expect(backend).toBe("safeStorage");
    expect(secrets.set).toHaveBeenCalledWith(TOKEN_SECRET_KEY, "electron-secret");
    expect(local.getItem("nexora.desktop.localAgent.v1") ?? "").not.toContain("electron-secret");

    const hydrated = await hydrateLocalAgentToken();
    expect(hydrated).toBe("electron-secret");
    expect(secrets.get).toHaveBeenCalledWith(TOKEN_SECRET_KEY);
  });
});

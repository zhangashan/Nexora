import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { __resetMemoryFs } from "../src/shims/nodeFsPromises.js";
import {
  bootstrapPluginManager,
  createSamplePluginManifest,
  getDesktopPluginManager,
  persistPluginMirror,
  resetDesktopPluginManager,
} from "../src/services/pluginManagerService.js";
import { createDesktopJtagController } from "../src/services/jtagDebugService.js";
import {
  DEFAULT_LOCAL_AGENT_SETTINGS,
  createLocalAgentClient,
  loadLocalAgentSettings,
  resetLocalAgentTokenMemory,
  saveLocalAgentSettings,
  testLocalAgentHealth,
} from "../src/services/localAgentService.js";
import { useLayoutStore } from "../src/stores/layoutStore.js";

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

describe("@nexora/desktop Phase 4B extensions", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = storage;
    __resetMemoryFs();
    resetDesktopPluginManager();
    resetLocalAgentTokenMemory();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("PluginPackageManager bridge", () => {
    it("installs sample manifest, toggles enable/disable, and uninstalls", async () => {
      await bootstrapPluginManager();
      const mgr = getDesktopPluginManager();
      expect(mgr.listInstalled()).toHaveLength(0);

      const sample = createSamplePluginManifest();
      const validation = await mgr.validatePackage(sample);
      expect(validation.ok).toBe(true);

      const installed = await mgr.installFromManifest(sample);
      expect(installed.manifest.id).toBe(sample.id);
      expect(installed.enabled).toBe(true);
      expect(installed.manifest.permissions).toContain("ui:register");

      await persistPluginMirror(mgr);
      expect(storage.getItem("nexora.desktop.plugins.v1")).toContain(sample.id);

      await mgr.disable(sample.id);
      expect(mgr.listInstalled()[0]?.enabled).toBe(false);
      await mgr.enable(sample.id);
      expect(mgr.listInstalled()[0]?.enabled).toBe(true);

      await mgr.uninstall(sample.id);
      expect(mgr.listInstalled()).toHaveLength(0);
      await persistPluginMirror(mgr);
    });

    it("rejects invalid JSON-shaped manifests with validation feedback", async () => {
      const mgr = getDesktopPluginManager();
      const bad = {
        ...createSamplePluginManifest(),
        id: "",
        version: "not-a-semver",
        permissions: ["shell:exec"],
      };
      const validation = await mgr.validatePackage(bad as ReturnType<typeof createSamplePluginManifest>);
      expect(validation.ok).toBe(false);
      expect(validation.issues.length).toBeGreaterThan(0);
    });

    it("layout store accepts extensions / jtag tabs", () => {
      const layout = useLayoutStore();
      layout.centerView = "extensions";
      layout.leftTab = "extensions";
      layout.bottomTab = "jtag";
      expect(layout.centerView).toBe("extensions");
      expect(layout.leftTab).toBe("extensions");
      expect(layout.bottomTab).toBe("jtag");
    });
  });

  describe("JTAG / GDB-MI simulation controller", () => {
    it("connects, manages breakpoints, and runs execution controls", async () => {
      const ctl = createDesktopJtagController();
      expect(ctl.mode).toBe("simulated");
      expect(ctl.getState()).toBe("disconnected");

      await ctl.connect({ elfPath: "build/app.elf" });
      expect(ctl.getState()).toBe("halted");

      const bp = await ctl.session.setBreakpoint("main/app_main.c", 42);
      expect(bp.file).toContain("app_main");
      expect(bp.line).toBe(42);

      const list = await ctl.session.listBreakpoints();
      expect(list.some((b) => b.id === bp.id)).toBe(true);

      await ctl.session.continueExecution();
      // simulation eventually stops on breakpoint
      await new Promise((r) => setTimeout(r, 30));
      expect(["running", "halted"]).toContain(ctl.getState());

      await ctl.session.halt();
      await new Promise((r) => setTimeout(r, 30));
      expect(ctl.getState()).toBe("halted");

      await ctl.session.stepOver();
      await new Promise((r) => setTimeout(r, 30));

      await ctl.session.stepInto();
      await new Promise((r) => setTimeout(r, 30));

      await ctl.stepOut();
      await new Promise((r) => setTimeout(r, 30));

      await ctl.reset();
      await new Promise((r) => setTimeout(r, 30));

      const frames = await ctl.session.getStackFrames(0, 10);
      expect(frames.length).toBeGreaterThan(0);

      const regs = await ctl.session.readRegisters();
      expect(regs.length).toBeGreaterThan(0);
      expect(regs[0]?.name).toBeTruthy();

      await ctl.session.removeBreakpoint(bp.id);
      expect(await ctl.session.listBreakpoints()).toHaveLength(0);

      await ctl.disconnect();
      expect(ctl.getState()).toBe("disconnected");
    });
  });

  describe("Local Agent bridge client wiring", () => {
    it("persists base URL and keeps token out of localStorage", () => {
      saveLocalAgentSettings({
        baseUrl: "http://127.0.0.1:47890/",
        token: "secret-token",
      });
      const loaded = loadLocalAgentSettings();
      expect(loaded.baseUrl).toBe("http://127.0.0.1:47890");
      expect(loaded.token).toBe("secret-token"); // session/memory
      const raw = storage.getItem("nexora.desktop.localAgent.v1");
      expect(raw).toBeTruthy();
      expect(raw!).not.toContain("secret-token");
      expect(raw!).not.toContain('"token"');
      expect(DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl).toContain("127.0.0.1");
    });

    it("createLocalAgentClient uses persisted settings", () => {
      saveLocalAgentSettings({ baseUrl: "http://127.0.0.1:49999", token: "t1" });
      const client = createLocalAgentClient();
      expect(client).toBeTruthy();
    });

    it("testLocalAgentHealth reports success with latency and capabilities", async () => {
      const healthPayload = {
        ok: true as const,
        status: "ok" as const,
        version: "0.1.0-test",
        uptimeMs: 1234,
        capabilities: ["build", "flash", "serial"],
        sseClients: 0,
      };
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => healthPayload,
      }));
      vi.stubGlobal("fetch", fetchMock);

      const result = await testLocalAgentHealth({
        baseUrl: "http://127.0.0.1:47890",
        token: "tok",
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.health.version).toBe("0.1.0-test");
        expect(result.health.capabilities).toContain("build");
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      }
      expect(fetchMock).toHaveBeenCalled();
      const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
      expect(url).toContain("/health");
    });

    it("testLocalAgentHealth reports network / HTTP errors cleanly", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("connect ECONNREFUSED");
        })
      );
      const result = await testLocalAgentHealth({
        baseUrl: "http://127.0.0.1:1",
        token: "",
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/ECONNREFUSED|连接本地 Agent/);
        expect(result.code).toBe("NETWORK_ERROR");
      }
    });
  });
});

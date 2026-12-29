import type { AiProviderProfile, DebugSessionState } from "@nexora/core-model";
import type { AccountSession } from "./account.js";
import { HostError, type HostErrorCode } from "./common.js";
import type { DeviceInfo } from "./device.js";
import { createHostClient, invokeService, type HostClient, type HostDomain, type HostEventName, type HostEvents, type HostServices } from "./host.js";
import type { NexoraProjectV2 } from "./model.js";
import type { PluginInfo } from "./plugins.js";
import type { ProjectHandle, RecentProject } from "./project.js";
import type { ToolchainJobKind } from "./toolchain.js";

export interface MockHostOptions {
  /** 每步模拟耗时，默认 200ms；测试传 0 */
  stepMs?: number;
  /** open/importLegacy 返回的示例项目 */
  sampleProject?: NexoraProjectV2;
  toolchainAvailable?: boolean;
  /** 让指定任务失败，用于演示失败态 */
  failJobs?: ToolchainJobKind[];
  devices?: DeviceInfo[];
  /** false 时不预置 AI 模型，用于演示配置引导 */
  aiConfigured?: boolean;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const fail = (code: HostErrorCode, msg: string): never => { throw new HostError(code, msg); };
const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const now = () => new Date().toISOString();

/** 仅用于开发与测试。所有结果带 simulated 标记，产品路径不得静默回退到这里。 */
export function createMockHostClient(options: MockHostOptions = {}): HostClient {
  const stepMs = options.stepMs ?? 200;
  let seq = 0;
  const nextId = (p: string) => p + "_" + ++seq;
  const listeners = new Set<(e: HostEventName, p: unknown) => void>();
  const emit = <E extends HostEventName>(e: E, p: HostEvents[E]) => { for (const l of [...listeners]) l(e, clone(p)); };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void) => {
    const t = setTimeout(() => { timers.delete(t); fn(); }, stepMs);
    timers.add(t);
  };

  /* project */
  const saved = new Map<string, { handle: ProjectHandle; project: NexoraProjectV2; openedAt: string }>();
  const store = (project: NexoraProjectV2, handleId = nextId("handle")) => {
    const handle = { handleId, displayName: project.meta.name + ".nexora" };
    saved.set(handleId, { handle, project: clone(project), openedAt: now() });
    return handle;
  };
  const opened = (project: NexoraProjectV2, migrated: boolean) => ({ handle: store(project), project: clone(project), migrated, diagnostics: [] });

  /* toolchain */
  let available = options.toolchainAvailable ?? true;
  const jobs = new Map<string, { kind: ToolchainJobKind; status: string; cancel: () => void }>();
  const runJob = (kind: ToolchainJobKind, lines: string[], onOk?: () => void) => {
    if ([...jobs.values()].some((j) => j.status === "running")) fail("BUSY", "已有任务正在进行");
    const jobId = nextId("job");
    const start = Date.now();
    const shouldFail = options.failJobs?.includes(kind) ?? false;
    const finish = (status: "success" | "failed" | "cancelled") => {
      job.status = status;
      if (status === "success") onOk?.();
      emit("toolchain.done", {
        jobId, kind, status, durationMs: Date.now() - start, simulated: true,
        diagnostics: status === "failed" ? [{ code: "MOCK_FAILURE", severity: "error", message: "[模拟] 任务失败" }] : [],
        ...(status === "success" && kind === "build" ? { flashUsedBytes: 812000, ramUsedBytes: 96000 } : {}),
      });
    };
    const job = { kind, status: "running", cancel: () => finish("cancelled") };
    jobs.set(jobId, job);
    const step = (i: number) => later(() => {
      if (job.status !== "running") return;
      if (i >= lines.length) return finish("success");
      if (shouldFail && i === lines.length - 1) {
        emit("toolchain.log", { jobId, kind, stream: "stderr", line: "[模拟] error: 任务失败", timestamp: Date.now() });
        return finish("failed");
      }
      emit("toolchain.log", { jobId, kind, stream: "stdout", line: "[模拟] " + lines[i], timestamp: Date.now() });
      emit("toolchain.progress", { jobId, kind, percent: Math.round(((i + 1) / lines.length) * 100), message: lines[i] });
      step(i + 1);
    });
    step(0);
    return { jobId };
  };
  const requireToolchain = () => { if (!available) fail("TOOLCHAIN_MISSING", "未安装 ESP-IDF 工具链"); };

  /* device */
  const devices: DeviceInfo[] = clone(options.devices ?? [
    { port: "MOCK0", label: "[模拟] ESP32-S3 USB", vendorId: "303a", productId: "1001", connectionKind: "esp32s3_native_usb", isEsp32S3Likely: true, leasedBy: null },
  ]);
  const dev = (port: string) => devices.find((d) => d.port === port) ?? fail("DEVICE_MISSING", "未找到设备 " + port);
  const lease = (port: string, owner: DeviceInfo["leasedBy"]) => {
    const d = dev(port);
    if (owner && d.leasedBy) fail("PORT_BUSY", "串口已被占用");
    d.leasedBy = owner;
    emit("device.changed", { devices });
  };
  const requireOpen = (port: string) => { if (dev(port).leasedBy !== "monitor") fail("INVALID_ARGUMENT", "串口未打开"); };
  const sendData = (port: string, text: string) =>
    emit("device.data", { port, text, base64: toBase64(new TextEncoder().encode(text)), timestamp: Date.now() });

  /* debug */
  const idle: DebugSessionState = { connected: false, port: null, protocolVersion: 1, versionMatched: false, syncMode: "normal_run" };
  let dbg = { ...idle };
  let dbgProject: NexoraProjectV2 | null = null;
  const requireDbg = () => { if (!dbg.connected) fail("INVALID_ARGUMENT", "调试未连接"); };
  const jtag = async () => { requireDbg(); emit("debug.event", { kind: "log", level: "info", message: "[模拟] JTAG 操作", timestamp: Date.now() }); };

  /* ai */
  const profiles = new Map<string, AiProviderProfile>();
  if (options.aiConfigured ?? true) {
    profiles.set("ai_profile_mock", {
      id: "ai_profile_mock", name: "[模拟] 本地模型", protocol: "ollama", baseUrl: "http://localhost:11434",
      model: "mock", isDefault: true, hasApiKey: false,
      inference: { temperature: 0.2, maxTokens: 4096, topP: 0.95, timeoutMs: 60000 }, createdAt: now(), updatedAt: now(),
    });
  }
  const keys = new Set<string>();
  const profile = (id: string) => profiles.get(id) ?? fail("AI_NOT_CONFIGURED", "未配置 AI 模型");
  const chats = new Map<string, () => void>();

  /* account */
  const users = new Map<string, { password: string; session: AccountSession }>();
  let session: AccountSession | null = null;
  const requireSession = () => session ?? fail("UNAUTHORIZED", "请先登录");

  /* plugins */
  const plugins = new Map<string, PluginInfo>();
  const plugin = (id: string) => plugins.get(id) ?? fail("NOT_FOUND", "插件不存在");

  const impl: HostServices = {
    project: {
      open: async (req) => {
        if (req?.recentId) {
          const s = saved.get(req.recentId) ?? fail("NOT_FOUND", "项目不存在");
          return { handle: s.handle, project: s.project, migrated: false, diagnostics: [] };
        }
        return options.sampleProject ? opened(options.sampleProject, false) : null;
      },
      save: async ({ handleId, project }) => {
        if (handleId && !saved.has(handleId)) fail("NOT_FOUND", "项目句柄无效");
        return store(project, handleId);
      },
      saveAs: async ({ project }) => store(project),
      listRecent: async () => [...saved.values()].map((s): RecentProject => ({ recentId: s.handle.handleId, displayName: s.handle.displayName, openedAt: s.openedAt })),
      importLegacy: async () => (options.sampleProject ? opened(options.sampleProject, true) : null),
      exportFirmwareProject: async ({ project }) => ({ displayName: project.meta.name + "-firmware" }),
    },
    toolchain: {
      detect: async () => ({ available, supported: available, esptoolAvailable: available, simulated: true, ...(available ? { espIdfVersion: "5.5.7", location: "[模拟]" } : {}) }),
      install: async () => runJob("install", ["下载 ESP-IDF", "安装工具链", "校验环境"], () => { available = true; }),
      generate: async ({ project }) => ({ ok: true, diagnostics: [], files: [{ path: "main/app_main.c", content: "/* [模拟] " + project.meta.name.replace(/\*\//g, "") + " */\nvoid app_main(void) {}\n" }] }),
      build: async () => { requireToolchain(); return runJob("build", ["生成代码", "配置 CMake", "编译 nexora_ui", "链接固件", "编译完成"]); },
      cancel: async ({ jobId }) => {
        const j = jobs.get(jobId);
        if (!j || j.status !== "running") return { cancelled: false };
        j.cancel();
        return { cancelled: true };
      },
      flash: async ({ buildJobId, port }) => {
        requireToolchain();
        dev(port);
        const j = jobs.get(buildJobId);
        if (!j || j.kind !== "build" || j.status !== "success") fail("INVALID_ARGUMENT", "请先完成编译");
        return runJob("flash", ["连接设备", "写入 bootloader", "写入应用", "校验", "烧录完成"]);
      },
    },
    device: {
      list: async () => devices,
      open: async ({ port, baudRate }) => { lease(port, "monitor"); later(() => sendData(port, "[模拟] 设备已启动\n")); return { port, baudRate }; },
      close: async ({ port }) => { requireOpen(port); lease(port, null); },
      write: async ({ port, text, base64 }) => {
        requireOpen(port);
        const bytes = base64 !== undefined ? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) : new TextEncoder().encode(text ?? "");
        later(() => emit("device.data", { port, base64: toBase64(bytes), text: new TextDecoder().decode(bytes), timestamp: Date.now() }));
        return { bytesWritten: bytes.length };
      },
      setSignals: async ({ port }) => { requireOpen(port); },
    },
    debug: {
      connect: async ({ port, project }) => {
        lease(port, "live_debug");
        dbgProject = project;
        dbg = { ...idle, connected: true, port, firmwareVersion: "mock", versionMatched: true };
        emit("debug.event", { kind: "session", state: dbg, timestamp: Date.now() });
        return dbg;
      },
      disconnect: async () => {
        if (dbg.port) lease(dbg.port, null);
        dbg = { ...idle };
        emit("debug.event", { kind: "session", state: dbg, timestamp: Date.now() });
      },
      sync: async (req) => {
        requireDbg();
        if (req.kind === "mode") { dbg = { ...dbg, syncMode: req.mode }; emit("debug.event", { kind: "session", state: dbg, timestamp: Date.now() }); }
        if (req.kind === "variable") emit("debug.event", { kind: "variable", variableId: req.variableId, value: req.value, timestamp: Date.now() });
      },
      watch: async ({ variableIds }) => {
        requireDbg();
        for (const v of dbgProject?.logic.variables ?? []) {
          if (variableIds.includes(v.id)) emit("debug.event", { kind: "variable", variableId: v.id, value: v.initialValue, timestamp: Date.now() });
        }
      },
      jtag: { start: async () => { await jtag(); return { running: true }; }, stop: jtag, halt: jtag, resume: jtag, step: jtag },
    },
    ai: {
      profiles: {
        list: async () => [...profiles.values()].map((p) => ({ ...p, hasApiKey: keys.has(p.id) })),
        save: async ({ profile: p }) => { profiles.set(p.id, clone(p)); return { ...p, hasApiKey: keys.has(p.id) }; },
        remove: async ({ profileId }) => { profiles.delete(profileId); keys.delete(profileId); },
      },
      setKey: async ({ profileId }) => { profile(profileId); keys.add(profileId); },
      hasKey: async ({ profileId }) => keys.has(profileId),
      deleteKey: async ({ profileId }) => { keys.delete(profileId); },
      test: async ({ profileId }) => ({ profileId, ok: true, latencyMs: stepMs, resolvedModel: profile(profileId).model, testedAt: now() }),
      chat: async ({ profileId, project }) => {
        profile(profileId);
        const requestId = nextId("chat");
        const page = project?.ui.pages[0];
        const parts = ["[模拟] 收到。", page ? "我建议在「" + page.name + "」添加一段文字。" : "这是一条模拟回复。"];
        chats.set(requestId, () => { chats.delete(requestId); emit("ai.done", { requestId, status: "aborted" }); });
        const step = (i: number) => later(() => {
          if (!chats.has(requestId)) return;
          if (i < parts.length) { emit("ai.chunk", { requestId, delta: parts[i] }); return step(i + 1); }
          chats.delete(requestId);
          emit("ai.done", {
            requestId, status: "done",
            message: { id: nextId("msg"), role: "assistant", content: parts.join(""), createdAt: now() },
            ...(page ? { proposedPatch: {
              id: `patch_mock_${seq}` as const, title: "[模拟] 添加文字", source: "ai" as const, createdAt: now(),
              actions: [{ type: "ui.add_widget" as const, pageId: page.id, widget: {
                id: `widget_mock_${seq}` as const, pageId: page.id, name: "模拟文字", type: "label" as const,
                x: 20, y: 280, width: 200, height: 24, zIndex: 10, visible: true, locked: false, disabled: false,
                style: { textColor: "#FFFFFF", fontSize: 14 }, props: { text: "Hello Nexora" }, bindings: [], assetRefs: [],
              } }],
            } } : {}),
          });
        });
        step(0);
        return { requestId };
      },
      abort: async ({ requestId }) => { chats.get(requestId)?.(); },
    },
    account: {
      register: async ({ username, password, displayName }) => {
        if (!username || !password) fail("INVALID_ARGUMENT", "用户名和密码不能为空");
        if (users.has(username)) fail("INVALID_ARGUMENT", "用户名已存在");
        session = { userId: nextId("user"), username, displayName: displayName || username, kind: "local" };
        users.set(username, { password, session });
        return session;
      },
      login: async ({ username, password }) => {
        const u = users.get(username);
        if (!u || u.password !== password) return fail("UNAUTHORIZED", "用户名或密码错误");
        return (session = u.session);
      },
      logout: async () => { session = null; },
      current: async () => session,
      updateProfile: async ({ displayName, avatarDataUrl }) => {
        const s = { ...requireSession() };
        if (displayName !== undefined) s.displayName = displayName;
        if (avatarDataUrl === null) delete s.avatarDataUrl; else if (avatarDataUrl !== undefined) s.avatarDataUrl = avatarDataUrl;
        users.get(s.username)!.session = s;
        return (session = s);
      },
      changePassword: async ({ oldPassword, newPassword }) => {
        const u = users.get(requireSession().username)!;
        if (u.password !== oldPassword) fail("UNAUTHORIZED", "原密码错误");
        u.password = newPassword;
      },
    },
    plugins: {
      list: async () => [...plugins.values()],
      install: async (req) => {
        const id = req.source === "remote" ? req.pluginId : nextId("plugin_mock");
        const p = { id, name: "[模拟] " + id, version: "1.0.0", enabled: true, permissions: req.approvedPermissions ?? [] };
        plugins.set(id, p);
        return p;
      },
      enable: async ({ id }) => Object.assign(plugin(id), { enabled: true }),
      disable: async ({ id }) => Object.assign(plugin(id), { enabled: false }),
      remove: async ({ id }) => { plugin(id); plugins.delete(id); },
    },
  };

  return createHostClient({
    kind: "mock",
    isAvailable: () => true,
    invoke: (domain: HostDomain, method: string, req?: unknown) => invokeService(impl[domain], method, clone(req)).then(clone),
    subscribe: (l) => { listeners.add(l); return () => void listeners.delete(l); },
    dispose: () => { for (const t of timers) clearTimeout(t); timers.clear(); listeners.clear(); },
  });
}


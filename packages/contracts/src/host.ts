import type { AccountHostService } from "./account.js";
import type { AiEvents, AiHostService } from "./ai.js";
import { HostError, type HostErrorInfo, type Unsubscribe } from "./common.js";
import type { DebugEvents, DebugHostService } from "./debug.js";
import type { DeviceEvents, DeviceHostService, PortLeaseService } from "./device.js";
import type { PluginsHostService } from "./plugins.js";
import type { ProjectService } from "./project.js";
import type { ToolchainEvents, ToolchainHostService } from "./toolchain.js";

export interface HostServices {
  project: ProjectService;
  toolchain: ToolchainHostService;
  device: DeviceHostService;
  debug: DebugHostService;
  ai: AiHostService;
  account: AccountHostService;
  plugins: PluginsHostService;
}
export type HostDomain = keyof HostServices;
export interface HostEvents extends ToolchainEvents, DeviceEvents, DebugEvents, AiEvents {}
export type HostEventName = keyof HostEvents;

/** 方法白名单。传输层只接受这里列出的方法。 */
export const HOST_METHODS = {
  project: ["open", "save", "saveAs", "listRecent", "importLegacy", "exportFirmwareProject"],
  toolchain: ["detect", "install", "generate", "build", "cancel", "flash"],
  device: ["list", "open", "close", "write", "setSignals"],
  debug: ["connect", "disconnect", "sync", "watch", "jtag.start", "jtag.stop", "jtag.halt", "jtag.resume", "jtag.step"],
  ai: ["profiles.list", "profiles.save", "profiles.remove", "setKey", "hasKey", "deleteKey", "test", "chat", "abort"],
  account: ["login", "register", "logout", "current", "updateProfile", "changePassword"],
  plugins: ["list", "install", "enable", "disable", "remove"],
} as const satisfies Record<HostDomain, readonly string[]>;

export const HOST_EVENTS: readonly HostEventName[] = [
  "toolchain.log", "toolchain.progress", "toolchain.done",
  "device.data", "device.changed", "debug.event", "ai.chunk", "ai.done",
];

export type HostTransportKind = "ipc" | "http" | "mock" | "none";

/** 前端统一入口：host.toolchain.build(req)、host.on("toolchain.log", fn)。 */
export interface HostClient extends HostServices {
  readonly kind: HostTransportKind;
  /** true 表示结果为模拟，界面必须标明 */
  readonly simulated: boolean;
  isAvailable(): boolean;
  on<E extends HostEventName>(event: E, listener: (payload: HostEvents[E]) => void): Unsubscribe;
  dispose(): void;
}

export type HostResponse = { ok: true; result?: unknown } | { ok: false; error: HostErrorInfo };

/** IPC 与 HTTP 各自实现此接口。method 形如 "build" 或 "jtag.start"。 */
export interface HostTransport {
  readonly kind: HostTransportKind;
  isAvailable(): boolean;
  invoke(domain: HostDomain, method: string, req?: unknown): Promise<HostResponse>;
  subscribe(listener: (event: HostEventName, payload: unknown) => void): Unsubscribe;
  dispose(): void;
}

/** preload 暴露在 window.nexoraHost 上的桥。 */
export const HOST_IPC_CHANNELS = { invoke: "nexora:host:invoke", event: "nexora:host:event" } as const;
export interface HostIpcBridge {
  invoke(domain: HostDomain, method: string, req?: unknown): Promise<HostResponse>;
  onEvent(listener: (event: HostEventName, payload: unknown) => void): Unsubscribe;
}

export function createHostClient(transport: HostTransport): HostClient {
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const off = transport.subscribe((event, payload) => {
    for (const l of [...(listeners.get(event) ?? [])]) l(payload);
  });
  const client: Record<string, unknown> = {
    kind: transport.kind,
    simulated: transport.kind === "mock",
    isAvailable: () => transport.isAvailable(),
    on: (event: string, l: (p: unknown) => void) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set);
      set.add(l);
      return () => void set.delete(l);
    },
    dispose: () => { off(); listeners.clear(); transport.dispose(); },
  };
  for (const domain of Object.keys(HOST_METHODS) as HostDomain[]) {
    const svc: Record<string, unknown> = {};
    for (const method of HOST_METHODS[domain]) {
      const call = async (req?: unknown) => {
        const res = await transport.invoke(domain, method, req);
        if (!res.ok) throw new HostError(res.error.code, res.error.message, res.error.diagnostics);
        return res.result;
      };
      const [a, b] = method.split(".");
      if (b) ((svc[a] ??= {}) as Record<string, unknown>)[b] = call;
      else svc[a] = call;
    }
    client[domain] = svc;
  }
  return client as unknown as HostClient;
}

/* ---------- host-service 服务端注册契约 ---------- */

/** 由外壳（Electron）提供的原生文件对话框。 */
export interface FileDialogService {
  pickOpen(): Promise<string | null>;
  pickSave(suggestedName: string): Promise<string | null>;
}

export interface SecretStore {
  get(ref: string): Promise<string | null>;
  set(ref: string, value: string): Promise<void>;
  delete(ref: string): Promise<void>;
  /** false 表示仅内存保存，重启后丢失 */
  readonly persistent?: boolean;
}

/** 用户数据目录下的 JSON 存储，不进 .nexora。key "ai/profiles" 对应 <dataDir>/store/ai/profiles.json。 */
export interface DataStore {
  read<T = unknown>(key: string): Promise<T | null>;
  write(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export const DATA_STORE_KEYS = {
  aiProfiles: "ai/profiles",
  aiSessions: (projectId: string) => "ai/sessions/" + (projectId.replace(/[^A-Za-z0-9_-]/g, "_") || "_"),
} as const;

export interface HostInternalServices {
  fileDialog: FileDialogService;
  portLease: PortLeaseService;
  secretStore: SecretStore;
  dataStore: DataStore;
}

export interface HostRegistrar {
  /** 注册本域实现；未提供的方法返回 NOT_IMPLEMENTED。 */
  provide<D extends HostDomain>(domain: D, impl: Partial<HostServices[D]>): void;
  emit<E extends HostEventName>(event: E, payload: HostEvents[E]): void;
  provideInternal<K extends keyof HostInternalServices>(key: K, impl: HostInternalServices[K]): void;
  /** 调用时再取，避免依赖注册顺序；未提供则抛 NOT_IMPLEMENTED。 */
  getInternal<K extends keyof HostInternalServices>(key: K): HostInternalServices[K];
  onDispose(fn: () => void | Promise<void>): void;
  readonly paths: { dataDir: string; buildCacheDir: string };
}

/** packages/host-service/src/<域>/index.ts 必须导出 register。 */
export type RegisterHostDomain = (host: HostRegistrar) => void | Promise<void>;

/** 把一次调用分发到服务对象，并把异常转成可序列化错误。 */
export async function invokeService(service: object | undefined, method: string, req: unknown): Promise<HostResponse> {
  let fn: unknown = service;
  for (const part of method.split(".")) {
    fn = fn && Object.prototype.hasOwnProperty.call(fn, part) ? (fn as Record<string, unknown>)[part] : undefined;
  }
  if (typeof fn !== "function") return { ok: false, error: { code: "NOT_IMPLEMENTED", message: "该功能尚未实现：" + method } };
  try {
    const result = await (fn as (r: unknown) => Promise<unknown>)(req);
    return { ok: true, result: result };
  } catch (e) {
    if (e instanceof HostError) return { ok: false, error: { code: e.code, message: e.message, ...(e.diagnostics ? { diagnostics: e.diagnostics } : {}) } };
    return { ok: false, error: { code: "INTERNAL", message: "本地服务内部错误" } };
  }
}

export function createIpcTransport(bridge: HostIpcBridge): HostTransport {
  return { kind: "ipc", isAvailable: () => true, invoke: (d, m, r) => bridge.invoke(d, m, r), subscribe: (l) => bridge.onEvent(l), dispose: () => {} };
}

export function createUnavailableTransport(): HostTransport {
  return {
    kind: "none", isAvailable: () => false,
    invoke: async () => ({ ok: false, error: { code: "HOST_UNAVAILABLE", message: "未连接本地服务" } }),
    subscribe: () => () => {}, dispose: () => {},
  };
}

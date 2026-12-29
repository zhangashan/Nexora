import { HOST_METHODS, HostError, invokeService, type HostDomain, type HostEventName, type HostInternalServices, type HostRegistrar, type HostResponse, type RegisterHostDomain, type SecretStore, type Unsubscribe } from "@nexora/contracts";
import { createDefaultPortLease, registerDefaultInternals } from "./internal.js";
import { register as project } from "./project/index.js";
import { register as toolchain } from "./toolchain/index.js";
import { register as device } from "./device/index.js";
import { register as debug } from "./debug/index.js";
import { register as ai } from "./ai/index.js";
import { register as account } from "./account/index.js";
import { register as plugins } from "./plugins/index.js";

export * from "./internal.js";

export const DEFAULT_DOMAINS: RegisterHostDomain[] = [project, toolchain, device, debug, ai, account, plugins];

export interface HostService {
  invoke(domain: HostDomain, method: string, req?: unknown): Promise<HostResponse>;
  subscribe(listener: (event: HostEventName, payload: unknown) => void): Unsubscribe;
  dispose(): Promise<void>;
}

export async function createHostService(paths: HostRegistrar["paths"], domains: RegisterHostDomain[] = DEFAULT_DOMAINS, options: { secretStore?: SecretStore } = {}): Promise<HostService> {
  const services = new Map<HostDomain, object>();
  const internal = new Map<string, unknown>();
  const listeners = new Set<(e: HostEventName, p: unknown) => void>();
  const disposers: Array<() => void | Promise<void>> = [];
  const registrar: HostRegistrar = {
    paths,
    provide: (d, impl) => { services.set(d, impl); },
    emit: (e, p) => { for (const l of listeners) l(e, p); },
    provideInternal: (k, impl) => {
      // 旧式 portLease 适配器补上完整锁接口
      internal.set(k, k === "portLease" && !(impl as { lock?: unknown }).lock ? { ...impl, lock: createDefaultPortLease().lock } : impl);
    },
    getInternal: <K extends keyof HostInternalServices>(k: K) => {
      if (!internal.has(k)) throw new HostError("NOT_IMPLEMENTED", "内部服务未提供：" + k);
      return internal.get(k) as HostInternalServices[K];
    },
    onDispose: (fn) => { disposers.push(fn); },
  };
  registerDefaultInternals(registrar, options.secretStore);
  for (const register of domains) await register(registrar);
  return {
    invoke: async (domain, method, req) => {
      const allowed: readonly string[] = Object.prototype.hasOwnProperty.call(HOST_METHODS, domain) ? HOST_METHODS[domain] : [];
      if (!allowed.includes(method)) return { ok: false, error: { code: "INVALID_ARGUMENT", message: "未知的服务方法" } };
      return invokeService(services.get(domain), method, req);
    },
    subscribe: (l) => { listeners.add(l); return () => void listeners.delete(l); },
    dispose: async () => { for (const fn of disposers.reverse()) await fn(); listeners.clear(); },
  };
}

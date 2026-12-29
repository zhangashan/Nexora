import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { HostError, type DataStore, type HostRegistrar, type PortLeaseService, type SecretStore } from "@nexora/contracts";
import { createPortLeaseServiceAdapter, getSharedSerialPortLock } from "@nexora/device-service";

async function atomicWrite(file: string, data: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try { await writeFile(tmp, data, { mode: 0o600 }); await rename(tmp, file); } catch (e) { await rm(tmp, { force: true }); throw e; }
}
async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
}

export function createMemorySecretStore(): SecretStore {
  const m = new Map<string, string>();
  return { persistent: false, get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k) };
}

export interface SecretCipher { encrypt(plain: string): Uint8Array; decrypt(data: Uint8Array): string }

/** 只落盘密文。 */
export function createEncryptedSecretStore(file: string, cipher: SecretCipher): SecretStore {
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
  const load = async () => new Map(Object.entries(await readJson<Record<string, string>>(file, {})));
  const save = (m: Map<string, string>) => atomicWrite(file, JSON.stringify(Object.fromEntries(m)));
  return {
    persistent: true,
    get: (k) => serial(async () => { const v = (await load()).get(k); return v === undefined ? null : cipher.decrypt(Buffer.from(v, "base64")); }),
    set: (k, v) => serial(async () => { const m = await load(); m.set(k, Buffer.from(cipher.encrypt(v)).toString("base64")); await save(m); }),
    delete: (k) => serial(async () => { const m = await load(); if (m.delete(k)) await save(m); }),
  };
}

export function createFileDataStore(root: string): DataStore {
  const file = (key: string) => {
    if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(key)) throw new HostError("INVALID_ARGUMENT", "非法存储键");
    return path.join(root, ...key.split("/")) + ".json";
  };
  return {
    read: async <T>(key: string) => readJson<T | null>(file(key), null),
    write: async (key, value) => atomicWrite(file(key), JSON.stringify(value, null, 2)),
    remove: async (key) => rm(file(key), { force: true }),
  };
}

export function createDefaultPortLease(): PortLeaseService {
  const lock = getSharedSerialPortLock();
  return { ...createPortLeaseServiceAdapter(lock), lock };
}

/** 在各域之前注册的默认内部服务，域可以覆盖。 */
export function registerDefaultInternals(host: HostRegistrar, secrets?: SecretStore) {
  host.provideInternal("portLease", createDefaultPortLease());
  host.provideInternal("secretStore", secrets ?? createMemorySecretStore());
  host.provideInternal("dataStore", createFileDataStore(path.join(host.paths.dataDir, "store")));
}

import { contextBridge, ipcRenderer } from "electron";
import type { NexoraElectronApi, NexoraIpcChannel, NexoraIpcChannelMap } from "@nexora/core-model";
import {
  assertAllowedEventChannel,
  DESKTOP_INVOKE_CHANNELS,
  isAllowedInvokeChannel,
} from "./security.js";

const ALLOWED_CHANNELS = new Set<string>(DESKTOP_INVOKE_CHANNELS);

export type DesktopSecretsApi = {
  isAvailable: () => Promise<boolean>;
  set: (key: string, value: string) => Promise<void>;
  get: (key: string) => Promise<string | null>;
  delete: (key: string) => Promise<void>;
};

const secretsApi: DesktopSecretsApi = {
  async isAvailable() {
    const res = (await ipcRenderer.invoke("secrets:isAvailable")) as { available: boolean };
    return Boolean(res?.available);
  },
  async set(key: string, value: string) {
    await ipcRenderer.invoke("secrets:set", { key, value });
  },
  async get(key: string) {
    const res = (await ipcRenderer.invoke("secrets:get", { key })) as { value: string | null };
    return res?.value ?? null;
  },
  async delete(key: string) {
    await ipcRenderer.invoke("secrets:delete", { key });
  },
};

const nexoraApi: NexoraElectronApi & {
  isElectron: true;
  invokeRaw: (channel: string, payload?: unknown) => Promise<unknown>;
  secrets: DesktopSecretsApi;
} = {
  isElectron: true,
  secrets: secretsApi,
  invoke<C extends NexoraIpcChannel>(
    channel: C,
    payload: NexoraIpcChannelMap[C]["req"]
  ): Promise<NexoraIpcChannelMap[C]["res"]> {
    if (!isAllowedInvokeChannel(channel) && !ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload) as Promise<NexoraIpcChannelMap[C]["res"]>;
  },
  invokeRaw(channel: string, payload?: unknown): Promise<unknown> {
    if (!isAllowedInvokeChannel(channel) && !ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel: string, listener: (...args: unknown[]) => void): () => void {
    // SEC-07: genuinely reject non-allowlisted event channels (empty-branch bug fixed).
    assertAllowedEventChannel(channel);
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("nexora", nexoraApi);
contextBridge.exposeInMainWorld("nexoraElectron", nexoraApi);

export { assertAllowedEventChannel, isAllowedInvokeChannel };

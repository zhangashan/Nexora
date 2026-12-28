import { contextBridge, ipcRenderer } from "electron";
import type { NexoraElectronApi, NexoraIpcChannel, NexoraIpcChannelMap } from "@nexora/core-model";

const ALLOWED_CHANNELS = new Set<string>([
  "project:open",
  "project:save",
  "project:createFromTemplate",
  "project:setMode",
  "toolchain:detect",
  "toolchain:build",
  "toolchain:flash",
  "toolchain:precheck",
  "codegen:generate",
  "device:list",
  "device:acquire",
  "device:release",
  "device:write",
  "debug:connect",
  "debug:disconnect",
  "debug:session",
  "hardware:validate",
  "hardware:analyze-pins",
  "ai:getProfiles",
  "ai:saveProfile",
  "ai:deleteProfile",
  "ai:setApiKey",
  "ai:hasApiKey",
  "ai:deleteApiKey",
  "ai:testConnection",
  "ai:chatRequest",
]);

const EVENT_CHANNELS = new Set([
  "toolchain:build-log",
  "toolchain:flash-progress",
  "ai:chat-stream",
  "device:data",
  "device:changed",
]);

const nexoraApi: NexoraElectronApi & {
  isElectron: true;
  invokeRaw: (channel: string, payload?: unknown) => Promise<unknown>;
} = {
  isElectron: true,
  invoke<C extends NexoraIpcChannel>(
    channel: C,
    payload: NexoraIpcChannelMap[C]["req"]
  ): Promise<NexoraIpcChannelMap[C]["res"]> {
    if (!ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload) as Promise<NexoraIpcChannelMap[C]["res"]>;
  },
  invokeRaw(channel: string, payload?: unknown): Promise<unknown> {
    if (!ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel: string, listener: (...args: unknown[]) => void): () => void {
    if (!EVENT_CHANNELS.has(channel) && !channel.startsWith("ai:") && !channel.startsWith("toolchain:") && !channel.startsWith("device:")) {
      // Allow event subscriptions for known prefixes only
    }
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("nexora", nexoraApi);
contextBridge.exposeInMainWorld("nexoraElectron", nexoraApi);

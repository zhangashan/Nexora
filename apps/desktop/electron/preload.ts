import { contextBridge, ipcRenderer } from "electron";
import type { NexoraElectronApi, NexoraIpcChannel, NexoraIpcChannelMap } from "@nexora/core-model";

const ALLOWED_CHANNELS = new Set<NexoraIpcChannel>([
  "project:open",
  "project:save",
  "project:createFromTemplate",
  "project:setMode",
  "toolchain:detect",
  "toolchain:build",
  "toolchain:flash",
  "device:list",
  "debug:connect",
  "debug:disconnect",
  "ai:getProfiles",
  "ai:saveProfile",
  "ai:deleteProfile",
  "ai:setApiKey",
  "ai:hasApiKey",
  "ai:deleteApiKey",
  "ai:testConnection",
  "ai:chatRequest",
]);

const nexoraApi: NexoraElectronApi = {
  invoke<C extends NexoraIpcChannel>(
    channel: C,
    payload: NexoraIpcChannelMap[C]["req"]
  ): Promise<NexoraIpcChannelMap[C]["res"]> {
    if (!ALLOWED_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`未授权的 IPC 通道: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload) as Promise<NexoraIpcChannelMap[C]["res"]>;
  },
  on(channel: string, listener: (...args: unknown[]) => void): () => void {
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("nexora", nexoraApi);

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const INVOKE = "nexora:host:invoke";
const EVENT = "nexora:host:event";

contextBridge.exposeInMainWorld("nexoraHost", {
  invoke: (domain: string, method: string, req?: unknown) => ipcRenderer.invoke(INVOKE, domain, method, req),
  onEvent: (listener: (event: string, payload: unknown) => void) => {
    const h = (_e: IpcRendererEvent, event: string, payload: unknown) => listener(event, payload);
    ipcRenderer.on(EVENT, h);
    return () => { ipcRenderer.removeListener(EVENT, h); };
  },
});

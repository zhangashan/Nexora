/// <reference types="vite/client" />
import type { NexoraElectronApi } from "@nexora/core-model";

declare global {
  interface Window {
    nexora?: NexoraElectronApi;
  }
}

export {};

/**
 * Browser/Renderer shim for @nexora/core-model/src/storage.ts.
 * File system project persistence runs in Electron main process via IPC (project:open / project:save).
 */
function rendererOnlyError(): never {
  throw new Error("Filesystem storage APIs must be invoked via Electron IPC in renderer process.");
}

export const loadProjectFromDirectory = rendererOnlyError;
export const saveProjectToDirectory = rendererOnlyError;
export const createProjectFromTemplate = rendererOnlyError;

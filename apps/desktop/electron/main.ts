import { app, BrowserWindow, ipcMain, safeStorage } from "electron";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  createEsp32S3MotorDemoProject,
  loadProjectFromDir,
  sanitizeAiProfileForStorage,
  saveProjectToDir,
  validateAiProviderProfile,
  type AiProfileId,
  type AiProviderProfile,
  type NexoraProject,
} from "@nexora/core-model";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface SecureAiStoreFile {
  profiles: AiProviderProfile[];
  /** key: profileId -> base64(safeStorage.encryptString(apiKey))，严禁落盘到项目目录 */
  encryptedKeys: Record<string, string>;
}

function getAiStorePath(): string {
  return path.join(app.getPath("userData"), "nexora-ai-profiles.json");
}

async function readAiStore(): Promise<SecureAiStoreFile> {
  try {
    const raw = await readFile(getAiStorePath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<SecureAiStoreFile>;
    return {
      profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
      encryptedKeys: parsed.encryptedKeys ?? {},
    };
  } catch {
    return { profiles: [], encryptedKeys: {} };
  }
}

async function writeAiStore(store: SecureAiStoreFile): Promise<void> {
  const filePath = getAiStorePath();
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(store, null, 2) + "\n", "utf8");
}

function registerIpcHandlers(): void {
  ipcMain.handle("project:open", async (_ev, payload: { dirPath: string }) => {
    const res = await loadProjectFromDir(payload.dirPath);
    return { project: res.project, migrated: res.migrated };
  });

  ipcMain.handle("project:save", async (_ev, payload: { dirPath: string; project: NexoraProject }) => {
    await saveProjectToDir(payload.project, payload.dirPath);
    return { ok: true as const };
  });

  ipcMain.handle(
    "project:createFromTemplate",
    async (_ev, payload: { templateId: string; targetDir: string; projectName: string }) => {
      const project = createEsp32S3MotorDemoProject({ projectName: payload.projectName });
      await saveProjectToDir(project, payload.targetDir);
      return { project };
    }
  );

  // AI 模型配置与 safeStorage 密钥安全存储 IPC 通道
  ipcMain.handle("ai:getProfiles", async () => {
    const store = await readAiStore();
    return store.profiles.map((p) => ({
      ...p,
      hasApiKey: Boolean(store.encryptedKeys[p.id]),
    }));
  });

  ipcMain.handle("ai:saveProfile", async (_ev, payload: { profile: AiProviderProfile }) => {
    const sanitized = sanitizeAiProfileForStorage(payload.profile);
    const check = validateAiProviderProfile(sanitized);
    if (!check.valid) {
      throw new Error(check.errors.map((e) => `${e.field}: ${e.message}`).join("; "));
    }
    const store = await readAiStore();
    const idx = store.profiles.findIndex((p) => p.id === sanitized.id);
    if (sanitized.isDefault) {
      for (const existing of store.profiles) existing.isDefault = false;
    }
    if (idx === -1) store.profiles.push(sanitized);
    else store.profiles[idx] = sanitized;
    await writeAiStore(store);
    return { ...sanitized, hasApiKey: Boolean(store.encryptedKeys[sanitized.id]) };
  });

  ipcMain.handle("ai:deleteProfile", async (_ev, payload: { profileId: AiProfileId }) => {
    const store = await readAiStore();
    store.profiles = store.profiles.filter((p) => p.id !== payload.profileId);
    delete store.encryptedKeys[payload.profileId];
    await writeAiStore(store);
    return { ok: true as const };
  });

  ipcMain.handle("ai:setApiKey", async (_ev, payload: { profileId: AiProfileId; apiKey: string }) => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("当前操作系统安全凭据加密 (safeStorage) 不可用，拒绝明文保存 API Key");
    }
    const store = await readAiStore();
    const encrypted = safeStorage.encryptString(payload.apiKey).toString("base64");
    store.encryptedKeys[payload.profileId] = encrypted;
    await writeAiStore(store);
    return { ok: true as const };
  });

  ipcMain.handle("ai:hasApiKey", async (_ev, payload: { profileId: AiProfileId }) => {
    const store = await readAiStore();
    return { hasKey: Boolean(store.encryptedKeys[payload.profileId]) };
  });

  ipcMain.handle("ai:deleteApiKey", async (_ev, payload: { profileId: AiProfileId }) => {
    const store = await readAiStore();
    delete store.encryptedKeys[payload.profileId];
    await writeAiStore(store);
    return { ok: true as const };
  });
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: "Nexora — 一体化嵌入式可视化开发平台",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
  return win;
}

app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

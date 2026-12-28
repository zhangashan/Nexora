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
  type AiChatMessage,
  type AiProfileId,
  type AiProviderProfile,
  type EditorMode,
  type FlashRequest,
  type NexoraProject,
} from "@nexora/core-model";
import {
  createEspIdfCodeGenerator,
} from "@nexora/codegen-espidf";
import {
  createToolchainService,
} from "@nexora/toolchain-service";
import {
  DefaultHardwareConfigService,
} from "@nexora/hardware-config";
import {
  InMemorySerialTransport,
  MockSerialRegistry,
  NodeSerialTransportAdapter,
  UnifiedDeviceService,
} from "@nexora/device-service";
import {
  NexoraLiveDebugService,
} from "@nexora/live-debug";
import {
  DefaultAiProviderConfigService,
  InMemoryProfileStorage,
  InMemorySecretStore,
} from "@nexora/ai-assistant";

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

function createDeviceStack(mode: "auto" | "simulated" = "auto") {
  const preferSim = mode === "simulated" || process.env.NEXORA_SIMULATE_HARDWARE === "1";
  const registry = new MockSerialRegistry();
  registry.attachDevice({
    descriptor: {
      port: "COM_SIM_ESP32S3",
      manufacturer: "Nexora",
      product: "ESP32-S3 Simulated Board",
      friendlyName: "Nexora ESP32-S3 Simulator",
      vendorId: "303A",
      productId: "1001",
    },
  });

  const transport = preferSim
    ? new InMemorySerialTransport(registry)
    : new NodeSerialTransportAdapter();

  const deviceService = new UnifiedDeviceService({ transport });
  const liveDebug = new NexoraLiveDebugService({ deviceService });
  return { deviceService, liveDebug, registry, preferSim };
}

function registerIpcHandlers(): void {
  const hardwareService = new DefaultHardwareConfigService();
  const codegen = createEspIdfCodeGenerator();
  const { deviceService, liveDebug, preferSim } = createDeviceStack("auto");
  const toolchain = createToolchainService({
    mode: preferSim ? "simulated" : "auto",
    deviceService,
    hardwareService,
  });

  // ---- 项目读写 ----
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

  ipcMain.handle("project:setMode", async (_ev, payload: { mode: EditorMode }) => {
    void payload;
    return { ok: true as const };
  });

  // ---- 工具链 / 代码生成 ----
  ipcMain.handle("toolchain:detect", async () => toolchain.detectEnvironment());

  ipcMain.handle("toolchain:build", async (ev, payload: { projectDir: string }) => {
    return toolchain.buildFirmware(payload.projectDir, (log) => {
      ev.sender.send("toolchain:build-log", log);
    });
  });

  ipcMain.handle("toolchain:flash", async (ev, payload: FlashRequest) => {
    return toolchain.flashFirmware(payload, (percent, message) => {
      ev.sender.send("toolchain:flash-progress", { percent, message });
    });
  });

  ipcMain.handle("toolchain:precheck", async (_ev, payload: { project: NexoraProject }) => {
    return toolchain.precheckProject(payload.project);
  });

  ipcMain.handle(
    "codegen:generate",
    async (_ev, payload: { project: NexoraProject; projectDir: string }) => {
      return codegen.generateProject(payload.project, payload.projectDir);
    }
  );

  // ---- 设备 / 串口 / 在线调试 ----
  ipcMain.handle("device:list", async () => deviceService.listDevices());

  ipcMain.handle(
    "device:acquire",
    async (_ev, payload: { port: string; owner: "monitor" | "flash" | "live_debug"; baudRate: number }) => {
      await deviceService.acquirePort(payload.port, payload.owner, payload.baudRate);
      return { ok: true as const };
    }
  );

  ipcMain.handle(
    "device:release",
    async (_ev, payload: { port: string; owner: "monitor" | "flash" | "live_debug" }) => {
      await deviceService.releasePort(payload.port, payload.owner);
      return { ok: true as const };
    }
  );

  ipcMain.handle(
    "device:write",
    async (_ev, payload: { port: string; owner: "monitor" | "flash" | "live_debug"; data: number[] }) => {
      await deviceService.writeBytes(payload.port, payload.owner, Uint8Array.from(payload.data));
      return { ok: true as const };
    }
  );

  ipcMain.handle("debug:connect", async (_ev, payload: { port: string; projectDir: string }) => {
    const loaded = await loadProjectFromDir(payload.projectDir);
    return liveDebug.connect(payload.port, loaded.project);
  });

  ipcMain.handle("debug:disconnect", async () => {
    await liveDebug.disconnect();
    return { ok: true as const };
  });

  ipcMain.handle("debug:session", async () => liveDebug.getSessionState());

  // ---- 硬件配置 ----
  ipcMain.handle("hardware:validate", async (_ev, payload: { hardware: NexoraProject["hardware"] }) => {
    return hardwareService.validateHardware(payload.hardware);
  });

  ipcMain.handle("hardware:analyze-pins", async (_ev, payload: { hardware: NexoraProject["hardware"] }) => {
    return hardwareService.analyzePinConflicts(payload.hardware);
  });

  // ---- AI 模型配置与 safeStorage 密钥安全存储 IPC 通道 ----
  const secretStore = new InMemorySecretStore();
  const profileStorage = new InMemoryProfileStorage();
  const aiConfig = new DefaultAiProviderConfigService({
    profileStorage,
    secretStore,
  });

  ipcMain.handle("ai:getProfiles", async () => {
    const store = await readAiStore();
    if (store.profiles.length > 0) {
      await profileStorage.saveProfiles(store.profiles);
    }
    const profiles = await aiConfig.listProfiles();
    return profiles.map((p) => ({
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
    const saved = await aiConfig.saveProfile(sanitized);
    const store = await readAiStore();
    const diskProfiles = await aiConfig.listProfiles();
    store.profiles = diskProfiles.map((p) => sanitizeAiProfileForStorage(p));
    await writeAiStore(store);
    return { ...saved, hasApiKey: Boolean(store.encryptedKeys[saved.id]) };
  });

  ipcMain.handle("ai:deleteProfile", async (_ev, payload: { profileId: AiProfileId }) => {
    await aiConfig.deleteProfile(payload.profileId);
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
    await aiConfig.setApiKey(payload.profileId, payload.apiKey);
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
    await aiConfig.deleteApiKey(payload.profileId);
    const store = await readAiStore();
    delete store.encryptedKeys[payload.profileId];
    await writeAiStore(store);
    return { ok: true as const };
  });

  ipcMain.handle("ai:testConnection", async (_ev, payload: { profileId: AiProfileId }) => {
    // Hydrate in-memory secret from safeStorage for this request
    const store = await readAiStore();
    const encrypted = store.encryptedKeys[payload.profileId];
    if (encrypted && safeStorage.isEncryptionAvailable()) {
      try {
        const plain = safeStorage.decryptString(Buffer.from(encrypted, "base64"));
        await secretStore.setSecret(payload.profileId, plain);
      } catch {
        // ignore decrypt failures; testConnection will report MISSING_API_KEY
      }
    }
    return aiConfig.testConnection(payload.profileId);
  });

  ipcMain.handle(
    "ai:chatRequest",
    async (ev, payload: { profileId: AiProfileId; messages: Array<{ role: string; content: string }>; context?: unknown }) => {
      const streamId = `stream_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const store = await readAiStore();
      const encrypted = store.encryptedKeys[payload.profileId];
      if (encrypted && safeStorage.isEncryptionAvailable()) {
        try {
          const plain = safeStorage.decryptString(Buffer.from(encrypted, "base64"));
          await secretStore.setSecret(payload.profileId, plain);
        } catch {
          // ignore
        }
      }

      void (async () => {
        try {
          const chatMessages: AiChatMessage[] = payload.messages.map((m, i) => ({
            id: `msg_${Date.now()}_${i}`,
            role: m.role as "system" | "user" | "assistant",
            content: m.content,
            createdAt: new Date().toISOString(),
          }));
          for await (const event of aiConfig.streamChat(payload.profileId, {
            messages: chatMessages,
          })) {
            ev.sender.send("ai:chat-stream", { streamId, event });
          }
          ev.sender.send("ai:chat-stream", { streamId, event: { type: "done" } });
        } catch (err) {
          ev.sender.send("ai:chat-stream", {
            streamId,
            event: {
              type: "error",
              error: err instanceof Error ? err.message : String(err),
            },
          });
        }
      })();

      return { streamId };
    }
  );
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

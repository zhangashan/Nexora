import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, safeStorage, session } from "electron";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HOST_IPC_CHANNELS, type HostDomain } from "@nexora/contracts";
import { createEncryptedSecretStore, createHostService, createMemorySecretStore, DEFAULT_DOMAINS } from "@nexora/host-service";
import { buildCsp, DESKTOP_SHELL, isAllowedCall, isAllowedEvent, isTrustedUrl, resolveAppAsset } from "./index.js";
import { resolveGuiRoot } from "./packaging-config.js";

const dev = process.argv.includes("--dev") && !app.isPackaged;
const smoke = process.env.NEXORA_SMOKE;
const appUrl = dev ? DESKTOP_SHELL.devUrl : DESKTOP_SHELL.appUrl;
const guiRoot = resolveGuiRoot({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appDir: __dirname, override: process.env.NEXORA_GUI_ROOT });
if (smoke) app.setPath("userData", path.join(os.tmpdir(), "nexora-smoke-" + process.pid));

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

async function start() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 680, title: "Nexora", show: !smoke,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  const filters = [{ name: "Nexora 项目", extensions: ["nexora"] }];
  const dataDir = app.getPath("userData");
  // Linux 无密钥环时 safeStorage 退化为 basic_text，此时只存内存
  const secure = safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text");
  const secretStore = secure
    ? createEncryptedSecretStore(path.join(dataDir, "secrets.enc.json"), { encrypt: (s) => safeStorage.encryptString(s), decrypt: (b) => safeStorage.decryptString(Buffer.from(b)) })
    : createMemorySecretStore();
  const service = await createHostService({ dataDir, buildCacheDir: path.join(os.tmpdir(), "nexora-build") }, [
    (r) => r.provideInternal("fileDialog", {
      pickOpen: async () => { const x = await dialog.showOpenDialog(win, { properties: ["openFile"], filters }); return x.canceled ? null : x.filePaths[0] ?? null; },
      pickSave: async (name) => { const x = await dialog.showSaveDialog(win, { defaultPath: name, filters }); return x.canceled ? null : x.filePath ?? null; },
    }),
    ...DEFAULT_DOMAINS,
  ], { secretStore });

  ipcMain.handle(HOST_IPC_CHANNELS.invoke, (event, domain, method, req) => {
    if (event.sender !== win.webContents || !isTrustedUrl(event.senderFrame?.url, appUrl)) return { ok: false, error: { code: "UNAUTHORIZED", message: "未授权的调用" } };
    if (!isAllowedCall(domain, method)) return { ok: false, error: { code: "INVALID_ARGUMENT", message: "未知的服务方法" } };
    return service.invoke(domain as HostDomain, method, req);
  });
  service.subscribe((e, p) => { if (isAllowedEvent(e) && !win.isDestroyed()) win.webContents.send(HOST_IPC_CHANNELS.event, e, p); });
  app.on("will-quit", () => { void service.dispose(); });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => { if (!isTrustedUrl(url, appUrl)) e.preventDefault(); });
  win.on("page-title-updated", (e) => e.preventDefault());
  win.webContents.on("will-prevent-unload", (e) => {
    const r = dialog.showMessageBoxSync(win, { type: "question", buttons: ["离开", "取消"], defaultId: 1, cancelId: 1, message: "项目有未保存的修改，确定离开吗？" });
    if (r === 0) e.preventDefault();
  });

  if (smoke) {
    const errors: string[] = [];
    win.webContents.on("console-message", (e) => { if (e.level === "error") errors.push(e.message); });
    win.webContents.once("did-finish-load", async () => {
      try {
        const result = await win.webContents.executeJavaScript(`new Promise((resolve) => {
          const t0 = Date.now();
          const tick = async () => {
            if (document.querySelector('[data-testid="shell-topbar"]') && document.querySelector('.blocklySvg')) {
              await new Promise((r) => setTimeout(r, 1500));
              resolve({ url: location.href, title: document.title, nodeExposed: typeof require !== 'undefined',
                recent: await window.nexoraHost.invoke('project', 'listRecent'), denied: await window.nexoraHost.invoke('project', 'nope') });
            } else if (Date.now() - t0 > 40000) resolve({ timeout: true, body: document.body.innerText.slice(0, 300) });
            else setTimeout(tick, 300);
          };
          tick();
        })`);
        if (process.env.NEXORA_SMOKE_SHOT) writeFileSync(process.env.NEXORA_SMOKE_SHOT, (await win.webContents.capturePage()).toPNG());
        console.log("NEXORA_SMOKE " + JSON.stringify({ ...result, errors }));
        app.exit(result.timeout ? 1 : 0);
      } catch (err) { console.error(err); app.exit(1); }
    });
  }
  await win.loadURL(appUrl);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  protocol.handle("app", async (req) => {
    const file = resolveAppAsset(guiRoot, req.url);
    if (!file) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString()).catch(() => null);
    if (!res) return new Response("Not found", { status: 404 });
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", buildCsp(false));
    return new Response(res.body, { status: res.status, headers });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  if (dev) session.defaultSession.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, "Content-Security-Policy": [buildCsp(true)] } }));
  await start();
}).catch((err) => { console.error(err); if (!smoke) dialog.showErrorBox("Nexora 启动失败", String(err?.message ?? err)); app.exit(1); });
app.on("window-all-closed", () => app.quit());

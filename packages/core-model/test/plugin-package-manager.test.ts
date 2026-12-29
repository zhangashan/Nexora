import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PluginPackageError,
  PluginPackageManager,
  compareSemver,
  createPluginRegistry,
  satisfiesSemverRange,
  type PeripheralDriverPlugin,
  type PluginPackageManifest,
  type RemotePluginRegistryIndex,
  type UiWidgetPlugin,
} from "../src/index.js";

const tempDirs: string[] = [];
const activeServers: Server[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeGaugeWidget(id: `plugin_${string}` = "plugin_widget_gauge"): UiWidgetPlugin {
  return {
    id,
    kind: "ui_widget",
    name: "圆形仪表盘",
    version: "1.2.0",
    description: "LVGL 仪表盘扩展控件",
    author: "Community",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["ui:register", "codegen:register"],
    source: "local",
    widgetType: "gauge",
    category: "data",
    lvglCreateFn: "lv_meter_create",
    defaultWidth: 120,
    defaultHeight: 120,
    supportedEvents: ["on_value_changed"],
    defaultProps: { min: 0, max: 100, value: 50 },
  };
}

function makeDriverPlugin(id: `plugin_${string}` = "plugin_drv_dht22"): PeripheralDriverPlugin {
  return {
    id,
    kind: "peripheral_driver",
    name: "DHT22 温湿度传感器",
    version: "1.0.0",
    description: "DHT22 单总线驱动",
    author: "Community",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["hardware:register", "codegen:register"],
    source: "marketplace",
    peripheralKind: "sensor_digital",
    requiredPinCount: 1,
    cHeaderInclude: "nexora_drv_dht22.h",
    supportedChips: ["esp32-s3"],
  };
}

function makeManifest(overrides: Partial<PluginPackageManifest> = {}): PluginPackageManifest {
  return {
    id: "pkg.nexora.gauge",
    name: "Nexora Gauge Pack",
    version: "1.2.0",
    description: "仪表盘控件包",
    author: "Nexora Community",
    nexoraVersion: "^1.0.0",
    supportedPlatforms: ["win32", "darwin", "linux", "web"],
    supportedMcus: ["esp32-s3"],
    permissions: ["ui:register", "codegen:register"],
    contributions: [makeGaugeWidget()],
    ...overrides,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("Semver 比较与范围匹配", () => {
  it("支持精确、^、~、比较符与组合范围", () => {
    expect(compareSemver("1.2.3", "1.2.4")).toBe(-1);
    expect(compareSemver("2.0.0", "1.9.9")).toBe(1);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);

    expect(satisfiesSemverRange("1.4.2", "^1.0.0")).toBe(true);
    expect(satisfiesSemverRange("2.0.0", "^1.0.0")).toBe(false);
    expect(satisfiesSemverRange("1.2.9", "~1.2.0")).toBe(true);
    expect(satisfiesSemverRange("1.3.0", "~1.2.0")).toBe(false);
    expect(satisfiesSemverRange("1.5.0", ">=1.0.0 <2.0.0")).toBe(true);
    expect(satisfiesSemverRange("2.0.0", ">=1.0.0 <2.0.0")).toBe(false);
    expect(satisfiesSemverRange("0.2.5", "^0.2.0")).toBe(true);
    expect(satisfiesSemverRange("0.3.0", "^0.2.0")).toBe(false);
  });
});

describe("PluginPackageManager", () => {
  it("支持从本地目录安装并自动注册到 PluginRegistry，且支持中文路径持久化与重新加载", async () => {
    const rootDir = await makeTempDir("nexora-plugin-test-");
    const storageDir = path.join(rootDir, "嵌入式插件测试", "存储目录");
    const localPluginDir = path.join(rootDir, "本地插件包");
    await mkdir(localPluginDir, { recursive: true });

    const manifest = makeManifest();
    await writeFile(
      path.join(localPluginDir, "nexora-plugin.json"),
      JSON.stringify(manifest, null, 2),
      "utf8"
    );

    const registry1 = createPluginRegistry();
    const mgr1 = new PluginPackageManager({
      storageDir,
      registry: registry1,
      hostVersion: "1.2.0",
      currentPlatform: "win32",
      targetMcu: "esp32-s3",
    });

    const record = await mgr1.installFromLocalDir(localPluginDir);
    expect(record.enabled).toBe(true);
    expect(record.source.type).toBe("local-dir");
    expect(registry1.has("plugin_widget_gauge")).toBe(true);

    // 重新实例化的管理器从磁盘加载，应自动恢复并注册到新 registry
    const registry2 = createPluginRegistry();
    const mgr2 = new PluginPackageManager({
      storageDir,
      registry: registry2,
      hostVersion: "1.2.0",
    });
    const loaded = await mgr2.loadInstalled();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].manifest.id).toBe("pkg.nexora.gauge");
    expect(registry2.has("plugin_widget_gauge")).toBe(true);
  });

  it("支持从远程注册表 URL 解析、校验 SHA-256 并安装插件", async () => {
    const storageDir = await makeTempDir("nexora-remote-plugin-");
    const remoteManifest = makeManifest({
      id: "pkg.nexora.dht22",
      name: "DHT22 Driver Pack",
      version: "1.0.0",
      permissions: ["hardware:register", "codegen:register"],
      contributions: [makeDriverPlugin()],
    });
    const manifestJson = JSON.stringify(remoteManifest);
    const sha256 = createHash("sha256").update(manifestJson, "utf8").digest("hex");

    const server = createServer((req, res) => {
      if (req.url === "/index.json") {
        const index: RemotePluginRegistryIndex = {
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [
            {
              id: "pkg.nexora.dht22",
              latestVersion: "1.0.0",
              versions: {
                "1.0.0": {
                  manifestUrl: "/manifests/dht22-1.0.0.json",
                  sha256,
                },
              },
            },
          ],
        };
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(index));
        return;
      }
      if (req.url === "/manifests/dht22-1.0.0.json") {
        res.setHeader("Content-Type", "application/json");
        res.end(manifestJson);
        return;
      }
      res.statusCode = 404;
      res.end("Not Found");
    });
    activeServers.push(server);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const indexUrl = `http://127.0.0.1:${port}/index.json`;

    const registry = createPluginRegistry();
    const mgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.1.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
    });

    const record = await mgr.installFromRemoteRegistry(indexUrl, "pkg.nexora.dht22");
    expect(record.source.type).toBe("remote-registry");
    expect(record.source.location).toContain("/manifests/dht22-1.0.0.json");
    expect(registry.has("plugin_drv_dht22")).toBe(true);
  });

  it("拒绝宿主版本、平台或 MCU 不兼容的插件", async () => {
    const storageDir = await makeTempDir("nexora-compat-plugin-");
    const registry = createPluginRegistry();
    const mgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.0.0",
      currentPlatform: "web",
      targetMcu: "esp32-s3",
    });

    await expect(
      mgr.installFromManifest(makeManifest({ nexoraVersion: "^2.0.0" }))
    ).rejects.toMatchObject({ code: "VERSION_INCOMPATIBLE" });

    await expect(
      mgr.installFromManifest(makeManifest({ supportedPlatforms: ["win32", "darwin"] }))
    ).rejects.toMatchObject({ code: "PLATFORM_UNSUPPORTED" });

    await expect(
      mgr.installFromManifest(makeManifest({ supportedMcus: ["stm32f407"] }))
    ).rejects.toMatchObject({ code: "MCU_UNSUPPORTED" });

    expect(registry.list()).toHaveLength(0);
  });

  it("检查插件间依赖缺失、版本冲突以及反向依赖卸载保护", async () => {
    const storageDir = await makeTempDir("nexora-dep-plugin-");
    const registry = createPluginRegistry();
    const mgr = new PluginPackageManager({ storageDir, registry, hostVersion: "1.0.0" });

    const dependentManifest = makeManifest({
      id: "pkg.nexora.dashboard",
      name: "Motor Dashboard",
      version: "1.0.0",
      dependencies: { "pkg.nexora.gauge": "^1.2.0" },
      contributions: [makeGaugeWidget("plugin_widget_motor_dash")],
    });

    // 缺少依赖
    await expect(mgr.installFromManifest(dependentManifest)).rejects.toMatchObject({
      code: "DEPENDENCY_MISSING",
    });

    // 安装不满足版本范围的旧版依赖
    await mgr.installFromManifest(makeManifest({ version: "1.0.0" }));
    await expect(mgr.installFromManifest(dependentManifest)).rejects.toMatchObject({
      code: "DEPENDENCY_VERSION_CONFLICT",
    });

    // 升级依赖至 1.2.0 后，安装成功
    await mgr.installFromManifest(makeManifest({ version: "1.2.0" }));
    await mgr.installFromManifest(dependentManifest);
    expect(registry.has("plugin_widget_motor_dash")).toBe(true);

    // 尝试卸载被依赖的包应被阻止
    await expect(mgr.uninstall("pkg.nexora.gauge")).rejects.toMatchObject({
      code: "DEPENDENCY_IN_USE",
    });

    // 禁用/启用与强制卸载
    await mgr.disable("pkg.nexora.dashboard");
    expect(registry.has("plugin_widget_motor_dash")).toBe(false);
    expect(mgr.getInstalled("pkg.nexora.dashboard")?.enabled).toBe(false);

    await mgr.enable("pkg.nexora.dashboard");
    expect(registry.has("plugin_widget_motor_dash")).toBe(true);

    await mgr.uninstall("pkg.nexora.dashboard");
    expect(registry.has("plugin_widget_motor_dash")).toBe(false);

    await mgr.uninstall("pkg.nexora.gauge");
    expect(registry.has("plugin_widget_gauge")).toBe(false);
    expect(mgr.listInstalled()).toHaveLength(0);
  });

  it("支持权限白名单与权限审批回调拒绝/放行", async () => {
    const storageDir = await makeTempDir("nexora-perm-plugin-");
    const registry = createPluginRegistry();

    // 权限白名单拦截 shell:exec
    const strictMgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.0.0",
      allowedPermissions: ["ui:register", "codegen:register"],
    });

    await expect(
      strictMgr.installFromManifest(
        makeManifest({ permissions: ["ui:register", "shell:exec"] })
      )
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // 用户审批回调拒绝
    const denyMgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.0.0",
      approvePermissions: async () => false,
    });

    let caught: unknown;
    try {
      await denyMgr.installFromManifest(makeManifest());
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginPackageError);
    expect((caught as PluginPackageError).code).toBe("PERMISSION_DENIED");

    // 用户审批回调放行
    const approvedCalls: string[] = [];
    const allowMgr = new PluginPackageManager({
      storageDir,
      registry,
      hostVersion: "1.0.0",
      approvePermissions: async (m, perms) => {
        approvedCalls.push(`${m.id}:${perms.join(",")}`);
        return true;
      },
    });
    const rec = await allowMgr.installFromManifest(makeManifest());
    expect(rec.grantedPermissions).toEqual(["ui:register", "codegen:register"]);
    expect(approvedCalls).toEqual(["pkg.nexora.gauge:ui:register,codegen:register"]);
  });
});

describe("SEC-12 远程插件 URL 与 SHA-256 强制校验", () => {
  const tempDirs: string[] = [];
  const servers: Server[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function startRegistry(handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void): Promise<string> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    return `http://127.0.0.1:${port}`;
  }

  function makeMgr(storageDir: string, extra: ConstructorParameters<typeof PluginPackageManager>[0] extends infer T ? Partial<T> : never = {}) {
    return new PluginPackageManager({
      storageDir,
      registry: createPluginRegistry(),
      hostVersion: "1.1.0",
      currentPlatform: "linux",
      targetMcu: "esp32s3",
      ...extra,
    });
  }

  it("拒绝非 HTTPS 且非回环的远程 URL", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-url-"));
    tempDirs.push(storageDir);
    const mgr = makeMgr(storageDir);
    await expect(mgr.installFromRemoteRegistry("http://example.com/index.json", "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "REMOTE_URL_NOT_ALLOWED",
    });
    await expect(mgr.installFromRemoteRegistry("file:///tmp/index.json", "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "REMOTE_URL_NOT_ALLOWED",
    });
    await expect(mgr.installFromRemoteRegistry("ftp://127.0.0.1/index.json", "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "REMOTE_URL_NOT_ALLOWED",
    });
  });

  it("允许回环 http://127.0.0.1，并在 SHA-256 匹配时安装成功", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-loop-"));
    tempDirs.push(storageDir);
    const remoteManifest = makeManifest({
      id: "pkg.nexora.dht22",
      name: "DHT22 Driver Pack",
      version: "1.0.0",
      permissions: ["hardware:register", "codegen:register"],
      contributions: [makeDriverPlugin()],
    });
    const manifestJson = JSON.stringify(remoteManifest);
    const sha256 = createHash("sha256").update(manifestJson, "utf8").digest("hex");
    const base = await startRegistry((req, res) => {
      if (req.url === "/index.json") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifestUrl: "/manifests/dht22.json", sha256 } },
          }],
        }));
        return;
      }
      if (req.url === "/manifests/dht22.json") {
        res.end(manifestJson);
        return;
      }
      res.statusCode = 404;
      res.end("no");
    });
    const mgr = makeMgr(storageDir);
    const record = await mgr.installFromRemoteRegistry(`${base}/index.json`, "pkg.nexora.dht22");
    expect(record.manifest.id).toBe("pkg.nexora.dht22");
  });

  it("默认拒绝缺少 sha256 的 manifestUrl 与内嵌 manifest，显式 allowUnverifiedSha256 才放行缺失摘要", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-miss-"));
    tempDirs.push(storageDir);
    const remoteManifest = makeManifest({
      id: "pkg.nexora.dht22",
      name: "DHT22 Driver Pack",
      version: "1.0.0",
      permissions: ["hardware:register", "codegen:register"],
      contributions: [makeDriverPlugin()],
    });
    const manifestJson = JSON.stringify(remoteManifest);
    const base = await startRegistry((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/url-index.json") {
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifestUrl: "/manifests/dht22.json" } },
          }],
        }));
        return;
      }
      if (req.url === "/embedded-index.json") {
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifest: remoteManifest } },
          }],
        }));
        return;
      }
      if (req.url === "/manifests/dht22.json") {
        res.end(manifestJson);
        return;
      }
      res.statusCode = 404;
      res.end("no");
    });

    const strict = makeMgr(storageDir);
    await expect(strict.installFromRemoteRegistry(`${base}/url-index.json`, "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "CHECKSUM_MISSING",
    });
    await expect(strict.installFromRemoteRegistry(`${base}/embedded-index.json`, "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "CHECKSUM_MISSING",
    });

    const relaxedDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-relax-"));
    tempDirs.push(relaxedDir);
    const relaxed = makeMgr(relaxedDir);
    const urlRecord = await relaxed.installFromRemoteRegistry(`${base}/url-index.json`, "pkg.nexora.dht22", undefined, {
      allowUnverifiedSha256: true,
    });
    expect(urlRecord.manifest.id).toBe("pkg.nexora.dht22");

    const embeddedDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-embed-"));
    tempDirs.push(embeddedDir);
    const embedded = makeMgr(embeddedDir);
    const embeddedRecord = await embedded.installFromRemoteRegistry(
      `${base}/embedded-index.json`,
      "pkg.nexora.dht22",
      undefined,
      { allowUnverifiedSha256: true }
    );
    expect(embeddedRecord.manifest.id).toBe("pkg.nexora.dht22");
  });

  it("拒绝不匹配的 sha256，并接受内嵌 manifest 的正确 SHA-256", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-bad-"));
    tempDirs.push(storageDir);
    const remoteManifest = makeManifest({
      id: "pkg.nexora.dht22",
      name: "DHT22 Driver Pack",
      version: "1.0.0",
      permissions: ["hardware:register", "codegen:register"],
      contributions: [makeDriverPlugin()],
    });
    const manifestJson = JSON.stringify(remoteManifest);
    const goodEmbedded = createHash("sha256").update(JSON.stringify(remoteManifest), "utf8").digest("hex");
    const bad = "0".repeat(64);
    const base = await startRegistry((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/bad-url.json") {
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifestUrl: "/manifests/dht22.json", sha256: bad } },
          }],
        }));
        return;
      }
      if (req.url === "/bad-embedded.json") {
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifest: remoteManifest, sha256: bad } },
          }],
        }));
        return;
      }
      if (req.url === "/good-embedded.json") {
        res.end(JSON.stringify({
          registryVersion: "1.0.0",
          updatedAt: "2026-12-29T00:00:00Z",
          packages: [{
            id: "pkg.nexora.dht22",
            latestVersion: "1.0.0",
            versions: { "1.0.0": { manifest: remoteManifest, sha256: goodEmbedded } },
          }],
        }));
        return;
      }
      if (req.url === "/manifests/dht22.json") {
        res.end(manifestJson);
        return;
      }
      res.statusCode = 404;
      res.end("no");
    });

    const mgr = makeMgr(storageDir);
    await expect(mgr.installFromRemoteRegistry(`${base}/bad-url.json`, "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "CHECKSUM_MISMATCH",
    });
    await expect(
      mgr.installFromRemoteRegistry(`${base}/bad-embedded.json`, "pkg.nexora.dht22", undefined, {
        allowUnverifiedSha256: true,
      })
    ).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });

    const ok = await mgr.installFromRemoteRegistry(`${base}/good-embedded.json`, "pkg.nexora.dht22");
    expect(ok.manifest.id).toBe("pkg.nexora.dht22");
  });

  it("拒绝指向非 HTTPS 外部地址的 manifestUrl", async () => {
    const storageDir = await mkdtemp(path.join(os.tmpdir(), "nexora-sec12-murl-"));
    tempDirs.push(storageDir);
    const base = await startRegistry((req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        registryVersion: "1.0.0",
        updatedAt: "2026-12-29T00:00:00Z",
        packages: [{
          id: "pkg.nexora.dht22",
          latestVersion: "1.0.0",
          versions: {
            "1.0.0": {
              manifestUrl: "http://example.com/manifest.json",
              sha256: "a".repeat(64),
            },
          },
        }],
      }));
    });
    const mgr = makeMgr(storageDir);
    await expect(mgr.installFromRemoteRegistry(`${base}/index.json`, "pkg.nexora.dht22")).rejects.toMatchObject({
      code: "REMOTE_URL_NOT_ALLOWED",
    });
  });
});

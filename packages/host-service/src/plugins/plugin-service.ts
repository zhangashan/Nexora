import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  HostError,
  type FileDialogService,
  type PluginInfo,
  type PluginInstallRequest,
  type PluginManifest,
  type PluginsHostService,
} from "@nexora/contracts";
import { isPathInside, readPluginManifest, validatePluginId } from "./manifest.js";

const REGISTRY_VERSION = 1;
const SKIP_COPY_NAMES = new Set([".git", "node_modules", ".DS_Store"]);

interface PersistedRegistry {
  version: number;
  plugins: PluginInfo[];
}

export interface ActivePluginRuntime {
  info: PluginInfo;
  loadedAt: string;
}

export interface PluginServiceOptions {
  dataDir: string;
  getFileDialog?: () => FileDialogService | null;
  now?: () => number;
}

export interface PluginManagerService extends PluginsHostService {
  getActivePlugins(): ActivePluginRuntime[];
  dispose(): Promise<void>;
}

async function atomicWriteJson(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

async function copyDirectorySafe(sourceRoot: string, currentSource: string, currentDest: string): Promise<void> {
  await mkdir(currentDest, { recursive: true });
  const entries = await readdir(currentSource, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_COPY_NAMES.has(entry.name)) continue;
    const srcPath = path.join(currentSource, entry.name);
    const dstPath = path.join(currentDest, entry.name);
    const info = await lstat(srcPath);
    if (info.isSymbolicLink()) {
      throw new HostError("INVALID_ARGUMENT", `插件目录不允许包含符号链接：${entry.name}`);
    }
    if (!isPathInside(sourceRoot, srcPath)) {
      throw new HostError("INVALID_ARGUMENT", "检测到越界路径，拒绝复制插件文件");
    }
    if (info.isDirectory()) {
      await copyDirectorySafe(sourceRoot, srcPath, dstPath);
    } else if (info.isFile()) {
      await copyFile(srcPath, dstPath);
    }
  }
}

function toPluginInfo(
  manifest: PluginManifest,
  extra: { enabled: boolean; installedAt: string; installPath: string; sourcePath?: string },
): PluginInfo {
  const info: PluginInfo = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    enabled: extra.enabled,
    permissions: [...manifest.permissions],
    installedAt: extra.installedAt,
    installPath: extra.installPath,
  };
  if (manifest.description) info.description = manifest.description;
  if (manifest.author) info.author = manifest.author;
  if (manifest.nexoraVersion) info.nexoraVersion = manifest.nexoraVersion;
  if (manifest.entry) info.entry = manifest.entry;
  if (manifest.contributions) info.contributions = structuredClone(manifest.contributions);
  if (extra.sourcePath) info.sourcePath = extra.sourcePath;
  return info;
}

export function createPluginService(options: PluginServiceOptions): PluginManagerService {
  const pluginsRoot = path.join(path.resolve(options.dataDir), "store", "plugins");
  const packagesDir = path.join(pluginsRoot, "packages");
  const registryFile = path.join(pluginsRoot, "registry.json");
  const now = options.now ?? Date.now;

  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => {});
    return next;
  };

  const activePlugins = new Map<string, ActivePluginRuntime>();

  const syncLifecycle = (records: PluginInfo[]) => {
    const enabledIds = new Set<string>();
    for (const rec of records) {
      if (rec.enabled) {
        enabledIds.add(rec.id);
        const existing = activePlugins.get(rec.id);
        activePlugins.set(rec.id, {
          info: structuredClone(rec),
          loadedAt: existing?.loadedAt ?? new Date(now()).toISOString(),
        });
      }
    }
    for (const id of [...activePlugins.keys()]) {
      if (!enabledIds.has(id)) activePlugins.delete(id);
    }
  };

  const loadRegistry = async (): Promise<PersistedRegistry> => {
    let reg: PersistedRegistry;
    try {
      const raw = await readFile(registryFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedRegistry>;
      reg = {
        version: REGISTRY_VERSION,
        plugins: Array.isArray(parsed?.plugins) ? parsed.plugins : [],
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        reg = { version: REGISTRY_VERSION, plugins: [] };
      } else {
        throw new HostError("INTERNAL", "插件注册表损坏，无法读取");
      }
    }

    // 扫描 packages 目录，发现手工放入的合法插件并自动纳入注册表（默认禁用）
    let dirty = false;
    const byId = new Map(reg.plugins.map((p) => [p.id, p]));
    try {
      const entries = await readdir(packagesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const pkgDir = path.join(packagesDir, entry.name);
        if (!isPathInside(packagesDir, pkgDir)) continue;
        if (byId.has(entry.name)) continue;
        try {
          const manifest = await readPluginManifest(pkgDir);
          if (manifest.id !== entry.name) continue;
          const discovered = toPluginInfo(manifest, {
            enabled: false,
            installedAt: new Date(now()).toISOString(),
            installPath: pkgDir,
          });
          reg.plugins.push(discovered);
          byId.set(discovered.id, discovered);
          dirty = true;
        } catch {
          // 忽略无法解析的非插件目录
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }

    if (dirty) await saveRegistry(reg);
    syncLifecycle(reg.plugins);
    return reg;
  };

  const saveRegistry = async (reg: PersistedRegistry): Promise<void> => {
    await atomicWriteJson(registryFile, {
      version: REGISTRY_VERSION,
      plugins: reg.plugins,
    });
    syncLifecycle(reg.plugins);
  };

  const resolvePackageDir = (id: string): string => {
    const safeId = validatePluginId(id);
    const target = path.join(packagesDir, safeId);
    if (!isPathInside(packagesDir, target)) {
      throw new HostError("INVALID_ARGUMENT", "非法的插件存储路径");
    }
    return target;
  };

  return {
    list: () =>
      serial(async () => {
        const reg = await loadRegistry();
        return reg.plugins
          .map((p) => structuredClone(p))
          .sort((a, b) => (a.installedAt ?? "").localeCompare(b.installedAt ?? "") || a.id.localeCompare(b.id));
      }),

    install: (req: PluginInstallRequest) =>
      serial(async () => {
        if (!req || typeof req !== "object") {
          throw new HostError("INVALID_ARGUMENT", "缺少插件安装请求参数");
        }
        if (req.source === "remote") {
          throw new HostError("NOT_IMPLEMENTED", "暂不支持远程插件源安装，请使用本地目录导入");
        }
        if (req.source !== "local") {
          throw new HostError("INVALID_ARGUMENT", "不支持的插件安装来源");
        }

        let sourceDir = typeof req.path === "string" ? req.path.trim() : "";
        if (!sourceDir) {
          const dialog = options.getFileDialog?.() ?? null;
          if (!dialog) {
            throw new HostError("INVALID_ARGUMENT", "请提供本地插件目录路径");
          }
          const picked = await dialog.pickOpen();
          if (!picked) return null;
          sourceDir = picked;
        }

        const resolvedSource = path.resolve(sourceDir);
        const manifest = await readPluginManifest(resolvedSource);

        if (req.approvedPermissions !== undefined) {
          const approved = new Set(req.approvedPermissions);
          const missing = manifest.permissions.filter((p) => !approved.has(p));
          if (missing.length > 0) {
            throw new HostError("INVALID_ARGUMENT", `插件所需权限未获得授权：${missing.join(", ")}`);
          }
        }

        const reg = await loadRegistry();
        const targetDir = resolvePackageDir(manifest.id);
        const stagingDir = path.join(packagesDir, `.${manifest.id}.${randomUUID()}.staging`);
        await mkdir(packagesDir, { recursive: true });
        try {
          await copyDirectorySafe(resolvedSource, resolvedSource, stagingDir);
          await rm(targetDir, { recursive: true, force: true });
          await rename(stagingDir, targetDir);
        } catch (e) {
          await rm(stagingDir, { recursive: true, force: true });
          throw e;
        }
        const existingIdx = reg.plugins.findIndex((p) => p.id === manifest.id);
        const prev = existingIdx >= 0 ? reg.plugins[existingIdx] : null;
        const info = toPluginInfo(manifest, {
          enabled: prev ? prev.enabled : true,
          installedAt: new Date(now()).toISOString(),
          installPath: targetDir,
          sourcePath: resolvedSource,
        });

        if (existingIdx >= 0) reg.plugins[existingIdx] = info;
        else reg.plugins.push(info);
        await saveRegistry(reg);

        return structuredClone(info);
      }),

    enable: (req: { id: string }) =>
      serial(async () => {
        const id = validatePluginId(req?.id);
        const reg = await loadRegistry();
        const target = reg.plugins.find((p) => p.id === id);
        if (!target) throw new HostError("NOT_FOUND", `插件不存在：${id}`);
        target.enabled = true;
        await saveRegistry(reg);
        return structuredClone(target);
      }),

    disable: (req: { id: string }) =>
      serial(async () => {
        const id = validatePluginId(req?.id);
        const reg = await loadRegistry();
        const target = reg.plugins.find((p) => p.id === id);
        if (!target) throw new HostError("NOT_FOUND", `插件不存在：${id}`);
        target.enabled = false;
        await saveRegistry(reg);
        return structuredClone(target);
      }),

    remove: (req: { id: string }) =>
      serial(async () => {
        const id = validatePluginId(req?.id);
        const reg = await loadRegistry();
        const idx = reg.plugins.findIndex((p) => p.id === id);
        if (idx < 0) throw new HostError("NOT_FOUND", `插件不存在：${id}`);
        reg.plugins.splice(idx, 1);
        await saveRegistry(reg);
        const targetDir = resolvePackageDir(id);
        await rm(targetDir, { recursive: true, force: true });
      }),

    getActivePlugins: () => [...activePlugins.values()].map((item) => structuredClone(item)),

    dispose: async () => {
      activePlugins.clear();
    },
  };
}

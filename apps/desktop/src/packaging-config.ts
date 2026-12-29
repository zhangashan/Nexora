import { existsSync } from "node:fs";
import path from "node:path";

/** electron-builder extraResources 中 GUI 静态资源的目录名（resources/gui-build）。 */
export const PACKAGED_GUI_DIR = "gui-build";
/** 旧版占位目录名，保留兼容。 */
export const LEGACY_PACKAGED_GUI_DIR = "gui";
/** electron-builder extraResources 中 Windows 脚本目录（resources/scripts/windows）。 */
export const PACKAGED_WINDOWS_SCRIPTS_DIR = path.join("scripts", "windows");
export const WINDOWS_SCRIPT_NAMES = ["detect-toolchain.ps1", "setup-espidf.ps1", "verify-hardware.ps1"] as const;
export type WindowsScriptName = (typeof WINDOWS_SCRIPT_NAMES)[number];

export interface GuiRootOptions {
  isPackaged: boolean;
  resourcesPath?: string;
  /** 主进程 bundle 所在目录（apps/desktop/lib）。 */
  appDir: string;
  /** 环境变量覆盖（NEXORA_GUI_ROOT），便于测试或自定义部署。 */
  override?: string;
  exists?: (p: string) => boolean;
}

/**
 * 解析 GUI 静态资源根目录：
 * - 开发/未打包：<repo>/apps/gui/build
 * - 打包后：<resourcesPath>/gui-build（若不存在则回退 <resourcesPath>/gui）
 */
export function resolveGuiRoot(opts: GuiRootOptions): string {
  const exists = opts.exists ?? existsSync;
  if (opts.override && opts.override.trim()) return path.resolve(opts.override.trim());
  if (opts.isPackaged) {
    const res = opts.resourcesPath ?? opts.appDir;
    const preferred = path.join(res, PACKAGED_GUI_DIR);
    if (exists(preferred)) return preferred;
    const legacy = path.join(res, LEGACY_PACKAGED_GUI_DIR);
    if (exists(legacy)) return legacy;
    return preferred;
  }
  return path.resolve(opts.appDir, "..", "..", "gui", "build");
}

export interface WindowsScriptsOptions {
  isPackaged: boolean;
  resourcesPath?: string;
  appDir: string;
  exists?: (p: string) => boolean;
}

/** 定位 scripts/windows：打包后在 resources/scripts/windows，开发时在仓库根 scripts/windows。 */
export function resolveWindowsScriptsDir(opts: WindowsScriptsOptions): string {
  if (opts.isPackaged) return path.join(opts.resourcesPath ?? opts.appDir, PACKAGED_WINDOWS_SCRIPTS_DIR);
  return path.resolve(opts.appDir, "..", "..", "..", "scripts", "windows");
}

export function resolveWindowsScript(opts: WindowsScriptsOptions, name: WindowsScriptName): string {
  return path.join(resolveWindowsScriptsDir(opts), name);
}

/** 生成在 Windows PowerShell 中运行某个脚本的命令行（不执行）。 */
export function buildPowerShellCommand(scriptPath: string, args: readonly string[] = []): string {
  const quote = (s: string) => (/[\s'"]/.test(s) ? "'" + s.replace(/'/g, "''") + "'" : s);
  return ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", quote(scriptPath), ...args.map(quote)].join(" ");
}

export interface ToolchainConfigSummary {
  idfPath: string | null;
  idfToolsPath: string | null;
  pythonEnvPath: string | null;
  esptoolPath: string | null;
  idfVersion: string | null;
  ready: boolean;
}

/**
 * 解析 detect-toolchain.ps1 -WriteConfig 写出的 ~/.nexora/toolchain.json。
 * 字段与脚本输出保持一致；格式不合法时返回 null。
 */
export function parseToolchainConfig(text: string): ToolchainConfigSummary | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const str = (k: string): string | null => (typeof o[k] === "string" && (o[k] as string).length > 0 ? (o[k] as string) : null);
  return {
    idfPath: str("idfPath"),
    idfToolsPath: str("idfToolsPath"),
    pythonEnvPath: str("pythonEnvPath"),
    esptoolPath: str("esptoolPath"),
    idfVersion: str("idfVersion"),
    ready: o.ready === true,
  };
}

/** Windows 下 Nexora 本地工具链配置默认路径：%USERPROFILE%\.nexora\toolchain.json（与本地代理 ~/.nexora 一致）。 */
export function defaultToolchainConfigPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === "win32") return path.win32.join(env.USERPROFILE || home, ".nexora", "toolchain.json");
  return path.posix.join(home, ".nexora", "toolchain.json");
}

type Target = { target?: unknown; arch?: unknown };
export interface BuilderConfigLike {
  appId?: unknown;
  productName?: unknown;
  asar?: unknown;
  asarUnpack?: unknown;
  directories?: { output?: unknown };
  extraResources?: unknown;
  win?: { icon?: unknown; target?: unknown };
  nsis?: Record<string, unknown>;
  portable?: Record<string, unknown>;
}

/** 校验 electron-builder 配置是否满足 Nexora Windows 发布要求，返回问题列表（空数组表示通过）。 */
export function validateBuilderConfig(cfg: BuilderConfigLike, opts: { exists?: (p: string) => boolean; baseDir?: string } = {}): string[] {
  const issues: string[] = [];
  const exists = opts.exists ?? existsSync;
  if (typeof cfg.appId !== "string" || !cfg.appId) issues.push("缺少 appId");
  if (cfg.productName !== "Nexora") issues.push("productName 必须为 Nexora");
  if (cfg.asar !== true) issues.push("asar 必须为 true");
  if (cfg.directories?.output !== "release") issues.push("directories.output 必须为 release");

  const unpack = Array.isArray(cfg.asarUnpack) ? cfg.asarUnpack.map(String) : [];
  for (const need of ["serialport", "@serialport", "node-gyp-build", "**/*.node"]) {
    if (!unpack.some((p) => p.includes(need))) issues.push("asarUnpack 缺少 " + need);
  }

  const targets = Array.isArray(cfg.win?.target) ? (cfg.win!.target as Array<Target | string>) : [];
  const has = (name: string) => targets.some((t) => typeof t === "object" && t !== null && t.target === name &&
    Array.isArray(t.arch) && (t.arch as unknown[]).includes("x64"));
  if (!has("nsis")) issues.push("win.target 缺少 nsis x64");
  if (!has("portable")) issues.push("win.target 缺少 portable x64");

  const icon = cfg.win?.icon;
  if (typeof icon !== "string" || !icon.endsWith(".ico")) issues.push("win.icon 必须指向 .ico");
  else if (opts.baseDir && !exists(path.join(opts.baseDir, icon))) issues.push("win.icon 文件不存在: " + icon);

  const nsis = cfg.nsis ?? {};
  if (nsis.oneClick !== false) issues.push("nsis.oneClick 必须为 false");
  if (nsis.allowToChangeInstallationDirectory !== true) issues.push("nsis.allowToChangeInstallationDirectory 必须为 true");
  if (nsis.createDesktopShortcut !== true) issues.push("nsis.createDesktopShortcut 必须为 true");
  if (nsis.createStartMenuShortcut !== true) issues.push("nsis.createStartMenuShortcut 必须为 true");
  if (nsis.shortcutName !== "Nexora") issues.push("nsis.shortcutName 必须为 Nexora");
  const langs = Array.isArray(nsis.installerLanguages) ? nsis.installerLanguages : [];
  if (!langs.includes("zh_CN") || !langs.includes("en_US")) issues.push("nsis.installerLanguages 需包含 zh_CN 与 en_US");

  const portableName = cfg.portable?.artifactName;
  if (typeof portableName !== "string" || !portableName.includes("portable")) issues.push("portable.artifactName 需包含 portable");

  const extra = Array.isArray(cfg.extraResources) ? (cfg.extraResources as Array<{ from?: unknown; to?: unknown }>) : [];
  const maps = (from: string, to: string) => extra.some((e) => typeof e.from === "string" && e.from.replace(/\\/g, "/").endsWith(from) && e.to === to);
  if (!maps("apps/gui/build", PACKAGED_GUI_DIR) && !extra.some((e) => e.from === "../gui/build" && e.to === PACKAGED_GUI_DIR)) issues.push("extraResources 缺少 apps/gui/build → gui-build");
  if (!extra.some((e) => typeof e.from === "string" && e.from.replace(/\\/g, "/").endsWith("scripts/windows") && e.to === "scripts/windows")) issues.push("extraResources 缺少 scripts/windows");
  return issues;
}

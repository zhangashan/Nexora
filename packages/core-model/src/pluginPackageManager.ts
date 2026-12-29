import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile as fsWriteFile } from "node:fs/promises";
import path from "node:path";
import {
  PLUGIN_KINDS,
  PLUGIN_PERMISSIONS,
  type AnyNexoraPlugin,
  type PluginPermission,
  type PluginRegistry,
} from "./plugins.js";

/**
 * 第三方插件包管理器与本地/远程注册表安装器
 * 对应规划书第 16.3 节：版本、依赖、兼容平台、MCU、权限审查、安装来源及运行时注册表联动。
 */

export type PluginPlatform = "win32" | "darwin" | "linux" | "web";

export interface PluginPackageSource {
  type: "local-dir" | "local-manifest" | "remote-registry";
  location: string;
}

export interface PluginPackageManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  /** 兼容的 Nexora 宿主版本范围（semver range），例如 "^1.0.0" 或 ">=1.0.0 <2.0.0" */
  nexoraVersion: string;
  supportedPlatforms?: PluginPlatform[];
  supportedMcus?: string[];
  permissions: PluginPermission[];
  /** 插件间依赖：pluginId -> semver range */
  dependencies?: Record<string, string>;
  /** 本插件包贡献的一个或多个运行时插件描述（MCU/屏幕/控件/积木/外设/模板） */
  contributions: AnyNexoraPlugin[];
  source?: PluginPackageSource;
}

export interface RemotePluginRegistryVersionEntry {
  manifestUrl?: string;
  manifest?: PluginPackageManifest;
  sha256?: string;
}

export interface RemotePluginRegistryPackageEntry {
  id: string;
  latestVersion: string;
  versions: Record<string, RemotePluginRegistryVersionEntry>;
}

export interface RemotePluginRegistryIndex {
  registryVersion: string;
  updatedAt: string;
  packages: RemotePluginRegistryPackageEntry[];
}

export interface InstalledPluginRecord {
  manifest: PluginPackageManifest;
  enabled: boolean;
  installedAt: string;
  updatedAt: string;
  source: PluginPackageSource;
  grantedPermissions: PluginPermission[];
}

export interface InstalledPluginsStoreFile {
  storeVersion: string;
  updatedAt: string;
  plugins: InstalledPluginRecord[];
}

export type PluginValidationErrorCode =
  | "MANIFEST_INVALID"
  | "VERSION_INCOMPATIBLE"
  | "PLATFORM_UNSUPPORTED"
  | "MCU_UNSUPPORTED"
  | "DEPENDENCY_MISSING"
  | "DEPENDENCY_VERSION_CONFLICT"
  | "PERMISSION_DENIED"
  | "CONTRIBUTION_CONFLICT";

export type PluginPackageErrorCode =
  | PluginValidationErrorCode
  | "NOT_FOUND"
  | "DEPENDENCY_IN_USE"
  | "REMOTE_FETCH_FAILED"
  | "REMOTE_URL_NOT_ALLOWED"
  | "CHECKSUM_MISMATCH"
  | "CHECKSUM_MISSING"
  | "IO_ERROR";

export interface PluginValidationIssue {
  code: PluginValidationErrorCode;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

export interface PluginValidationResult {
  ok: boolean;
  issues: PluginValidationIssue[];
}

export interface PluginValidationContext {
  hostVersion?: string;
  currentPlatform?: PluginPlatform;
  targetMcu?: string;
  allowedPermissions?: PluginPermission[];
  skipPermissionApproval?: boolean;
}

export class PluginPackageError extends Error {
  readonly code: PluginPackageErrorCode;
  readonly issues: PluginValidationIssue[];

  constructor(
    code: PluginPackageErrorCode,
    message: string,
    issues: PluginValidationIssue[] = []
  ) {
    super(message);
    this.name = "PluginPackageError";
    this.code = code;
    this.issues = issues;
  }
}

export interface PluginPackageManagerOptions {
  storageDir: string;
  registry: PluginRegistry;
  hostVersion?: string;
  currentPlatform?: PluginPlatform;
  targetMcu?: string;
  allowedPermissions?: PluginPermission[];
  approvePermissions?: (
    manifest: PluginPackageManifest,
    requested: PluginPermission[]
  ) => boolean | Promise<boolean>;
  fetchFn?: typeof fetch;
  /**
   * 仅用于开发/测试：允许远程安装在缺少 sha256 时继续。
   * 默认 false，缺失或不匹配的 SHA-256 都会拒绝安装。
   * 即使为 true，已提供但不匹配的 sha256 仍然拒绝。
   */
  allowUnverifiedSha256?: boolean;
}

export interface RemotePluginInstallOptions {
  /** 仅开发/测试显式开启。默认 false。 */
  allowUnverifiedSha256?: boolean;
}

// ============================================================================
// 内置轻量 Semver 解析与范围匹配（零第三方依赖）
// ============================================================================

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4],
  };
}

function compareParsedSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`无效的 semver 版本号: "${a}" vs "${b}"`);
  }
  return compareParsedSemver(pa, pb);
}

function matchesSingleComparator(ver: ParsedSemver, rawComp: string): boolean {
  const comp = rawComp.trim();
  if (!comp || comp === "*" || comp === "x" || comp === "X") {
    return true;
  }

  // 通配符形式：1.x / 1.* / 1.2.x
  const wildcardMatch = /^v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(x|X|\*))?$/.exec(comp);
  if (wildcardMatch && (comp.includes("x") || comp.includes("X") || comp.includes("*"))) {
    const major = Number(wildcardMatch[1]);
    if (ver.major !== major) return false;
    if (
      wildcardMatch[2] !== undefined &&
      wildcardMatch[2] !== "x" &&
      wildcardMatch[2] !== "X" &&
      wildcardMatch[2] !== "*"
    ) {
      return ver.minor === Number(wildcardMatch[2]);
    }
    return true;
  }

  if (comp.startsWith("^")) {
    const base = parseSemver(comp.slice(1));
    if (!base) return false;
    if (compareParsedSemver(ver, base) < 0) return false;
    const upper: ParsedSemver =
      base.major > 0
        ? { major: base.major + 1, minor: 0, patch: 0 }
        : base.minor > 0
          ? { major: 0, minor: base.minor + 1, patch: 0 }
          : { major: 0, minor: 0, patch: base.patch + 1 };
    return compareParsedSemver(ver, upper) < 0;
  }

  if (comp.startsWith("~")) {
    const base = parseSemver(comp.slice(1));
    if (!base) return false;
    if (compareParsedSemver(ver, base) < 0) return false;
    const upper: ParsedSemver = { major: base.major, minor: base.minor + 1, patch: 0 };
    return compareParsedSemver(ver, upper) < 0;
  }

  const opMatch = /^(>=|<=|>|<|=)?\s*(.+)$/.exec(comp);
  if (!opMatch) return false;
  const op = opMatch[1] ?? "=";
  const target = parseSemver(opMatch[2]);
  if (!target) return false;
  const cmp = compareParsedSemver(ver, target);
  switch (op) {
    case ">=":
      return cmp >= 0;
    case "<=":
      return cmp <= 0;
    case ">":
      return cmp > 0;
    case "<":
      return cmp < 0;
    case "=":
    default:
      return cmp === 0;
  }
}

/**
 * 判断 version 是否满足 semver range（支持精确、^、~、>=、<=、>、<、*、空格 AND 及 || OR）。
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const trimmed = range.trim();
  if (!trimmed || trimmed === "*") return true;

  const orGroups = trimmed.split("||").map((g) => g.trim()).filter(Boolean);
  if (orGroups.length === 0) return false;

  return orGroups.some((group) => {
    const tokens = group.split(/\s+/).filter(Boolean);
    return tokens.every((token) => matchesSingleComparator(parsed, token));
  });
}

// ============================================================================
// 插件包管理器实现
// ============================================================================

const INSTALLED_PLUGINS_FILENAME = "installed-plugins.json";
const LOCAL_MANIFEST_CANDIDATES = ["nexora-plugin.json", "manifest.json"] as const;
const KNOWN_PERMISSIONS = new Set<string>(PLUGIN_PERMISSIONS);
const KNOWN_KINDS = new Set<string>(PLUGIN_KINDS);

function normalizeMcuName(mcu: string): string {
  return mcu.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/**
 * 远程插件索引与清单 URL 仅允许 https://。
 * 本地开发/测试例外：http://127.0.0.1、http://localhost、http://[::1]。
 */
export function assertAllowedRemotePluginUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new PluginPackageError(
      "REMOTE_URL_NOT_ALLOWED",
      `${label} 不是合法 URL`
    );
  }
  if (parsed.protocol === "https:") {
    return parsed;
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    return parsed;
  }
  throw new PluginPackageError(
    "REMOTE_URL_NOT_ALLOWED",
    `${label} 仅允许 https://（本地回环 http://127.0.0.1、http://localhost、http://[::1] 除外），已拒绝协议 ${parsed.protocol}`
  );
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function normalizeSha256(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(trimmed)) return null;
  return trimmed;
}

export class PluginPackageManager {
  private readonly storageDir: string;
  private readonly registry: PluginRegistry;
  private readonly hostVersion: string;
  private readonly currentPlatform?: PluginPlatform;
  private readonly targetMcu?: string;
  private readonly allowedPermissions?: Set<PluginPermission>;
  private readonly approvePermissions?: PluginPackageManagerOptions["approvePermissions"];
  private readonly fetchFn: typeof fetch;
  private readonly allowUnverifiedSha256: boolean;
  private readonly installed = new Map<string, InstalledPluginRecord>();

  constructor(options: PluginPackageManagerOptions) {
    this.storageDir = options.storageDir;
    this.registry = options.registry;
    this.hostVersion = options.hostVersion ?? "1.0.0";
    this.currentPlatform = options.currentPlatform;
    this.targetMcu = options.targetMcu;
    this.allowedPermissions = options.allowedPermissions
      ? new Set(options.allowedPermissions)
      : undefined;
    this.approvePermissions = options.approvePermissions;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.allowUnverifiedSha256 = options.allowUnverifiedSha256 === true;
  }

  getInstalledFilePath(): string {
    return path.join(this.storageDir, INSTALLED_PLUGINS_FILENAME);
  }

  /**
   * 从磁盘加载已安装插件清单，并把所有处于启用状态的插件自动注册到 PluginRegistry。
   */
  async loadInstalled(): Promise<InstalledPluginRecord[]> {
    const filePath = this.getInstalledFilePath();
    this.installed.clear();

    if (!(await fileExists(filePath))) {
      return [];
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (err) {
      throw new PluginPackageError(
        "IO_ERROR",
        `读取已安装插件清单失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    let parsed: InstalledPluginsStoreFile;
    try {
      parsed = JSON.parse(raw) as InstalledPluginsStoreFile;
    } catch (err) {
      throw new PluginPackageError(
        "MANIFEST_INVALID",
        `已安装插件清单 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const records = Array.isArray(parsed.plugins) ? parsed.plugins : [];
    for (const record of records) {
      this.installed.set(record.manifest.id, record);
      if (record.enabled) {
        this.registerContributions(record.manifest);
      }
    }

    return this.listInstalled();
  }

  /**
   * 持久化当前已安装插件清单（UTF-8，兼容 Windows 中文路径）。
   */
  async saveInstalled(): Promise<string> {
    const filePath = this.getInstalledFilePath();
    const payload: InstalledPluginsStoreFile = {
      storeVersion: "1.0.0",
      updatedAt: new Date().toISOString(),
      plugins: this.listInstalled(),
    };
    try {
      await mkdir(this.storageDir, { recursive: true });
      await fsWriteFile(filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
      return filePath;
    } catch (err) {
      throw new PluginPackageError(
        "IO_ERROR",
        `保存已安装插件清单失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * 校验插件包清单：格式、semver 兼容、平台/MCU、依赖与权限审查。
   */
  async validatePackage(
    manifest: PluginPackageManifest,
    context?: PluginValidationContext
  ): Promise<PluginValidationResult> {
    const issues: PluginValidationIssue[] = [];

    if (!manifest || typeof manifest !== "object") {
      return {
        ok: false,
        issues: [{ code: "MANIFEST_INVALID", message: "插件清单必须为对象" }],
      };
    }

    if (!manifest.id || typeof manifest.id !== "string" || !manifest.id.trim()) {
      issues.push({ code: "MANIFEST_INVALID", field: "id", message: "插件 id 不能为空" });
    }
    if (!manifest.name || typeof manifest.name !== "string" || !manifest.name.trim()) {
      issues.push({ code: "MANIFEST_INVALID", field: "name", message: "插件 name 不能为空" });
    }
    if (!manifest.version || typeof manifest.version !== "string" || !parseSemver(manifest.version)) {
      issues.push({
        code: "MANIFEST_INVALID",
        field: "version",
        message: `插件版本号不是合法的 semver: "${String(manifest.version)}"`,
      });
    }
    if (!manifest.nexoraVersion || typeof manifest.nexoraVersion !== "string") {
      issues.push({
        code: "MANIFEST_INVALID",
        field: "nexoraVersion",
        message: "必须声明兼容的 nexoraVersion 范围",
      });
    }
    if (!Array.isArray(manifest.permissions)) {
      issues.push({
        code: "MANIFEST_INVALID",
        field: "permissions",
        message: "permissions 必须为数组",
      });
    }
    if (!Array.isArray(manifest.contributions)) {
      issues.push({
        code: "MANIFEST_INVALID",
        field: "contributions",
        message: "contributions 必须为数组",
      });
    }

    // 校验 contributions 基本结构与冲突
    if (Array.isArray(manifest.contributions)) {
      const seenContributionIds = new Set<string>();
      for (const contrib of manifest.contributions) {
        if (!contrib || typeof contrib !== "object" || !contrib.id || !KNOWN_KINDS.has(contrib.kind)) {
          issues.push({
            code: "MANIFEST_INVALID",
            field: "contributions",
            message: `存在无效的插件贡献项: ${JSON.stringify(contrib?.id ?? null)}`,
          });
          continue;
        }
        if (seenContributionIds.has(contrib.id)) {
          issues.push({
            code: "CONTRIBUTION_CONFLICT",
            field: "contributions",
            message: `插件包内存在重复的 contribution id: "${contrib.id}"`,
          });
        }
        seenContributionIds.add(contrib.id);

        // 检查是否与其他已安装插件的 contribution id 冲突
        for (const existing of this.installed.values()) {
          if (existing.manifest.id === manifest.id) continue;
          if (existing.manifest.contributions.some((c) => c.id === contrib.id)) {
            issues.push({
              code: "CONTRIBUTION_CONFLICT",
              field: "contributions",
              message: `贡献项 "${contrib.id}" 与已安装插件 "${existing.manifest.id}" 冲突`,
              details: { conflictingPluginId: existing.manifest.id, contributionId: contrib.id },
            });
          }
        }
      }
    }

    // 宿主版本兼容性检查
    const hostVersion = context?.hostVersion ?? this.hostVersion;
    if (
      manifest.nexoraVersion &&
      typeof manifest.nexoraVersion === "string" &&
      !satisfiesSemverRange(hostVersion, manifest.nexoraVersion)
    ) {
      issues.push({
        code: "VERSION_INCOMPATIBLE",
        field: "nexoraVersion",
        message: `宿主版本 ${hostVersion} 不满足插件要求的 ${manifest.nexoraVersion}`,
        details: { hostVersion, required: manifest.nexoraVersion },
      });
    }

    // 平台兼容性检查
    const platform = context?.currentPlatform ?? this.currentPlatform;
    if (
      platform &&
      Array.isArray(manifest.supportedPlatforms) &&
      manifest.supportedPlatforms.length > 0 &&
      !manifest.supportedPlatforms.includes(platform)
    ) {
      issues.push({
        code: "PLATFORM_UNSUPPORTED",
        field: "supportedPlatforms",
        message: `当前平台 "${platform}" 不在支持列表 [${manifest.supportedPlatforms.join(", ")}] 内`,
        details: { currentPlatform: platform, supportedPlatforms: manifest.supportedPlatforms },
      });
    }

    // MCU 兼容性检查
    const targetMcu = context?.targetMcu ?? this.targetMcu;
    if (
      targetMcu &&
      Array.isArray(manifest.supportedMcus) &&
      manifest.supportedMcus.length > 0
    ) {
      const normalizedTarget = normalizeMcuName(targetMcu);
      const matched = manifest.supportedMcus.some(
        (m) => normalizeMcuName(m) === normalizedTarget
      );
      if (!matched) {
        issues.push({
          code: "MCU_UNSUPPORTED",
          field: "supportedMcus",
          message: `目标 MCU "${targetMcu}" 不在支持列表 [${manifest.supportedMcus.join(", ")}] 内`,
          details: { targetMcu, supportedMcus: manifest.supportedMcus },
        });
      }
    }

    // 插件依赖解析与 semver 范围校验
    if (manifest.dependencies && typeof manifest.dependencies === "object") {
      for (const [depId, depRange] of Object.entries(manifest.dependencies)) {
        const depRecord = this.installed.get(depId);
        if (!depRecord) {
          issues.push({
            code: "DEPENDENCY_MISSING",
            field: "dependencies",
            message: `缺少依赖插件 "${depId}" (要求版本 ${depRange})`,
            details: { dependencyId: depId, requiredRange: depRange },
          });
          continue;
        }
        if (!satisfiesSemverRange(depRecord.manifest.version, depRange)) {
          issues.push({
            code: "DEPENDENCY_VERSION_CONFLICT",
            field: "dependencies",
            message: `依赖插件 "${depId}" 已安装版本 ${depRecord.manifest.version} 不满足要求 ${depRange}`,
            details: {
              dependencyId: depId,
              installedVersion: depRecord.manifest.version,
              requiredRange: depRange,
            },
          });
        }
      }
    }

    // 权限合法性与审查
    if (Array.isArray(manifest.permissions)) {
      for (const perm of manifest.permissions) {
        if (!KNOWN_PERMISSIONS.has(perm)) {
          issues.push({
            code: "MANIFEST_INVALID",
            field: "permissions",
            message: `声明了未知权限 "${String(perm)}"`,
          });
        }
      }

      const allowedSet = context?.allowedPermissions
        ? new Set(context.allowedPermissions)
        : this.allowedPermissions;
      if (allowedSet) {
        const disallowed = manifest.permissions.filter((p) => !allowedSet.has(p));
        if (disallowed.length > 0) {
          issues.push({
            code: "PERMISSION_DENIED",
            field: "permissions",
            message: `插件请求了未授权权限: ${disallowed.join(", ")}`,
            details: { disallowed },
          });
        }
      }

      if (
        !context?.skipPermissionApproval &&
        this.approvePermissions &&
        manifest.permissions.length > 0 &&
        !issues.some((i) => i.code === "PERMISSION_DENIED")
      ) {
        const approved = await this.approvePermissions(manifest, [...manifest.permissions]);
        if (!approved) {
          issues.push({
            code: "PERMISSION_DENIED",
            field: "permissions",
            message: `用户或策略拒绝授予插件 "${manifest.id}" 权限: ${manifest.permissions.join(", ")}`,
            details: { requested: manifest.permissions },
          });
        }
      }
    }

    return { ok: issues.length === 0, issues };
  }

  /**
   * 直接从内存中的清单安装插件包，验证通过后持久化并自动注册到 PluginRegistry。
   */
  async installFromManifest(
    manifest: PluginPackageManifest,
    source?: PluginPackageSource
  ): Promise<InstalledPluginRecord> {
    const validation = await this.validatePackage(manifest);
    if (!validation.ok) {
      const first = validation.issues[0];
      throw new PluginPackageError(
        first?.code ?? "MANIFEST_INVALID",
        validation.issues.map((i) => i.message).join("; "),
        validation.issues
      );
    }

    const existing = this.installed.get(manifest.id);
    if (existing && existing.enabled) {
      this.unregisterContributions(existing.manifest);
    }

    const now = new Date().toISOString();
    const resolvedSource: PluginPackageSource = source ??
      manifest.source ?? { type: "local-manifest", location: manifest.id };

    const record: InstalledPluginRecord = {
      manifest: {
        ...manifest,
        source: resolvedSource,
      },
      enabled: true,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
      source: resolvedSource,
      grantedPermissions: [...manifest.permissions],
    };

    this.installed.set(manifest.id, record);
    this.registerContributions(record.manifest);
    await this.saveInstalled();
    return record;
  }

  /**
   * 从本地插件目录读取 nexora-plugin.json 或 manifest.json 并安装。
   */
  async installFromLocalDir(dirPath: string): Promise<InstalledPluginRecord> {
    const resolvedDir = path.resolve(dirPath);
    let manifestPath: string | null = null;
    for (const candidate of LOCAL_MANIFEST_CANDIDATES) {
      const fullPath = path.join(resolvedDir, candidate);
      if (await fileExists(fullPath)) {
        manifestPath = fullPath;
        break;
      }
    }

    if (!manifestPath) {
      throw new PluginPackageError(
        "MANIFEST_INVALID",
        `目录 "${resolvedDir}" 中未找到 ${LOCAL_MANIFEST_CANDIDATES.join(" 或 ")}`
      );
    }

    let raw: string;
    try {
      raw = await readFile(manifestPath, "utf8");
    } catch (err) {
      throw new PluginPackageError(
        "IO_ERROR",
        `读取插件清单 "${manifestPath}" 失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    let manifest: PluginPackageManifest;
    try {
      manifest = JSON.parse(raw) as PluginPackageManifest;
    } catch (err) {
      throw new PluginPackageError(
        "MANIFEST_INVALID",
        `插件清单 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    return this.installFromManifest(manifest, {
      type: "local-dir",
      location: resolvedDir,
    });
  }

  /**
   * 从远程注册表索引 URL 解析并安装指定插件包（支持版本选择与可选 SHA-256 校验）。
   */
  async installFromRemoteRegistry(
    indexUrl: string,
    pluginId: string,
    version?: string,
    options?: RemotePluginInstallOptions
  ): Promise<InstalledPluginRecord> {
    assertAllowedRemotePluginUrl(indexUrl, "远程插件索引 URL");
    const allowUnverified =
      options?.allowUnverifiedSha256 === true || this.allowUnverifiedSha256;

    let indexRes: Response;
    try {
      indexRes = await this.fetchRemote(indexUrl, "远程插件索引 URL");
    } catch (err) {
      if (err instanceof PluginPackageError) throw err;
      throw new PluginPackageError(
        "REMOTE_FETCH_FAILED",
        `请求远程插件索引失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (!indexRes.ok) {
      throw new PluginPackageError(
        "REMOTE_FETCH_FAILED",
        `远程插件索引返回 HTTP ${indexRes.status}`
      );
    }

    let index: RemotePluginRegistryIndex;
    try {
      index = (await indexRes.json()) as RemotePluginRegistryIndex;
    } catch (err) {
      throw new PluginPackageError(
        "MANIFEST_INVALID",
        `远程插件索引 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const pkgEntry = index.packages?.find((p) => p.id === pluginId);
    if (!pkgEntry) {
      throw new PluginPackageError(
        "NOT_FOUND",
        `远程注册表中未找到插件 "${pluginId}"`
      );
    }

    const targetVersion = version ?? pkgEntry.latestVersion;
    const versionEntry = pkgEntry.versions?.[targetVersion];
    if (!versionEntry) {
      throw new PluginPackageError(
        "NOT_FOUND",
        `远程注册表中插件 "${pluginId}" 不存在版本 "${targetVersion}"`
      );
    }

    let manifest: PluginPackageManifest;
    let sourceLocation = indexUrl;

    if (versionEntry.manifest) {
      manifest = versionEntry.manifest;
      this.verifySha256(
        pluginId,
        targetVersion,
        versionEntry.sha256,
        sha256Hex(JSON.stringify(manifest)),
        allowUnverified,
        "内嵌清单"
      );
    } else if (versionEntry.manifestUrl) {
      const resolvedUrl = new URL(versionEntry.manifestUrl, indexUrl).toString();
      assertAllowedRemotePluginUrl(resolvedUrl, "远程插件清单 URL");
      sourceLocation = resolvedUrl;
      let manifestRes: Response;
      try {
        manifestRes = await this.fetchRemote(resolvedUrl, "远程插件清单 URL");
      } catch (err) {
        if (err instanceof PluginPackageError) throw err;
        throw new PluginPackageError(
          "REMOTE_FETCH_FAILED",
          `下载远程插件清单失败: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      if (!manifestRes.ok) {
        throw new PluginPackageError(
          "REMOTE_FETCH_FAILED",
          `远程插件清单返回 HTTP ${manifestRes.status}`
        );
      }
      const rawBytes = new Uint8Array(await manifestRes.arrayBuffer());
      const rawText = new TextDecoder("utf-8").decode(rawBytes);
      this.verifySha256(
        pluginId,
        targetVersion,
        versionEntry.sha256,
        sha256Hex(rawBytes),
        allowUnverified,
        "清单文件"
      );
      try {
        manifest = JSON.parse(rawText) as PluginPackageManifest;
      } catch (err) {
        throw new PluginPackageError(
          "MANIFEST_INVALID",
          `远程插件清单 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } else {
      throw new PluginPackageError(
        "MANIFEST_INVALID",
        `远程索引中插件 "${pluginId}@${targetVersion}" 缺少 manifest 或 manifestUrl`
      );
    }

    return this.installFromManifest(manifest, {
      type: "remote-registry",
      location: sourceLocation,
    });
  }

  private verifySha256(
    pluginId: string,
    targetVersion: string,
    expectedRaw: string | undefined,
    actualDigest: string,
    allowUnverified: boolean,
    label: string
  ): void {
    const expected = normalizeSha256(expectedRaw);
    if (!expected) {
      if (typeof expectedRaw === "string" && expectedRaw.trim().length > 0) {
        throw new PluginPackageError(
          "CHECKSUM_MISMATCH",
          `插件 "${pluginId}@${targetVersion}" 的 ${label} SHA-256 格式无效`
        );
      }
      if (!allowUnverified) {
        throw new PluginPackageError(
          "CHECKSUM_MISSING",
          `插件 "${pluginId}@${targetVersion}" 的 ${label} 缺少 SHA-256，已拒绝远程安装`
        );
      }
      return;
    }
    if (actualDigest.toLowerCase() !== expected) {
      throw new PluginPackageError(
        "CHECKSUM_MISMATCH",
        `插件 "${pluginId}@${targetVersion}" SHA-256 校验失败: 期望 ${expected}，实际 ${actualDigest}`
      );
    }
  }

  /**
   * 拉取远程资源，并在跟随重定向前重新校验目标 URL，避免跳转到非 HTTPS / 非回环地址。
   */
  private async fetchRemote(initialUrl: string, label: string): Promise<Response> {
    let current = initialUrl;
    for (let hop = 0; hop < 5; hop++) {
      assertAllowedRemotePluginUrl(current, label);
      const res = await this.fetchFn(current, { redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          throw new PluginPackageError(
            "REMOTE_FETCH_FAILED",
            `${label} 返回重定向但缺少 Location`
          );
        }
        current = new URL(location, current).toString();
        continue;
      }
      return res;
    }
    throw new PluginPackageError("REMOTE_FETCH_FAILED", `${label} 重定向次数过多`);
  }

  /**
   * 启用已安装插件并将其贡献项注册到运行时 PluginRegistry。
   */
  async enable(pluginId: string): Promise<InstalledPluginRecord> {
    const record = this.installed.get(pluginId);
    if (!record) {
      throw new PluginPackageError("NOT_FOUND", `插件 "${pluginId}" 未安装`);
    }
    if (record.enabled) {
      return record;
    }

    // 启用前检查依赖项是否已安装且兼容
    const validation = await this.validatePackage(record.manifest, {
      skipPermissionApproval: true,
    });
    if (!validation.ok) {
      const first = validation.issues[0];
      throw new PluginPackageError(
        first?.code ?? "MANIFEST_INVALID",
        validation.issues.map((i) => i.message).join("; "),
        validation.issues
      );
    }

    record.enabled = true;
    record.updatedAt = new Date().toISOString();
    this.registerContributions(record.manifest);
    await this.saveInstalled();
    return record;
  }

  /**
   * 禁用已安装插件并从运行时 PluginRegistry 注销其贡献项。
   */
  async disable(pluginId: string): Promise<InstalledPluginRecord> {
    const record = this.installed.get(pluginId);
    if (!record) {
      throw new PluginPackageError("NOT_FOUND", `插件 "${pluginId}" 未安装`);
    }
    if (!record.enabled) {
      return record;
    }

    this.unregisterContributions(record.manifest);
    record.enabled = false;
    record.updatedAt = new Date().toISOString();
    await this.saveInstalled();
    return record;
  }

  /**
   * 卸载插件包：默认阻止被其他已安装插件依赖的包被卸载（可传 force: true 强制卸载）。
   */
  async uninstall(
    pluginId: string,
    options?: { force?: boolean }
  ): Promise<boolean> {
    const record = this.installed.get(pluginId);
    if (!record) {
      throw new PluginPackageError("NOT_FOUND", `插件 "${pluginId}" 未安装`);
    }

    if (!options?.force) {
      const dependents: string[] = [];
      for (const other of this.installed.values()) {
        if (other.manifest.id === pluginId) continue;
        if (other.manifest.dependencies && pluginId in other.manifest.dependencies) {
          dependents.push(other.manifest.id);
        }
      }
      if (dependents.length > 0) {
        throw new PluginPackageError(
          "DEPENDENCY_IN_USE",
          `无法卸载插件 "${pluginId}"，以下插件依赖它: ${dependents.join(", ")}`
        );
      }
    }

    if (record.enabled) {
      this.unregisterContributions(record.manifest);
    }
    this.installed.delete(pluginId);
    await this.saveInstalled();
    return true;
  }

  listInstalled(): InstalledPluginRecord[] {
    return Array.from(this.installed.values());
  }

  getInstalled(pluginId: string): InstalledPluginRecord | undefined {
    return this.installed.get(pluginId);
  }

  private registerContributions(manifest: PluginPackageManifest): void {
    for (const contrib of manifest.contributions) {
      if (!this.registry.has(contrib.id)) {
        this.registry.register(contrib);
      }
    }
  }

  private unregisterContributions(manifest: PluginPackageManifest): void {
    for (const contrib of manifest.contributions) {
      this.registry.unregister(contrib.id);
    }
  }
}

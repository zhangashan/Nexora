import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  HostError,
  PLUGIN_PERMISSIONS,
  type PluginBlockContribution,
  type PluginContributions,
  type PluginManifest,
  type PluginPeripheralContribution,
} from "@nexora/contracts";

export const MANIFEST_FILENAME = "nexora-plugin.json";

export const ALLOWED_PLUGIN_PERMISSIONS: ReadonlySet<string> = new Set<string>(PLUGIN_PERMISSIONS);

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function invalid(message: string): never {
  throw new HostError("INVALID_ARGUMENT", message);
}

export function validatePluginId(id: unknown): string {
  if (typeof id !== "string" || !id.trim()) invalid("插件 id 不能为空");
  const trimmed = id.trim();
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\") || trimmed.endsWith(".")) {
    invalid("插件 id 包含非法字符或路径段：" + trimmed);
  }
  if (!PLUGIN_ID_RE.test(trimmed)) {
    invalid("插件 id 格式不合法（仅允许小写字母、数字、点、下划线、连字符，长度 2-64）：" + trimmed);
  }
  return trimmed;
}

export function validateSemver(version: unknown): string {
  if (typeof version !== "string" || !SEMVER_RE.test(version.trim())) {
    invalid("插件 version 必须符合 SemVer 格式（如 1.0.0）");
  }
  return version.trim();
}

function optionalText(value: unknown, field: string, maxLen: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") invalid(`清单字段 ${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLen) invalid(`清单字段 ${field} 长度不能超过 ${maxLen}`);
  return trimmed;
}

function validateRelativeEntry(entry: unknown): string | undefined {
  if (entry === undefined || entry === null) return undefined;
  if (typeof entry !== "string" || !entry.trim()) invalid("清单字段 entry 必须是非空相对路径");
  const raw = entry.trim();
  if (path.isAbsolute(raw) || raw.includes("\\")) invalid("清单字段 entry 不允许使用绝对路径或反斜杠");
  const normalized = path.posix.normalize(raw);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    invalid("清单字段 entry 不允许跳出插件目录");
  }
  return normalized;
}

function validatePermissions(raw: unknown): string[] {
  if (!Array.isArray(raw)) invalid("清单必须声明 permissions 数组");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) invalid("permissions 数组中每一项必须是非空字符串");
    const perm = item.trim();
    if (!ALLOWED_PLUGIN_PERMISSIONS.has(perm)) {
      invalid(`包含未受支持的权限声明：${perm}`);
    }
    if (!seen.has(perm)) {
      seen.add(perm);
      out.push(perm);
    }
  }
  return out;
}

function validateContributions(raw: unknown): PluginContributions | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) invalid("清单字段 contributions 必须是对象");
  const obj = raw as Record<string, unknown>;
  const out: PluginContributions = {};

  if (obj.boards !== undefined) {
    if (!Array.isArray(obj.boards) || obj.boards.some((b) => typeof b !== "string" || !b.trim())) {
      invalid("contributions.boards 必须是非空字符串数组");
    }
    out.boards = obj.boards.map((b) => (b as string).trim());
  }

  if (obj.peripherals !== undefined) {
    if (!Array.isArray(obj.peripherals)) invalid("contributions.peripherals 必须是数组");
    out.peripherals = obj.peripherals.map((item, idx): PluginPeripheralContribution => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid(`contributions.peripherals[${idx}] 必须是对象`);
      }
      const p = item as Record<string, unknown>;
      if (typeof p.id !== "string" || !p.id.trim()) invalid(`contributions.peripherals[${idx}].id 不能为空`);
      if (typeof p.name !== "string" || !p.name.trim()) invalid(`contributions.peripherals[${idx}].name 不能为空`);
      const entry: PluginPeripheralContribution = { id: p.id.trim(), name: p.name.trim() };
      const cat = optionalText(p.category, `peripherals[${idx}].category`, 64);
      if (cat) entry.category = cat;
      const desc = optionalText(p.description, `peripherals[${idx}].description`, 300);
      if (desc) entry.description = desc;
      if (p.pins !== undefined) {
        if (!Array.isArray(p.pins) || p.pins.some((pin) => typeof pin !== "string" || !pin.trim())) {
          invalid(`contributions.peripherals[${idx}].pins 必须是非空字符串数组`);
        }
        entry.pins = p.pins.map((pin) => (pin as string).trim());
      }
      return entry;
    });
  }

  if (obj.blocks !== undefined) {
    if (!Array.isArray(obj.blocks)) invalid("contributions.blocks 必须是数组");
    out.blocks = obj.blocks.map((item, idx): PluginBlockContribution => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid(`contributions.blocks[${idx}] 必须是对象`);
      }
      const b = item as Record<string, unknown>;
      if (typeof b.opcode !== "string" || !b.opcode.trim()) invalid(`contributions.blocks[${idx}].opcode 不能为空`);
      if (typeof b.text !== "string" || !b.text.trim()) invalid(`contributions.blocks[${idx}].text 不能为空`);
      const entry: PluginBlockContribution = { opcode: b.opcode.trim(), text: b.text.trim() };
      const cat = optionalText(b.category, `blocks[${idx}].category`, 64);
      if (cat) entry.category = cat;
      const desc = optionalText(b.description, `blocks[${idx}].description`, 300);
      if (desc) entry.description = desc;
      return entry;
    });
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function validateManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    invalid("nexora-plugin.json 必须是有效的 JSON 对象");
  }
  const obj = raw as Record<string, unknown>;
  const id = validatePluginId(obj.id);
  if (typeof obj.name !== "string" || !obj.name.trim()) invalid("插件 name 不能为空");
  const name = obj.name.trim();
  if (name.length > 100) invalid("插件 name 长度不能超过 100");
  const version = validateSemver(obj.version);
  const permissions = validatePermissions(obj.permissions);

  const manifest: PluginManifest = { id, name, version, permissions };
  const description = optionalText(obj.description, "description", 500);
  if (description) manifest.description = description;
  const author = optionalText(obj.author, "author", 100);
  if (author) manifest.author = author;
  const nexoraVersion = optionalText(obj.nexoraVersion, "nexoraVersion", 64);
  if (nexoraVersion) manifest.nexoraVersion = nexoraVersion;
  const entry = validateRelativeEntry(obj.entry);
  if (entry) manifest.entry = entry;
  const contributions = validateContributions(obj.contributions);
  if (contributions) manifest.contributions = contributions;

  return manifest;
}

export function isPathInside(parentDir: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function readPluginManifest(dirPath: string): Promise<PluginManifest> {
  const resolvedDir = path.resolve(dirPath);
  let dirStat;
  try {
    dirStat = await stat(resolvedDir);
  } catch {
    throw new HostError("NOT_FOUND", "插件目录不存在：" + dirPath);
  }
  if (!dirStat.isDirectory()) {
    invalid("插件路径必须是目录：" + dirPath);
  }

  const manifestFile = path.join(resolvedDir, MANIFEST_FILENAME);
  let rawText: string;
  try {
    rawText = await readFile(manifestFile, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      invalid(`插件目录缺少 ${MANIFEST_FILENAME} 清单文件`);
    }
    throw e;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    invalid(`${MANIFEST_FILENAME} 不是合法的 JSON 格式`);
  }

  const manifest = validateManifest(parsed);
  if (manifest.entry) {
    const entryPath = path.resolve(resolvedDir, manifest.entry);
    if (!isPathInside(resolvedDir, entryPath)) {
      invalid("清单字段 entry 指向了插件目录之外");
    }
    let entryStat;
    try {
      entryStat = await stat(entryPath);
    } catch {
      invalid(`插件入口文件不存在：${manifest.entry}`);
    }
    if (!entryStat.isFile()) {
      invalid(`插件入口必须是一个文件：${manifest.entry}`);
    }
  }

  return manifest;
}

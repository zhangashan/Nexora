import { createHash } from "node:crypto";

export type CodeZone = "generated" | "user" | "framework";

export interface ZoneGuardResult {
  allowed: boolean;
  zone: CodeZone;
  normalizedPath: string;
  code?: "USER_ZONE_PROTECTED" | "FRAMEWORK_ZONE_READONLY" | "OUTSIDE_GENERATED_ZONE";
  reason?: string;
}

const FRAMEWORK_PREFIXES = [
  "framework/",
  "sdk/",
  "components/",
  "managed_components/",
  "esp-idf/",
  "firmware/components/",
  "third_party/",
] as const;

/**
 * 将路径统一规范化为 POSIX 相对路径（兼容 Windows 路径如 F:\嵌入式\...）。
 */
export function normalizeProjectPath(filePath: string): string {
  const unified = filePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  return unified.replace(/\/{2,}/g, "/");
}

/**
 * 根据路径前缀识别文件所属区域：generated / user / framework。
 */
export function classifyFileZone(filePath: string): CodeZone {
  const normalized = normalizeProjectPath(filePath);
  const lower = normalized.toLowerCase();

  if (lower === "generated" || lower.startsWith("generated/")) {
    return "generated";
  }
  if (lower === "user" || lower.startsWith("user/")) {
    return "user";
  }
  for (const prefix of FRAMEWORK_PREFIXES) {
    if (lower === prefix.slice(0, -1) || lower.startsWith(prefix)) {
      return "framework";
    }
  }
  // 匹配嵌套路径中包含 /generated/ 或 /user/
  if (lower.includes("/generated/")) {
    return "generated";
  }
  if (lower.includes("/user/")) {
    return "user";
  }
  return "framework";
}

/**
 * 代码生成器写入守卫：生成器仅允许写入 generated/ 目录，严禁覆盖或删除 user/ 与只读框架代码。
 */
export function assertWritableByGenerator(filePath: string): ZoneGuardResult {
  const normalizedPath = normalizeProjectPath(filePath);
  const zone = classifyFileZone(normalizedPath);

  if (zone === "generated") {
    return { allowed: true, zone, normalizedPath };
  }
  if (zone === "user") {
    return {
      allowed: false,
      zone,
      normalizedPath,
      code: "USER_ZONE_PROTECTED",
      reason: `禁止代码生成器覆盖用户目录文件 "${normalizedPath}"（user/ 目录受严格保护）`,
    };
  }
  return {
    allowed: false,
    zone,
    normalizedPath,
    code: "FRAMEWORK_ZONE_READONLY",
    reason: `禁止代码生成器写入只读框架文件 "${normalizedPath}"`,
  };
}

/**
 * 用户编辑守卫：允许编辑 user/ 与受控 generated/，禁止直接修改只读框架代码。
 */
export function assertWritableByUser(filePath: string): ZoneGuardResult {
  const normalizedPath = normalizeProjectPath(filePath);
  const zone = classifyFileZone(normalizedPath);

  if (zone === "framework") {
    return {
      allowed: false,
      zone,
      normalizedPath,
      code: "FRAMEWORK_ZONE_READONLY",
      reason: `只读框架代码 "${normalizedPath}" 不允许直接编辑，请在 user/ 目录中扩展`,
    };
  }
  return { allowed: true, zone, normalizedPath };
}

/**
 * 过滤生成输出集合，拦截任何越界写入 user/ 或 framework/ 的条目并返回诊断信息。
 */
export function filterProtectedGeneratorWrites(
  files: Record<string, string>
): {
  allowedFiles: Record<string, string>;
  blocked: ZoneGuardResult[];
} {
  const allowedFiles: Record<string, string> = {};
  const blocked: ZoneGuardResult[] = [];

  for (const [filePath, content] of Object.entries(files)) {
    const check = assertWritableByGenerator(filePath);
    if (check.allowed) {
      allowedFiles[check.normalizedPath] = content;
    } else {
      blocked.push(check);
    }
  }
  return { allowedFiles, blocked };
}

export function computeContentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

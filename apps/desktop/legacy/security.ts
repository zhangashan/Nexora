/**
 * Desktop Electron security helpers (SEC-06 / SEC-07).
 * Pure, Node-safe functions — unit-tested directly without importing Electron.
 */
import * as path from "node:path";

/** Works even when Vitest aliases node:path to the browser shim (no isAbsolute). */
function isAbsolutePath(p: string): boolean {
  if (typeof (path as { isAbsolute?: (s: string) => boolean }).isAbsolute === "function") {
    return path.isAbsolute(p);
  }
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
}

export type DesktopRuntimeMode = "development" | "production";

export interface DesktopCspOptions {
  mode: DesktopRuntimeMode;
  /** Dev Vite origin, e.g. http://127.0.0.1:5173 — ignored in production */
  devServerOrigin?: string;
}

export const DESKTOP_EVENT_CHANNELS = [
  "toolchain:build-log",
  "toolchain:flash-progress",
  "ai:chat-stream",
  "device:data",
  "device:changed",
] as const;

export const DESKTOP_EVENT_CHANNEL_PREFIXES = ["ai:", "toolchain:", "device:"] as const;

export const DESKTOP_INVOKE_CHANNELS = [
  "project:open",
  "project:save",
  "project:createFromTemplate",
  "project:setMode",
  "toolchain:detect",
  "toolchain:build",
  "toolchain:flash",
  "toolchain:precheck",
  "codegen:generate",
  "device:list",
  "device:acquire",
  "device:release",
  "device:write",
  "debug:connect",
  "debug:disconnect",
  "debug:session",
  "hardware:validate",
  "hardware:analyze-pins",
  "ai:getProfiles",
  "ai:saveProfile",
  "ai:deleteProfile",
  "ai:setApiKey",
  "ai:hasApiKey",
  "ai:deleteApiKey",
  "ai:testConnection",
  "ai:chatRequest",
  "secrets:set",
  "secrets:get",
  "secrets:delete",
  "secrets:isAvailable",
] as const;

/** Meta CSP (no frame-ancestors — that directive only works via HTTP headers). */
export function buildDesktopCspMeta(options: DesktopCspOptions): string {
  return buildDesktopCspDirectives(options, { includeFrameAncestors: false }).join("; ");
}

/** Full CSP for session.webRequest.onHeadersReceived (includes frame-ancestors). */
export function buildDesktopCspHeader(options: DesktopCspOptions): string {
  return buildDesktopCspDirectives(options, { includeFrameAncestors: true }).join("; ");
}

export function buildDesktopCspDirectives(
  options: DesktopCspOptions,
  flags: { includeFrameAncestors: boolean }
): string[] {
  const isDev = options.mode === "development";
  const origin = (options.devServerOrigin ?? "").replace(/\/$/, "");

  const scriptSrc = isDev
    ? ["'self'", "'unsafe-inline'", "'unsafe-eval'", origin].filter(Boolean)
    : ["'self'"];

  const connectSrc = isDev
    ? [
        "'self'",
        origin,
        origin.replace(/^http/, "ws"),
        "http://127.0.0.1:*",
        "http://localhost:*",
        "ws://127.0.0.1:*",
        "ws://localhost:*",
      ].filter(Boolean)
    : ["'self'", "http://127.0.0.1:*", "http://localhost:*"];

  const directives: string[] = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];

  if (flags.includeFrameAncestors) {
    directives.push("frame-ancestors 'none'");
  }

  return directives;
}

export interface NavigationPolicy {
  mode: DesktopRuntimeMode;
  /** Allowed app origin in development (Vite). Production only allows file: / app: loads. */
  allowedOrigin?: string;
}

/**
 * Returns true when the renderer may navigate to `targetUrl`.
 * - development: same origin as the Vite dev server only
 * - production: only file: / app: URLs (no http(s) external navigation)
 */
export function isAllowedNavigationUrl(targetUrl: string, policy: NavigationPolicy): boolean {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) return false;

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  if (policy.mode === "development") {
    const allowed = (policy.allowedOrigin ?? "").replace(/\/$/, "");
    if (!allowed) return false;
    try {
      const originUrl = new URL(allowed);
      return parsed.origin === originUrl.origin;
    } catch {
      return false;
    }
  }

  // production: block all external http(s)/data/javascript navigations
  return parsed.protocol === "file:" || parsed.protocol === "app:";
}

export class UnsafeIpcPathError extends Error {
  readonly code = "UNSAFE_IPC_PATH";
  constructor(message: string) {
    super(message);
    this.name = "UnsafeIpcPathError";
  }
}

export interface ValidateIpcPathOptions {
  /** When set, resolved path must stay under one of these absolute roots. */
  allowedRoots?: string[];
  /** Require an absolute path after normalize/resolve (default true). */
  requireAbsolute?: boolean;
}

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Validate a path argument received over IPC.
 * Rejects non-strings, empty values, null bytes, control characters,
 * and optional traversal outside allowedRoots.
 */
export function validateIpcPath(
  value: unknown,
  options: ValidateIpcPathOptions = {}
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "路径必须为字符串" };
  }
  if (!value.trim()) {
    return { ok: false, error: "路径不能为空" };
  }
  if (value.includes("\0") || value.includes("\u0000")) {
    return { ok: false, error: "路径包含非法空字节" };
  }
  if (CONTROL_CHAR_RE.test(value)) {
    return { ok: false, error: "路径包含控制字符" };
  }

  const requireAbsolute = options.requireAbsolute !== false;
  const resolved = path.resolve(value);
  const normalized = path.normalize(resolved);

  if (requireAbsolute && !isAbsolutePath(normalized)) {
    return { ok: false, error: "路径必须为绝对路径" };
  }

  // Detect lingering ".." after normalize that would escape (Windows / posix)
  const parts = normalized.split(/[\\/]/);
  if (parts.includes("..")) {
    return { ok: false, error: "路径包含未归一化的上级目录段" };
  }

  if (options.allowedRoots && options.allowedRoots.length > 0) {
    const underRoot = options.allowedRoots.some((root) => {
      const absRoot = path.resolve(root);
      const rel = path.relative(absRoot, normalized);
      return rel === "" || (!rel.startsWith("..") && !isAbsolutePath(rel));
    });
    if (!underRoot) {
      return { ok: false, error: "路径越界：不在允许的根目录内" };
    }
  }

  return { ok: true, path: normalized };
}

/** Throws UnsafeIpcPathError when validation fails; returns normalized absolute path. */
export function assertSafeIpcPath(value: unknown, options: ValidateIpcPathOptions = {}): string {
  const result = validateIpcPath(value, options);
  if (!result.ok) {
    throw new UnsafeIpcPathError(result.error);
  }
  return result.path;
}

/**
 * Preload event-channel allowlist guard (SEC-07).
 * Returns true only for exact EVENT_CHANNELS or approved prefixes.
 */
export function isAllowedEventChannel(channel: unknown): boolean {
  if (typeof channel !== "string" || !channel.trim()) return false;
  if ((DESKTOP_EVENT_CHANNELS as readonly string[]).includes(channel)) return true;
  return DESKTOP_EVENT_CHANNEL_PREFIXES.some((prefix) => channel.startsWith(prefix));
}

/** Throws when channel is not allowlisted — never call ipcRenderer.on afterwards. */
export function assertAllowedEventChannel(channel: unknown): asserts channel is string {
  if (!isAllowedEventChannel(channel)) {
    throw new Error(`未授权的事件订阅通道: ${String(channel)}`);
  }
}

export function isAllowedInvokeChannel(channel: unknown): boolean {
  return typeof channel === "string" && (DESKTOP_INVOKE_CHANNELS as readonly string[]).includes(channel);
}

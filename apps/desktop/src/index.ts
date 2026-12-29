import path from "node:path";
import { HOST_EVENTS, HOST_IPC_CHANNELS, HOST_METHODS, type HostDomain } from "@nexora/contracts";

export const DESKTOP_SHELL = { appUrl: "app://nexora/", devUrl: "http://localhost:8602", ipc: HOST_IPC_CHANNELS } as const;

export function isTrustedUrl(url: string | undefined, appUrl: string): boolean {
  if (!url) return false;
  try {
    const a = new URL(url), b = new URL(appUrl);
    return a.protocol === b.protocol && a.host === b.host;
  } catch { return false; }
}

export function isAllowedCall(domain: unknown, method: unknown): domain is HostDomain {
  return typeof domain === "string" && typeof method === "string" &&
    Object.prototype.hasOwnProperty.call(HOST_METHODS, domain) &&
    (HOST_METHODS[domain as HostDomain] as readonly string[]).includes(method);
}
export const isAllowedEvent = (e: string) => (HOST_EVENTS as readonly string[]).includes(e);

/** app://nexora/<path> → 构建目录内的文件，越界返回 null。 */
export function resolveAppAsset(root: string, url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "app:" || u.host !== "nexora") return null;
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, "") || "index.html";
    if (rel.includes("\0")) return null;
    const full = path.resolve(root, rel);
    const r = path.relative(root, full);
    return !r || r.startsWith("..") || path.isAbsolute(r) ? null : full;
  } catch { return null; }
}

export function buildCsp(dev: boolean): string {
  return [
    "default-src 'self'",
    // scratch-blocks / webpack 开发构建需要 eval
    "script-src 'self' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self' data: blob:" + (dev ? " ws://localhost:8602" : ""),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

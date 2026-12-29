import {
  LocalAgentClient,
  LocalAgentError,
  type LocalAgentHealthResponse,
} from "@nexora/local-agent";

const SETTINGS_KEY = "nexora.desktop.localAgent.v1";
const TOKEN_SECRET_KEY = "nexora.localAgent.token";
const SESSION_TOKEN_KEY = "nexora.desktop.localAgent.token.session";

export interface LocalAgentUiSettings {
  baseUrl: string;
  token: string;
}

export const DEFAULT_LOCAL_AGENT_SETTINGS: LocalAgentUiSettings = {
  baseUrl: "http://127.0.0.1:47890",
  token: "",
};

/** In-memory token fallback when Electron safeStorage is unavailable. */
let memoryToken = "";

type SecretsBridge = {
  isAvailable?: () => Promise<boolean>;
  set?: (key: string, value: string) => Promise<void>;
  get?: (key: string) => Promise<string | null>;
  delete?: (key: string) => Promise<void>;
};

function getSecretsBridge(): SecretsBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window.nexoraElectron ?? window.nexora) as
    | { secrets?: SecretsBridge; isElectron?: boolean }
    | undefined;
  return bridge?.secrets ?? null;
}

/** Test helper — wipe in-memory token between Vitest cases. */
export function resetLocalAgentTokenMemory(): void {
  memoryToken = "";
}

function stripLegacyTokenFromLocalStorage(): void {
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!("token" in parsed)) return;
    delete parsed.token;
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        baseUrl:
          typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
            ? String(parsed.baseUrl).trim().replace(/\/$/, "")
            : DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
      })
    );
  } catch {
    // ignore
  }
}

function loadBaseUrlFromLocalStorage(): string {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl;
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl;
    const parsed = JSON.parse(raw) as Partial<LocalAgentUiSettings>;
    if (typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()) {
      return parsed.baseUrl.trim().replace(/\/$/, "");
    }
  } catch {
    // ignore
  }
  return DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl;
}

function saveBaseUrlToLocalStorage(baseUrl: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    // SEC-19: never persist token in localStorage — only non-sensitive baseUrl.
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        baseUrl: baseUrl.trim().replace(/\/$/, "") || DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
      })
    );
  } catch {
    // ignore
  }
}

function readSessionToken(): string {
  try {
    if (typeof sessionStorage === "undefined") return memoryToken;
    return sessionStorage.getItem(SESSION_TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

function writeSessionToken(token: string): void {
  memoryToken = token;
  try {
    if (typeof sessionStorage === "undefined") return;
    if (token) sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    else sessionStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {
    // ignore
  }
}

/**
 * Synchronous load — returns baseUrl from localStorage and any in-memory / session token.
 * Call `hydrateLocalAgentToken()` on mount to pull Electron safeStorage token asynchronously.
 */
export function loadLocalAgentSettings(): LocalAgentUiSettings {
  stripLegacyTokenFromLocalStorage();
  return {
    baseUrl: loadBaseUrlFromLocalStorage(),
    token: readSessionToken(),
  };
}

/**
 * Persist non-sensitive settings to localStorage; store token via Electron safeStorage
 * when available, otherwise memory / sessionStorage only (never localStorage).
 */
export function saveLocalAgentSettings(settings: LocalAgentUiSettings): void {
  const baseUrl = settings.baseUrl.trim().replace(/\/$/, "") || DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl;
  saveBaseUrlToLocalStorage(baseUrl);
  // Always keep a session/memory copy for immediate client use
  writeSessionToken(settings.token);
  // Fire-and-forget Electron persistence
  void persistTokenSecurely(settings.token);
}

export async function persistTokenSecurely(token: string): Promise<"safeStorage" | "session" | "memory"> {
  const secrets = getSecretsBridge();
  if (secrets?.isAvailable && secrets.set && secrets.delete) {
    try {
      const available = await secrets.isAvailable();
      if (available) {
        if (token) await secrets.set(TOKEN_SECRET_KEY, token);
        else await secrets.delete(TOKEN_SECRET_KEY);
        return "safeStorage";
      }
    } catch {
      // fall through to session/memory
    }
  }
  writeSessionToken(token);
  return typeof sessionStorage !== "undefined" ? "session" : "memory";
}

/** Pull token from Electron safeStorage into memory/session (call on panel mount). */
export async function hydrateLocalAgentToken(): Promise<string> {
  stripLegacyTokenFromLocalStorage();
  const secrets = getSecretsBridge();
  if (secrets?.isAvailable && secrets.get) {
    try {
      const available = await secrets.isAvailable();
      if (available) {
        const value = await secrets.get(TOKEN_SECRET_KEY);
        if (typeof value === "string") {
          writeSessionToken(value);
          return value;
        }
      }
    } catch {
      // ignore
    }
  }
  return readSessionToken();
}

/** Inspect what would be written to localStorage for a settings object (for tests). */
export function serializeLocalAgentPublicSettings(settings: LocalAgentUiSettings): string {
  return JSON.stringify({
    baseUrl: settings.baseUrl.trim().replace(/\/$/, "") || DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
  });
}

export function createLocalAgentClient(settings?: LocalAgentUiSettings): LocalAgentClient {
  const cfg = settings ?? loadLocalAgentSettings();
  return new LocalAgentClient({
    baseUrl: cfg.baseUrl.trim().replace(/\/$/, "") || DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
    token: cfg.token,
  });
}

export async function testLocalAgentHealth(
  settings?: LocalAgentUiSettings
): Promise<
  | { ok: true; latencyMs: number; health: LocalAgentHealthResponse }
  | { ok: false; latencyMs: number; error: string; code?: string }
> {
  const cfg = settings ?? loadLocalAgentSettings();
  const client = createLocalAgentClient(cfg);
  const started = performance.now();
  try {
    const health = await client.health();
    return { ok: true, latencyMs: Math.round(performance.now() - started), health };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    if (err instanceof LocalAgentError) {
      return { ok: false, latencyMs, error: err.message, code: err.code };
    }
    return {
      ok: false,
      latencyMs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export type { LocalAgentHealthResponse, LocalAgentClient };
export { LocalAgentError, TOKEN_SECRET_KEY };

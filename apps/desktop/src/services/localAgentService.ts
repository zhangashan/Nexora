import {
  LocalAgentClient,
  LocalAgentError,
  type LocalAgentHealthResponse,
} from "@nexora/local-agent";

const SETTINGS_KEY = "nexora.desktop.localAgent.v1";

export interface LocalAgentUiSettings {
  baseUrl: string;
  token: string;
}

export const DEFAULT_LOCAL_AGENT_SETTINGS: LocalAgentUiSettings = {
  baseUrl: "http://127.0.0.1:47890",
  token: "",
};

export function loadLocalAgentSettings(): LocalAgentUiSettings {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_LOCAL_AGENT_SETTINGS };
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_LOCAL_AGENT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<LocalAgentUiSettings>;
    return {
      baseUrl:
        typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
          ? parsed.baseUrl.trim().replace(/\/$/, "")
          : DEFAULT_LOCAL_AGENT_SETTINGS.baseUrl,
      token: typeof parsed.token === "string" ? parsed.token : "",
    };
  } catch {
    return { ...DEFAULT_LOCAL_AGENT_SETTINGS };
  }
}

export function saveLocalAgentSettings(settings: LocalAgentUiSettings): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        baseUrl: settings.baseUrl.trim().replace(/\/$/, ""),
        token: settings.token,
      })
    );
  } catch {
    // ignore
  }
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
export { LocalAgentError };

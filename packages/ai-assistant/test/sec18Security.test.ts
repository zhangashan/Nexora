import { describe, expect, it, vi } from "vitest";
import {
  createAiProviderProfile,
  getAiBaseUrlValidationError,
  sanitizeAiProfileForStorage,
  validateAiProviderProfile,
  type AiProviderProfile,
  type AiProviderProtocol,
} from "@nexora/core-model";
import {
  AiProviderError,
  DefaultAiProviderConfigService,
  InMemoryProfileStorage,
  getProviderAdapter,
  readHttpErrorDetail,
  redactUpstreamErrorText,
  type AiStreamEvent,
} from "../src/index.js";

const protocols: AiProviderProtocol[] = ["openai_compatible", "anthropic", "ollama"];

function profileFor(
  protocol: AiProviderProtocol,
  baseUrl = "https://api.example.com/v1",
  extra: Partial<Pick<AiProviderProfile, "allowInsecureHttp" | "customHeaders">> = {}
): AiProviderProfile {
  return createAiProviderProfile({
    name: "SEC-18 " + protocol,
    protocol,
    baseUrl,
    model: "test-model",
    ...extra,
  });
}

async function collect(gen: AsyncGenerator<AiStreamEvent, void, unknown>): Promise<AiStreamEvent[]> {
  const events: AiStreamEvent[] = [];
  for await (const event of gen) events.push(event);
  return events;
}

const messages = [
  { id: "m1", role: "user" as const, content: "hello", createdAt: "2026-12-29T00:00:00Z" },
];

describe("SEC-18 baseUrl transport validation", () => {
  it.each([
    "http://localhost:11434",
    "http://127.0.0.1:8080",
    "http://[::1]:11434",
    "HTTP://LOCALHOST:11434",
    "https://api.example.com/v1",
  ])("allows secure or loopback URL %s", (url) => {
    expect(validateAiProviderProfile(profileFor("openai_compatible", url))).toEqual({
      valid: true,
      errors: [],
    });
  });

  it.each([
    "http://192.168.1.10:8000",
    "http://api.example.com/v1",
    "HTTP://api.example.com/v1",
    "http://localhost.example.com/v1",
    "http://127.0.0.1.example.com",
    "http://localhost@api.example.com/v1",
  ])("rejects remote plaintext URL %s unless explicitly allowed", (url) => {
    const profile = profileFor("openai_compatible", url);
    const result = validateAiProviderProfile(profile);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      { field: "baseUrl", message: expect.stringContaining("https://") },
    ]);
    expect(validateAiProviderProfile({ ...profile, allowInsecureHttp: false }).valid).toBe(false);
    expect(validateAiProviderProfile({ ...profile, allowInsecureHttp: true }).valid).toBe(true);
    expect(
      validateAiProviderProfile({ ...profile, allowInsecureHttp: "true" }).valid
    ).toBe(false);
  });

  it.each([
    "file:///etc/hosts",
    "file://localhost/tmp",
    "javascript:alert(1)",
    "ftp://localhost/file",
    "ws://localhost:1234",
    "https://",
    "http:///api.example.com",
    "http://[invalid",
    "http:\\api.example.com",
    "http://localhost\\@api.example.com",
    "",
  ])("always rejects invalid or non-http(s) URL %s", (url) => {
    expect(getAiBaseUrlValidationError(url, false)).not.toBeNull();
    expect(getAiBaseUrlValidationError(url, true)).not.toBeNull();
    const profile = { ...profileFor("ollama"), baseUrl: url, allowInsecureHttp: true };
    expect(validateAiProviderProfile(profile).valid).toBe(false);
  });

  it.each(protocols)("preserves allowInsecureHttp for created, stored and duplicated %s profiles", async (protocol) => {
    const storage = new InMemoryProfileStorage();
    const service = new DefaultAiProviderConfigService({ profileStorage: storage });
    const denied = profileFor(protocol, "http://192.168.1.10:8000");
    expect(denied.allowInsecureHttp).toBeUndefined();
    await expect(service.saveProfile(denied)).rejects.toThrow(/https:\/\//);
    expect(await storage.loadProfiles()).toHaveLength(0);

    const allowed = profileFor(protocol, "http://192.168.1.10:8000", { allowInsecureHttp: true });
    expect(sanitizeAiProfileForStorage(allowed).allowInsecureHttp).toBe(true);
    await service.saveProfile(allowed);
    expect((await storage.loadProfiles())[0].allowInsecureHttp).toBe(true);
    const copy = await service.duplicateProfile(allowed.id, "copy");
    expect(copy.allowInsecureHttp).toBe(true);
  });

  it.each(protocols)("blocks unsafe or previously stored %s profiles before any request", async (protocol) => {
    const fetchMock = vi.fn<typeof fetch>();
    const adapter = getProviderAdapter(protocol);
    for (const url of ["http://api.example.com/v1", "HTTP://192.168.1.10:8000", "file:///tmp/x"]) {
      const profile = profileFor(protocol, url);
      const stream = await collect(
        adapter.streamChat({ profile, apiKey: "key-value", messages, fetchImpl: fetchMock })
      );
      expect(stream).toHaveLength(1);
      expect(stream[0]).toMatchObject({ type: "error", code: "INVALID_BASE_URL" });

      const probe = await adapter.testConnection({ profile, apiKey: "key-value", fetchImpl: fetchMock });
      expect(probe).toMatchObject({ ok: false, errorCode: "INVALID_BASE_URL" });

      if (adapter.listModels) {
        await expect(
          adapter.listModels({ profile, apiKey: "key-value", fetchImpl: fetchMock })
        ).rejects.toThrow(/baseUrl/);
      }

      const service = new DefaultAiProviderConfigService({
        profileStorage: new InMemoryProfileStorage([profile]),
        fetchImpl: fetchMock,
      });
      if (protocol !== "ollama") await service.setApiKey(profile.id, "key-value");
      expect((await service.testConnection(profile.id)).errorCode).toBe("INVALID_BASE_URL");
      const serviceStream = await collect(service.streamChat(profile.id, { messages }));
      expect(serviceStream[0]).toMatchObject({ type: "error", code: "INVALID_BASE_URL" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(protocols)("allows explicitly opted-in remote HTTP for %s", async (protocol) => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ models: [{ name: "test-model" }], data: [] }), { status: 200 })
    );
    const profile = profileFor(protocol, "http://192.168.1.10:8000", { allowInsecureHttp: true });
    const probe = await getProviderAdapter(protocol).testConnection({
      profile,
      apiKey: "key-value",
      fetchImpl: fetchMock,
    });
    expect(probe.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

const leakedFragments = [
  ["Bearer bearerSecret123", "bearerSecret123"],
  ["Authorization: Bearer abc", "abc"],
  ["sk-generic1234567890", "sk-generic1234567890"],
  ["sk-ant-api03-anthropicSecret", "sk-ant-api03-anthropicSecret"],
  ["sk-proj-projectSecret", "sk-proj-projectSecret"],
  ["sk-or-v1-routerSecret", "sk-or-v1-routerSecret"],
  ["api_key=querySecret", "querySecret"],
  ['"api_key": "jsonSecret"', "jsonSecret"],
  ["apiKey=camelSecret", "camelSecret"],
  ["x-api-key: headerSecret", "headerSecret"],
  ["access_token=accessSecret", "accessSecret"],
  ["token=tokenSecret", "tokenSecret"],
] as const;

describe("SEC-18 upstream error redaction", () => {
  it.each(leakedFragments)("redacts %s from HTTP error details", async (fragment, secret) => {
    const message = "Invalid credentials: " + fragment;
    for (const body of [
      JSON.stringify({ error: { type: "authentication_error", message } }),
      JSON.stringify({ error: message }),
      JSON.stringify({ message }),
      JSON.stringify({ detail: message }),
      message,
    ]) {
      const detail = await readHttpErrorDetail(new Response(body, { status: 401 }));
      expect(detail).toContain("HTTP 401");
      expect(detail).toContain("Invalid credentials");
      expect(detail).not.toContain(secret);
      expect(detail).toContain("[REDACTED_API_KEY]");
    }
  });

  it("redacts structured credential fields and redacts before truncating", async () => {
    const structured = await readHttpErrorDetail(
      new Response(
        JSON.stringify({
          error: "denied",
        }),
        { status: 400 }
      )
    );
    expect(structured).toBe("HTTP 400: denied");

    const nested = await readHttpErrorDetail(
      new Response(
        JSON.stringify({
          detail: { api_key: 123456, access_token: ["one-secret"], request_id: "req_42" },
        }),
        { status: 403 }
      )
    );
    expect(nested).not.toContain("123456");
    expect(nested).not.toContain("one-secret");
    expect(nested).toContain("req_42");

    const known = "custom-provider-credential-0123456789";
    const long = await readHttpErrorDetail(
      new Response("x".repeat(290) + " " + known + " tail", { status: 500 }),
      [known]
    );
    expect(long).not.toContain("custom-pr");

    const typed = await readHttpErrorDetail(
      new Response(
        JSON.stringify({ error: { type: "rate_limit_error", message: "Retry later" } }),
        { status: 429 }
      )
    );
    expect(typed).toBe("HTTP 429 [rate_limit_error]: Retry later");
  });

  it("redacts known secrets outside labelled fields and preserves ordinary diagnostics", () => {
    const detail = redactUpstreamErrorText(
      "Model unavailable; received customGatewaySecret; Authorization: Basic dXNlcjpwYXNz",
      ["customGatewaySecret"]
    );
    expect(detail).toContain("Model unavailable");
    expect(detail).not.toContain("customGatewaySecret");
    expect(detail).not.toContain("dXNlcjpwYXNz");
    expect(redactUpstreamErrorText("max_tokens: 4096 is invalid")).toBe("max_tokens: 4096 is invalid");
  });

  const known = "plain-custom-credential-987";
  const customHeader = "custom-header-credential-654";
  const leaked =
    'Rejected Bearer otherBearerToken; sk-ant-api-secretvalue; api_key=abcQuery; ' +
    '"api_key": "abcJson"; x-api-key: abcHeader ' +
    known + " " + customHeader;
  const assertRedacted = (value: unknown): void => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    for (const secret of [
      "otherBearerToken",
      "sk-ant-api-secretvalue",
      "abcQuery",
      "abcJson",
      "abcHeader",
      known,
      customHeader,
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("Rejected");
  };

  it.each(protocols)("redacts %s streaming, probe and model-list HTTP errors", async (protocol) => {
    const profile = profileFor(protocol, "https://api.example.com/v1", {
      customHeaders: { "X-Gateway-Token": customHeader },
    });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ error: { type: "authentication_error", message: leaked } }), {
        status: 401,
      })
    );
    const adapter = getProviderAdapter(protocol);

    const events = await collect(adapter.streamChat({ profile, apiKey: known, messages, fetchImpl: fetchMock }));
    const error = events.find((e) => e.type === "error");
    expect(error).toMatchObject({ type: "error", code: "HTTP_401" });
    assertRedacted(error);
    expect(JSON.stringify(error)).toContain("authentication_error");

    const probe = await adapter.testConnection({ profile, apiKey: known, fetchImpl: fetchMock });
    expect(probe.ok).toBe(false);
    expect(probe.errorCode).toBe(protocol === "ollama" ? "OLLAMA_UNREACHABLE" : "HTTP_401");
    expect(probe.errorMessage).toContain("HTTP 401");
    assertRedacted(probe.errorMessage);

    if (adapter.listModels) {
      const thrown = await adapter.listModels({ profile, apiKey: known, fetchImpl: fetchMock }).then(
        () => null,
        (err: unknown) => err
      );
      expect(thrown).toBeInstanceOf(AiProviderError);
      assertRedacted((thrown as Error).message);
    }
  });

  it("redacts OpenAI fallback connectivity probe errors", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(new Response(leaked, { status: 429 }));
    const profile = profileFor("openai_compatible", "https://api.example.com/v1", {
      customHeaders: { "X-Gateway-Token": customHeader },
    });
    const probe = await getProviderAdapter("openai_compatible").testConnection({
      profile,
      apiKey: known,
      fetchImpl: fetchMock,
    });
    expect(probe.errorCode).toBe("HTTP_429");
    assertRedacted(probe.errorMessage);
  });

  it.each(["anthropic", "ollama"] as const)("redacts %s errors delivered inside a successful stream", async (protocol) => {
    const body =
      protocol === "anthropic"
        ? "event: error\ndata: " +
          JSON.stringify({ type: "error", error: { type: "overloaded_error", message: leaked } }) +
          "\n\n"
        : JSON.stringify({ error: leaked }) + "\n";
    const profile = profileFor(protocol, "https://api.example.com/v1", {
      customHeaders: { "X-Gateway-Token": customHeader },
    });
    const service = new DefaultAiProviderConfigService({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200 })),
    });
    await service.saveProfile(profile);
    await service.setApiKey(profile.id, known);
    const events = await collect(service.streamChat(profile.id, { messages }));
    const error = events.find((e) => e.type === "error");
    expect(error).toBeDefined();
    assertRedacted(error);
  });

  it.each(protocols)("redacts %s network exception messages", async (protocol) => {
    const profile = profileFor(protocol, "https://api.example.com/v1", {
      customHeaders: { "X-Gateway-Token": customHeader },
    });
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error(leaked));
    const adapter = getProviderAdapter(protocol);
    const events = await collect(adapter.streamChat({ profile, apiKey: known, messages, fetchImpl: fetchMock }));
    assertRedacted(events.find((e) => e.type === "error"));
    const probe = await adapter.testConnection({ profile, apiKey: known, fetchImpl: fetchMock });
    assertRedacted(probe.errorMessage);
    if (adapter.listModels) {
      await expect(
        adapter.listModels({ profile, apiKey: known, fetchImpl: fetchMock })
      ).rejects.toSatisfy((err: unknown) => {
        assertRedacted((err as Error).message);
        return true;
      });
    }
  });
});

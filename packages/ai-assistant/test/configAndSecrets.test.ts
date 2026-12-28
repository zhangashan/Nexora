import { describe, expect, it, vi } from "vitest";
import {
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  validateProjectModel,
  type AiProviderProfile,
  type NexoraElectronApi,
} from "@nexora/core-model";
import {
  assertNoPlaintextSecrets,
  DefaultAiProviderConfigService,
  ElectronIpcAiProviderConfigService,
  InMemoryProfileStorage,
  InMemorySecretStore,
  redactSecretsInText,
} from "../src/index.js";

describe("AI Provider Config Service & Secret Security Isolation", () => {
  it("supports multi-profile CRUD, duplicate, default switching and deletes secret with profile", async () => {
    const profileStorage = new InMemoryProfileStorage();
    const secretStore = new InMemorySecretStore();
    const service = new DefaultAiProviderConfigService({ profileStorage, secretStore });

    const p1 = createAiProviderProfile({
      name: "OpenAI 主力",
      protocol: "openai_compatible",
      model: "gpt-4.1",
      isDefault: true,
    });
    const p2 = createAiProviderProfile({
      name: "本地 Ollama",
      protocol: "ollama",
      model: "mimo-v2.6",
      isDefault: false,
    });

    await service.saveProfile(p1);
    await service.setApiKey(p1.id, "sk-super-secret-plaintext-key-9999");
    await service.saveProfile(p2);

    const list = await service.listProfiles();
    expect(list).toHaveLength(2);
    expect(list.find((p) => p.id === p1.id)?.hasApiKey).toBe(true);
    expect(list.find((p) => p.id === p2.id)?.hasApiKey).toBe(false);

    await service.setDefaultProfile(p2.id);
    const def = await service.getDefaultProfile();
    expect(def?.id).toBe(p2.id);

    const copy = await service.duplicateProfile(p2.id, "本地 Ollama 备用");
    expect(copy.id).not.toBe(p2.id);
    expect(copy.isDefault).toBe(false);

    await service.deleteProfile(p1.id);
    expect(await service.hasApiKey(p1.id)).toBe(false);
  });

  it("STRICTLY prevents plaintext API keys from entering stored profiles or project.json", async () => {
    const secretKey = "sk-live-DO-NOT-LEAK-1234567890abcdef";
    const profileStorage = new InMemoryProfileStorage();
    const secretStore = new InMemorySecretStore();
    const service = new DefaultAiProviderConfigService({ profileStorage, secretStore });

    const validProfile = createAiProviderProfile({
      name: "OpenRouter",
      protocol: "openai_compatible",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "anthropic/claude-sonnet-4",
    });

    const poisoned = { ...validProfile, apiKey: secretKey } as unknown as AiProviderProfile;
    await expect(service.saveProfile(poisoned)).rejects.toThrow(/apiKey|安全违规/);

    await service.saveProfile(validProfile);
    await service.setApiKey(validProfile.id, secretKey);

    const persistedProfiles = await profileStorage.loadProfiles();
    const persistedJson = JSON.stringify(persistedProfiles);
    expect(persistedJson).not.toContain(secretKey);
    expect(assertNoPlaintextSecrets(persistedProfiles, [secretKey]).safe).toBe(true);

    const project = createEsp32S3MotorDemoProject();
    const projectJson = JSON.stringify(project);
    expect(projectJson).not.toContain(secretKey);
    expect(assertNoPlaintextSecrets(project, [secretKey]).safe).toBe(true);
    expect(validateProjectModel(project).valid).toBe(true);

    const leaked = { meta: { name: "bad", apiKey: secretKey } };
    const leakCheck = assertNoPlaintextSecrets(leaked, [secretKey]);
    expect(leakCheck.safe).toBe(false);
    expect(leakCheck.violations.length).toBeGreaterThan(0);

    const redacted = redactSecretsInText(`Authorization: Bearer ${secretKey}`, [secretKey]);
    expect(redacted).not.toContain(secretKey);
    expect(redacted).toContain("[REDACTED_API_KEY]");
  });

  it("returns MISSING_API_KEY error when testing OpenAI/Anthropic without stored key", async () => {
    const service = new DefaultAiProviderConfigService();
    const p = createAiProviderProfile({
      name: "NoKey OpenAI",
      protocol: "openai_compatible",
      model: "gpt-4.1",
    });
    await service.saveProfile(p);

    const res = await service.testConnection(p.id);
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("MISSING_API_KEY");
  });

  it("forwards ElectronIpcAiProviderConfigService calls through whitelisted IPC channels", async () => {
    const invoke = vi.fn().mockImplementation(async (channel: string) => {
      if (channel === "ai:hasApiKey") return { hasKey: true };
      if (channel === "ai:getProfiles") return [];
      return { ok: true };
    });
    const fakeApi: NexoraElectronApi = {
      invoke: invoke as NexoraElectronApi["invoke"],
      on: () => () => {},
    };
    const ipcService = new ElectronIpcAiProviderConfigService(fakeApi);
    const p = createAiProviderProfile({
      name: "IPC Ollama",
      protocol: "ollama",
      model: "mimo-v2.6",
    });

    await ipcService.saveProfile(p);
    await ipcService.setApiKey(p.id, "sk-ipc-secret-123456");
    expect(await ipcService.hasApiKey(p.id)).toBe(true);
    expect(invoke).toHaveBeenCalledWith("ai:setApiKey", {
      profileId: p.id,
      apiKey: "sk-ipc-secret-123456",
    });
  });
});

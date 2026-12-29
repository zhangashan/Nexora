import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA_STORE_KEYS, type HostRegistrar } from "@nexora/contracts";
import { expect, it } from "vitest";
import { createEncryptedSecretStore, createHostService, DEFAULT_DOMAINS } from "../src/index.js";

it("默认内部服务", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nx-int-"));
  const file = join(dir, "s.json");
  const xor = (b: Uint8Array) => Buffer.from(b.map((x) => x ^ 0x5a));
  const cipher = { encrypt: (s: string) => xor(Buffer.from(s)), decrypt: (b: Uint8Array) => xor(b).toString() };
  let reg!: HostRegistrar;
  const h = await createHostService({ dataDir: dir, buildCacheDir: dir }, [(r) => { reg = r; }, ...DEFAULT_DOMAINS], { secretStore: createEncryptedSecretStore(file, cipher) });

  expect(await h.invoke("ai", "setKey", { profileId: "ai_profile_t", apiKey: "plain-secret" })).toMatchObject({ ok: true });
  expect(await readFile(file, "utf8")).not.toContain("plain-secret");
  expect(await createEncryptedSecretStore(file, cipher).get("nexora.ai.key.ai_profile_t")).toBe("plain-secret");

  const lease = reg.getInternal("portLease");
  const l = await lease.lock!.acquire({ port: "/dev/ttyT", sessionId: "flash:1", purpose: "flash", strategy: "preempt", timeoutMs: 10 });
  expect(lease.ownerOf("/dev/ttyT")).toBe("flash");
  await expect(lease.lock!.acquire({ port: "/dev/ttyT", sessionId: "m", purpose: "monitor" })).rejects.toMatchObject({ code: "PORT_BUSY" });
  await l.release();

  const store = reg.getInternal("dataStore");
  await store.write(DATA_STORE_KEYS.aiSessions("proj_1"), [1]);
  expect(await store.read(DATA_STORE_KEYS.aiSessions("proj_1"))).toEqual([1]);
  await expect(store.read("../x")).rejects.toThrow();
  await h.dispose();
  await rm(dir, { recursive: true, force: true });
});

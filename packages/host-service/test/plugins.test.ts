import { mkdtemp, mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createHostService } from "../src/index.js";
import { createPluginService, MANIFEST_FILENAME, validateManifest } from "../src/plugins/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_PLUGIN_DIR = path.resolve(__dirname, "../../../plugins/sample-dht-relay");

const tempDirs: string[] = [];

async function makeTempDir(prefix = "nexora-plugins-"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function createPluginFixture(root: string, manifest: Record<string, unknown>, extraFiles: Record<string, string> = {}): Promise<string> {
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2), "utf8");
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(root, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return root;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("plugins manifest validation", () => {
  it("validates a complete manifest and deduplicates permissions", () => {
    const m = validateManifest({
      id: "acme.led-strip",
      name: "WS2812 LED Strip",
      version: "1.2.3-beta.1",
      permissions: ["gpio", "blocks", "gpio"],
      entry: "index.js",
    });
    expect(m.id).toBe("acme.led-strip");
    expect(m.permissions).toEqual(["gpio", "blocks"]);
    expect(m.entry).toBe("index.js");
  });

  it("rejects invalid plugin ids, versions, unknown permissions, and escaping entry paths", () => {
    expect(() => validateManifest({ id: "../escape", name: "Bad", version: "1.0.0", permissions: [] })).toThrow(/非法/);
    expect(() => validateManifest({ id: "UPPER_CASE", name: "Bad", version: "1.0.0", permissions: [] })).toThrow(/格式/);
    expect(() => validateManifest({ id: "ok.plugin", name: "Bad", version: "not-semver", permissions: [] })).toThrow(/SemVer/);
    expect(() => validateManifest({ id: "ok.plugin", name: "Bad", version: "1.0.0", permissions: ["root-shell"] })).toThrow(/未受支持/);
    expect(() => validateManifest({ id: "ok.plugin", name: "Bad", version: "1.0.0", permissions: [], entry: "../secret.js" })).toThrow(/跳出/);
  });
});

describe("plugins host service", () => {
  it("installs, lists, toggles, persists across restarts, and removes the sample DHT relay plugin", async () => {
    const dataDir = await makeTempDir();
    let tick = 1_700_000_000_000;
    const svc = createPluginService({ dataDir, now: () => (tick += 1000) });

    expect(await svc.list()).toEqual([]);

    const installed = await svc.install({ source: "local", path: SAMPLE_PLUGIN_DIR });
    expect(installed).not.toBeNull();
    expect(installed!.id).toBe("nexora.sample.dht-relay");
    expect(installed!.version).toBe("1.0.0");
    expect(installed!.enabled).toBe(true);
    expect(installed!.permissions).toEqual(["gpio", "peripheral", "blocks", "codegen"]);
    expect(installed!.contributions?.peripherals?.length).toBe(2);
    expect(installed!.contributions?.blocks?.length).toBe(4);
    expect(svc.getActivePlugins().map((p) => p.info.id)).toEqual(["nexora.sample.dht-relay"]);

    // Verify files were copied into <dataDir>/store/plugins/packages/<id>
    const copiedManifest = path.join(dataDir, "store", "plugins", "packages", "nexora.sample.dht-relay", MANIFEST_FILENAME);
    expect((await stat(copiedManifest)).isFile()).toBe(true);

    // Disable and verify lifecycle & persistence across fresh service instance
    const disabled = await svc.disable({ id: "nexora.sample.dht-relay" });
    expect(disabled.enabled).toBe(false);
    expect(svc.getActivePlugins()).toEqual([]);

    const restarted = createPluginService({ dataDir });
    const listedAfterRestart = await restarted.list();
    expect(listedAfterRestart).toHaveLength(1);
    expect(listedAfterRestart[0].id).toBe("nexora.sample.dht-relay");
    expect(listedAfterRestart[0].enabled).toBe(false);
    expect(restarted.getActivePlugins()).toEqual([]);

    // Re-enable on restarted instance
    const enabled = await restarted.enable({ id: "nexora.sample.dht-relay" });
    expect(enabled.enabled).toBe(true);
    expect(restarted.getActivePlugins().map((p) => p.info.id)).toEqual(["nexora.sample.dht-relay"]);

    // Remove and verify cleanup
    await restarted.remove({ id: "nexora.sample.dht-relay" });
    expect(await restarted.list()).toEqual([]);
    expect(restarted.getActivePlugins()).toEqual([]);
    await expect(stat(path.join(dataDir, "store", "plugins", "packages", "nexora.sample.dht-relay"))).rejects.toThrow();
  });

  it("enforces approvedPermissions, preserves enabled state on upgrade, and rejects invalid/missing manifests", async () => {
    const base = await makeTempDir();
    const dataDir = path.join(base, "data");
    const svc = createPluginService({ dataDir });

    // Missing manifest
    const emptyDir = path.join(base, "empty");
    await mkdir(emptyDir, { recursive: true });
    await expect(svc.install({ source: "local", path: emptyDir })).rejects.toThrow(/缺少 nexora-plugin.json/);

    // Missing entry file
    const brokenEntryDir = await createPluginFixture(path.join(base, "broken-entry"), {
      id: "acme.broken",
      name: "Broken",
      version: "1.0.0",
      entry: "missing.js",
      permissions: ["gpio"],
    });
    await expect(svc.install({ source: "local", path: brokenEntryDir })).rejects.toThrow(/入口文件不存在/);

    // Permission approval mismatch
    const validDir = await createPluginFixture(
      path.join(base, "valid"),
      { id: "acme.sensor", name: "Sensor", version: "1.0.0", entry: "index.js", permissions: ["gpio", "i2c"] },
      { "index.js": "export default {};" },
    );
    await expect(
      svc.install({ source: "local", path: validDir, approvedPermissions: ["gpio"] }),
    ).rejects.toThrow(/未获得授权：i2c/);

    // Install with approved permissions, disable, then upgrade to 1.1.0 -> stays disabled
    const v1 = await svc.install({ source: "local", path: validDir, approvedPermissions: ["gpio", "i2c"] });
    expect(v1?.version).toBe("1.0.0");
    await svc.disable({ id: "acme.sensor" });

    await writeFile(
      path.join(validDir, MANIFEST_FILENAME),
      JSON.stringify({ id: "acme.sensor", name: "Sensor Pro", version: "1.1.0", entry: "index.js", permissions: ["gpio", "i2c"] }),
      "utf8",
    );
    const v2 = await svc.install({ source: "local", path: validDir });
    expect(v2?.version).toBe("1.1.0");
    expect(v2?.name).toBe("Sensor Pro");
    expect(v2?.enabled).toBe(false);
  });

  it("rejects symlinks inside plugin directories and handles NOT_FOUND / remote errors", async () => {
    const base = await makeTempDir();
    const dataDir = path.join(base, "data");
    const svc = createPluginService({ dataDir });

    const symDir = await createPluginFixture(path.join(base, "sym"), {
      id: "acme.symlink",
      name: "Symlink",
      version: "1.0.0",
      permissions: [],
    });
    await symlink("/etc/hosts", path.join(symDir, "leak.txt"));
    await expect(svc.install({ source: "local", path: symDir })).rejects.toThrow(/符号链接/);

    await expect(svc.enable({ id: "non.existent" })).rejects.toThrow(/不存在/);
    await expect(svc.disable({ id: "non.existent" })).rejects.toThrow(/不存在/);
    await expect(svc.remove({ id: "non.existent" })).rejects.toThrow(/不存在/);
    await expect(svc.install({ source: "remote", indexUrl: "https://example.com", pluginId: "x" })).rejects.toThrow(/暂不支持远程/);
  });

  it("discovers manually placed plugins in store/plugins/packages and wires cleanly through createHostService", async () => {
    const base = await makeTempDir();
    const dataDir = path.join(base, "data");
    const manualDir = path.join(dataDir, "store", "plugins", "packages", "acme.manual");
    await createPluginFixture(manualDir, {
      id: "acme.manual",
      name: "Manual Plugin",
      version: "0.1.0",
      permissions: ["blocks"],
    });

    const host = await createHostService({ dataDir, buildCacheDir: path.join(base, "cache") });
    try {
      const listRes = await host.invoke("plugins", "list");
      expect(listRes.ok).toBe(true);
      if (listRes.ok) {
        const items = listRes.result as Array<{ id: string; enabled: boolean }>;
        expect(items).toHaveLength(1);
        expect(items[0].id).toBe("acme.manual");
        expect(items[0].enabled).toBe(false);
      }

      const installRes = await host.invoke("plugins", "install", { source: "local", path: SAMPLE_PLUGIN_DIR });
      expect(installRes.ok).toBe(true);

      const badRes = await host.invoke("plugins", "enable", { id: "missing.plugin" });
      expect(badRes).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    } finally {
      await host.dispose();
    }
  });
});

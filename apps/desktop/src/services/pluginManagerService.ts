import {
  PluginPackageManager,
  createPluginRegistry,
  type InstalledPluginRecord,
  type PluginPackageManifest,
  type PluginPackageError,
  type PluginPermission,
  type PluginValidationResult,
} from "@nexora/core-model";

const STORAGE_KEY = "nexora.desktop.plugins.v1";
const STORAGE_DIR = "/nexora-browser-plugins";

let singleton: PluginPackageManager | null = null;

/** Test helper: drop the singleton so each Vitest case starts clean. */
export function resetDesktopPluginManager(): void {
  singleton = null;
}

/**
 * Browser-safe PluginPackageManager:
 * - Uses Vite-shimmed node:fs/promises (in-memory) for PluginPackageManager persistence.
 * - Also mirrors installed list into localStorage for page-reload survival.
 */
export function getDesktopPluginManager(): PluginPackageManager {
  if (singleton) return singleton;
  const registry = createPluginRegistry();
  singleton = new PluginPackageManager({
    storageDir: STORAGE_DIR,
    registry,
    hostVersion: "1.0.0",
    currentPlatform: "web",
    targetMcu: "esp32-s3",
    allowedPermissions: [
      "ui:register",
      "blockly:register",
      "hardware:register",
      "codegen:register",
      "template:register",
      "fs:read",
      "fs:write",
      "serial:access",
      "network:access",
      "shell:exec",
      "fs_read",
      "codegen_emit",
      "serial_access",
      "ui_render",
      "blockly_register",
    ],
    approvePermissions: () => true,
  });
  return singleton;
}

export async function bootstrapPluginManager(): Promise<InstalledPluginRecord[]> {
  const mgr = getDesktopPluginManager();
  try {
    const loaded = await mgr.loadInstalled();
    if (loaded.length > 0) return loaded;
  } catch {
    // empty / corrupt memory store — try localStorage seed
  }

  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const manifests = JSON.parse(raw) as PluginPackageManifest[];
        for (const m of manifests) {
          try {
            await mgr.installFromManifest(m, m.source ?? { type: "local-manifest", location: m.id });
          } catch {
            // skip invalid cached entries
          }
        }
        return mgr.listInstalled();
      }
    }
  } catch {
    // ignore
  }
  return mgr.listInstalled();
}

export async function persistPluginMirror(mgr: PluginPackageManager): Promise<void> {
  try {
    if (typeof localStorage === "undefined") return;
    const manifests = mgr.listInstalled().map((r) => r.manifest);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(manifests));
  } catch {
    // ignore quota
  }
  await mgr.saveInstalled().catch(() => undefined);
}

export function createSamplePluginManifest(): PluginPackageManifest {
  return {
    id: "plugin_nexora_sample_gauge",
    name: "Nexora 示例仪表盘控件包",
    version: "1.0.0",
    description: "演示插件：注册一个自定义 Gauge 控件与代码生成贡献（样本清单）。",
    author: "Nexora Community",
    nexoraVersion: "^1.0.0",
    supportedPlatforms: ["win32", "darwin", "linux", "web"],
    supportedMcus: ["esp32-s3"],
    permissions: ["ui:register", "codegen:register"],
    contributions: [
      {
        id: "plugin_nexora_sample_gauge",
        kind: "ui_widget",
        name: "Sample Gauge",
        version: "1.0.0",
        description: "示例仪表盘控件",
        author: "Nexora",
        compatibleSchema: "1.x",
        dependencies: [],
        permissions: ["ui:register", "codegen:register"],
        source: "local",
        widgetType: "gauge",
        category: "data",
        lvglCreateFn: "lv_arc_create",
        defaultWidth: 120,
        defaultHeight: 120,
        supportedEvents: ["onValueChanged"],
        defaultProps: { min: 0, max: 100, value: 50 },
      },
    ],
    source: { type: "local-manifest", location: "sample://plugin_nexora_sample_gauge" },
  };
}

export type { InstalledPluginRecord, PluginPackageManifest, PluginPackageError, PluginPermission, PluginValidationResult };

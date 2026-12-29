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

/** Least-privilege permissions auto-approved without user prompt. */
export const SAFE_PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  "ui:register",
  "blockly:register",
  "hardware:register",
  "codegen:register",
  "template:register",
  "fs:read",
  "serial:access",
  "fs_read",
  "codegen_emit",
  "serial_access",
  "ui_render",
  "blockly_register",
] as const;

/** High-risk permissions — default DENY unless confirmPermission explicitly allows. */
export const HIGH_RISK_PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  "shell:exec",
  "fs:write",
  "network:access",
] as const;

export type PluginPermissionConfirmRequest = {
  manifest: PluginPackageManifest;
  requested: PluginPermission[];
  highRisk: PluginPermission[];
  safe: PluginPermission[];
};

export type PluginPermissionConfirmFn = (
  request: PluginPermissionConfirmRequest
) => boolean | Promise<boolean>;

export function isHighRiskPermission(permission: PluginPermission | string): boolean {
  return (HIGH_RISK_PLUGIN_PERMISSIONS as readonly string[]).includes(permission);
}

export function partitionPluginPermissions(requested: PluginPermission[]): {
  highRisk: PluginPermission[];
  safe: PluginPermission[];
} {
  const highRisk: PluginPermission[] = [];
  const safe: PluginPermission[] = [];
  for (const p of requested) {
    if (isHighRiskPermission(p)) highRisk.push(p);
    else safe.push(p);
  }
  return { highRisk, safe };
}

/**
 * Default approval policy (SEC-11):
 * - Auto-approve when every requested permission is in the least-privilege set.
 * - Default-deny any high-risk permission unless `confirmPermission` returns true.
 */
export async function evaluatePluginPermissionApproval(
  manifest: PluginPackageManifest,
  requested: PluginPermission[],
  confirmPermission?: PluginPermissionConfirmFn
): Promise<boolean> {
  const { highRisk, safe } = partitionPluginPermissions(requested);
  if (highRisk.length === 0) {
    // Only safe / known least-privilege permissions → auto approve
    return true;
  }
  if (!confirmPermission) {
    return false;
  }
  return Boolean(
    await confirmPermission({
      manifest,
      requested: [...requested],
      highRisk,
      safe,
    })
  );
}

let singleton: PluginPackageManager | null = null;
let confirmPermissionFn: PluginPermissionConfirmFn | undefined;

/** Test helper: drop the singleton so each Vitest case starts clean. */
export function resetDesktopPluginManager(): void {
  singleton = null;
  confirmPermissionFn = undefined;
}

export function setPluginPermissionConfirm(fn: PluginPermissionConfirmFn | undefined): void {
  confirmPermissionFn = fn;
  // Force recreate so the new callback is wired into PluginPackageManager
  singleton = null;
}

/**
 * Browser-safe PluginPackageManager:
 * - Uses Vite-shimmed node:fs/promises (in-memory) for PluginPackageManager persistence.
 * - Also mirrors installed list into localStorage for page-reload survival.
 * - SEC-11: high-risk permissions default-denied; shell:exec not in allowedPermissions.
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
    // Allowlist still includes high-risk names so validatePackage can surface them,
    // but approvePermissions default-denies unless the user confirms.
    allowedPermissions: [
      ...SAFE_PLUGIN_PERMISSIONS,
      ...HIGH_RISK_PLUGIN_PERMISSIONS,
    ],
    approvePermissions: (manifest, requested) =>
      evaluatePluginPermissionApproval(manifest, requested, confirmPermissionFn),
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
            // Re-validate on restore (including permission policy)
            await mgr.installFromManifest(m, m.source ?? { type: "local-manifest", location: m.id });
          } catch {
            // skip invalid / denied cached entries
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

/** Sample that requests high-risk permissions (for UI demos / tests). */
export function createHighRiskSamplePluginManifest(): PluginPackageManifest {
  return {
    ...createSamplePluginManifest(),
    id: "plugin_nexora_risky_shell",
    name: "高危权限示例插件",
    description: "演示高危权限（shell:exec / fs:write）默认拒绝，需用户显式确认。",
    permissions: ["ui:register", "shell:exec", "fs:write"],
    contributions: [
      {
        ...createSamplePluginManifest().contributions[0]!,
        id: "plugin_nexora_risky_shell_widget",
        permissions: ["ui:register", "shell:exec", "fs:write"],
      },
    ],
  };
}

export type {
  InstalledPluginRecord,
  PluginPackageManifest,
  PluginPackageError,
  PluginPermission,
  PluginValidationResult,
};

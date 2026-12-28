import type { PluginId } from "./ids.js";
import type { NexoraProject, PeripheralKind, UiWidgetType } from "./schema.js";

/**
 * Nexora 插件与扩展系统接口定义
 * 对应需求第 16.3 节：MCU、屏幕驱动、UI 控件、Blockly 积木、外设驱动、工程模板。
 */

export const PLUGIN_KINDS = [
  "mcu",
  "display_driver",
  "ui_widget",
  "blockly_block",
  "peripheral_driver",
  "project_template",
] as const;

export type PluginKind = (typeof PLUGIN_KINDS)[number];

export const PLUGIN_PERMISSIONS = [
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
  // 兼容旧版细粒度权限名
  "fs_read",
  "codegen_emit",
  "serial_access",
  "ui_render",
  "blockly_register",
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export interface PluginManifestBase {
  id: PluginId;
  kind: PluginKind;
  name: string;
  version: string;
  description: string;
  author: string;
  /** 兼容的 Nexora 项目模型主版本，例如 "1.x" */
  compatibleSchema: string;
  dependencies: string[];
  permissions: PluginPermission[];
  source: "builtin" | "local" | "marketplace";
}

export interface McuPlugin extends PluginManifestBase {
  kind: "mcu";
  chip: string;
  framework: "esp-idf" | "stm32cube" | string;
  gpioRange: { min: number; max: number };
  reservedGpios: number[];
  strappingGpios: number[];
  supportedBuses: Array<"SPI" | "I2C" | "UART" | "PWM" | "ADC">;
}

export interface DisplayDriverPlugin extends PluginManifestBase {
  kind: "display_driver";
  driverIc: string;
  supportedInterfaces: Array<"SPI" | "RGB" | "I8080">;
  defaultWidth: number;
  defaultHeight: number;
  supportedColorFormats: Array<"RGB565" | "RGB888">;
  requiredSignals: string[];
  cHeaderInclude: string;
}

export interface UiWidgetPlugin extends PluginManifestBase {
  kind: "ui_widget";
  widgetType: UiWidgetType | string;
  category: "basic" | "interactive" | "data" | "advanced";
  lvglCreateFn: string;
  defaultWidth: number;
  defaultHeight: number;
  supportedEvents: string[];
  defaultProps: Record<string, string | number | boolean | null>;
}

export interface BlocklyBlockPlugin extends PluginManifestBase {
  kind: "blockly_block";
  blockType: string;
  category: string;
  color: string;
  blockDefinitionJson: Record<string, unknown>;
  requiredDriverPlugins?: PluginId[];
  supportedChips?: string[];
}

export interface PeripheralDriverPlugin extends PluginManifestBase {
  kind: "peripheral_driver";
  peripheralKind: PeripheralKind;
  requiredPinCount: number;
  busKind?: "SPI" | "I2C" | "UART" | "PWM" | "ADC";
  cHeaderInclude: string;
  supportedChips: string[];
}

export interface ProjectTemplatePlugin extends PluginManifestBase {
  kind: "project_template";
  targetChip: string;
  displayProfileId: string;
  tags: string[];
  createProject: () => NexoraProject;
}

export type AnyNexoraPlugin =
  | McuPlugin
  | DisplayDriverPlugin
  | UiWidgetPlugin
  | BlocklyBlockPlugin
  | PeripheralDriverPlugin
  | ProjectTemplatePlugin;

export interface PluginRegistry {
  register(plugin: AnyNexoraPlugin): void;
  unregister(id: PluginId): boolean;
  get<T extends AnyNexoraPlugin = AnyNexoraPlugin>(id: PluginId): T | undefined;
  has(id: PluginId): boolean;
  list(): AnyNexoraPlugin[];
  listByKind<K extends PluginKind>(
    kind: K
  ): Array<Extract<AnyNexoraPlugin, { kind: K }>>;
  checkSchemaCompatibility(plugin: PluginManifestBase, schemaVersion: string): boolean;
}

export function createPluginRegistry(): PluginRegistry {
  const store = new Map<PluginId, AnyNexoraPlugin>();

  return {
    register(plugin) {
      if (store.has(plugin.id)) {
        throw new Error(`插件 "${plugin.id}" 已注册，禁止重复注册`);
      }
      store.set(plugin.id, plugin);
    },
    unregister(id) {
      return store.delete(id);
    },
    get<T extends AnyNexoraPlugin = AnyNexoraPlugin>(id: PluginId): T | undefined {
      return store.get(id) as T | undefined;
    },
    has(id) {
      return store.has(id);
    },
    list() {
      return Array.from(store.values());
    },
    listByKind<K extends PluginKind>(kind: K) {
      return Array.from(store.values()).filter(
        (p): p is Extract<AnyNexoraPlugin, { kind: K }> => p.kind === kind
      );
    },
    checkSchemaCompatibility(plugin, schemaVersion) {
      const targetMajor = schemaVersion.split(".")[0];
      const pluginMajor = plugin.compatibleSchema.split(".")[0];
      return pluginMajor === "*" || pluginMajor === targetMajor;
    },
  };
}

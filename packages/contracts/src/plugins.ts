export const PLUGIN_PERMISSIONS = [
  "gpio",
  "i2c",
  "spi",
  "uart",
  "adc",
  "pwm",
  "peripheral",
  "blocks",
  "codegen",
  "serial",
  "network",
  "storage",
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export interface PluginPeripheralContribution {
  id: string;
  name: string;
  category?: string;
  pins?: string[];
  description?: string;
}

export interface PluginBlockContribution {
  opcode: string;
  text: string;
  category?: string;
  description?: string;
}

export interface PluginContributions {
  peripherals?: PluginPeripheralContribution[];
  blocks?: PluginBlockContribution[];
  boards?: string[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  nexoraVersion?: string;
  entry?: string;
  permissions: string[];
  contributions?: PluginContributions;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  permissions: string[];
  description?: string;
  author?: string;
  nexoraVersion?: string;
  entry?: string;
  installedAt?: string;
  sourcePath?: string;
  installPath?: string;
  contributions?: PluginContributions;
}

export type PluginInstallRequest =
  | { source: "local"; path?: string; approvedPermissions?: string[] }
  | { source: "remote"; indexUrl: string; pluginId: string; version?: string; approvedPermissions?: string[] };

export interface PluginsHostService {
  list(): Promise<PluginInfo[]>;
  install(req: PluginInstallRequest): Promise<PluginInfo | null>;
  enable(req: { id: string }): Promise<PluginInfo>;
  disable(req: { id: string }): Promise<PluginInfo>;
  remove(req: { id: string }): Promise<void>;
}

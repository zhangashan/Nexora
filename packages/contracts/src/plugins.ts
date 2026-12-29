export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  permissions: string[];
}

export type PluginInstallRequest =
  | { source: "local"; approvedPermissions?: string[] }
  | { source: "remote"; indexUrl: string; pluginId: string; version?: string; approvedPermissions?: string[] };

export interface PluginsHostService {
  list(): Promise<PluginInfo[]>;
  install(req: PluginInstallRequest): Promise<PluginInfo | null>;
  enable(req: { id: string }): Promise<PluginInfo>;
  disable(req: { id: string }): Promise<PluginInfo>;
  remove(req: { id: string }): Promise<void>;
}

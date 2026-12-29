import type { FileDialogService, HostRegistrar } from "@nexora/contracts";
import { createPluginService } from "./plugin-service.js";

export {
  ALLOWED_PLUGIN_PERMISSIONS,
  MANIFEST_FILENAME,
  readPluginManifest,
  validateManifest,
  validatePluginId,
  validateSemver,
} from "./manifest.js";
export { createPluginService, type ActivePluginRuntime, type PluginManagerService, type PluginServiceOptions } from "./plugin-service.js";

/** plugins 域：插件扫描、本地目录安装与清单校验、启停与卸载，状态持久化到 <dataDir>/store/plugins/。 */
export function register(host: HostRegistrar): void {
  const service = createPluginService({
    dataDir: host.paths.dataDir,
    getFileDialog: (): FileDialogService | null => {
      try {
        return host.getInternal("fileDialog");
      } catch {
        return null;
      }
    },
  });
  host.provide("plugins", service);
  host.onDispose(() => service.dispose());
}

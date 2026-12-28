import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(__dirname, "../../packages");
const storageShimPath = path.resolve(__dirname, "src/shims/coreModelStorageShim.ts");
const cryptoShim = path.resolve(__dirname, "src/shims/nodeCrypto.ts");
const pathShim = path.resolve(__dirname, "src/shims/nodePath.ts");
const fsShim = path.resolve(__dirname, "src/shims/nodeFsPromises.ts");
const childProcessShim = path.resolve(__dirname, "src/shims/nodeChildProcess.ts");

/** Explicit subpath map so Vite doesn't rely solely on package.json exports resolution. */
const SUBPATH_MAP: Record<string, string> = {
  "@nexora/blockly-editor/components/BlocklyWorkspace.vue": path.join(PKG, "blockly-editor/src/components/BlocklyWorkspace.vue"),
  "@nexora/code-editor/components/CodeEditorWorkspace.vue": path.join(PKG, "code-editor/src/components/CodeEditorWorkspace.vue"),
  "@nexora/code-editor/components/ConflictMergeDialog.vue": path.join(PKG, "code-editor/src/components/ConflictMergeDialog.vue"),
  "@nexora/hardware-config/vue": path.join(PKG, "hardware-config/src/components/HardwareConfigPanel.vue"),
  "@nexora/ai-assistant/AiChatPanel.vue": path.join(PKG, "ai-assistant/src/components/AiChatPanel.vue"),
  "@nexora/ai-assistant/AiProviderSettings.vue": path.join(PKG, "ai-assistant/src/components/AiProviderSettings.vue"),
  "@nexora/ai-assistant/components": path.join(PKG, "ai-assistant/src/components/index.ts"),
  "@nexora/device-service/components/SerialMonitorPanel.vue": path.join(PKG, "device-service/src/components/SerialMonitorPanel.vue"),
  "@nexora/live-debug/components/LiveDebugPanel.vue": path.join(PKG, "live-debug/src/components/LiveDebugPanel.vue"),
};

function nexoraBrowserShims(): Plugin {
  return {
    name: "nexora-browser-shims",
    enforce: "pre",
    resolveId(source, importer) {
      if (SUBPATH_MAP[source]) return SUBPATH_MAP[source];

      if (
        importer &&
        importer.replace(/\\/g, "/").includes("/packages/core-model/src/") &&
        (source === "./storage.js" || source === "./storage.ts" || source === "./storage")
      ) {
        return storageShimPath;
      }
      if (source === "node:crypto" || source === "crypto") return cryptoShim;
      if (source === "node:path" || source === "path") return pathShim;
      if (source === "node:fs/promises" || source === "fs/promises") return fsShim;
      if (source === "node:child_process" || source === "child_process") return childProcessShim;
      return null;
    },
  };
}

export default defineConfig({
  plugins: [nexoraBrowserShims(), vue()],
  base: "./",
  resolve: {
    alias: [
      // Longer / more-specific aliases first
      ...Object.entries(SUBPATH_MAP).map(([find, replacement]) => ({ find, replacement })),
      { find: "@nexora/core-model", replacement: path.join(PKG, "core-model/src/index.ts") },
      { find: "@nexora/design-system", replacement: path.join(PKG, "design-system/src/index.ts") },
      { find: "@nexora/ui-designer", replacement: path.join(PKG, "ui-designer/src/index.ts") },
      { find: "@nexora/asset-manager", replacement: path.join(PKG, "asset-manager/src/index.ts") },
      { find: "@nexora/ai-assistant", replacement: path.join(PKG, "ai-assistant/src/index.ts") },
      { find: "@nexora/blockly-editor", replacement: path.join(PKG, "blockly-editor/src/index.ts") },
      { find: "@nexora/code-editor", replacement: path.join(PKG, "code-editor/src/index.ts") },
      { find: "@nexora/ir-sync", replacement: path.join(PKG, "ir-sync/src/index.ts") },
      { find: "@nexora/hardware-config", replacement: path.join(PKG, "hardware-config/src/index.ts") },
      { find: "@nexora/codegen-espidf", replacement: path.join(PKG, "codegen-espidf/src/index.ts") },
      { find: "@nexora/toolchain-service", replacement: path.join(PKG, "toolchain-service/src/index.ts") },
      { find: "@nexora/device-service", replacement: path.join(PKG, "device-service/src/index.ts") },
      { find: "@nexora/live-debug", replacement: path.join(PKG, "live-debug/src/index.ts") },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});

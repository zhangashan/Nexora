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
const localAgentBrowserShim = path.resolve(__dirname, "src/shims/localAgentBrowser.ts");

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

function packageChunkName(id: string): string | undefined {
  const norm = id.replace(/\\/g, "/");
  if (norm.includes("/node_modules/vue/") || norm.includes("/node_modules/@vue/") || norm.includes("/node_modules/pinia/")) {
    return "vue-vendor";
  }
  if (norm.includes("/packages/core-model/")) return "core-model";
  if (norm.includes("/packages/design-system/")) return "design-system";
  if (norm.includes("/packages/ui-designer/")) return "ui-designer";
  if (norm.includes("/packages/asset-manager/")) return "asset-manager";
  if (norm.includes("/packages/blockly-editor/")) return "blockly-editor";
  if (norm.includes("/packages/code-editor/")) return "code-editor";
  if (norm.includes("/packages/ir-sync/")) return "ir-sync";
  if (norm.includes("/packages/hardware-config/")) return "hardware-config";
  if (norm.includes("/packages/ai-assistant/")) return "ai-assistant";
  if (norm.includes("/packages/device-service/")) return "device-service";
  if (norm.includes("/packages/live-debug/")) return "live-debug";
  if (norm.includes("/packages/local-agent/")) return "local-agent";
  if (norm.includes("/packages/codegen-espidf/") || norm.includes("/packages/toolchain-service/")) {
    return "toolchain-codegen";
  }
  // Keep apps/desktop UI in the entry/async graph so package chunks stay acyclic.
  return undefined;
}

export default defineConfig({
  plugins: [nexoraBrowserShims(), vue()],
  base: "./",
  resolve: {
    alias: [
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
      { find: "@nexora/local-agent", replacement: localAgentBrowserShim },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Keep default 500 kB warning; WARN-01 must be fixed by splitting, not raising the limit.
    rollupOptions: {
      output: {
        manualChunks(id) {
          return packageChunkName(id);
        },
      },
    },
  },
});

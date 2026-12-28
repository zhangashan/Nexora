import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

const root = resolve(__dirname, "../..");
const pkgIndex = (name: string) => resolve(root, `packages/${name}/src/index.ts`);
const pkgDir = (name: string) => resolve(root, `packages/${name}`);

export default defineConfig({
  resolve: {
    alias: [
      { find: "node:crypto", replacement: resolve(__dirname, "src/shims/nodeCrypto.ts") },
      { find: "node:path", replacement: resolve(__dirname, "src/shims/nodePath.ts") },
      { find: "node:fs/promises", replacement: resolve(__dirname, "src/shims/nodeFsPromises.ts") },
      { find: "node:child_process", replacement: resolve(__dirname, "src/shims/nodeChildProcess.ts") },
      { find: "@nexora/core-model", replacement: pkgIndex("core-model") },
      { find: "@nexora/design-system", replacement: pkgIndex("design-system") },
      { find: "@nexora/ui-designer", replacement: pkgIndex("ui-designer") },
      { find: "@nexora/asset-manager", replacement: pkgIndex("asset-manager") },
      { find: "@nexora/ai-assistant", replacement: pkgDir("ai-assistant") },
      { find: "@nexora/blockly-editor", replacement: pkgDir("blockly-editor") },
      { find: "@nexora/code-editor", replacement: pkgDir("code-editor") },
      { find: "@nexora/ir-sync", replacement: pkgIndex("ir-sync") },
      { find: "@nexora/hardware-config", replacement: pkgDir("hardware-config") },
      { find: "@nexora/codegen-espidf", replacement: pkgIndex("codegen-espidf") },
      { find: "@nexora/toolchain-service", replacement: pkgIndex("toolchain-service") },
      { find: "@nexora/device-service", replacement: pkgDir("device-service") },
      { find: "@nexora/live-debug", replacement: pkgDir("live-debug") },
      { find: "@nexora/local-agent", replacement: resolve(__dirname, "src/shims/localAgentBrowser.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    globals: false,
  },
});

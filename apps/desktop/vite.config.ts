import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [vue()],
  base: "./",
  resolve: {
    alias: {
      "@nexora/core-model": path.resolve(__dirname, "../../packages/core-model/src/index.ts"),
      "@nexora/design-system": path.resolve(__dirname, "../../packages/design-system/src/index.ts"),
      "@nexora/ai-assistant": path.resolve(__dirname, "../../packages/ai-assistant/src/index.ts"),
    },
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

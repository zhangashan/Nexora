import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@nexora\/([\w-]+)\/browser$/, replacement: resolve(__dirname, "packages/$1/src/browser.ts").replace(/\\/g, "/") },
      ...["core-model", "contracts", "host-service"].map((n) => ({ find: new RegExp("^@nexora/" + n + "$"), replacement: resolve(__dirname, "packages", n, "src/index.ts") })),
    ],
  },
  test: {
    include: ["packages/**/test/**/*.test.ts", "tests/**/*.test.ts", "apps/desktop/test/**/*.test.ts"],
    environment: "node",
    globals: false,
  },
});

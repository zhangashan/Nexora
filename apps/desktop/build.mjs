import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: { main: path.join(dir, "src/main.ts"), preload: path.join(dir, "src/preload.ts") },
  outdir: path.join(dir, "lib"), outExtension: { ".js": ".cjs" },
  bundle: true, platform: "node", format: "cjs", target: "node22", external: ["electron", "serialport"], logLevel: "warning",
});

// 重新生成 BLOCKS.md。
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({ entryPoints: [resolve(pkg, "src/index.ts")], bundle: true, format: "esm", write: false, logLevel: "warning" });
const mod = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
writeFileSync(resolve(pkg, "BLOCKS.md"), mod.renderCatalogMarkdown());

// 把 apps/gui 中本角色负责的模块打包后在 Node 下测试。
import { build, type Plugin } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(__dirname, "../../..");
export const GUI = join(ROOT, "apps/gui");
export const guiRequire = createRequire(join(GUI, "package.json"));

const stubs: Plugin = {
  name: "stubs",
  setup(b) {
    b.onResolve({ filter: /^@nexora\// }, (a) => ({ path: join(ROOT, "packages", a.path.split("/")[1], "src/index.ts") }));
    b.onResolve({ filter: /^scratch-blocks$/ }, () => ({ path: "sb", namespace: "stub" }));
    b.onLoad({ filter: /^sb$/, namespace: "stub" }, () => ({ contents: "export default {ScratchMsgs:{translate:(k,d)=>d}};" }));
    b.onResolve({ filter: /\/themes$/ }, () => ({ path: "themes", namespace: "stub" }));
    b.onLoad({ filter: /^themes$/, namespace: "stub" }, () => ({
      contents: "const c={primary:'#000',tertiary:'#111'};export const defaultColors={event:c,control:c,operators:c,data:c,more:c};",
    }));
    b.onResolve({ filter: /\.css$/ }, () => ({ path: "css", namespace: "stub" }));
    b.onLoad({ filter: /^css$/, namespace: "stub" }, () => ({ contents: "module.exports=new Proxy({},{get:(t,k)=>k==='__esModule'?false:String(k)});" }));
    b.onResolve({ filter: /^(react|react-dom|prop-types|classnames)(\/.*)?$/ }, (a) => ({ path: guiRequire.resolve(a.path), external: true }));
  },
};

export async function loadGui(entry: string): Promise<{ mod: any; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), "nexora-gui-test-"));
  const outfile = join(dir, "bundle.cjs");
  await build({
    stdin: { contents: entry, resolveDir: join(GUI, "src"), loader: "js" },
    bundle: true, format: "cjs", platform: "node", outfile, plugins: [stubs], logLevel: "error", jsx: "transform",
  });
  return { mod: guiRequire(outfile), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

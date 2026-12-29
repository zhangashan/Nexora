#!/usr/bin/env node
// 调用 electron-builder 生成 Windows 包。electron-builder 未写入依赖锁文件，
// 依次尝试：本地 node_modules/.bin、PATH、npx（可用 NEXORA_ELECTRON_BUILDER 指定可执行文件）。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(dir, "..", "..");
const args = process.argv.slice(2);
const win = process.platform === "win32";

function fail(msg) {
  console.error("[nexora-pack] " + msg);
  process.exit(1);
}

const guiIndex = path.join(repoRoot, "apps", "gui", "build", "index.html");
if (!existsSync(guiIndex)) fail("未找到 apps/gui/build/index.html，请先在仓库根目录执行 pnpm build 生成 GUI 静态资源。");
if (!existsSync(path.join(dir, "lib", "main.cjs"))) fail("未找到 lib/main.cjs，请先执行 node build.mjs。");
if (!existsSync(path.join(dir, "assets", "icon.ico"))) fail("未找到 assets/icon.ico，可执行 python apps/desktop/tools/make-icons.py 重新生成。");

const candidates = [];
if (process.env.NEXORA_ELECTRON_BUILDER) candidates.push({ cmd: process.env.NEXORA_ELECTRON_BUILDER, pre: [] });
for (const base of [path.join(dir, "node_modules", ".bin"), path.join(repoRoot, "node_modules", ".bin")]) {
  const bin = path.join(base, win ? "electron-builder.cmd" : "electron-builder");
  if (existsSync(bin)) candidates.push({ cmd: bin, pre: [] });
}
candidates.push({ cmd: win ? "electron-builder.cmd" : "electron-builder", pre: [] });
candidates.push({ cmd: win ? "npx.cmd" : "npx", pre: ["--yes", "electron-builder@26"] });

const builderArgs = ["--config", "electron-builder.json", ...args];
for (const c of candidates) {
  const r = spawnSync(c.cmd, [...c.pre, ...builderArgs], { cwd: dir, stdio: "inherit", shell: win });
  if (r.error && (r.error.code === "ENOENT" || r.error.code === "EINVAL")) continue;
  if (r.error) fail(String(r.error.message ?? r.error));
  process.exit(r.status ?? 1);
}
fail("找不到 electron-builder。请先安装：npm i -g electron-builder，或设置 NEXORA_ELECTRON_BUILDER 指向其可执行文件。");

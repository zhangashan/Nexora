/**
 * 只读检测：host-service 侧能否加载原生 serialport 包。
 *
 * 用法（仓库根目录）：
 *   node packages/device-service/scripts/probe-serialport.mjs
 * 脚本不会安装任何依赖，也不会打开串口；仅尝试解析并动态导入 serialport，
 * 并调用 SerialPort.list() 列出当前端口（失败时只记录原因）。
 * 输出 JSON，退出码：可加载为 0，不可加载为 2。
 */
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const probeFrom = [
  path.join(repoRoot, "packages/host-service/package.json"),
  path.join(repoRoot, "packages/device-service/package.json"),
];

const result = {
  checkedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  resolution: [],
  loaded: false,
  version: null,
  ports: null,
  listError: null,
  reason: null,
  installGuide:
    "serialport 为可选原生依赖，需由架构负责人在 packages/host-service（或 packages/device-service）中添加依赖并更新锁文件：pnpm --filter @nexora/host-service add serialport",
};

let resolvedPath = null;
for (const from of probeFrom) {
  const req = createRequire(from);
  try {
    const p = req.resolve("serialport");
    result.resolution.push({ from: path.relative(repoRoot, from), resolved: p });
    resolvedPath ??= p;
  } catch (err) {
    result.resolution.push({
      from: path.relative(repoRoot, from),
      resolved: null,
      error: err && err.code ? err.code : String(err),
    });
  }
}

try {
  const mod = resolvedPath ? await import(pathToFileURL(resolvedPath).href) : await import("serialport");
  const sp = mod.SerialPort ? mod : mod.default;
  if (!sp || typeof sp.SerialPort !== "function") throw new Error("serialport 模块缺少 SerialPort 导出");
  result.loaded = true;
  result.version = sp.version ?? mod.version ?? null;
  try {
    const list = await sp.SerialPort.list();
    result.ports = list.map((p) => ({ path: p.path, vendorId: p.vendorId, productId: p.productId }));
  } catch (err) {
    result.listError = err instanceof Error ? err.message : String(err);
  }
} catch (err) {
  result.reason = err instanceof Error ? err.message : String(err);
}

console.log(JSON.stringify(result, null, 2));
process.exit(result.loaded ? 0 : 2);

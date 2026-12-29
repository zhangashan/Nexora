import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cwd = path.resolve(here, "..", "apps", "gui");
const cmd = process.argv[2] === "build" ? "build" : "start";
const env = { ...process.env, PORT: process.env.PORT || "8602" };
const watcher = cmd === "start" ? spawn(process.execPath, [path.join(here, "build-contracts.mjs"), "--watch"], { stdio: "inherit" }) : null;
const child = spawn("npm", ["run", cmd], { cwd, env, stdio: "inherit", shell: process.platform === "win32" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { watcher?.kill(); child.kill(sig); });
child.on("exit", (code) => { watcher?.kill(); process.exit(code ?? 1); });

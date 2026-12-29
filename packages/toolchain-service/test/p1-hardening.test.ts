import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createMockHostClient } from "@nexora/contracts";
import { createToolchainService, NodeCommandRunner, parseIdfSizeOutput, parseNinjaProgress, type CommandRunner } from "../src/index.js";
// @ts-expect-error 前端纯 JS 模块
import { canFlash, createBuildController } from "../../../apps/gui/src/nexora/build/buildMachine.js";

const project = JSON.parse(readFileSync(resolve(__dirname, "../../../fixtures/demo-project.json"), "utf8"));
const dirs: string[] = [];
const fwDir = () => {
  const d = mkdtempSync(join(tmpdir(), "nx-tc-"));
  dirs.push(d);
  mkdirSync(join(d, "generated/firmware/build"), { recursive: true });
  writeFileSync(join(d, "generated/firmware/CMakeLists.txt"), "");
  return d;
};
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const missing: CommandRunner = { run: async () => ({ exitCode: 127, stdout: "", stderr: "ENOENT" }) };

it("解析 ESP-IDF 5.5 的表格形式 idf.py size 输出", () => {
  const out = [
    "│ Flash Code        │       439050 │          │                │               │",
    "│ DIRAM             │       145323 │    42.52 │         196437 │        341760 │",
    "│    .bss           │        70096 │    20.51 │                │               │",
    "│ IRAM              │        16384 │    100.0 │              0 │         16384 │",
    "Total image size: 680313 bytes (.bin may be padded larger)",
  ].join("\n");
  const r = parseIdfSizeOutput(out, { firmwareBinPath: "a.bin" });
  expect(r).toMatchObject({ flashUsedBytes: 680313, dramUsedBytes: 145323, iramUsedBytes: 16384, ramUsedBytes: 161707, ramTotalBytes: 358144 });
});

it("缺少工具链时报错，不静默仿真", async () => {
  const d = fwDir();
  const tc = createToolchainService({ runner: missing });
  const r = await tc.buildFirmware(d, undefined, { project });
  expect(r.success).toBe(false);
  expect(r.diagnostics.map((x) => x.code)).toContain("TOOLCHAIN_MISSING");
  const f = await tc.flashFirmware({ projectDir: d, port: "COM1", baudRate: 115200, chip: "esp32s3" } as any);
  expect(f.success).toBe(false);
  expect(f.errorMessage).toContain("TOOLCHAIN_MISSING");
});

it("目标未变时跳过 set-target，并采用 project_description.json 的固件名", async () => {
  const d = fwDir();
  const fw = join(d, "generated/firmware");
  writeFileSync(join(fw, "sdkconfig"), 'CONFIG_IDF_TARGET="esp32s3"\n');
  writeFileSync(join(fw, "build/project_description.json"), '{"app_bin":"real.bin"}');
  const calls: string[][] = [];
  const seen: number[] = [];
  const runner: CommandRunner = { run: async (_c, args, o) => {
    calls.push(args);
    o?.onStdoutLine?.("[50/100] Building C object x");
    return { exitCode: 0, stdout: "", stderr: "" };
  } };
  const r = await createToolchainService({ mode: "cli", runner }).buildFirmware(d, undefined, { project, onProgress: (e) => seen.push(e.percent) });
  expect(calls[0]).toEqual(["-C", fw, "build"]);
  expect(r.firmwareBinPath).toBe(join(fw, "build/real.bin"));
  expect(seen).toContain(57);
  expect(parseNinjaProgress("hello")).toBeNull();
});

it("取消会结束子进程", async () => {
  const ac = new AbortController();
  const t = Date.now();
  const run = new NodeCommandRunner().run(process.execPath, ["-e", "setTimeout(()=>{},20000)"], { signal: ac.signal });
  setTimeout(() => ac.abort(), 100);
  expect((await run).exitCode).not.toBe(0);
  expect(Date.now() - t).toBeLessThan(5000);
});

const ctl = (opts = {}, extra = {}) => {
  const c = createBuildController({ host: createMockHostClient({ stepMs: 1, ...opts }), getProject: () => project, ...extra });
  c.setSimulation(true);
  const seen: any[] = [];
  c.subscribe((s: any) => seen.push(s));
  const settle = (k: string) => new Promise<any>((res) => {
    const check = () => { if (c.getState()[k].status !== "running") res(c.getState()[k]); };
    c.subscribe(check);
    check();
  });
  return { c, seen, settle };
};

it("BuildButtons 状态机：对接契约 mock 完成编译与烧录", async () => {
  const { c, seen, settle } = ctl();
  expect(c.simulated).toBe(true);
  expect(c.getState().build.status).toBe("idle");
  await c.build();
  expect(c.getState().build.status).toBe("running");
  expect(canFlash(c.getState())).toBe(false);
  expect((await settle("build")).status).toBe("success");
  expect(seen.some((s) => s.build.status === "running" && s.build.percent > 0)).toBe(true);
  await c.flash();
  expect((await settle("flash")).status).toBe("success");
  expect(c.getState().port).toBe("MOCK0");
});

it("BuildButtons 状态机：失败、取消、缺工具链、缺设备", async () => {
  const a = ctl({ failJobs: ["build"] });
  await a.c.build();
  expect(await a.settle("build")).toMatchObject({ status: "failed", message: "[模拟] 任务失败" });

  const b = ctl({ stepMs: 50 });
  const started = b.c.build();
  await b.c.cancel();
  await started;
  expect(await b.settle("build")).toMatchObject({ status: "idle", cancelled: true });

  let asked = false;
  const m = ctl({ toolchainAvailable: false }, { onToolchainMissing: () => { asked = true; } });
  await m.c.build();
  expect(m.c.getState().build.errorCode).toBe("TOOLCHAIN_MISSING");
  expect(asked).toBe(true);

  const n = ctl({ devices: [] });
  await n.c.build();
  await n.settle("build");
  await n.c.flash();
  expect(n.c.getState().flash).toMatchObject({ status: "failed", errorCode: "DEVICE_MISSING" });
});

it("BuildButtons 状态机：done 早于 jobId 返回也不丢失", async () => {
  const ls: Record<string, (p: any) => void> = {};
  const host = { on: (e: string, f: any) => { ls[e] = f; return () => {}; }, toolchain: { build: async () => {
    ls["toolchain.done"]({ jobId: "j", kind: "build", status: "success", durationMs: 1, diagnostics: [] });
    return { jobId: "j" };
  } } };
  const c = createBuildController({ host, getProject: () => project });
  await c.build();
  expect(c.getState().build.status).toBe("success");
});

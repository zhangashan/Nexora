import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBlankProject, type HostEventName, type NexoraProjectV2 } from "@nexora/contracts";
import { createHostService } from "../src/index.js";
import { register as registerToolchain } from "../src/toolchain/index.js";
import { createToolchainService, type CommandRunner } from "../../toolchain-service/src/index.js";

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "nx-host-tc-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function waitForDone(
  events: Array<{ event: HostEventName; payload: any }>,
  subscribe: (fn: (e: HostEventName, p: unknown) => void) => () => void,
  jobId: string
): Promise<any> {
  const existing = events.find((e) => e.event === "toolchain.done" && e.payload.jobId === jobId);
  if (existing) return Promise.resolve(existing.payload);
  return new Promise((resolve) => {
    const off = subscribe((event, payload) => {
      if (event === "toolchain.done" && (payload as any).jobId === jobId) {
        off();
        resolve(payload);
      }
    });
  });
}

describe("host-service toolchain 域", () => {
  it("generate 返回 @nexora/codegen-espidf 真实生成的 ESP-IDF 文件列表", async () => {
    const dir = makeTmp();
    const host = await createHostService({ dataDir: dir, buildCacheDir: dir });
    const project: NexoraProjectV2 = createBlankProject();
    const res = await host.invoke("toolchain", "generate", { project });
    expect(res.ok).toBe(true);
    if (res.ok) {
      const data = res.result as { ok: boolean; files: Array<{ path: string; content: string }> };
      expect(data.ok).toBe(true);
      const paths = data.files.map((f) => f.path);
      expect(paths).toContain("firmware/main/app_main.c");
      expect(paths).toContain("firmware/components/nexora_logic/nexora_logic.c");
      expect(paths).toContain("firmware/components/nexora_bsp/nexora_bsp.c");
      expect(paths).toContain("firmware/CMakeLists.txt");
    }
    await host.dispose();
  });

  it("detect、build、flash 接入真实 cli 模式并正确传递事件与错误", async () => {
    const dir = makeTmp();
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mockRunner: CommandRunner = {
      run: async (cmd, args, opts) => {
        calls.push({ cmd, args });
        if (args.includes("--version")) return { exitCode: 0, stdout: "ESP-IDF v5.5.7\n", stderr: "" };
        if (args.includes("version")) return { exitCode: 0, stdout: "esptool.py v4.8\n", stderr: "" };
        if (args.includes("build")) {
          opts?.onStdoutLine?.("[1/2] Building C object app_main.c.obj");
          opts?.onStdoutLine?.("[2/2] Linking C executable app.elf");
          return { exitCode: 0, stdout: "Build complete", stderr: "" };
        }
        if (args.includes("size")) {
          return {
            exitCode: 0,
            stdout: "│ Flash Code │ 400000 │\n│ Flash Data │ 100000 │\n│ DIRAM │ 120000 │ 35.0 │ 200000 │ 320000 │\n",
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "OK\n", stderr: "" };
      },
    };

    const tcSvc = createToolchainService({ mode: "cli", runner: mockRunner });
    const host = await createHostService(
      { dataDir: dir, buildCacheDir: dir },
      [(r) => registerToolchain(r, { mode: "cli", toolchainService: tcSvc })]
    );
    const events: Array<{ event: HostEventName; payload: any }> = [];
    host.subscribe((event, payload) => events.push({ event, payload }));

    const det = await host.invoke("toolchain", "detect");
    expect(det.ok).toBe(true);
    if (det.ok) {
      expect(det.result).toMatchObject({
        available: true,
        espIdfVersion: "5.5.7",
        supported: true,
        esptoolAvailable: true,
        simulated: false,
      });
    }

    const project = createBlankProject();
    const buildRef = await host.invoke("toolchain", "build", { project, mode: "debug" });
    expect(buildRef.ok).toBe(true);
    const buildJobId = (buildRef as any).result.jobId as string;
    const buildDone = await waitForDone(events, host.subscribe, buildJobId);
    expect(buildDone.status).toBe("success");
    expect(buildDone.simulated).toBe(false);
    expect(buildDone.flashUsedBytes).toBe(500000);

    // 未提供有效 buildJobId 烧录应拒绝
    const badFlash = await host.invoke("toolchain", "flash", { buildJobId: "unknown", port: "/dev/ttyACM0" });
    expect(badFlash.ok).toBe(false);

    // 使用成功 buildJobId 执行烧录
    const flashRef = await host.invoke("toolchain", "flash", { buildJobId, port: "/dev/ttyACM0" });
    expect(flashRef.ok).toBe(true);
    const flashDone = await waitForDone(events, host.subscribe, (flashRef as any).result.jobId);
    expect(flashDone.status).toBe("success");
    expect(flashDone.simulated).toBe(false);
    expect(calls.some((c) => c.args.includes("write_flash"))).toBe(true);

    await host.dispose();
  });
});

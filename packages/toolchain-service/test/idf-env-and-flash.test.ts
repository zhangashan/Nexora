import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createToolchainService,
  parseIdfSizeOutput,
  resolveDefaultPartitions,
  resolveEspIdfEnvironment,
  resolveFlashPartitions,
  type CommandRunner,
} from "../src/index.js";

const dirs: string[] = [];
function makeTmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), "nx-idf-env-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("ESP-IDF 环境探测与动态固件路径解析", () => {
  it("resolveEspIdfEnvironment 自动注入 IDF_PATH、IDF_TOOLS_PATH、venv PATH 与 ESP_ROM_ELF_DIR", () => {
    const root = makeTmp();
    const idfDir = path.join(root, "esp-idf");
    const toolsDir = path.join(root, "espressif");
    const pyBin = path.join(toolsDir, "python_env", "idf5.5_py3.13_env", "bin");
    const xtensaBin = path.join(toolsDir, "tools", "xtensa-esp-elf", "esp-14.2.0", "xtensa-esp-elf", "bin");
    const romDir = path.join(toolsDir, "tools", "esp-rom-elfs", "20260528");
    mkdirSync(path.join(idfDir, "tools"), { recursive: true });
    mkdirSync(pyBin, { recursive: true });
    mkdirSync(xtensaBin, { recursive: true });
    mkdirSync(romDir, { recursive: true });
    writeFileSync(path.join(idfDir, "tools", "idf.py"), "#!/usr/bin/env python3\n");
    writeFileSync(path.join(pyBin, "esptool.py"), "#!/usr/bin/env python3\n");

    const resolved = resolveEspIdfEnvironment({
      idfPath: idfDir,
      idfToolsPath: toolsDir,
      baseEnv: { PATH: "/usr/bin" },
    });

    expect(resolved.idfPath).toBe(idfDir);
    expect(resolved.idfToolsPath).toBe(toolsDir);
    expect(resolved.env.IDF_PATH).toBe(idfDir);
    expect(resolved.env.IDF_TOOLS_PATH).toBe(toolsDir);
    expect(resolved.env.ESP_ROM_ELF_DIR).toBe(romDir);
    expect(resolved.env.PATH).toContain(pyBin);
    expect(resolved.env.PATH).toContain(xtensaBin);
    expect(resolved.env.PATH).toContain(path.join(idfDir, "tools"));
  });

  it("resolveFlashPartitions 优先读取 firmwareBinPath / flasher_args.json / project_description.json 而非硬编码 nexora_app.bin", async () => {
    const proj = makeTmp();
    const buildDir = path.join(proj, "generated", "firmware", "build");
    mkdirSync(buildDir, { recursive: true });

    // 1. project_description.json
    writeFileSync(
      path.join(buildDir, "project_description.json"),
      JSON.stringify({ project_name: "motor_app", app_bin: "motor_app.bin" })
    );
    const syncParts = resolveDefaultPartitions(proj, "esp32s3");
    expect(syncParts.find((p) => p.name === "app")?.filePath).toBe(path.join(buildDir, "motor_app.bin"));

    const fromDesc = await resolveFlashPartitions(proj, { chip: "esp32s3" });
    expect(fromDesc.find((p) => p.name === "app")?.filePath).toBe(path.join(buildDir, "motor_app.bin"));

    // 2. flasher_args.json 覆盖偏移和路径
    writeFileSync(
      path.join(buildDir, "flasher_args.json"),
      JSON.stringify({
        bootloader: { offset: "0x0", file: "bootloader/bootloader.bin" },
        partition_table: { offset: "0x8000", file: "partition_table/partition-table.bin" },
        app: { offset: "0x20000", file: "custom_app.bin" },
      })
    );
    const fromFlasherArgs = await resolveFlashPartitions(proj, { chip: "esp32s3" });
    expect(fromFlasherArgs.find((p) => p.name === "app")).toEqual({
      name: "app",
      offset: "0x20000",
      filePath: path.join(buildDir, "custom_app.bin"),
    });

    // 3. 显式 firmwareBinPath 优先级最高
    const explicitBin = path.join(buildDir, "override_from_build.bin");
    const fromExplicit = await resolveFlashPartitions(proj, { chip: "esp32s3", firmwareBinPath: explicitBin });
    expect(fromExplicit.find((p) => p.name === "app")?.filePath).toBe(explicitBin);
  });

  it("flashFirmware 在 cli 模式下传入 project_description.json 中的真实 app bin", async () => {
    const proj = makeTmp();
    const buildDir = path.join(proj, "generated", "firmware", "build");
    mkdirSync(buildDir, { recursive: true });
    writeFileSync(path.join(buildDir, "project_description.json"), JSON.stringify({ app_bin: "my_real_fw.bin" }));

    const calls: string[][] = [];
    const runner: CommandRunner = {
      run: async (_cmd, args) => {
        calls.push(args);
        return { exitCode: 0, stdout: "esptool.py v4.8\n", stderr: "" };
      },
    };
    const tc = createToolchainService({ mode: "cli", runner });
    const res = await tc.flashFirmware({
      projectDir: proj,
      chip: "esp32s3",
      port: "/dev/ttyACM0",
      baudRate: 460800,
      eraseAll: false,
    });
    expect(res.success).toBe(true);
    const writeCall = calls.find((a) => a.includes("write_flash"));
    expect(writeCall).toBeDefined();
    expect(writeCall!.join(" ")).toContain("my_real_fw.bin");
    expect(writeCall!.join(" ")).not.toContain("nexora_app.bin");
  });

  it("parseIdfSizeOutput 支持 ESP-IDF 5.5.7 无 Total image size 行的表格格式", () => {
    const tableOnly = [
      "│ Flash Code        │       457778 │          │                │               │",
      "│ Flash Data        │       296260 │          │                │               │",
      "│ DIRAM             │       149767 │    43.82 │         191993 │        341760 │",
      "│ IRAM              │        16384 │    100.0 │              0 │         16384 │",
    ].join("\n");
    const r = parseIdfSizeOutput(tableOnly, { firmwareBinPath: "fw.bin" });
    expect(r.flashUsedBytes).toBe(457778 + 296260);
    expect(r.ramUsedBytes).toBe(149767 + 16384);
  });
});

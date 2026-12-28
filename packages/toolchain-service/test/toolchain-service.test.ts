import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEsp32S3MotorDemoProject,
  saveProjectToDir,
  type BuildLogEvent,
  type DeviceService,
  type SerialPortLeaseOwner,
} from "@nexora/core-model";
import { createEspIdfCodeGenerator } from "../../codegen-espidf/src/index.js";
import {
  buildEsptoolWriteFlashArgs,
  buildIdfBuildArgs,
  createToolchainService,
  parseAndMapCompilerOutput,
  parseIdfSizeOutput,
  resolveDefaultPartitions,
  type BuildProgressEvent,
  type CommandRunner,
  type FlashStage,
  type SourceMapIndex,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-toolchain-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function createMockDeviceService(initialOwner: SerialPortLeaseOwner | null = null) {
  let lease: SerialPortLeaseOwner | null = initialOwner;
  const events: string[] = [];
  const svc: Pick<DeviceService, "acquirePort" | "releasePort"> = {
    async acquirePort(port, owner) {
      events.push(`acquire:${port}:${owner}`);
      if (lease !== null && lease !== owner) {
        throw new Error(`串口 ${port} 已被 ${lease} 占用`);
      }
      lease = owner;
    },
    async releasePort(port, owner) {
      events.push(`release:${port}:${owner}`);
      if (lease === owner) {
        lease = null;
      }
    },
  };
  return {
    svc,
    events,
    getLease: () => lease,
  };
}

describe("@nexora/toolchain-service", () => {
  it("编译预检应放行合规工程并拦截 GPIO 冲突与悬空事件引用", () => {
    const toolchain = createToolchainService({ mode: "simulated" });
    const project = createEsp32S3MotorDemoProject();
    expect(toolchain.precheckProject(project).ok).toBe(true);

    // 制造 Octal PSRAM GPIO35 冲突与无效事件源控件
    project.hardware.pins.find((p) => p.id === "pin_motor_ctrl")!.gpio = 35;
    project.logic.events[0].sourceId = "widget_nonexistent";
    const check = toolchain.precheckProject(project);
    expect(check.ok).toBe(false);
    expect(check.diagnostics.some((d) => d.code === "GPIO_RESERVED_OCTAL_PSRAM")).toBe(true);
    expect(check.diagnostics.some((d) => d.code === "INTEGRITY_BROKEN_WIDGET")).toBe(true);
  });

  it("编译错误/警告解析器应精准映射回控件 ID、积木 ID、GPIO 引脚与用户源文件", () => {
    const sourceMap: SourceMapIndex = {
      entries: [
        {
          file: "firmware/components/nexora_ui/nexora_ui.c",
          startLine: 40,
          endLine: 55,
          pageId: "page_main",
          widgetId: "widget_btn_start",
        },
        {
          file: "firmware/components/nexora_logic/nexora_logic.c",
          startLine: 20,
          endLine: 26,
          irNodeId: "ir_stmt_gpio_write_motor",
          blockId: "blk_write_motor_gpio",
          peripheralId: "periph_motor_ctrl",
        },
        {
          file: "firmware/components/nexora_bsp/include/nexora_bsp.h",
          startLine: 30,
          endLine: 32,
          pinId: "pin_disp_cs",
          gpio: 10,
          symbol: "NEXORA_DISP_PIN_CS",
        },
      ],
    };

    const rawLines = [
      "/tmp/proj/generated/firmware/components/nexora_ui/nexora_ui.c:45:12: error: 'lv_unknown_prop' undeclared",
      "/tmp/proj/generated/firmware/components/nexora_logic/nexora_logic.c:23:5: warning: unused variable 'tmp'",
      "/tmp/proj/generated/firmware/components/nexora_bsp/include/nexora_bsp.h:31:1: error: invalid GPIO macro",
      "/tmp/proj/user/src/custom_pid.c:18:9: error: expected ';' before 'return'",
      "CMake Error at generated/firmware/CMakeLists.txt:9 (include): file not found",
      "/tmp/proj/generated/firmware/components/nexora_logic/nexora_logic.c:24: undefined reference to 'my_missing_fn'",
    ];

    const mapped = parseAndMapCompilerOutput(rawLines, sourceMap, "/tmp/proj");
    expect(mapped).toHaveLength(6);

    expect(mapped[0]).toMatchObject({
      severity: "error",
      widgetId: "widget_btn_start",
      pageId: "page_main",
      targetId: "widget_btn_start",
      targetKind: "widget",
    });
    expect(mapped[1]).toMatchObject({
      severity: "warning",
      blockId: "blk_write_motor_gpio",
      irNodeId: "ir_stmt_gpio_write_motor",
      targetId: "blk_write_motor_gpio",
      targetKind: "block",
    });
    expect(mapped[2]).toMatchObject({
      severity: "error",
      pinId: "pin_disp_cs",
      gpio: 10,
      targetId: "pin_disp_cs",
      targetKind: "pin",
    });
    expect(mapped[3]).toMatchObject({
      severity: "error",
      file: "user/src/custom_pid.c",
      line: 18,
      column: 9,
      targetKind: "source_file",
    });
    expect(mapped[4].code).toBe("CMAKE_ERROR");
    expect(mapped[5].code).toBe("LINKER_UNDEFINED_REFERENCE");
    expect(mapped[5].blockId).toBe("blk_write_motor_gpio");
  });

  it("应正确解析 idf.py size 文本与 JSON 格式的固件体积报告", () => {
    const textReport = parseIdfSizeOutput(
      [
        "Total sizes:",
        "Used static DRAM:   48120 bytes ( 293640 remain, 14.1% used)",
        "Used static IRAM:   72400 bytes ( 289824 remain, 20.0% used)",
        "Total image size:  612352 bytes (.bin may be padded larger)",
      ].join("\n"),
      { flashSizeMB: 16, psramEnabled: true, firmwareBinPath: "/tmp/app.bin" }
    );
    expect(textReport.flashUsedBytes).toBe(612352);
    expect(textReport.dramUsedBytes).toBe(48120);
    expect(textReport.iramUsedBytes).toBe(72400);
    expect(textReport.ramUsedBytes).toBe(120520);

    const jsonReport = parseIdfSizeOutput(
      JSON.stringify({ total_size: 500000, used_dram: 40000, used_iram: 60000 }),
      { flashSizeMB: 8, psramEnabled: false, firmwareBinPath: "/tmp/app.bin" }
    );
    expect(jsonReport.flashUsedBytes).toBe(500000);
    expect(jsonReport.ramUsedBytes).toBe(100000);
  });

  it("应完成基准工程的端到端仿真构建与错误回溯，并支持真实 CLI 参数构建", async () => {
    const dir = await makeTempDir();
    const project = createEsp32S3MotorDemoProject();
    await saveProjectToDir(project, dir);
    await createEspIdfCodeGenerator().generateProject(project, dir);

    const logs: BuildLogEvent[] = [];
    const stages: BuildProgressEvent[] = [];
    const toolchain = createToolchainService({
      mode: "simulated",
      onBuildProgress: (ev) => stages.push(ev),
    });

    const okResult = await toolchain.buildFirmware(dir, (ev) => logs.push(ev));
    expect(okResult.success).toBe(true);
    expect(okResult.exitCode).toBe(0);
    expect(okResult.firmwareBinPath).toBeTruthy();
    expect(okResult.flashUsedBytes).toBeGreaterThan(0);
    expect(okResult.ramUsedBytes).toBeGreaterThan(0);
    expect(logs.length).toBeGreaterThan(0);
    expect(stages.map((s) => s.stage)).toContain("completed");

    // 注入一条指向真实生成 source-map 中 widget_btn_start 所在行的编译器错误
    const smRaw = JSON.parse(
      await readFile(path.join(dir, "generated", "source-map.json"), "utf8")
    ) as SourceMapIndex;
    const btnSpan = smRaw.entries.find((e) => e.widgetId === "widget_btn_start")!;
    const failResult = await toolchain.buildFirmware(dir, undefined, {
      simulatedCompilerLines: [
        `${path.join(dir, "generated", btnSpan.file)}:${btnSpan.startLine + 1}:5: error: synthetic widget error`,
      ],
    });
    expect(failResult.success).toBe(false);
    expect(failResult.mappedDiagnostics?.[0]?.widgetId).toBe("widget_btn_start");

    // CLI 模式验证传给 idf.py 的真实命令参数
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const mockRunner: CommandRunner = {
      async run(cmd, args) {
        calls.push({ cmd, args });
        if (args.includes("size")) {
          return {
            exitCode: 0,
            stdout: "Used static DRAM: 32000 bytes\nUsed static IRAM: 48000 bytes\nTotal image size: 420000 bytes\n",
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "Project build complete.", stderr: "" };
      },
    };
    const cliToolchain = createToolchainService({ mode: "cli", runner: mockRunner });
    const cliRes = await cliToolchain.buildFirmware(dir);
    expect(cliRes.success).toBe(true);
    expect(cliRes.flashUsedBytes).toBe(420000);
    expect(calls[0].args).toEqual(buildIdfBuildArgs(path.join(dir, "generated", "firmware"), "esp32s3"));
  });

  it("esptool 烧录状态机应严格申请/释放串口独占租约、执行全流程并在异常时安全恢复", async () => {
    const dir = await makeTempDir();
    const mockDev = createMockDeviceService();
    const observedStages: FlashStage[] = [];
    let reconnectedPort: string | null = null;

    const toolchain = createToolchainService({
      mode: "simulated",
      deviceService: mockDev.svc,
      onFlashStage: (ev) => observedStages.push(ev.stage),
      onPostFlashReconnect: (port) => {
        reconnectedPort = port;
      },
    });

    const progressLog: Array<{ percent: number; msg: string }> = [];
    const res = await toolchain.flashFirmware(
      {
        projectDir: dir,
        port: "/dev/ttyACM0",
        baudRate: 460800,
        chip: "esp32s3",
        eraseAll: true,
      },
      (percent, msg) => progressLog.push({ percent, msg })
    );

    expect(res.success).toBe(true);
    expect(res.reconnected).toBe(true);
    expect(reconnectedPort).toBe("/dev/ttyACM0");
    expect(mockDev.getLease()).toBeNull();
    expect(mockDev.events).toEqual(["acquire:/dev/ttyACM0:flash", "release:/dev/ttyACM0:flash"]);
    expect(observedStages).toEqual([
      "acquiring_port",
      "verifying_chip",
      "entering_bootloader",
      "erasing",
      "flashing_partitions",
      "resetting_device",
      "releasing_port",
      "reconnecting",
      "completed",
    ]);
    expect(progressLog[progressLog.length - 1].percent).toBe(100);

    // 异常场景 1：串口已被 monitor 占用
    const busyDev = createMockDeviceService("monitor");
    const busyToolchain = createToolchainService({
      mode: "simulated",
      deviceService: busyDev.svc,
    });
    const busyRes = await busyToolchain.flashFirmware({
      projectDir: dir,
      port: "COM5",
      baudRate: 460800,
      chip: "esp32s3",
    });
    expect(busyRes.success).toBe(false);
    expect(busyRes.errorMessage).toContain("monitor");
    expect(busyDev.getLease()).toBe("monitor");

    // 异常场景 2：芯片不匹配与写入中断后，必须释放 flash 串口租约
    const recoverDev = createMockDeviceService();
    const recoverToolchain = createToolchainService({
      mode: "simulated",
      deviceService: recoverDev.svc,
    });
    const mismatchRes = await recoverToolchain.flashFirmware(
      { projectDir: dir, port: "COM6", baudRate: 460800, chip: "esp32s3" },
      undefined,
      { simulatedDetectedChip: "esp32" }
    );
    expect(mismatchRes.success).toBe(false);
    expect(mismatchRes.errorMessage).toContain("不匹配");
    expect(recoverDev.getLease()).toBeNull();

    // 验证真实 esptool CLI 参数构建
    const partitions = resolveDefaultPartitions(dir);
    const cliArgs = buildEsptoolWriteFlashArgs(
      { projectDir: dir, port: "COM7", baudRate: 921600, chip: "esp32s3" },
      partitions
    );
    expect(cliArgs).toContain("--chip");
    expect(cliArgs).toContain("esp32s3");
    expect(cliArgs).toContain("write_flash");
    expect(cliArgs).toContain("0x0");
    expect(cliArgs).toContain("0x8000");
    expect(cliArgs).toContain("0x10000");
  });
});

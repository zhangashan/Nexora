import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import type {
  NexoraProject,
  BuildLogEvent,
  BuildResult,
  HardwareConfigService,
} from "@nexora/core-model";
import {
  loadSourceMapFromProjectDir,
  parseAndMapCompilerOutput,
  type MappedBuildDiagnostic,
} from "./errorMapper.js";
import { runPreBuildCheck, runPreBuildCheckForDir } from "./precheck.js";
import { resolveEspIdfEnvironment } from "./idfEnv.js";
import { NodeCommandRunner, type CommandRunner } from "./runner.js";
import {
  buildSimulatedFirmwareSizeReport,
  parseIdfSizeOutput,
  type FirmwareSizeReport,
} from "./sizeReport.js";

export type BuildStage =
  | "precheck"
  | "verify_generated"
  | "configure"
  | "compile"
  | "link"
  | "size_report"
  | "completed"
  | "failed";

export interface BuildProgressEvent {
  stage: BuildStage;
  percent: number;
  message: string;
}

export interface ExtendedBuildResult extends BuildResult {
  mode: "cli" | "simulated";
  sizeReport?: FirmwareSizeReport;
  mappedDiagnostics: MappedBuildDiagnostic[];
}

export interface BuildOrchestratorOptions {
  mode?: "auto" | "cli" | "simulated";
  idfPath?: string;
  idfToolsPath?: string;
  env?: NodeJS.ProcessEnv;
  idfCommand?: string;
  runner?: CommandRunner;
  hardwareService?: Pick<HardwareConfigService, "validateHardware">;
  onProgress?: (ev: BuildProgressEvent) => void;
  /** 测试注入：在仿真模式下模拟编译器输出行 */
  simulatedCompilerLines?: string[];
  simulatedExitCode?: number;
  /** 直接传入内存模型（schema 2.0 的目录布局无法由旧加载器读取） */
  project?: NexoraProject;
  signal?: AbortSignal;
}

/** 把 ninja 的 "[n/m] ..." 映射到 30–85%。 */
export function parseNinjaProgress(line: string): number | null {
  const m = /^\[(\d+)\/(\d+)\]/.exec(line);
  if (!m || Number(m[2]) === 0) return null;
  return 30 + Math.floor((Math.min(Number(m[1]), Number(m[2])) / Number(m[2])) * 55);
}

async function readOr(p: string): Promise<string> {
  try { return await readFile(p, "utf8"); } catch { return ""; }
}

export function buildIdfBuildArgs(firmwareDir: string, chip: string): string[] {
  return ["-C", path.resolve(firmwareDir), "set-target", chip, "build"];
}

export function buildIdfSizeArgs(firmwareDir: string): string[] {
  return ["-C", path.resolve(firmwareDir), "size"];
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function orchestrateFirmwareBuild(
  projectDir: string,
  onLog?: (ev: BuildLogEvent) => void,
  options?: BuildOrchestratorOptions
): Promise<ExtendedBuildResult> {
  const startedAt = Date.now();
  const rootDir = path.resolve(projectDir);
  const firmwareDir = path.join(rootDir, "generated", "firmware");
  const buildDir = path.join(firmwareDir, "build");
  const runner = options?.runner ?? new NodeCommandRunner();

  const emitLog = (stream: "stdout" | "stderr", line: string) => {
    onLog?.({
      timestamp: new Date().toISOString(),
      stream,
      line,
    });
  };
  const emitProgress = (stage: BuildStage, percent: number, message: string) => {
    options?.onProgress?.({ stage, percent, message });
  };

  // Stage 1: 编译前项目完整性与引脚冲突预检
  emitProgress("precheck", 5, "执行项目完整性与 GPIO 引脚冲突预检...");
  emitLog("stdout", "[nexora-build] Stage 1/5: Pre-build integrity & GPIO conflict check");

  const precheck = options?.project
    ? runPreBuildCheck(options.project, options.hardwareService)
    : await runPreBuildCheckForDir(rootDir, options?.hardwareService);
  if (!precheck.ok) {
    emitLog("stderr", `[nexora-build] Pre-build check failed with ${precheck.errorCount} error(s).`);
    emitProgress("failed", 100, `预检失败：${precheck.errorCount} 个错误`);
    return {
      success: false,
      exitCode: 2,
      durationMs: Date.now() - startedAt,
      diagnostics: precheck.diagnostics,
      mappedDiagnostics: [],
      mode: options?.mode === "cli" ? "cli" : "simulated",
    };
  }

  // Stage 2: 校验 generated/firmware 工程文件存在
  emitProgress("verify_generated", 15, "校验已生成的 ESP-IDF 工程文件...");
  const topCmakePath = path.join(firmwareDir, "CMakeLists.txt");
  if (!(await fileExists(topCmakePath))) {
    const diag = {
      code: "BUILD_GENERATED_FIRMWARE_MISSING",
      severity: "error" as const,
      message: `未找到生成的 ESP-IDF 工程文件: ${topCmakePath}，请先执行代码生成`,
      path: "generated/firmware/CMakeLists.txt",
    };
    emitLog("stderr", `[nexora-build] ${diag.message}`);
    emitProgress("failed", 100, "缺少生成的 ESP-IDF 工程");
    return {
      success: false,
      exitCode: 3,
      durationMs: Date.now() - startedAt,
      diagnostics: [...precheck.diagnostics, diag],
      mappedDiagnostics: [],
      mode: options?.mode === "cli" ? "cli" : "simulated",
    };
  }

  const chip = precheck.project?.hardware.board.chip ?? "esp32s3";
  const projectBinName = `${(precheck.project?.meta.id ?? "nexora_app").replace(/[^a-zA-Z0-9_]/g, "_")}.bin`;
  let firmwareBinPath = path.join(buildDir, projectBinName);
  const sourceMap = await loadSourceMapFromProjectDir(rootDir);

  const idfEnv = options?.env ?? resolveEspIdfEnvironment({ idfPath: options?.idfPath, idfToolsPath: options?.idfToolsPath }).env;

  // 决定执行模式：cli 或 simulated
  let effectiveMode: "cli" | "simulated" = "simulated";
  if (options?.mode === "cli") {
    effectiveMode = "cli";
  } else if (options?.mode === "auto" || !options?.mode) {
    const probe = await runner.run(options?.idfCommand ?? "idf.py", ["--version"], { env: idfEnv });
    if (probe.exitCode !== 0) {
      // 缺少工具链必须报错；仿真只能通过 mode: "simulated" 显式开启
      const diag = { code: "TOOLCHAIN_MISSING", severity: "error" as const, message: "未检测到 ESP-IDF 工具链，请先安装或配置 ESP-IDF" };
      emitLog("stderr", `[nexora-build] ${diag.message}`);
      emitProgress("failed", 100, diag.message);
      return { success: false, exitCode: 127, durationMs: Date.now() - startedAt, diagnostics: [...precheck.diagnostics, diag], mappedDiagnostics: [], mode: "cli" };
    }
    effectiveMode = "cli";
  }

  const collectedOutputLines: string[] = [];

  if (effectiveMode === "cli") {
    emitProgress("configure", 30, `调用 idf.py 配置并构建 (${chip})...`);
    const idfCmd = options?.idfCommand ?? "idf.py";
    // set-target 会清空构建目录，目标未变时跳过以保留增量编译
    const configured = (await readOr(path.join(firmwareDir, "sdkconfig"))).includes(`CONFIG_IDF_TARGET="${chip}"`);
    const args = configured ? ["-C", firmwareDir, "build"] : buildIdfBuildArgs(firmwareDir, chip);
    let lastPercent = 30;
    emitLog("stdout", `[nexora-build] Running: ${idfCmd} ${args.join(" ")}`);

    const res = await runner.run(idfCmd, args, {
      cwd: firmwareDir,
      env: idfEnv,
      signal: options?.signal,
      onStdoutLine: (line) => {
        collectedOutputLines.push(line);
        emitLog("stdout", line);
        const pct = parseNinjaProgress(line);
        if (pct !== null && !line.includes("Linking")) {
          if (pct > lastPercent) {
            lastPercent = pct;
            emitProgress("compile", pct, "正在编译 ESP-IDF 与 LVGL 组件...");
          }
        } else if (line.includes("Linking")) {
          emitProgress("link", 85, "正在链接固件镜像...");
        }
      },
      onStderrLine: (line) => {
        collectedOutputLines.push(line);
        emitLog("stderr", line);
      },
    });

    const mapped = parseAndMapCompilerOutput(collectedOutputLines, sourceMap, rootDir);
    const allDiagnostics = [...precheck.diagnostics, ...mapped];

    if (res.exitCode !== 0) {
      emitProgress("failed", 100, `编译失败 (exitCode=${res.exitCode})`);
      return {
        success: false,
        exitCode: res.exitCode,
        durationMs: Date.now() - startedAt,
        diagnostics: allDiagnostics,
        mappedDiagnostics: mapped,
        mode: "cli",
      };
    }

    try {
      const desc = JSON.parse((await readOr(path.join(buildDir, "project_description.json"))) || "{}") as { app_bin?: string };
      if (desc.app_bin) firmwareBinPath = path.join(buildDir, path.basename(desc.app_bin));
    } catch { /* 保留推导出的文件名 */ }
    emitProgress("size_report", 92, "统计固件体积与 Flash/RAM 占用...");
    const sizeRes = await runner.run(idfCmd, buildIdfSizeArgs(firmwareDir), { cwd: firmwareDir, env: idfEnv });
    const sizeReport = parseIdfSizeOutput(sizeRes.stdout, {
      flashSizeMB: precheck.project?.hardware.board.flashSizeMB,
      psramEnabled: (precheck.project?.hardware.board.psramMode ?? "none") !== "none",
      firmwareBinPath,
    });

    emitProgress("completed", 100, "固件编译完成");
    return {
      success: true,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      firmwareBinPath,
      flashUsedBytes: sizeReport.flashUsedBytes,
      ramUsedBytes: sizeReport.ramUsedBytes,
      diagnostics: allDiagnostics,
      mappedDiagnostics: mapped,
      sizeReport,
      mode: "cli",
    };
  }

  // Simulated mode（无本机 ESP-IDF 时的可确定性构建仿真）
  emitProgress("configure", 30, `[仿真] 配置 ESP-IDF CMake (${chip})...`);
  emitLog("stdout", `[nexora-build:sim] CMake configuring target ${chip} in ${firmwareDir}`);

  emitProgress("compile", 60, "[仿真] Ninja 编译 nexora_bsp / nexora_ui / nexora_logic / nexora_debug_agent...");
  const simLines = options?.simulatedCompilerLines ?? [
    "[1/6] Building C object nexora_bsp/nexora_bsp.c.obj",
    "[2/6] Building C object nexora_assets/nexora_assets.c.obj",
    "[3/6] Building C object nexora_ui/nexora_ui.c.obj",
    "[4/6] Building C object nexora_logic/nexora_logic.c.obj",
    "[5/6] Building C object nexora_debug_agent/nexora_debug_agent.c.obj",
    "[6/6] Linking C executable nexora_app.elf",
  ];
  for (const line of simLines) {
    collectedOutputLines.push(line);
    const isErr = /:\d+:(?:\d+:)?\s*(?:fatal error|error):|CMake Error|undefined reference/i.test(line);
    emitLog(isErr ? "stderr" : "stdout", line);
  }

  const mapped = parseAndMapCompilerOutput(collectedOutputLines, sourceMap, rootDir);
  const allDiagnostics = [...precheck.diagnostics, ...mapped];
  const simExitCode =
    options?.simulatedExitCode ??
    (mapped.some((d) => d.severity === "error") ? 1 : 0);

  if (simExitCode !== 0) {
    emitProgress("failed", 100, `[仿真] 编译失败 (exitCode=${simExitCode})`);
    return {
      success: false,
      exitCode: simExitCode,
      durationMs: Date.now() - startedAt,
      diagnostics: allDiagnostics,
      mappedDiagnostics: mapped,
      mode: "simulated",
    };
  }

  emitProgress("link", 85, "[仿真] 生成固件二进制与分区镜像...");
  await mkdir(buildDir, { recursive: true });
  await writeFile(firmwareBinPath, Buffer.from("NEXORA_SIM_ESP32S3_APP_BIN_V1"), "utf8");

  emitProgress("size_report", 95, "[仿真] 生成固件体积与 Flash/RAM 报告...");
  const sizeReport = buildSimulatedFirmwareSizeReport(precheck.project, firmwareBinPath);

  emitProgress("completed", 100, "[仿真] 固件编译成功");
  emitLog(
    "stdout",
    `[nexora-build:sim] Build succeeded: Flash=${sizeReport.flashUsedBytes}B (${sizeReport.flashUsagePercent}%), RAM=${sizeReport.ramUsedBytes}B (${sizeReport.ramUsagePercent}%)`
  );

  return {
    success: true,
    exitCode: 0,
    durationMs: Date.now() - startedAt,
    firmwareBinPath,
    flashUsedBytes: sizeReport.flashUsedBytes,
    ramUsedBytes: sizeReport.ramUsedBytes,
    diagnostics: allDiagnostics,
    mappedDiagnostics: mapped,
    sizeReport,
    mode: "simulated",
  };
}

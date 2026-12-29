import { mkdir, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  HostError,
  type BuildJobRequest,
  type Diagnostic,
  type FlashJobRequest,
  type GenerateResult,
  type HostRegistrar,
  type JobRef,
  type NexoraProjectV2,
  type ToolchainHostService,
  type ToolchainJobKind,
  type ToolchainStatus,
} from "@nexora/contracts";
import type { NexoraProject } from "@nexora/core-model";
import { createEspIdfCodeGenerator, planEspIdfProjectFiles } from "../../../codegen-espidf/src/index.js";
import { blocksToIr } from "../../../blocks-ir/src/index.js";
import {
  createToolchainService,
  portLeaseFromHost,
  type DefaultToolchainService,
  type ToolchainServiceOptions,
} from "../../../toolchain-service/src/index.js";

export interface HostToolchainOptions extends ToolchainServiceOptions {
  /** 可选注入自定义工具链服务实例（主要用于单测） */
  toolchainService?: DefaultToolchainService;
}

interface ActiveJob {
  kind: ToolchainJobKind;
  controller: AbortController;
}

interface CompletedBuildRecord {
  workDir: string;
  firmwareBinPath?: string;
  chip: string;
}

function isSupportedEspIdfVersion(version?: string): boolean {
  if (!version) return false;
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  return major > 5 || (major === 5 && minor >= 5);
}

function sanitizeDirSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "nexora_app";
}


/**
 * 生成代码前，用 @nexora/blocks-ir 把当前 Scratch 积木（logic.blocks.vmProject）重新转换为统一 IR，
 * 这样用户在「代码」页编辑过的积木会真正进入固件。logic.ir 只是可重建缓存。
 * - 项目没有积木快照（targets 缺失）时保持原 logic.ir（例如仅有旧版 IR 的导入项目）。
 * - 转换成功后清空 logic.events：旧事件绑定引用的是旧 IR 节点，代码生成器会按新 IR 的事件根重新推导。
 */
export function refreshIrFromBlocks(project: NexoraProjectV2): { project: NexoraProjectV2; diagnostics: Diagnostic[] } {
  const targets = project?.logic?.blocks?.vmProject?.targets;
  if (!Array.isArray(targets) || targets.length === 0) return { project, diagnostics: [] };
  const res = blocksToIr(project);
  const errors = res.diagnostics.filter((d) => d.severity === "error");
  if (!res.ok || errors.length) {
    throw new HostError("INVALID_ARGUMENT", "积木转换为固件 IR 失败，请检查积木参数或连线", res.diagnostics);
  }
  return {
    project: { ...project, logic: { ...project.logic, ir: res.ir as NexoraProjectV2["logic"]["ir"], events: [] } },
    diagnostics: res.diagnostics,
  };
}

function toCoreProject(project: NexoraProjectV2): NexoraProject {
  return project as unknown as NexoraProject;
}

function mapDiagnostics(
  list: ReadonlyArray<{
    code?: string;
    severity?: string;
    message: string;
    path?: string;
    line?: number;
    column?: number;
    targetId?: string;
    targetKind?: string;
  }> | undefined
): Diagnostic[] {
  if (!list || list.length === 0) return [];
  return list.map((d) => ({
    code: d.code ?? "TOOLCHAIN_DIAGNOSTIC",
    severity:
      d.severity === "error" || d.severity === "warning" || d.severity === "info"
        ? d.severity
        : "error",
    message: d.message,
    ...(d.path ? { path: d.path } : {}),
    ...(typeof d.line === "number" ? { line: d.line } : {}),
    ...(typeof d.column === "number" ? { column: d.column } : {}),
    ...(d.targetId ? { targetId: d.targetId } : {}),
  }));
}

async function materializeUserFiles(workDir: string, project: NexoraProjectV2): Promise<void> {
  const userIncludeDir = path.join(workDir, "user", "include");
  const userSrcDir = path.join(workDir, "user", "src");
  await Promise.all([
    mkdir(userIncludeDir, { recursive: true }),
    mkdir(userSrcDir, { recursive: true }),
  ]);

  const hooksPath = path.join(userIncludeDir, "user_hooks.h");
  let wroteHooks = false;

  const customNodes = project.user?.customNodes ?? [];
  for (const node of customNodes) {
    if (!node.filePath || typeof node.content !== "string") continue;
    const rel = node.filePath.replace(/^user[\/]/, "").replace(/^[\/]+/, "");
    if (!rel || rel.includes("..")) continue;
    const abs = path.resolve(workDir, "user", rel);
    if (!abs.startsWith(path.resolve(workDir, "user") + path.sep)) continue;
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, node.content, "utf8");
    if (abs === hooksPath) wroteHooks = true;
  }

  if (!wroteHooks) {
    await writeFile(
      hooksPath,
      [
        "#pragma once",
        "#ifdef __cplusplus",
        'extern "C" {',
        "#endif",
        "void nexora_user_on_boot(void);",
        "#ifdef __cplusplus",
        "}",
        "#endif",
        "",
      ].join("\n"),
      "utf8"
    );
  }
}

export function createToolchainHostService(
  host: HostRegistrar,
  options: HostToolchainOptions = {}
): ToolchainHostService {
  const effectiveMode = options.mode ?? "cli";
  const toolchain =
    options.toolchainService ??
    createToolchainService({
      ...options,
      mode: effectiveMode,
    });
  const codegen = createEspIdfCodeGenerator();

  let jobSeq = 0;
  const activeJobs = new Map<string, ActiveJob>();
  const completedBuilds = new Map<string, CompletedBuildRecord>();

  const nextJobId = (kind: ToolchainJobKind) => `tc_${kind}_${Date.now()}_${++jobSeq}`;

  const emitLog = (jobId: string, kind: ToolchainJobKind, stream: "stdout" | "stderr", line: string) => {
    host.emit("toolchain.log", { jobId, kind, stream, line, timestamp: Date.now() });
  };
  const emitProgress = (jobId: string, kind: ToolchainJobKind, percent: number, message: string) => {
    host.emit("toolchain.progress", { jobId, kind, percent, message });
  };
  const emitDone = (payload: {
    jobId: string;
    kind: ToolchainJobKind;
    status: "success" | "failed" | "cancelled";
    durationMs: number;
    simulated: boolean;
    diagnostics: Diagnostic[];
    flashUsedBytes?: number;
    ramUsedBytes?: number;
  }) => {
    host.emit("toolchain.done", payload);
  };

  host.onDispose(() => {
    for (const job of activeJobs.values()) {
      job.controller.abort();
    }
    activeJobs.clear();
  });

  const impl: ToolchainHostService = {
    async detect(): Promise<ToolchainStatus> {
      const env = await toolchain.detectEnvironment();
      const supported = env.espIdfAvailable && isSupportedEspIdfVersion(env.espIdfVersion);
      return {
        available: env.espIdfAvailable,
        ...(env.espIdfVersion ? { espIdfVersion: env.espIdfVersion } : {}),
        supported,
        esptoolAvailable: env.esptoolAvailable,
        ...(env.idfPath ? { location: env.idfPath } : {}),
        simulated: effectiveMode === "simulated",
      };
    },

    async install(req?: { mirror?: "official" | "cn" }): Promise<JobRef> {
      const jobId = nextJobId("install");
      const controller = new AbortController();
      activeJobs.set(jobId, { kind: "install", controller });

      void (async () => {
        const startedAt = Date.now();
        try {
          emitProgress(jobId, "install", 10, "正在检测本机 ESP-IDF 环境...");
          const status = await impl.detect();
          if (controller.signal.aborted) {
            emitDone({
              jobId,
              kind: "install",
              status: "cancelled",
              durationMs: Date.now() - startedAt,
              simulated: effectiveMode === "simulated",
              diagnostics: [],
            });
            return;
          }
          if (status.available && status.supported) {
            emitLog(
              jobId,
              "install",
              "stdout",
              `[nexora-toolchain] 已检测到 ESP-IDF v${status.espIdfVersion} (${status.location ?? ""})`
            );
            emitProgress(jobId, "install", 100, "ESP-IDF 工具链已就绪");
            emitDone({
              jobId,
              kind: "install",
              status: "success",
              durationMs: Date.now() - startedAt,
              simulated: effectiveMode === "simulated",
              diagnostics: [],
            });
            return;
          }
          const mirrorLabel = req?.mirror === "cn" ? "国内镜像" : "官方源";
          const msg = `未检测到受支持的 ESP-IDF v5.5+ 工具链（请先在 Linux 主机安装 ESP-IDF v5.5.7 或配置 IDF_PATH；镜像选项：${mirrorLabel}）`;
          emitLog(jobId, "install", "stderr", `[nexora-toolchain] ${msg}`);
          emitDone({
            jobId,
            kind: "install",
            status: "failed",
            durationMs: Date.now() - startedAt,
            simulated: effectiveMode === "simulated",
            diagnostics: [{ code: "TOOLCHAIN_MISSING", severity: "error", message: msg }],
          });
        } catch (err) {
          emitDone({
            jobId,
            kind: "install",
            status: "failed",
            durationMs: Date.now() - startedAt,
            simulated: effectiveMode === "simulated",
            diagnostics: [
              {
                code: "INTERNAL",
                severity: "error",
                message: err instanceof Error ? err.message : String(err),
              },
            ],
          });
        } finally {
          activeJobs.delete(jobId);
        }
      })();

      return { jobId };
    },

    async generate(req: { project: NexoraProjectV2 }): Promise<GenerateResult> {
      if (!req?.project) {
        throw new HostError("INVALID_ARGUMENT", "缺少项目模型 project");
      }
      const refreshed = refreshIrFromBlocks(req.project);
      const out = planEspIdfProjectFiles(toCoreProject(refreshed.project));
      const diagnostics = mapDiagnostics(out.backendDiagnostics);
      const hasError = diagnostics.some((d) => d.severity === "error");
      return {
        ok: !hasError,
        files: out.files.map((f) => ({
          path: f.relativePath,
          content: f.content,
        })),
        diagnostics: [...mapDiagnostics(refreshed.diagnostics), ...diagnostics],
      };
    },

    async build(req: BuildJobRequest): Promise<JobRef> {
      if (!req?.project) {
        throw new HostError("INVALID_ARGUMENT", "缺少项目模型 project");
      }
      const jobId = nextJobId("build");
      const controller = new AbortController();
      activeJobs.set(jobId, { kind: "build", controller });

      void (async () => {
        const startedAt = Date.now();
        try {
          const coreProject = toCoreProject(refreshIrFromBlocks(req.project).project);
          const baseCacheDir = host.paths.buildCacheDir || os.tmpdir();
          const workDir = path.join(
            baseCacheDir,
            "nexora-builds",
            sanitizeDirSegment(coreProject.meta?.id || coreProject.meta?.name || "nexora_app")
          );

          emitProgress(jobId, "build", 2, "正在生成 ESP-IDF 工程代码...");
          emitLog(jobId, "build", "stdout", `[nexora-build] 生成代码至 ${workDir}`);
          await materializeUserFiles(workDir, req.project);
          const genOut = await codegen.generateProject(coreProject, workDir);
          const genErrors = genOut.diagnostics.filter((d) => d.severity === "error");
          if (genErrors.length > 0) {
            const diagnostics = mapDiagnostics(genOut.diagnostics);
            for (const d of genErrors) {
              emitLog(jobId, "build", "stderr", `[nexora-codegen] ${d.message}`);
            }
            emitDone({
              jobId,
              kind: "build",
              status: "failed",
              durationMs: Date.now() - startedAt,
              simulated: effectiveMode === "simulated",
              diagnostics,
            });
            return;
          }

          if (controller.signal.aborted) {
            emitDone({
              jobId,
              kind: "build",
              status: "cancelled",
              durationMs: Date.now() - startedAt,
              simulated: effectiveMode === "simulated",
              diagnostics: [],
            });
            return;
          }

          const result = await toolchain.buildFirmware(
            workDir,
            (ev) => emitLog(jobId, "build", ev.stream, ev.line),
            {
              mode: effectiveMode,
              project: coreProject,
              signal: controller.signal,
              onProgress: (ev) => emitProgress(jobId, "build", ev.percent, ev.message),
            }
          );

          const isSimulated = result.mode === "simulated";
          if (controller.signal.aborted) {
            emitDone({
              jobId,
              kind: "build",
              status: "cancelled",
              durationMs: result.durationMs ?? Date.now() - startedAt,
              simulated: isSimulated,
              diagnostics: mapDiagnostics(result.diagnostics),
            });
            return;
          }

          if (result.success) {
            completedBuilds.set(jobId, {
              workDir,
              firmwareBinPath: result.firmwareBinPath,
              chip: coreProject.hardware?.board?.chip ?? "esp32s3",
            });
          }

          const diagnostics = mapDiagnostics(result.diagnostics);
          if (!result.success && diagnostics.length === 0) {
            diagnostics.push({
              code: result.exitCode === 127 ? "TOOLCHAIN_MISSING" : "BUILD_FAILED",
              severity: "error",
              message:
                result.exitCode === 127
                  ? "未检测到 ESP-IDF 工具链，请先安装或配置 IDF_PATH"
                  : `固件编译失败 (exitCode=${result.exitCode})`,
            });
          }

          emitDone({
            jobId,
            kind: "build",
            status: result.success ? "success" : "failed",
            durationMs: result.durationMs ?? Date.now() - startedAt,
            simulated: isSimulated,
            diagnostics,
            ...(typeof result.flashUsedBytes === "number" ? { flashUsedBytes: result.flashUsedBytes } : {}),
            ...(typeof result.ramUsedBytes === "number" ? { ramUsedBytes: result.ramUsedBytes } : {}),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emitLog(jobId, "build", "stderr", `[nexora-build] ${msg}`);
          emitDone({
            jobId,
            kind: "build",
            status: controller.signal.aborted ? "cancelled" : "failed",
            durationMs: Date.now() - startedAt,
            simulated: effectiveMode === "simulated",
            diagnostics: controller.signal.aborted
              ? []
              : [{ code: "BUILD_FAILED", severity: "error", message: msg }],
          });
        } finally {
          activeJobs.delete(jobId);
        }
      })();

      return { jobId };
    },

    async cancel(req: JobRef): Promise<{ cancelled: boolean }> {
      const job = req?.jobId ? activeJobs.get(req.jobId) : undefined;
      if (!job) return { cancelled: false };
      job.controller.abort();
      return { cancelled: true };
    },

    async flash(req: FlashJobRequest): Promise<JobRef> {
      if (!req?.buildJobId) {
        throw new HostError("INVALID_ARGUMENT", "缺少 buildJobId，请先完成固件编译");
      }
      if (!req.port || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "缺少目标串口 port");
      }
      const buildRec = completedBuilds.get(req.buildJobId);
      if (!buildRec) {
        throw new HostError("INVALID_ARGUMENT", "未找到对应的成功编译任务，请先执行编译");
      }

      const jobId = nextJobId("flash");
      const controller = new AbortController();
      activeJobs.set(jobId, { kind: "flash", controller });

      void (async () => {
        const startedAt = Date.now();
        try {
          const result = await toolchain.flashFirmware(
            {
              projectDir: buildRec.workDir,
              chip: buildRec.chip as "esp32s3" | "esp32c3" | "esp32",
              port: req.port.trim(),
              baudRate: req.baudRate ?? 460800,
              eraseAll: Boolean(req.eraseAll),
            },
            (percent, message) => {
              emitProgress(jobId, "flash", percent, message);
              emitLog(jobId, "flash", "stdout", `[nexora-flash] ${message}`);
            },
            {
              mode: effectiveMode,
              firmwareBinPath: buildRec.firmwareBinPath,
              portLease: portLeaseFromHost(host),
              jobId,
              signal: controller.signal,
            }
          );

          const isSimulated = result.mode === "simulated";
          const status =
            result.finalStage === "aborted" || controller.signal.aborted
              ? "cancelled"
              : result.success
                ? "success"
                : "failed";
          const diagnostics: Diagnostic[] =
            status === "failed"
              ? [
                  {
                    code: result.errorCode ?? "FLASH_FAILED",
                    severity: "error",
                    message: result.errorMessage ?? "固件烧录失败",
                  },
                ]
              : [];
          if (status === "failed" && result.errorMessage) {
            emitLog(jobId, "flash", "stderr", `[nexora-flash] ${result.errorMessage}`);
          }

          emitDone({
            jobId,
            kind: "flash",
            status,
            durationMs: result.durationMs ?? Date.now() - startedAt,
            simulated: isSimulated,
            diagnostics,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emitLog(jobId, "flash", "stderr", `[nexora-flash] ${msg}`);
          emitDone({
            jobId,
            kind: "flash",
            status: controller.signal.aborted ? "cancelled" : "failed",
            durationMs: Date.now() - startedAt,
            simulated: effectiveMode === "simulated",
            diagnostics: controller.signal.aborted
              ? []
              : [{ code: "FLASH_FAILED", severity: "error", message: msg }],
          });
        } finally {
          activeJobs.delete(jobId);
        }
      })();

      return { jobId };
    },
  };

  return impl;
}

/** 注册 toolchain 域：默认以 mode: "cli" 接入真实 ESP-IDF v5.5.7 与 esptool。 */
export function register(host: HostRegistrar, options?: HostToolchainOptions): void {
  host.provide("toolchain", createToolchainHostService(host, options));
}

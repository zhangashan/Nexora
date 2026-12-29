import type {
  BuildLogEvent,
  BuildResult,
  DeviceService,
  FlashRequest,
  FlashResult,
  HardwareConfigService,
  NexoraProject,
  ToolchainService,
} from "@nexora/core-model";
import {
  orchestrateFirmwareBuild,
  type BuildOrchestratorOptions,
  type BuildProgressEvent,
  type ExtendedBuildResult,
} from "./builder.js";
import {
  parseAndMapCompilerOutput,
  type MappedBuildDiagnostic,
  type SourceMapIndex,
} from "./errorMapper.js";
import {
  orchestrateFirmwareFlash,
  type ExtendedFlashResult,
  type FlashOrchestratorOptions,
  type FlashStageEvent,
} from "./flasher.js";
import { resolveEspIdfEnvironment } from "./idfEnv.js";
import { runPreBuildCheck, type PreBuildCheckResult } from "./precheck.js";
import { NodeCommandRunner, type CommandRunner } from "./runner.js";

export interface ToolchainServiceOptions {
  mode?: "auto" | "cli" | "simulated";
  idfPath?: string;
  idfToolsPath?: string;
  idfCommand?: string;
  esptoolCommand?: string;
  runner?: CommandRunner;
  serialLock?: FlashOrchestratorOptions["serialLock"];
  portLease?: FlashOrchestratorOptions["portLease"];
  deviceService?: Pick<DeviceService, "acquirePort" | "releasePort">;
  hardwareService?: Pick<HardwareConfigService, "validateHardware">;
  onBuildProgress?: (ev: BuildProgressEvent) => void;
  onFlashStage?: (ev: FlashStageEvent) => void;
  onPostFlashReconnect?: (port: string) => Promise<void> | void;
}

/**
 * Nexora 工具链编译与烧录服务默认实现（实现 @nexora/core-model 的 ToolchainService 契约）
 */
export class DefaultToolchainService implements ToolchainService {
  private readonly options: ToolchainServiceOptions;
  private readonly runner: CommandRunner;

  constructor(options: ToolchainServiceOptions = {}) {
    this.options = options;
    this.runner = options.runner ?? new NodeCommandRunner();
  }

  async detectEnvironment(): Promise<{
    espIdfAvailable: boolean;
    espIdfVersion?: string;
    idfPath?: string;
    esptoolAvailable: boolean;
  }> {
    const resolved = resolveEspIdfEnvironment({
      idfPath: this.options.idfPath,
      idfToolsPath: this.options.idfToolsPath,
    });
    const idfCmd = this.options.idfCommand ?? "idf.py";
    const esptoolCmd = this.options.esptoolCommand ?? "esptool.py";

    const [idfRes, espRes] = await Promise.all([
      this.runner.run(idfCmd, ["--version"], { env: resolved.env }),
      this.runner.run(esptoolCmd, ["version"], { env: resolved.env }),
    ]);

    const espIdfAvailable = idfRes.exitCode === 0;
    const versionMatch = /ESP-IDF\s+v?([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i.exec(
      idfRes.stdout || idfRes.stderr
    );

    return {
      espIdfAvailable,
      espIdfVersion: versionMatch ? versionMatch[1] : undefined,
      idfPath: resolved.idfPath ?? process.env.IDF_PATH,
      esptoolAvailable: espRes.exitCode === 0,
    };
  }

  precheckProject(project: NexoraProject): PreBuildCheckResult {
    return runPreBuildCheck(project, this.options.hardwareService);
  }

  mapCompilerOutput(
    lines: readonly string[],
    sourceMap?: SourceMapIndex,
    projectDir?: string
  ): MappedBuildDiagnostic[] {
    return parseAndMapCompilerOutput(lines, sourceMap, projectDir);
  }

  async buildFirmware(
    projectDir: string,
    onLog?: (ev: BuildLogEvent) => void,
    overrideOptions?: Partial<BuildOrchestratorOptions>
  ): Promise<BuildResult & Partial<ExtendedBuildResult>> {
    return orchestrateFirmwareBuild(projectDir, onLog, {
      mode: this.options.mode ?? "auto",
      idfPath: this.options.idfPath,
      idfToolsPath: this.options.idfToolsPath,
      idfCommand: this.options.idfCommand,
      runner: this.runner,
      hardwareService: this.options.hardwareService,
      onProgress: this.options.onBuildProgress,
      ...overrideOptions,
    });
  }

  async flashFirmware(
    request: FlashRequest,
    onProgress?: (percent: number, message: string) => void,
    overrideOptions?: Partial<FlashOrchestratorOptions>
  ): Promise<FlashResult & Partial<ExtendedFlashResult>> {
    return orchestrateFirmwareFlash(request, onProgress, {
      mode: this.options.mode ?? "auto",
      idfPath: this.options.idfPath,
      idfToolsPath: this.options.idfToolsPath,
      esptoolCommand: this.options.esptoolCommand,
      runner: this.runner,
      serialLock: this.options.serialLock,
      portLease: this.options.portLease,
      deviceService: this.options.deviceService,
      onStage: this.options.onFlashStage,
      onPostFlashReconnect: this.options.onPostFlashReconnect,
      ...overrideOptions,
    });
  }
}

export function createToolchainService(
  options?: ToolchainServiceOptions
): DefaultToolchainService {
  return new DefaultToolchainService(options);
}

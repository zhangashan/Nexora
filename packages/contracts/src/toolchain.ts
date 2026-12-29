import type { Diagnostic } from "./common.js";
import type { NexoraProjectV2 } from "./model.js";

export type ToolchainJobKind = "install" | "generate" | "build" | "flash";

export interface ToolchainStatus {
  available: boolean;
  espIdfVersion?: string;
  supported: boolean;
  esptoolAvailable: boolean;
  /** 仅用于展示 */
  location?: string;
  simulated: boolean;
}

/** 长任务立即返回 jobId，结果通过 toolchain.done 事件送达。 */
export interface JobRef {
  jobId: string;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface GenerateResult {
  ok: boolean;
  files: GeneratedFile[];
  diagnostics: Diagnostic[];
}

export interface BuildJobRequest {
  project: NexoraProjectV2;
  mode?: "debug" | "release";
  /** 外部来源项目首次编译需用户确认 */
  trustConfirmed?: boolean;
}

export interface FlashJobRequest {
  /** 成功的 build 任务 */
  buildJobId: string;
  port: string;
  baudRate?: number;
  eraseAll?: boolean;
}

export interface ToolchainHostService {
  detect(): Promise<ToolchainStatus>;
  install(req?: { mirror?: "official" | "cn" }): Promise<JobRef>;
  generate(req: { project: NexoraProjectV2 }): Promise<GenerateResult>;
  build(req: BuildJobRequest): Promise<JobRef>;
  cancel(req: JobRef): Promise<{ cancelled: boolean }>;
  flash(req: FlashJobRequest): Promise<JobRef>;
}

export interface ToolchainEvents {
  "toolchain.log": { jobId: string; kind: ToolchainJobKind; stream: "stdout" | "stderr"; line: string; timestamp: number };
  "toolchain.progress": { jobId: string; kind: ToolchainJobKind; percent: number; message: string };
  "toolchain.done": {
    jobId: string;
    kind: ToolchainJobKind;
    status: "success" | "failed" | "cancelled";
    durationMs: number;
    simulated: boolean;
    diagnostics: Diagnostic[];
    flashUsedBytes?: number;
    ramUsedBytes?: number;
  };
}

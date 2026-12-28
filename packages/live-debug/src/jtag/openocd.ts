import { spawn } from "node:child_process";

export type OpenOcdInterfaceKind = "esp32s3_builtin" | "ftdi_esp_prog" | "custom";

export interface OpenOcdLaunchConfig {
  executablePath?: string;
  interfaceKind?: OpenOcdInterfaceKind;
  /** 当 interfaceKind === "custom" 时使用的 cfg 文件列表，也可作为额外 -f 参数追加 */
  configFiles?: string[];
  /** OpenOCD 脚本搜索目录 (-s) */
  searchDirs?: string[];
  gdbPort?: number;
  tclPort?: number;
  telnetPort?: number;
  adapterSerial?: string;
  extraCommands?: string[];
  extraArgs?: string[];
  readyTimeoutMs?: number;
  autoRestart?: boolean;
  maxAutoRestarts?: number;
}

export interface SpawnedProcess {
  readonly pid?: number;
  writeStdin?(data: string): void;
  onStdout(listener: (chunk: string) => void): () => void;
  onStderr(listener: (chunk: string) => void): () => void;
  onExit(listener: (code: number | null, signal: string | null) => void): () => void;
  onError(listener: (err: Error) => void): () => void;
  kill(signal?: string): void;
}

export type ProcessSpawner = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: Record<string, string | undefined> }
) => SpawnedProcess;

export const defaultNodeProcessSpawner: ProcessSpawner = (command, args, options) => {
  const child = spawn(command, args, {
    cwd: options?.cwd,
    env: options?.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  return {
    get pid() {
      return child.pid;
    },
    writeStdin(data: string) {
      child.stdin?.write(data);
    },
    onStdout(listener) {
      const handler = (buf: Buffer) => listener(buf.toString("utf8"));
      child.stdout?.on("data", handler);
      return () => {
        child.stdout?.off("data", handler);
      };
    },
    onStderr(listener) {
      const handler = (buf: Buffer) => listener(buf.toString("utf8"));
      child.stderr?.on("data", handler);
      return () => {
        child.stderr?.off("data", handler);
      };
    },
    onExit(listener) {
      const handler = (code: number | null, signal: NodeJS.Signals | null) =>
        listener(code, signal);
      child.on("exit", handler);
      return () => {
        child.off("exit", handler);
      };
    },
    onError(listener) {
      child.on("error", listener);
      return () => {
        child.off("error", listener);
      };
    },
    kill(signal) {
      child.kill(signal as NodeJS.Signals | undefined);
    },
  };
};

/**
 * 依据接口类型（ESP32-S3 内置 USB-JTAG / 外部 FTDI ESP-Prog / 自定义 cfg）与端口参数生成 OpenOCD 启动参数。
 */
export function buildOpenOcdArgs(config: OpenOcdLaunchConfig = {}): string[] {
  const args: string[] = [];
  const interfaceKind = config.interfaceKind ?? "esp32s3_builtin";
  const gdbPort = config.gdbPort ?? 3333;
  const tclPort = config.tclPort ?? 6666;
  const telnetPort = config.telnetPort ?? 4444;

  if (config.searchDirs) {
    for (const dir of config.searchDirs) {
      args.push("-s", dir);
    }
  }

  args.push("-c", `gdb_port ${gdbPort}`);
  args.push("-c", `tcl_port ${tclPort}`);
  args.push("-c", `telnet_port ${telnetPort}`);

  if (interfaceKind === "esp32s3_builtin") {
    args.push("-f", "board/esp32s3-builtin.cfg");
  } else if (interfaceKind === "ftdi_esp_prog") {
    args.push("-f", "interface/ftdi/esp32_devkitj_v1.cfg");
    args.push("-f", "target/esp32s3.cfg");
  }

  if (config.configFiles) {
    for (const cfg of config.configFiles) {
      args.push("-f", cfg);
    }
  }

  if (config.adapterSerial) {
    args.push("-c", `adapter serial ${config.adapterSerial}`);
  }

  if (config.extraCommands) {
    for (const cmd of config.extraCommands) {
      args.push("-c", cmd);
    }
  }

  if (config.extraArgs) {
    args.push(...config.extraArgs);
  }

  return args;
}

export type OpenOcdStatus = "stopped" | "starting" | "running" | "crashed" | "error";

export type OpenOcdEvent =
  | { type: "ready"; gdbPort: number; pid?: number }
  | { type: "output"; stream: "stdout" | "stderr"; line: string }
  | { type: "exit"; code: number | null; signal: string | null; expected: boolean }
  | { type: "crash"; code: number | null; signal: string | null; reason: string }
  | {
      type: "error";
      message: string;
      kind: "port_conflict" | "timeout" | "spawn_error" | "unknown";
    };

/**
 * OpenOCD 子进程生命周期管理器：
 * 支持 ESP32-S3 内置 USB-JTAG 与外部 ESP-Prog 配置、就绪日志检测、端口冲突/超时/崩溃识别与重启恢复。
 */
export class OpenOcdProcessManager {
  private readonly spawner: ProcessSpawner;
  private config: OpenOcdLaunchConfig;
  private proc: SpawnedProcess | null = null;
  private status: OpenOcdStatus = "stopped";
  private stopping = false;
  private autoRestartCount = 0;
  private stdoutBuf = "";
  private stderrBuf = "";
  private readonly listeners = new Set<(ev: OpenOcdEvent) => void>();
  private cleanupFns: Array<() => void> = [];

  constructor(options?: { config?: OpenOcdLaunchConfig; spawner?: ProcessSpawner }) {
    this.spawner = options?.spawner ?? defaultNodeProcessSpawner;
    this.config = { ...(options?.config ?? {}) };
  }

  getStatus(): OpenOcdStatus {
    return this.status;
  }

  getGdbPort(): number {
    return this.config.gdbPort ?? 3333;
  }

  getConfig(): OpenOcdLaunchConfig {
    return { ...this.config };
  }

  onEvent(listener: (ev: OpenOcdEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(overrideConfig?: Partial<OpenOcdLaunchConfig>): Promise<void> {
    if (overrideConfig) {
      this.config = { ...this.config, ...overrideConfig };
    }
    if (this.status === "running" && this.proc) {
      return;
    }
    if (this.proc) {
      await this.stop();
    }

    const executable = this.config.executablePath ?? "openocd";
    const args = buildOpenOcdArgs(this.config);
    const gdbPort = this.getGdbPort();
    const readyTimeoutMs = this.config.readyTimeoutMs ?? 5000;

    this.stopping = false;
    this.status = "starting";
    this.stdoutBuf = "";
    this.stderrBuf = "";

    const proc = this.spawner(executable, args);
    this.proc = proc;

    const readyPattern = new RegExp(
      `Listening on port\\s+${gdbPort}\\s+for\\s+gdb\\s+connections`,
      "i"
    );
    const conflictPattern = /address already in use|couldn't bind gdb to socket/i;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        this.status = "error";
        const msg = `OpenOCD 启动超时（${readyTimeoutMs}ms 内未监听 GDB 端口 ${gdbPort}）`;
        this.emit({ type: "error", message: msg, kind: "timeout" });
        this.forceCleanupProcess();
        finishReject(new Error(msg));
      }, readyTimeoutMs);

      const handleLine = (stream: "stdout" | "stderr", line: string) => {
        this.emit({ type: "output", stream, line });

        if (!settled && conflictPattern.test(line)) {
          this.status = "error";
          const msg = `OpenOCD 端口冲突 (GDB 端口 ${gdbPort}): ${line}`;
          this.emit({ type: "error", message: msg, kind: "port_conflict" });
          this.forceCleanupProcess();
          finishReject(new Error(msg));
          return;
        }

        if (!settled && readyPattern.test(line)) {
          this.status = "running";
          this.autoRestartCount = 0;
          this.emit({ type: "ready", gdbPort, pid: proc.pid });
          finishResolve();
        }
      };

      const feedBuffer = (stream: "stdout" | "stderr", chunk: string) => {
        if (stream === "stdout") {
          this.stdoutBuf += chunk;
          const lines = this.stdoutBuf.split(/\r?\n/);
          this.stdoutBuf = lines.pop() ?? "";
          for (const l of lines) {
            if (l.length > 0) handleLine("stdout", l);
          }
        } else {
          this.stderrBuf += chunk;
          const lines = this.stderrBuf.split(/\r?\n/);
          this.stderrBuf = lines.pop() ?? "";
          for (const l of lines) {
            if (l.length > 0) handleLine("stderr", l);
          }
        }
      };

      this.cleanupFns.push(proc.onStdout((c) => feedBuffer("stdout", c)));
      this.cleanupFns.push(proc.onStderr((c) => feedBuffer("stderr", c)));

      this.cleanupFns.push(
        proc.onError((err) => {
          this.status = "error";
          this.emit({ type: "error", message: err.message, kind: "spawn_error" });
          this.detachListeners();
          this.proc = null;
          finishReject(err);
        })
      );

      this.cleanupFns.push(
        proc.onExit((code, signal) => {
          const expected = this.stopping;
          this.detachListeners();
          this.proc = null;

          if (expected) {
            this.status = "stopped";
            this.emit({ type: "exit", code, signal, expected: true });
            return;
          }

          const reason = `OpenOCD 异常退出 (code=${code ?? "null"}, signal=${signal ?? "null"})`;
          this.status = "crashed";
          this.emit({ type: "exit", code, signal, expected: false });
          this.emit({ type: "crash", code, signal, reason });

          if (!settled) {
            finishReject(new Error(reason));
            return;
          }

          if (
            this.config.autoRestart &&
            this.autoRestartCount < (this.config.maxAutoRestarts ?? 2)
          ) {
            this.autoRestartCount += 1;
            void this.start().catch(() => undefined);
          }
        })
      );
    });
  }

  async stop(): Promise<void> {
    if (!this.proc) {
      this.status = "stopped";
      return;
    }
    this.stopping = true;
    const proc = this.proc;
    this.detachListeners();
    this.proc = null;
    proc.kill("SIGTERM");
    this.status = "stopped";
    this.emit({ type: "exit", code: 0, signal: "SIGTERM", expected: true });
  }

  async restart(overrideConfig?: Partial<OpenOcdLaunchConfig>): Promise<void> {
    await this.stop();
    await this.start(overrideConfig);
  }

  private forceCleanupProcess(): void {
    const proc = this.proc;
    this.stopping = true;
    this.detachListeners();
    this.proc = null;
    proc?.kill("SIGTERM");
  }

  private detachListeners(): void {
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns = [];
  }

  private emit(ev: OpenOcdEvent): void {
    for (const listener of this.listeners) {
      listener(ev);
    }
  }
}

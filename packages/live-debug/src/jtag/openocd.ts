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

export class OpenOcdValidationError extends Error {
  readonly code = "INVALID_OPENOCD_CONFIG";

  constructor(field: string, reason: string) {
    super("OpenOCD 配置项 " + field + " 无效: " + reason);
    this.name = "OpenOcdValidationError";
  }
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029) return true;
  }
  return false;
}

function checkText(field: string, value: unknown): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OpenOcdValidationError(field, "必须是非空字符串");
  }
  if (hasControlChars(value)) {
    throw new OpenOcdValidationError(field, "禁止包含换行、NUL 或其他控制字符");
  }
}

function checkPath(field: string, value: unknown): void {
  checkText(field, value);
  if (value.trimStart().startsWith("-")) {
    throw new OpenOcdValidationError(field, "路径不能以 '-' 开头");
  }
  const forbidden = [";", "[", "]", "$", "{", "}", '"', "'", String.fromCharCode(96), "|", "&", "<", ">"];
  if (forbidden.some((ch) => value.includes(ch))) {
    throw new OpenOcdValidationError(field, "路径包含禁止的命令或 Tcl 特殊字符");
  }
}

const SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

function checkSerial(field: string, value: unknown): void {
  checkText(field, value);
  if (value.length > 128 || !SERIAL_RE.test(value)) {
    throw new OpenOcdValidationError(field, "序列号只能包含字母、数字及 _ . : -");
  }
}

function checkPort(field: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new OpenOcdValidationError(field, "端口必须是 1 到 65535 之间的整数");
  }
}

const SAFE_OPENOCD_COMMANDS: RegExp[] = [
  /^(?:adapter speed|adapter_khz) (?:0|[1-9]\d{0,5})$/,
  /^(?:adapter serial|adapter_serial) [A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/,
  /^transport select (?:jtag|swd|hla_jtag|hla_swd|dapdirect_jtag|dapdirect_swd)$/,
  /^reset_config (?:(?:none|srst_only|trst_only|trst_and_srst|srst_gates|trst_gates|srst_nogate|trst_nogate|srst_open_drain|trst_open_drain|srst_push_pull|trst_push_pull|connect_assert_srst|connect_deassert_srst|connect_assert_trst|connect_deassert_trst) ?)+$/,
  /^debug_level [0-4]$/,
  /^(?:gdb_port|tcl_port|telnet_port) (?:disabled|[1-9]\d{0,4})$/,
  /^bindto (?:localhost|127\.0\.0\.1|::1)$/,
  /^(?:init|halt)$/,
  /^reset (?:init|halt|run)$/,
];

function checkCommand(field: string, value: unknown): void {
  checkText(field, value);
  if (!SAFE_OPENOCD_COMMANDS.some((re) => re.test(value))) {
    throw new OpenOcdValidationError(field, "命令不在允许的 OpenOCD 白名单中，禁止 Tcl 执行或命令拼接");
  }
  const port = /^(?:gdb_port|tcl_port|telnet_port) (\d+)$/.exec(value);
  if (port) checkPort(field, Number(port[1]));
}

function checkList(field: string, value: unknown): asserts value is string[] {
  if (!Array.isArray(value)) {
    throw new OpenOcdValidationError(field, "必须是字符串数组");
  }
}

function checkExtraArgs(extra: string[]): void {
  for (let i = 0; i < extra.length; i++) {
    const arg = extra[i];
    checkText("extraArgs", arg);
    if (arg === "-d" || arg === "--debug") continue;

    let option = arg;
    let value: unknown;
    let inline = false;
    if (arg.startsWith("--") && arg.includes("=")) {
      const idx = arg.indexOf("=");
      option = arg.slice(0, idx);
      value = arg.slice(idx + 1);
      inline = true;
    }

    const isPath = ["-f", "--file", "-s", "--search", "-l", "--log_output"].includes(option);
    const isCommand = option === "-c" || option === "--command";
    if (!isPath && !isCommand) {
      throw new OpenOcdValidationError("extraArgs", "不允许的附加启动参数");
    }
    if (!inline) {
      i += 1;
      if (i >= extra.length) {
        throw new OpenOcdValidationError("extraArgs", "附加启动参数缺少取值");
      }
      value = extra[i];
    }
    if (isCommand) checkCommand("extraArgs", value);
    else checkPath("extraArgs", value);
  }
}

export function validateOpenOcdConfig(config: OpenOcdLaunchConfig): void {
  if (config.executablePath !== undefined) {
    checkText("executablePath", config.executablePath);
  }
  if (config.interfaceKind !== undefined &&
      !["esp32s3_builtin", "ftdi_esp_prog", "custom"].includes(config.interfaceKind)) {
    throw new OpenOcdValidationError("interfaceKind", "不支持的调试接口类型");
  }
  for (const field of ["gdbPort", "tclPort", "telnetPort"] as const) {
    if (config[field] !== undefined) checkPort(field, config[field]);
  }
  for (const field of ["configFiles", "searchDirs"] as const) {
    const list = config[field];
    if (list !== undefined) {
      checkList(field, list);
      for (const item of list) checkPath(field, item);
    }
  }
  if (config.adapterSerial !== undefined && config.adapterSerial !== "") {
    checkSerial("adapterSerial", config.adapterSerial);
  }
  if (config.extraCommands !== undefined) {
    checkList("extraCommands", config.extraCommands);
    for (const cmd of config.extraCommands) checkCommand("extraCommands", cmd);
  }
  if (config.extraArgs !== undefined) {
    checkList("extraArgs", config.extraArgs);
    checkExtraArgs(config.extraArgs);
  }
}

/**
 * 依据接口类型（ESP32-S3 内置 USB-JTAG / 外部 FTDI ESP-Prog / 自定义 cfg）与端口参数生成 OpenOCD 启动参数。
 */
export function buildOpenOcdArgs(config: OpenOcdLaunchConfig = {}): string[] {
  validateOpenOcdConfig(config);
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
    const candidate = overrideConfig ? { ...this.config, ...overrideConfig } : this.config;
    validateOpenOcdConfig(candidate);
    this.config = candidate;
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
    validateOpenOcdConfig(overrideConfig ? { ...this.config, ...overrideConfig } : this.config);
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

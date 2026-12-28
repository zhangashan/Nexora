import type {
  JtagBreakpoint,
  JtagCapability,
  JtagDebugSession,
  JtagExecutionState,
  JtagMemoryReadResult,
  JtagRegisterValue,
  JtagSessionConfig,
  OpenOcdAdapter,
} from "../jtag.js";
import {
  GdbMiParser,
  type GdbMiRecord,
  type MiTuple,
  type MiValue,
} from "./gdbMiParser.js";
import {
  OpenOcdProcessManager,
  defaultNodeProcessSpawner,
  type OpenOcdLaunchConfig,
  type ProcessSpawner,
  type SpawnedProcess,
} from "./openocd.js";

export interface GdbTransportStream {
  writeLine(line: string): Promise<void> | void;
  onLine(listener: (line: string) => void): () => void;
  onClose(listener: (reason?: string) => void): () => void;
  onError(listener: (err: Error) => void): () => void;
  close(): Promise<void> | void;
}

export interface GdbStackFrame {
  level: number;
  addr: string;
  func: string;
  file?: string;
  fullname?: string;
  line?: number;
}

export interface GdbStoppedEvent {
  reason: string;
  breakpointId?: string;
  signalName?: string;
  threadId?: string;
  frame?: GdbStackFrame;
  rawResults: MiTuple;
}

export interface JtagBreakpointOptions {
  condition?: string;
  temporary?: boolean;
  hardware?: boolean;
}

export interface ChildProcessGdbStreamOptions {
  gdbExecutable?: string;
  args?: string[];
  spawner?: ProcessSpawner;
}

/**
 * 基于真实子进程的 GDB/MI 双向行流（默认启动 xtensa-esp32s3-elf-gdb --interpreter=mi2）。
 */
export class ChildProcessGdbStream implements GdbTransportStream {
  private readonly proc: SpawnedProcess;
  private readonly lineListeners = new Set<(line: string) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private stdoutBuf = "";
  private cleanups: Array<() => void> = [];

  constructor(options?: ChildProcessGdbStreamOptions) {
    const spawner = options?.spawner ?? defaultNodeProcessSpawner;
    const exe = options?.gdbExecutable ?? "xtensa-esp32s3-elf-gdb";
    const args = options?.args ?? ["--interpreter=mi2", "--quiet"];
    this.proc = spawner(exe, args);

    this.cleanups.push(
      this.proc.onStdout((chunk) => {
        this.stdoutBuf += chunk;
        const lines = this.stdoutBuf.split(/\r?\n/);
        this.stdoutBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length > 0) {
            for (const cb of this.lineListeners) cb(line);
          }
        }
      })
    );
    this.cleanups.push(
      this.proc.onError((err) => {
        for (const cb of this.errorListeners) cb(err);
      })
    );
    this.cleanups.push(
      this.proc.onExit((code, signal) => {
        const reason = `gdb_exit(code=${code ?? "null"},signal=${signal ?? "null"})`;
        for (const cb of this.closeListeners) cb(reason);
      })
    );
  }

  writeLine(line: string): void {
    this.proc.writeStdin?.(`${line}\n`);
  }

  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  close(): void {
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    this.proc.kill("SIGTERM");
  }
}

// ============================================================================
// 内存仿真 GDB/MI Server（用于无硬件自动化测试）
// ============================================================================

interface SimBreakpoint {
  id: string;
  file: string;
  line: number;
  func?: string;
  condition?: string;
  temporary?: boolean;
  hardware?: boolean;
  addr: string;
}

export class InMemoryGdbMiServer implements GdbTransportStream {
  private readonly lineListeners = new Set<(line: string) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();

  private closed = false;
  private nextBpId = 1;
  private readonly breakpoints = new Map<string, SimBreakpoint>();
  private readonly registerNames = ["pc", "a0", "a1", "sp", "ps"];
  private readonly registerValues: Record<number, string> = {
    0: "0x42001234",
    1: "0x42001000",
    2: "0x3fc91000",
    3: "0x3fc91000",
    4: "0x00060120",
  };
  private readonly memoryBytes = new Map<number, Uint8Array>();
  readonly receivedCommands: string[] = [];

  /** 可供测试设置内存区域内容 */
  setMemory(baseAddress: number, bytes: Uint8Array): void {
    this.memoryBytes.set(baseAddress, new Uint8Array(bytes));
  }

  emitRawLine(line: string): void {
    if (this.closed) return;
    for (const cb of this.lineListeners) {
      cb(line);
    }
  }

  writeLine(line: string): void {
    if (this.closed) {
      throw new Error("InMemoryGdbMiServer 已关闭");
    }
    this.receivedCommands.push(line);

    const match = /^(\d+)(.+)$/.exec(line.trim());
    const token = match ? match[1] : "";
    const cmd = (match ? match[2] : line).trim();

    if (cmd.startsWith("-file-exec-and-symbols")) {
      this.emitRawLine(`${token}^done`);
      return;
    }

    if (cmd.startsWith("-target-select")) {
      this.emitRawLine(`${token}^connected`);
      return;
    }

    if (cmd.startsWith("-break-insert")) {
      const id = String(this.nextBpId++);
      const temporary = /\s-t\b/.test(cmd);
      const hardware = /\s-h\b/.test(cmd);
      const condMatch = /-c\s+"([^"]*)"/.exec(cmd);
      const condition = condMatch ? condMatch[1] : undefined;
      const locMatch = /\s([^\s-]+)$/.exec(cmd);
      const loc = (locMatch ? locMatch[1] : "main.c:1").replace(/^"|"$/g, "");
      const parts = loc.split(":");
      const file = parts.length >= 2 ? parts[0] : "main.c";
      const lineNum = parts.length >= 2 ? Number(parts[1]) : 1;
      const func = parts.length === 1 ? parts[0] : "app_main";
      const bp: SimBreakpoint = {
        id,
        file,
        line: Number.isFinite(lineNum) ? lineNum : 1,
        func,
        condition,
        temporary,
        hardware,
        addr: `0x4200${(0x1000 + Number(id) * 0x10).toString(16)}`,
      };
      this.breakpoints.set(id, bp);
      const condPart = condition ? `,cond="${condition}"` : "";
      this.emitRawLine(
        `${token}^done,bkpt={number="${bp.id}",type="${hardware ? "hw breakpoint" : "breakpoint"}",disp="${temporary ? "del" : "keep"}",enabled="y",addr="${bp.addr}",func="${bp.func}",file="${bp.file}",fullname="/workspace/${bp.file}",line="${bp.line}"${condPart}}`
      );
      return;
    }

    if (cmd.startsWith("-break-delete")) {
      const id = cmd.replace("-break-delete", "").trim();
      if (!this.breakpoints.has(id)) {
        this.emitRawLine(`${token}^error,msg="No breakpoint number ${id}."`);
        return;
      }
      this.breakpoints.delete(id);
      this.emitRawLine(`${token}^done`);
      return;
    }

    if (cmd === "-break-list") {
      const items = [...this.breakpoints.values()].map(
        (bp) =>
          `bkpt={number="${bp.id}",type="breakpoint",enabled="y",addr="${bp.addr}",func="${bp.func}",file="${bp.file}",line="${bp.line}"${bp.condition ? `,cond="${bp.condition}"` : ""}}`
      );
      this.emitRawLine(
        `${token}^done,BreakpointTable={nr_rows="${items.length}",body=[${items.join(",")}]}`
      );
      return;
    }

    if (cmd === "-exec-continue") {
      this.emitRawLine(`${token}^running`);
      this.emitRawLine(`*running,thread-id="all"`);
      const firstBp = [...this.breakpoints.values()][0];
      if (firstBp) {
        setTimeout(() => {
          this.emitRawLine(
            `*stopped,reason="breakpoint-hit",disp="keep",bkptno="${firstBp.id}",frame={addr="${firstBp.addr}",func="${firstBp.func}",file="${firstBp.file}",fullname="/workspace/${firstBp.file}",line="${firstBp.line}"},thread-id="1"`
          );
        }, 5);
      }
      return;
    }

    if (cmd === "-exec-next" || cmd === "-exec-step") {
      this.emitRawLine(`${token}^running`);
      this.emitRawLine(`*running,thread-id="1"`);
      const nextLine = cmd === "-exec-next" ? 43 : 108;
      const func = cmd === "-exec-next" ? "app_main" : "motor_set_speed";
      setTimeout(() => {
        this.emitRawLine(
          `*stopped,reason="end-stepping-range",frame={addr="0x42001240",func="${func}",file="main.c",fullname="/workspace/main.c",line="${nextLine}"},thread-id="1"`
        );
      }, 5);
      return;
    }

    if (cmd === "-exec-interrupt") {
      this.emitRawLine(`${token}^done`);
      setTimeout(() => {
        this.emitRawLine(
          `*stopped,reason="signal-received",signal-name="SIGINT",signal-meaning="Interrupt",frame={addr="0x42001234",func="app_main",file="main.c",line="42"},thread-id="1"`
        );
      }, 5);
      return;
    }

    if (cmd.startsWith("-stack-list-frames")) {
      this.emitRawLine(
        `${token}^done,stack=[frame={level="0",addr="0x42001234",func="motor_set_speed",file="motor.c",fullname="/workspace/motor.c",line="108"},frame={level="1",addr="0x42001100",func="app_main",file="main.c",fullname="/workspace/main.c",line="42"}]`
      );
      return;
    }

    if (cmd === "-data-list-register-names") {
      const names = this.registerNames.map((n) => `"${n}"`).join(",");
      this.emitRawLine(`${token}^done,register-names=[${names}]`);
      return;
    }

    if (cmd.startsWith("-data-list-register-values")) {
      const vals = this.registerNames
        .map((_, idx) => `{number="${idx}",value="${this.registerValues[idx] ?? "0x0"}"}`)
        .join(",");
      this.emitRawLine(`${token}^done,register-values=[${vals}]`);
      return;
    }

    if (cmd.startsWith("-data-read-memory-bytes")) {
      const parts = cmd.split(/\s+/);
      const addr = Number(parts[1]);
      const length = Number(parts[2]);
      const region = this.memoryBytes.get(addr);
      const bytes = new Uint8Array(length);
      if (region) {
        bytes.set(region.subarray(0, Math.min(length, region.byteLength)));
      } else {
        for (let i = 0; i < length; i++) bytes[i] = (0xa0 + i) & 0xff;
      }
      let hex = "";
      for (let i = 0; i < bytes.byteLength; i++) {
        hex += bytes[i].toString(16).padStart(2, "0");
      }
      const beginHex = `0x${addr.toString(16).padStart(8, "0")}`;
      const endHex = `0x${(addr + length).toString(16).padStart(8, "0")}`;
      this.emitRawLine(
        `${token}^done,memory=[{begin="${beginHex}",offset="0x00000000",end="${endHex}",contents="${hex}"}]`
      );
      return;
    }

    if (cmd === "-gdb-exit") {
      this.emitRawLine(`${token}^exit`);
      this.close();
      return;
    }

    this.emitRawLine(`${token}^error,msg="Undefined MI command: ${cmd}"`);
  }

  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.closeListeners) cb("closed");
  }
}

// ============================================================================
// GdbMiSession（完整实现 JtagDebugSession 契约）
// ============================================================================

export class GdbMiError extends Error {
  readonly token: number;
  readonly command: string;

  constructor(message: string, token: number, command: string) {
    super(message);
    this.name = "GdbMiError";
    this.token = token;
    this.command = command;
  }
}

export interface GdbMiSessionOptions {
  streamFactory?: () => GdbTransportStream;
  openOcd?: OpenOcdProcessManager;
  commandTimeoutMs?: number;
}

interface PendingMiCommand {
  token: number;
  command: string;
  resolve: (rec: Extract<GdbMiRecord, { kind: "result" }>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function asString(v: MiValue | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function asTuple(v: MiValue | undefined): MiTuple | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as MiTuple) : undefined;
}

function parseBreakpointTuple(bp: MiTuple): JtagBreakpoint {
  return {
    id: asString(bp.number) ?? "0",
    file: asString(bp.file) ?? asString(bp.fullname) ?? "",
    line: Number(asString(bp.line) ?? "0"),
    verified: asString(bp.enabled) !== "n",
    condition: asString(bp.cond),
  };
}

function parseFrameTuple(frame: MiTuple): GdbStackFrame {
  const lineStr = asString(frame.line);
  return {
    level: Number(asString(frame.level) ?? "0"),
    addr: asString(frame.addr) ?? "0x0",
    func: asString(frame.func) ?? "??",
    file: asString(frame.file),
    fullname: asString(frame.fullname),
    line: lineStr !== undefined ? Number(lineStr) : undefined,
  };
}

export class GdbMiSession implements JtagDebugSession {
  private readonly streamFactory: () => GdbTransportStream;
  private readonly openOcd?: OpenOcdProcessManager;
  private readonly commandTimeoutMs: number;
  private readonly parser = new GdbMiParser();

  private stream: GdbTransportStream | null = null;
  private _state: JtagExecutionState = "disconnected";
  private lastConfig: JtagSessionConfig | null = null;
  private nextToken = 1;
  private registerNamesCache: string[] | null = null;
  private readonly pending = new Map<number, PendingMiCommand>();
  private streamCleanups: Array<() => void> = [];
  private offOpenOcd: (() => void) | null = null;

  private readonly stoppedListeners = new Set<(ev: GdbStoppedEvent) => void>();
  private readonly consoleListeners = new Set<(text: string) => void>();
  private readonly stateListeners = new Set<(state: JtagExecutionState, reason?: string) => void>();

  constructor(options?: GdbMiSessionOptions) {
    this.streamFactory = options?.streamFactory ?? (() => new ChildProcessGdbStream());
    this.openOcd = options?.openOcd;
    this.commandTimeoutMs = options?.commandTimeoutMs ?? 3000;
  }

  get state(): JtagExecutionState {
    return this._state;
  }

  onStopped(listener: (ev: GdbStoppedEvent) => void): () => void {
    this.stoppedListeners.add(listener);
    return () => this.stoppedListeners.delete(listener);
  }

  onConsoleOutput(listener: (text: string) => void): () => void {
    this.consoleListeners.add(listener);
    return () => this.consoleListeners.delete(listener);
  }

  onStateChanged(listener: (state: JtagExecutionState, reason?: string) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  async start(config: JtagSessionConfig): Promise<void> {
    this.lastConfig = { ...config };
    const gdbPort = config.gdbPort ?? this.openOcd?.getGdbPort() ?? 3333;

    if (this.openOcd) {
      if (this.openOcd.getStatus() !== "running") {
        await this.openOcd.start({
          gdbPort,
          adapterSerial: config.adapterSerial,
          configFiles: config.openOcdConfigFile ? [config.openOcdConfigFile] : undefined,
        });
      }
      this.offOpenOcd?.();
      this.offOpenOcd = this.openOcd.onEvent((ev) => {
        if (ev.type === "crash") {
          this.handleBackendFailure(ev.reason);
        }
      });
    }

    this.attachStream(this.streamFactory());
    this.registerNamesCache = null;

    if (config.elfPath) {
      await this.sendMiCommand(`-file-exec-and-symbols "${config.elfPath}"`);
    }
    await this.sendMiCommand(`-target-select extended-remote localhost:${gdbPort}`);
    this.setState("halted");
  }

  /**
   * OpenOCD 异常退出或 GDB 断开后执行清理并重新拉起连接。
   */
  async reconnect(): Promise<void> {
    if (!this.lastConfig) {
      throw new Error("无历史 JTAG 会话配置，无法重连");
    }
    await this.stop();
    await this.start(this.lastConfig);
  }

  async stop(): Promise<void> {
    this.offOpenOcd?.();
    this.offOpenOcd = null;

    if (this.stream) {
      try {
        await this.sendMiCommand("-gdb-exit").catch(() => undefined);
      } finally {
        this.detachStream();
      }
    }
    this.rejectAllPending("JTAG 会话已停止");
    if (this.openOcd && this.openOcd.getStatus() !== "stopped") {
      await this.openOcd.stop();
    }
    this.setState("disconnected");
  }

  async setBreakpoint(
    file: string,
    line: number,
    condition?: string,
    options?: JtagBreakpointOptions
  ): Promise<JtagBreakpoint> {
    const flags: string[] = [];
    if (options?.temporary) flags.push("-t");
    if (options?.hardware) flags.push("-h");
    const cond = condition ?? options?.condition;
    if (cond) flags.push(`-c "${cond.replace(/"/g, '\\"')}"`);

    const location = line > 0 ? `${file}:${line}` : file;
    const cmd = `-break-insert ${flags.length > 0 ? `${flags.join(" ")} ` : ""}${location}`;
    const resp = await this.sendMiCommand(cmd);
    const bkpt = asTuple(resp.results.bkpt);
    if (!bkpt) {
      throw new Error("GDB/MI -break-insert 响应缺少 bkpt 字段");
    }
    return parseBreakpointTuple(bkpt);
  }

  async removeBreakpoint(id: string): Promise<void> {
    await this.sendMiCommand(`-break-delete ${id}`);
  }

  async listBreakpoints(): Promise<JtagBreakpoint[]> {
    const resp = await this.sendMiCommand("-break-list");
    const table = asTuple(resp.results.BreakpointTable);
    const body = table?.body;
    if (!Array.isArray(body)) {
      return [];
    }
    const list: JtagBreakpoint[] = [];
    for (const item of body) {
      const wrap = asTuple(item);
      const bp = asTuple(wrap?.bkpt) ?? wrap;
      if (bp && asString(bp.number)) {
        list.push(parseBreakpointTuple(bp));
      }
    }
    return list;
  }

  async continueExecution(): Promise<void> {
    await this.sendMiCommand("-exec-continue");
    this.setState("running");
  }

  async halt(): Promise<void> {
    await this.sendMiCommand("-exec-interrupt");
  }

  async stepOver(): Promise<void> {
    await this.sendMiCommand("-exec-next");
    this.setState("running");
  }

  async stepInto(): Promise<void> {
    await this.sendMiCommand("-exec-step");
    this.setState("running");
  }

  async getStackFrames(lowFrame?: number, highFrame?: number): Promise<GdbStackFrame[]> {
    const suffix =
      lowFrame !== undefined && highFrame !== undefined
        ? ` ${lowFrame} ${highFrame}`
        : "";
    const resp = await this.sendMiCommand(`-stack-list-frames${suffix}`);
    const stack = resp.results.stack;
    if (!Array.isArray(stack)) return [];
    const frames: GdbStackFrame[] = [];
    for (const item of stack) {
      const wrap = asTuple(item);
      const f = asTuple(wrap?.frame) ?? wrap;
      if (f) {
        frames.push(parseFrameTuple(f));
      }
    }
    return frames;
  }

  async readRegisters(): Promise<JtagRegisterValue[]> {
    if (!this.registerNamesCache) {
      const namesResp = await this.sendMiCommand("-data-list-register-names");
      const rawNames = namesResp.results["register-names"];
      this.registerNamesCache = Array.isArray(rawNames)
        ? rawNames.map((n) => (typeof n === "string" ? n : ""))
        : [];
    }
    const valsResp = await this.sendMiCommand("-data-list-register-values x");
    const rawVals = valsResp.results["register-values"];
    if (!Array.isArray(rawVals)) return [];

    const out: JtagRegisterValue[] = [];
    for (const item of rawVals) {
      const tup = asTuple(item);
      if (!tup) continue;
      const num = Number(asString(tup.number) ?? "-1");
      const valueHex = asString(tup.value) ?? "0x0";
      const name = this.registerNamesCache[num] || `r${num}`;
      out.push({ name, valueHex });
    }
    return out;
  }

  async readMemory(address: number, length: number): Promise<JtagMemoryReadResult> {
    const addrHex = `0x${(address >>> 0).toString(16)}`;
    const resp = await this.sendMiCommand(`-data-read-memory-bytes ${addrHex} ${length}`);
    const memList = resp.results.memory;
    if (!Array.isArray(memList) || memList.length === 0) {
      return { address, bytes: new Uint8Array(0) };
    }
    const first = asTuple(memList[0]);
    const hex = asString(first?.contents) ?? "";
    const byteLen = Math.floor(hex.length / 2);
    const bytes = new Uint8Array(byteLen);
    for (let i = 0; i < byteLen; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return { address, bytes };
  }

  sendMiCommand(command: string): Promise<Extract<GdbMiRecord, { kind: "result" }>> {
    if (!this.stream) {
      return Promise.reject(new Error("JTAG GDB/MI 会话未启动"));
    }
    const token = this.nextToken++;
    const line = `${token}${command}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(token);
        reject(new Error(`GDB/MI 命令超时 (${this.commandTimeoutMs}ms): ${command}`));
      }, this.commandTimeoutMs);

      this.pending.set(token, { token, command, resolve, reject, timer });

      try {
        const res = this.stream!.writeLine(line);
        if (res && typeof (res as Promise<void>).catch === "function") {
          (res as Promise<void>).catch((err) => {
            const entry = this.pending.get(token);
            if (entry) {
              clearTimeout(entry.timer);
              this.pending.delete(token);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        }
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(token);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private attachStream(stream: GdbTransportStream): void {
    this.detachStream();
    this.stream = stream;
    this.streamCleanups.push(stream.onLine((line) => this.handleLine(line)));
    this.streamCleanups.push(
      stream.onClose((reason) => {
        this.rejectAllPending(`GDB/MI 流已关闭: ${reason ?? "closed"}`);
        if (this._state !== "disconnected") {
          this.setState("disconnected", reason);
        }
      })
    );
    this.streamCleanups.push(
      stream.onError((err) => {
        this.handleBackendFailure(err.message);
      })
    );
  }

  private detachStream(): void {
    for (const fn of this.streamCleanups) fn();
    this.streamCleanups = [];
    const s = this.stream;
    this.stream = null;
    if (s) {
      void Promise.resolve(s.close()).catch(() => undefined);
    }
  }

  private handleLine(rawLine: string): void {
    const rec = this.parser.parseLine(rawLine);

    if (rec.kind === "result" && rec.token !== undefined) {
      const pending = this.pending.get(rec.token);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(rec.token);

      if (rec.resultClass === "error") {
        const msg = asString(rec.results.msg) ?? "GDB/MI 返回错误";
        pending.reject(new GdbMiError(msg, rec.token, pending.command));
      } else {
        pending.resolve(rec);
      }
      return;
    }

    if (rec.kind === "async" && rec.asyncKind === "exec") {
      if (rec.asyncClass === "running") {
        this.setState("running");
      } else if (rec.asyncClass === "stopped") {
        this.setState("halted");
        const frameTuple = asTuple(rec.results.frame);
        const ev: GdbStoppedEvent = {
          reason: asString(rec.results.reason) ?? "unknown",
          breakpointId: asString(rec.results.bkptno),
          signalName: asString(rec.results["signal-name"]),
          threadId: asString(rec.results["thread-id"]),
          frame: frameTuple ? parseFrameTuple(frameTuple) : undefined,
          rawResults: rec.results,
        };
        for (const cb of this.stoppedListeners) cb(ev);
      }
      return;
    }

    if (rec.kind === "stream" && rec.streamKind === "console") {
      for (const cb of this.consoleListeners) cb(rec.text);
    }
  }

  private handleBackendFailure(reason: string): void {
    this.detachStream();
    this.rejectAllPending(reason);
    this.setState("error", reason);
  }

  private rejectAllPending(reason: string): void {
    for (const [token, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`GDB/MI 命令 token=${token} 中止: ${reason}`));
    }
    this.pending.clear();
  }

  private setState(next: JtagExecutionState, reason?: string): void {
    if (this._state === next && !reason) return;
    this._state = next;
    for (const cb of this.stateListeners) cb(next, reason);
  }
}

export interface RealOpenOcdAdapterOptions {
  openOcdConfig?: OpenOcdLaunchConfig;
  spawner?: ProcessSpawner;
  streamFactory?: () => GdbTransportStream;
  commandTimeoutMs?: number;
  openOcdAvailable?: boolean;
  gdbAvailable?: boolean;
}

/**
 * 真实 OpenOCD + GDB/MI 适配器（实现 OpenOcdAdapter 接口）。
 */
export class RealOpenOcdAdapter implements OpenOcdAdapter {
  private readonly options: RealOpenOcdAdapterOptions;

  constructor(options?: RealOpenOcdAdapterOptions) {
    this.options = options ?? {};
  }

  async probeCapability(
    portKind: "esp32s3_native_usb" | "ch343p_uart" | "unknown_serial"
  ): Promise<JtagCapability> {
    const openOcdAvailable = this.options.openOcdAvailable ?? true;
    const gdbAvailable = this.options.gdbAvailable ?? true;

    if (portKind === "esp32s3_native_usb") {
      return {
        supported: openOcdAvailable && gdbAvailable,
        interfaceKind: "esp32s3_builtin_usb_jtag",
        openOcdAvailable,
        gdbAvailable,
        reason:
          openOcdAvailable && gdbAvailable
            ? "ESP32-S3 内置 USB-JTAG 与 OpenOCD/GDB 就绪，可启动源码级断点调试"
            : "缺少 OpenOCD 或 xtensa-esp32s3-elf-gdb 可执行文件",
      };
    }

    return {
      supported: false,
      interfaceKind: "uart_only",
      openOcdAvailable,
      gdbAvailable,
      reason:
        "当前为普通 USB-UART 串口（如 CH343P），不支持完整 JTAG 源码级调试；如需断点调试请改用 ESP32-S3 原生 USB-JTAG 或外接 ESP-Prog",
    };
  }

  createSession(): GdbMiSession {
    const openOcd = new OpenOcdProcessManager({
      config: this.options.openOcdConfig,
      spawner: this.options.spawner,
    });
    return new GdbMiSession({
      openOcd,
      streamFactory: this.options.streamFactory,
      commandTimeoutMs: this.options.commandTimeoutMs,
    });
  }
}

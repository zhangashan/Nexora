import { describe, expect, it } from "vitest";
import {
  GdbMiError,
  GdbMiParser,
  GdbMiSession,
  InMemoryGdbMiServer,
  OpenOcdProcessManager,
  RealOpenOcdAdapter,
  buildOpenOcdArgs,
  type GdbStoppedEvent,
  type OpenOcdEvent,
  type ProcessSpawner,
  type SpawnedProcess,
} from "../src/index.js";

class MockSpawnedProcess implements SpawnedProcess {
  readonly pid: number;
  private readonly stdoutListeners = new Set<(chunk: string) => void>();
  private readonly stderrListeners = new Set<(chunk: string) => void>();
  private readonly exitListeners = new Set<(code: number | null, signal: string | null) => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  killed = false;

  constructor(pid = 4242) {
    this.pid = pid;
  }

  emitStdout(chunk: string): void {
    for (const cb of this.stdoutListeners) cb(chunk);
  }

  emitStderr(chunk: string): void {
    for (const cb of this.stderrListeners) cb(chunk);
  }

  emitExit(code: number | null, signal: string | null = null): void {
    for (const cb of this.exitListeners) cb(code, signal);
  }

  emitError(err: Error): void {
    for (const cb of this.errorListeners) cb(err);
  }

  onStdout(listener: (chunk: string) => void): () => void {
    this.stdoutListeners.add(listener);
    return () => this.stdoutListeners.delete(listener);
  }

  onStderr(listener: (chunk: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => this.stderrListeners.delete(listener);
  }

  onExit(listener: (code: number | null, signal: string | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  onError(listener: (err: Error) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  kill(): void {
    this.killed = true;
  }
}

describe("@nexora/live-debug JTAG OpenOCD & GDB/MI 引擎", () => {
  describe("OpenOcdProcessManager", () => {
    it("正确生成 ESP32-S3 内置 USB-JTAG 与外部 FTDI ESP-Prog 启动参数", () => {
      const builtinArgs = buildOpenOcdArgs({
        interfaceKind: "esp32s3_builtin",
        gdbPort: 3333,
        tclPort: 6666,
        telnetPort: 4444,
        searchDirs: ["/opt/openocd/scripts"],
        adapterSerial: "AA:BB:CC:DD",
      });
      expect(builtinArgs).toEqual([
        "-s",
        "/opt/openocd/scripts",
        "-c",
        "gdb_port 3333",
        "-c",
        "tcl_port 6666",
        "-c",
        "telnet_port 4444",
        "-f",
        "board/esp32s3-builtin.cfg",
        "-c",
        "adapter serial AA:BB:CC:DD",
      ]);

      const espProgArgs = buildOpenOcdArgs({
        interfaceKind: "ftdi_esp_prog",
        gdbPort: 3334,
        extraCommands: ["adapter speed 20000"],
      });
      expect(espProgArgs).toContain("interface/ftdi/esp32_devkitj_v1.cfg");
      expect(espProgArgs).toContain("target/esp32s3.cfg");
      expect(espProgArgs).toContain("gdb_port 3334");
      expect(espProgArgs).toContain("adapter speed 20000");
    });

    it("检测就绪日志、异常退出崩溃事件与手动重启恢复", async () => {
      const procs: MockSpawnedProcess[] = [];
      const spawner: ProcessSpawner = () => {
        const p = new MockSpawnedProcess(1000 + procs.length);
        procs.push(p);
        setTimeout(() => {
          p.emitStderr("Info : Listening on port 3333 for gdb connections\n");
        }, 5);
        return p;
      };

      const mgr = new OpenOcdProcessManager({
        config: { interfaceKind: "esp32s3_builtin", gdbPort: 3333, readyTimeoutMs: 500 },
        spawner,
      });

      const events: OpenOcdEvent[] = [];
      mgr.onEvent((ev) => events.push(ev));

      await mgr.start();
      expect(mgr.getStatus()).toBe("running");
      expect(events.some((e) => e.type === "ready" && e.gdbPort === 3333)).toBe(true);

      // 模拟 OpenOCD 异常崩溃
      procs[0].emitExit(139, "SIGSEGV");
      expect(mgr.getStatus()).toBe("crashed");
      expect(events.some((e) => e.type === "crash")).toBe(true);

      // 重启恢复
      await mgr.restart();
      expect(mgr.getStatus()).toBe("running");
      expect(procs).toHaveLength(2);

      await mgr.stop();
      expect(mgr.getStatus()).toBe("stopped");
    });

    it("检测端口冲突并立即失败上报 port_conflict 错误", async () => {
      const spawner: ProcessSpawner = () => {
        const p = new MockSpawnedProcess(2001);
        setTimeout(() => {
          p.emitStderr("Error: couldn't bind gdb to socket on port 3333: Address already in use\n");
        }, 5);
        return p;
      };

      const mgr = new OpenOcdProcessManager({
        config: { gdbPort: 3333, readyTimeoutMs: 500 },
        spawner,
      });

      const errors: string[] = [];
      mgr.onEvent((ev) => {
        if (ev.type === "error") errors.push(ev.kind);
      });

      await expect(mgr.start()).rejects.toThrow("端口冲突");
      expect(errors).toContain("port_conflict");
      expect(mgr.getStatus()).toBe("error");
    });
  });

  describe("GdbMiParser", () => {
    it("正确解析 Result、Async、Stream 转义字符串与深层嵌套 tuple/list", () => {
      const parser = new GdbMiParser();

      const r1 = parser.parseLine(
        '12^done,stack=[frame={level="0",addr="0x42001234",func="app_main",file="main.c",line="42"},frame={level="1",addr="0x42001000",func="main_task"}]'
      );
      expect(r1.kind).toBe("result");
      if (r1.kind === "result") {
        expect(r1.token).toBe(12);
        expect(r1.resultClass).toBe("done");
        expect(Array.isArray(r1.results.stack)).toBe(true);
        const stack = r1.results.stack as Array<{ frame: Record<string, string> }>;
        expect(stack[0].frame.func).toBe("app_main");
        expect(stack[1].frame.level).toBe("1");
      }

      const rErr = parser.parseLine('15^error,msg="No symbol \\"foo\\" in current context.\\n"');
      expect(rErr.kind).toBe("result");
      if (rErr.kind === "result") {
        expect(rErr.resultClass).toBe("error");
        expect(rErr.results.msg).toBe('No symbol "foo" in current context.\n');
      }

      const rAsync = parser.parseLine(
        '*stopped,reason="breakpoint-hit",bkptno="1",frame={addr="0x42001010",func="app_main",line="42"}'
      );
      expect(rAsync.kind).toBe("async");
      if (rAsync.kind === "async") {
        expect(rAsync.asyncKind).toBe("exec");
        expect(rAsync.asyncClass).toBe("stopped");
        expect(rAsync.results.bkptno).toBe("1");
      }

      const rStream = parser.parseLine(String.raw`~"Line 1\t\"quoted\"\\path\n"`);
      expect(rStream.kind).toBe("stream");
      if (rStream.kind === "stream") {
        expect(rStream.streamKind).toBe("console");
        expect(rStream.text).toBe('Line 1\t"quoted"\\path\n');
      }

      const rMem = parser.parseLine(
        '20^done,memory=[{begin="0x3fc90000",offset="0x00000000",end="0x3fc90004",contents="deadbeef"}]'
      );
      expect(rMem.kind).toBe("result");
      if (rMem.kind === "result") {
        const mem = rMem.results.memory as Array<Record<string, string>>;
        expect(mem[0].contents).toBe("deadbeef");
      }

      expect(parser.parseLine("(gdb)").kind).toBe("prompt");
    });
  });

  describe("GdbMiSession 与内存仿真 GDB/MI Server 联调", () => {
    it("完整支持断点增删查、继续命中 *stopped、单步、中断、调用栈、寄存器、内存读取与错误传播", async () => {
      const server = new InMemoryGdbMiServer();
      server.setMemory(0x3fc90000, new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]));

      const session = new GdbMiSession({
        streamFactory: () => server,
        commandTimeoutMs: 500,
      });

      const stoppedEvents: GdbStoppedEvent[] = [];
      session.onStopped((ev) => stoppedEvents.push(ev));

      await session.start({ chip: "esp32s3", elfPath: "/proj/build/app.elf", gdbPort: 3333 });
      expect(session.state).toBe("halted");

      // 插入、列出、删除断点
      const bp1 = await session.setBreakpoint("main.c", 42, "speed > 100");
      expect(bp1.id).toBe("1");
      expect(bp1.file).toBe("main.c");
      expect(bp1.line).toBe(42);
      expect(bp1.condition).toBe("speed > 100");

      const bp2 = await session.setBreakpoint("motor.c", 108, undefined, { hardware: true });
      const list = await session.listBreakpoints();
      expect(list).toHaveLength(2);

      // 继续执行并命中断点 *stopped
      await session.continueExecution();
      await new Promise((r) => setTimeout(r, 25));
      expect(session.state).toBe("halted");
      expect(stoppedEvents[0]?.reason).toBe("breakpoint-hit");
      expect(stoppedEvents[0]?.breakpointId).toBe("1");

      // 单步步过与步入
      await session.stepOver();
      await new Promise((r) => setTimeout(r, 25));
      expect(stoppedEvents[1]?.reason).toBe("end-stepping-range");
      expect(stoppedEvents[1]?.frame?.line).toBe(43);

      await session.stepInto();
      await new Promise((r) => setTimeout(r, 25));
      expect(stoppedEvents[2]?.frame?.func).toBe("motor_set_speed");

      // 中断执行
      await session.halt();
      await new Promise((r) => setTimeout(r, 25));
      expect(stoppedEvents[3]?.signalName).toBe("SIGINT");

      // 调用栈、寄存器、内存读取
      const frames = await session.getStackFrames();
      expect(frames).toHaveLength(2);
      expect(frames[0].func).toBe("motor_set_speed");
      expect(frames[1].func).toBe("app_main");

      const regs = await session.readRegisters();
      expect(regs.find((r) => r.name === "pc")?.valueHex).toBe("0x42001234");
      expect(regs.find((r) => r.name === "sp")?.valueHex).toBe("0x3fc91000");

      const mem = await session.readMemory(0x3fc90000, 6);
      expect(mem.address).toBe(0x3fc90000);
      expect(Array.from(mem.bytes)).toEqual([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);

      // 删除断点及 ^error 处理
      await session.removeBreakpoint(bp2.id);
      expect(await session.listBreakpoints()).toHaveLength(1);
      await expect(session.removeBreakpoint("999")).rejects.toBeInstanceOf(GdbMiError);

      await session.stop();
      expect(session.state).toBe("disconnected");
    });

    it("OpenOCD 异常退出触发会话 error 状态，调用 reconnect 后可完整恢复调试", async () => {
      const procs: MockSpawnedProcess[] = [];
      const spawner: ProcessSpawner = () => {
        const p = new MockSpawnedProcess(5000 + procs.length);
        procs.push(p);
        setTimeout(() => {
          p.emitStderr("Info : Listening on port 3333 for gdb connections\n");
        }, 5);
        return p;
      };

      const adapter = new RealOpenOcdAdapter({
        openOcdConfig: { interfaceKind: "esp32s3_builtin", gdbPort: 3333, readyTimeoutMs: 500 },
        spawner,
        streamFactory: () => new InMemoryGdbMiServer(),
      });

      const cap = await adapter.probeCapability("esp32s3_native_usb");
      expect(cap.supported).toBe(true);
      const capUart = await adapter.probeCapability("ch343p_uart");
      expect(capUart.supported).toBe(false);

      const session = adapter.createSession();
      const states: string[] = [];
      session.onStateChanged((st) => states.push(st));

      await session.start({ chip: "esp32s3", elfPath: "/proj/app.elf", gdbPort: 3333 });
      expect(session.state).toBe("halted");

      // 模拟 OpenOCD 进程崩溃
      procs[0].emitExit(1, null);
      expect(session.state).toBe("error");
      expect(states).toContain("error");

      // 重连恢复
      await session.reconnect();
      expect(session.state).toBe("halted");
      expect(procs).toHaveLength(2);

      const frames = await session.getStackFrames();
      expect(frames.length).toBeGreaterThan(0);

      await session.stop();
    });
  });
});

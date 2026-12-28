import {
  GdbMiSession,
  InMemoryGdbMiServer,
  type GdbStackFrame,
  type GdbStoppedEvent,
  type JtagBreakpoint,
  type JtagExecutionState,
  type JtagRegisterValue,
  type JtagSessionConfig,
} from "@nexora/live-debug";

export interface DesktopJtagController {
  readonly session: GdbMiSession;
  readonly server: InMemoryGdbMiServer;
  readonly mode: "simulated";
  connect(config?: Partial<JtagSessionConfig>): Promise<void>;
  disconnect(): Promise<void>;
  getState(): JtagExecutionState;
  stepOut(): Promise<void>;
  reset(): Promise<void>;
}

/**
 * Patch InMemoryGdbMiServer so desktop UI can offer Step Out / Reset
 * without modifying @nexora/live-debug (apps/desktop boundary).
 */
function installDesktopSimExtensions(server: InMemoryGdbMiServer): void {
  const original = server.writeLine.bind(server);
  server.writeLine = (line: string) => {
    const match = /^(\d+)(.+)$/.exec(line.trim());
    const token = match ? match[1] : "";
    const cmd = (match ? match[2] : line).trim();

    if (cmd === "-exec-finish" || cmd === "-exec-return") {
      server.emitRawLine(`${token}^running`);
      server.emitRawLine(`*running,thread-id="1"`);
      setTimeout(() => {
        server.emitRawLine(
          `*stopped,reason="function-finished",frame={addr="0x42001100",func="app_main",file="main.c",fullname="/workspace/main.c",line="42"},thread-id="1"`
        );
      }, 5);
      return;
    }

    if (
      cmd === "monitor reset halt" ||
      cmd.startsWith("-interpreter-exec console \"monitor reset") ||
      cmd === "-exec-run" ||
      cmd === "monitor reset"
    ) {
      server.emitRawLine(`${token}^done`);
      setTimeout(() => {
        server.emitRawLine(
          `*stopped,reason="signal-received",signal-name="SIGTRAP",signal-meaning="Trace/breakpoint trap",frame={addr="0x40000400",func="_start",file="startup.c",fullname="/workspace/startup.c",line="1"},thread-id="1"`
        );
      }, 5);
      return;
    }

    return original(line);
  };
}

/**
 * Browser / renderer simulation controller for OpenOCD + GDB-MI.
 * Uses InMemoryGdbMiServer so no Electron / hardware backend is required.
 */
export function createDesktopJtagController(): DesktopJtagController {
  const server = new InMemoryGdbMiServer();
  installDesktopSimExtensions(server);
  const session = new GdbMiSession({
    streamFactory: () => server,
    commandTimeoutMs: 2000,
  });

  return {
    session,
    server,
    mode: "simulated",
    async connect(config = {}) {
      await session.start({
        chip: "esp32s3",
        elfPath: config.elfPath ?? "generated/firmware/build/nexora_app.elf",
        gdbPort: config.gdbPort ?? 3333,
        openOcdConfigFile: config.openOcdConfigFile,
        adapterSerial: config.adapterSerial,
      });
    },
    async disconnect() {
      await session.stop();
    },
    getState() {
      return session.state;
    },
    async stepOut() {
      await session.sendMiCommand("-exec-finish");
    },
    async reset() {
      await session.sendMiCommand('-interpreter-exec console "monitor reset halt"');
    },
  };
}

export type {
  GdbStackFrame,
  GdbStoppedEvent,
  JtagBreakpoint,
  JtagExecutionState,
  JtagRegisterValue,
  JtagSessionConfig,
};

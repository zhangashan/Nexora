/**
 * OpenOCD / GDB JTAG 源代码级调试引擎与接口契约（对应需求第 12.2 节）。
 * 明确区分普通 USB-UART 串口与应用层调试 vs 需要兼容 JTAG 硬件的源码级调试。
 */

export interface JtagCapability {
  supported: boolean;
  interfaceKind: "esp32s3_builtin_usb_jtag" | "external_jtag" | "uart_only";
  openOcdAvailable: boolean;
  gdbAvailable: boolean;
  reason?: string;
}

export interface JtagSessionConfig {
  chip: "esp32s3";
  elfPath: string;
  openOcdConfigFile?: string;
  gdbPort?: number;
  adapterSerial?: string;
}

export interface JtagBreakpoint {
  id: string;
  file: string;
  line: number;
  verified: boolean;
  condition?: string;
}

export interface JtagRegisterValue {
  name: string;
  valueHex: string;
}

export interface JtagMemoryReadResult {
  address: number;
  bytes: Uint8Array;
}

export type JtagExecutionState = "disconnected" | "running" | "halted" | "error";

export interface JtagDebugSession {
  readonly state: JtagExecutionState;
  start(config: JtagSessionConfig): Promise<void>;
  stop(): Promise<void>;
  setBreakpoint(file: string, line: number, condition?: string): Promise<JtagBreakpoint>;
  removeBreakpoint(id: string): Promise<void>;
  continueExecution(): Promise<void>;
  halt(): Promise<void>;
  stepOver(): Promise<void>;
  stepInto(): Promise<void>;
  readRegisters(): Promise<JtagRegisterValue[]>;
  readMemory(address: number, length: number): Promise<JtagMemoryReadResult>;
}

export interface OpenOcdAdapter {
  probeCapability(
    portKind: "esp32s3_native_usb" | "ch343p_uart" | "unknown_serial"
  ): Promise<JtagCapability>;
  createSession(): JtagDebugSession;
}

/**
 * 保留的 OpenOCD/GDB 占位实现（向后兼容已有调用方与测试）。
 */
export class StubOpenOcdAdapter implements OpenOcdAdapter {
  async probeCapability(
    portKind: "esp32s3_native_usb" | "ch343p_uart" | "unknown_serial"
  ): Promise<JtagCapability> {
    if (portKind === "esp32s3_native_usb") {
      return {
        supported: false,
        interfaceKind: "esp32s3_builtin_usb_jtag",
        openOcdAvailable: false,
        gdbAvailable: false,
        reason:
          "检测到 ESP32-S3 原生 USB JTAG 接口，待配置 OpenOCD 与 xtensa-esp32s3-elf-gdb 后即可启用源码级调试",
      };
    }
    return {
      supported: false,
      interfaceKind: "uart_only",
      openOcdAvailable: false,
      gdbAvailable: false,
      reason:
        "当前为纯 USB-UART 串口（如 CH343P），不支持完整 JTAG 源码级调试；仅支持应用层在线调试与日志诊断",
    };
  }

  createSession(): JtagDebugSession {
    return new StubJtagDebugSession();
  }
}

class StubJtagDebugSession implements JtagDebugSession {
  private _state: JtagExecutionState = "disconnected";

  get state(): JtagExecutionState {
    return this._state;
  }

  async start(_config: JtagSessionConfig): Promise<void> {
    this._state = "error";
    throw new Error("OpenOCD/GDB JTAG 后端尚未接入：请配置 ESP-IDF OpenOCD 与 GDB 路径");
  }

  async stop(): Promise<void> {
    this._state = "disconnected";
  }

  async setBreakpoint(_file: string, _line: number): Promise<JtagBreakpoint> {
    throw new Error("JTAG 会话未启动");
  }

  async removeBreakpoint(_id: string): Promise<void> {
    throw new Error("JTAG 会话未启动");
  }

  async continueExecution(): Promise<void> {
    throw new Error("JTAG 会话未启动");
  }

  async halt(): Promise<void> {
    throw new Error("JTAG 会话未启动");
  }

  async stepOver(): Promise<void> {
    throw new Error("JTAG 会话未启动");
  }

  async stepInto(): Promise<void> {
    throw new Error("JTAG 会话未启动");
  }

  async readRegisters(): Promise<JtagRegisterValue[]> {
    throw new Error("JTAG 会话未启动");
  }

  async readMemory(_address: number, _length: number): Promise<JtagMemoryReadResult> {
    throw new Error("JTAG 会话未启动");
  }
}

export * from "./jtag/openocd.js";
export * from "./jtag/gdbMiParser.js";
export * from "./jtag/gdbMiSession.js";

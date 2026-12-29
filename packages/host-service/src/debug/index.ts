import {
  HostError,
  type DebugEvent,
  type DebugHostService,
  type DebugSyncRequest,
  type HostRegistrar,
  type JtagService,
  type NexoraProjectV2,
  type PortLeaseService,
} from "@nexora/contracts";
import type { DebugSessionState, VariableId, VariableValue } from "@nexora/core-model";
import {
  NodeSerialTransportAdapter,
  normalizeSerialPortPath,
  type SerialPortConnection,
  type SerialTransportProvider,
} from "@nexora/device-service";
import {
  DebugFrameFlags,
  DebugFrameStreamParser,
  DebugMsgType,
  NEXORA_PROTO_VERSION,
  computeAssetManifestHash,
  computeProjectModelHash,
  decodeAck,
  decodeCrashReport,
  decodeHandshakeResp,
  decodeLogRecord,
  decodeMemoryStats,
  decodeNack,
  decodeTouchEvent,
  decodeVarValueReport,
  encodeDebugFrame,
  encodeHandshakeReq,
  encodeSetSyncMode,
  encodeUiSetProp,
  encodeVarSetValue,
  encodeVarSubscribe,
  type DecodedDebugFrame,
} from "./protocol.js";

export * from "./protocol.js";

export interface DebugHostServiceOptions {
  transport?: SerialTransportProvider;
  baudRate?: number;
  requestTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  telemetryIntervalMs?: number;
  jtag?: JtagService;
}

interface PendingRequest {
  seq: number;
  expectedTypes: Set<number>;
  resolve: (frame: DecodedDebugFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveDebugSession {
  port: string;
  connection: SerialPortConnection;
  releaseLease: () => Promise<void>;
  parser: DebugFrameStreamParser;
  pending: Map<number, PendingRequest>;
  offData: () => void;
  offClose: () => void;
  offError: () => void;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  telemetryTimer: ReturnType<typeof setInterval> | null;
  closing: boolean;
}

export const TELEMETRY_LOG_PREFIX = "[telemetry] ";
export const WIDGET_SYNC_LOG_PREFIX = "[widget] ";

const IDLE_SESSION: DebugSessionState = {
  connected: false,
  port: null,
  protocolVersion: NEXORA_PROTO_VERSION,
  versionMatched: false,
  syncMode: "normal_run",
};

function createDefaultJtagService(): JtagService {
  let running = false;
  const requireRunning = () => {
    if (!running) {
      throw new HostError("INVALID_ARGUMENT", "JTAG 调试会话未启动");
    }
  };
  return {
    async start() {
      throw new HostError(
        "TOOLCHAIN_MISSING",
        "未检测到 OpenOCD / JTAG 运行环境，请先配置 ESP-IDF 工具链或使用串口在线调试"
      );
    },
    async stop() {
      running = false;
    },
    async halt() {
      requireRunning();
    },
    async resume() {
      requireRunning();
    },
    async step() {
      requireRunning();
    },
  };
}

function isVariableValue(v: unknown): v is VariableValue {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function normalizeVariableValue(v: unknown): VariableValue {
  if (isVariableValue(v)) return v;
  if (v === null || v === undefined) return "";
  return JSON.stringify(v);
}

function parseDeviceInfoTelemetry(payload: Uint8Array): Record<string, unknown> | null {
  try {
    let text = "";
    if (payload.byteLength >= 2) {
      const len = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint16(0, true);
      if (len + 2 === payload.byteLength) {
        text = new TextDecoder().decode(payload.subarray(2));
      } else {
        text = new TextDecoder().decode(payload);
      }
    } else {
      text = new TextDecoder().decode(payload);
    }
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 创建 host-service 的 debug 域真实实现：
 * - 通过 @nexora/device-service 串口传输与设备端 nexora_debug_agent 通信
 * - 通过 portLease（owner: "live_debug"）自动抢占串口监视器并协调烧录锁
 * - 支持协议握手、变量实时订阅与读写、LVGL 控件属性同步、触摸事件回传、堆内存/CPU 遥测采样
 */
export function createDebugHostService(
  host: HostRegistrar,
  options: DebugHostServiceOptions = {}
): DebugHostService {
  const transport: SerialTransportProvider =
    options.transport ?? new NodeSerialTransportAdapter({ pollIntervalMs: 1500 });
  const baudRate = options.baudRate ?? 115200;
  const requestTimeoutMs = options.requestTimeoutMs ?? 3000;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 2000;
  const telemetryIntervalMs = options.telemetryIntervalMs ?? 2000;
  const jtag: JtagService = options.jtag ?? createDefaultJtagService();

  let state: DebugSessionState = { ...IDLE_SESSION };
  let active: ActiveDebugSession | null = null;
  let seqCounter = 1;
  let disposed = false;

  const nextSeq = (): number => {
    const current = seqCounter & 0xffff;
    seqCounter = (seqCounter + 1) & 0xffff;
    if (seqCounter === 0) seqCounter = 1;
    return current;
  };

  type DebugEventInput = DebugEvent extends infer E ? (E extends { timestamp: number } ? Omit<E, "timestamp"> & { timestamp?: number } : never) : never;

  const emitDebug = (event: DebugEventInput): void => {
    host.emit("debug.event", {
      ...event,
      timestamp: event.timestamp ?? Date.now(),
    } as DebugEvent);
  };

  const getPortLease = (): PortLeaseService => host.getInternal("portLease");

  const rejectAllPending = (session: ActiveDebugSession, err: Error): void => {
    for (const req of session.pending.values()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    session.pending.clear();
  };

  const sendRawFrame = async (
    session: ActiveDebugSession,
    msgType: number,
    payload: Uint8Array,
    flags: number = DebugFrameFlags.NONE,
    seq: number = nextSeq()
  ): Promise<number> => {
    const bytes = encodeDebugFrame({
      version: NEXORA_PROTO_VERSION,
      flags,
      msgType,
      seq,
      payload,
    });
    await session.connection.write(bytes);
    return seq;
  };

  const sendRequest = async (
    session: ActiveDebugSession,
    msgType: number,
    payload: Uint8Array,
    expectedTypes: number[] = [DebugMsgType.ACK, DebugMsgType.NACK]
  ): Promise<DecodedDebugFrame> => {
    const seq = nextSeq();
    return new Promise<DecodedDebugFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(seq);
        reject(new HostError("DEVICE_MISSING", `调试请求超时 (msgType=0x${msgType.toString(16)}, seq=${seq})`));
      }, requestTimeoutMs);

      session.pending.set(seq, {
        seq,
        expectedTypes: new Set(expectedTypes),
        resolve,
        reject,
        timer,
      });

      sendRawFrame(session, msgType, payload, DebugFrameFlags.ACK_REQ, seq).catch((err) => {
        clearTimeout(timer);
        session.pending.delete(seq);
        reject(
          err instanceof HostError
            ? err
            : new HostError("INTERNAL", err instanceof Error ? err.message : "调试帧发送失败")
        );
      });
    });
  };

  const handleIncomingFrame = (session: ActiveDebugSession, frame: DecodedDebugFrame): void => {
    // 1. 优先匹配 ACK / NACK（载荷内携带 ackedSeq / nackedSeq）
    if (frame.msgType === DebugMsgType.ACK) {
      try {
        const ack = decodeAck(frame.payload);
        const pending = session.pending.get(ack.ackedSeq) ?? session.pending.get(frame.seq);
        if (pending && pending.expectedTypes.has(DebugMsgType.ACK)) {
          clearTimeout(pending.timer);
          session.pending.delete(pending.seq);
          pending.resolve(frame);
          return;
        }
      } catch {
        // 忽略格式异常的 ACK
      }
      return;
    }

    if (frame.msgType === DebugMsgType.NACK) {
      try {
        const nack = decodeNack(frame.payload);
        const pending = session.pending.get(nack.nackedSeq) ?? session.pending.get(frame.seq);
        if (pending) {
          clearTimeout(pending.timer);
          session.pending.delete(pending.seq);
          pending.reject(
            new HostError(
              "INVALID_ARGUMENT",
              nack.message || `设备拒绝调试请求 (code=${nack.errorCode})`
            )
          );
          return;
        }
      } catch {
        // ignore
      }
      return;
    }

    // 2. 匹配按 seq 对应的请求应答（如 HANDSHAKE_RESP / DEVICE_INFO_RESP）
    const pending = session.pending.get(frame.seq);
    if (pending && pending.expectedTypes.has(frame.msgType)) {
      clearTimeout(pending.timer);
      session.pending.delete(frame.seq);
      pending.resolve(frame);
      // DEVICE_INFO_RESP 既可作为请求应答，也可转发遥测
      if (frame.msgType !== DebugMsgType.DEVICE_INFO_RESP) {
        return;
      }
    }

    // 3. 设备异步上报事件分发
    try {
      switch (frame.msgType) {
        case DebugMsgType.VAR_VALUE_REPORT: {
          const report = decodeVarValueReport(frame.payload);
          emitDebug({
            kind: "variable",
            variableId: report.variableId as VariableId,
            value: normalizeVariableValue(report.value),
          });
          break;
        }
        case DebugMsgType.TOUCH_EVENT_REPORT: {
          const ev = decodeTouchEvent(frame.payload);
          emitDebug({
            kind: "touch",
            widgetId: ev.widgetId as never,
            eventType: ev.eventType,
            value: ev.value,
          });
          break;
        }
        case DebugMsgType.MEMORY_STATS_REPORT: {
          const stats = decodeMemoryStats(frame.payload);
          const heapUsedBytes = Math.max(0, stats.heapTotalBytes - stats.heapFreeBytes);
          const heapUsagePercent =
            stats.heapTotalBytes > 0
              ? Math.round((heapUsedBytes / stats.heapTotalBytes) * 1000) / 10
              : 0;
          const psramUsedBytes = Math.max(0, stats.psramTotalBytes - stats.psramFreeBytes);
          const psramUsagePercent =
            stats.psramTotalBytes > 0
              ? Math.round((psramUsedBytes / stats.psramTotalBytes) * 1000) / 10
              : 0;
          emitDebug({
            kind: "log",
            level: "info",
            message:
              TELEMETRY_LOG_PREFIX +
              JSON.stringify({
                ...stats,
                heapUsedBytes,
                heapUsagePercent,
                psramUsedBytes,
                psramUsagePercent,
              }),
          });
          break;
        }
        case DebugMsgType.DEVICE_INFO_RESP: {
          const info = parseDeviceInfoTelemetry(frame.payload);
          if (info) {
            emitDebug({
              kind: "log",
              level: "info",
              message: TELEMETRY_LOG_PREFIX + JSON.stringify(info),
            });
          }
          break;
        }
        case DebugMsgType.LOG_RECORD: {
          const log = decodeLogRecord(frame.payload);
          emitDebug({
            kind: "log",
            level: log.level,
            message: log.message,
          });
          break;
        }
        case DebugMsgType.CRASH_REPORT: {
          const crash = decodeCrashReport(frame.payload);
          emitDebug({
            kind: "log",
            level: "error",
            message: `设备崩溃报告: reason=${crash.resetReason} exc=0x${crash.exceptionCode.toString(16)} pc=0x${crash.pc.toString(16)} ${crash.backtrace}`.trim(),
          });
          break;
        }
        default:
          break;
      }
    } catch (err) {
      emitDebug({
        kind: "log",
        level: "warn",
        message: `调试帧解析失败 (msgType=0x${frame.msgType.toString(16)}): ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const teardownSession = async (
    session: ActiveDebugSession,
    emitDisconnectEvent: boolean
  ): Promise<void> => {
    if (session.closing) return;
    session.closing = true;
    if (active === session) {
      active = null;
    }
    if (session.heartbeatTimer) {
      clearInterval(session.heartbeatTimer);
      session.heartbeatTimer = null;
    }
    if (session.telemetryTimer) {
      clearInterval(session.telemetryTimer);
      session.telemetryTimer = null;
    }
    session.offData();
    session.offClose();
    session.offError();
    rejectAllPending(session, new HostError("CANCELLED", "在线调试会话已断开"));

    try {
      await session.connection.close();
    } catch {
      // 忽略已关闭串口的错误
    }
    try {
      await session.releaseLease();
    } catch {
      // ignore
    }

    state = { ...IDLE_SESSION };
    if (emitDisconnectEvent) {
      emitDebug({ kind: "session", state: { ...state } });
    }
  };

  const requireConnectedSession = (): ActiveDebugSession => {
    if (!active || !state.connected) {
      throw new HostError("INVALID_ARGUMENT", "尚未建立在线调试连接");
    }
    return active;
  };

  const service: DebugHostService = {
    async connect(req: { port: string; project: NexoraProjectV2 }): Promise<DebugSessionState> {
      if (disposed) {
        throw new HostError("INTERNAL", "debug 服务已销毁");
      }
      if (!req || typeof req.port !== "string" || !req.port.trim()) {
        throw new HostError("INVALID_ARGUMENT", "调试串口路径不能为空");
      }

      if (active) {
        await teardownSession(active, false);
      }

      const normalizedPort = normalizeSerialPortPath(req.port);
      const portLease = getPortLease();
      const releaseLease = await portLease.acquire(normalizedPort, "live_debug");

      let connection: SerialPortConnection;
      try {
        connection = await transport.openPort(normalizedPort, { baudRate });
      } catch (err) {
        await releaseLease().catch(() => {});
        throw new HostError(
          "INTERNAL",
          err instanceof Error ? `无法打开调试串口 ${normalizedPort}: ${err.message}` : `无法打开调试串口 ${normalizedPort}`
        );
      }

      const session: ActiveDebugSession = {
        port: normalizedPort,
        connection,
        releaseLease,
        parser: new DebugFrameStreamParser(),
        pending: new Map(),
        offData: () => {},
        offClose: () => {},
        offError: () => {},
        heartbeatTimer: null,
        telemetryTimer: null,
        closing: false,
      };

      session.offData = connection.onData((chunk) => {
        if (session.closing) return;
        const frames = session.parser.feed(chunk, (parseErr) => {
          emitDebug({
            kind: "log",
            level: "warn",
            message: `调试帧校验异常 (${parseErr.reason}): ${parseErr.message}`,
          });
        });
        for (const frame of frames) {
          handleIncomingFrame(session, frame);
        }
      });

      session.offClose = connection.onClose(() => {
        if (!session.closing) {
          emitDebug({
            kind: "log",
            level: "warn",
            message: `调试串口 ${normalizedPort} 已断开`,
          });
          void teardownSession(session, true);
        }
      });

      session.offError = connection.onError((err) => {
        emitDebug({
          kind: "log",
          level: "error",
          message: `调试串口错误: ${err.message}`,
        });
      });

      active = session;

      const localModelHash = computeProjectModelHash(req.project);
      const localAssetHash = computeAssetManifestHash(req.project);

      try {
        const respFrame = await sendRequest(
          session,
          DebugMsgType.HANDSHAKE_REQ,
          encodeHandshakeReq({
            protocolVersion: NEXORA_PROTO_VERSION,
            projectModelHash: localModelHash,
            assetManifestHash: localAssetHash,
          }),
          [DebugMsgType.HANDSHAKE_RESP, DebugMsgType.NACK]
        );

        const handshake = decodeHandshakeResp(respFrame.payload);
        const versionMatched =
          handshake.protocolVersion === NEXORA_PROTO_VERSION &&
          (!handshake.projectModelHash ||
            handshake.projectModelHash === localModelHash ||
            handshake.projectModelHash === "0000000000000000");

        state = {
          connected: true,
          port: normalizedPort,
          protocolVersion: handshake.protocolVersion,
          firmwareVersion: handshake.firmwareVersion,
          projectModelHash: handshake.projectModelHash || localModelHash,
          versionMatched,
          syncMode: handshake.syncMode,
        };

        if (heartbeatIntervalMs > 0) {
          session.heartbeatTimer = setInterval(() => {
            if (!session.closing) {
              void sendRawFrame(session, DebugMsgType.HEARTBEAT, new Uint8Array(0)).catch(() => {});
            }
          }, heartbeatIntervalMs);
        }

        if (telemetryIntervalMs > 0) {
          session.telemetryTimer = setInterval(() => {
            if (!session.closing) {
              void sendRawFrame(session, DebugMsgType.DEVICE_INFO_REQ, new Uint8Array(0)).catch(() => {});
            }
          }, telemetryIntervalMs);
        }

        emitDebug({ kind: "session", state: { ...state } });
        emitDebug({
          kind: "log",
          level: "info",
          message: `已连接到 ${normalizedPort} (固件 ${handshake.firmwareVersion || "unknown"}, 协议 v${handshake.protocolVersion})`,
        });

        return { ...state };
      } catch (err) {
        await teardownSession(session, false);
        throw err instanceof HostError
          ? err
          : new HostError("INTERNAL", err instanceof Error ? err.message : "调试握手失败");
      }
    },

    async disconnect(): Promise<void> {
      if (!active) {
        if (state.connected) {
          state = { ...IDLE_SESSION };
          emitDebug({ kind: "session", state: { ...state } });
        }
        return;
      }
      await teardownSession(active, true);
    },

    async sync(req: DebugSyncRequest): Promise<void> {
      const session = requireConnectedSession();
      if (!req || typeof req !== "object") {
        throw new HostError("INVALID_ARGUMENT", "调试同步请求不能为空");
      }

      if (req.kind === "variable") {
        await sendRequest(
          session,
          DebugMsgType.VAR_SET_VALUE,
          encodeVarSetValue(req.variableId, req.value)
        );
        emitDebug({
          kind: "variable",
          variableId: req.variableId,
          value: req.value,
        });
        return;
      }

      if (req.kind === "widget") {
        await sendRequest(
          session,
          DebugMsgType.UI_SET_PROP,
          encodeUiSetProp(req.widgetId, req.property, req.value)
        );
        emitDebug({
          kind: "log",
          level: "info",
          message:
            WIDGET_SYNC_LOG_PREFIX +
            JSON.stringify({
              widgetId: req.widgetId,
              property: req.property,
              value: req.value,
            }),
        });
        return;
      }

      if (req.kind === "mode") {
        await sendRequest(session, DebugMsgType.SET_SYNC_MODE, encodeSetSyncMode(req.mode));
        state = { ...state, syncMode: req.mode };
        emitDebug({ kind: "session", state: { ...state } });
        return;
      }

      throw new HostError("INVALID_ARGUMENT", "不支持的调试同步类型");
    },

    async watch(req: { variableIds: VariableId[] }): Promise<void> {
      const session = requireConnectedSession();
      const ids = Array.isArray(req?.variableIds) ? req.variableIds : [];
      await sendRequest(session, DebugMsgType.VAR_SUBSCRIBE, encodeVarSubscribe(ids));
    },

    jtag,
  };

  host.onDispose(async () => {
    disposed = true;
    if (active) {
      await teardownSession(active, false);
    }
  });

  return service;
}

export function register(host: HostRegistrar): void {
  host.provide("debug", createDebugHostService(host));
}

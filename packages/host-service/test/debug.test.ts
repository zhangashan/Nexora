import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createBlankProject, type DebugEvent } from "@nexora/contracts";
import { InMemorySerialTransport, MockSerialRegistry, SerialPortLock } from "@nexora/device-service";
import { createHostService } from "../src/index.js";
import { createDeviceHostService } from "../src/device/index.js";
import {
  DebugFrameFlags,
  DebugFrameStreamParser,
  DebugMsgType,
  NEXORA_PROTO_VERSION,
  TELEMETRY_LOG_PREFIX,
  computeProjectModelHash,
  createDebugHostService,
  decodeHandshakeReq,
  decodeSetSyncMode,
  decodeUiSetProp,
  decodeVarSetValue,
  decodeVarSubscribe,
  encodeAck,
  encodeDebugFrame,
  encodeHandshakeResp,
  encodeLogRecord,
  encodeMemoryStats,
  encodeNack,
  encodeTouchEvent,
  encodeVarValueReport,
} from "../src/debug/index.js";

async function makeTempPaths() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "nexora-host-dbg-"));
  return {
    dir,
    paths: { dataDir: path.join(dir, "data"), buildCacheDir: path.join(dir, "cache") },
  };
}

function attachFakeDebugDevice(
  registry: MockSerialRegistry,
  port: string,
  options: { firmwareVersion?: string; modelHash?: string; rejectVarWrite?: boolean } = {}
) {
  const rxParser = new DebugFrameStreamParser();
  const receivedFrames: Array<{ msgType: number; seq: number; payload: Uint8Array }> = [];

  registry.attachDevice({
    descriptor: {
      port,
      vendorId: "303a",
      productId: "1001",
      manufacturer: "Espressif",
      product: "ESP32-S3 Debug Agent",
    },
    responder(chunk, { emitRx }) {
      const frames = rxParser.feed(chunk);
      for (const frame of frames) {
        receivedFrames.push({ msgType: frame.msgType, seq: frame.seq, payload: frame.payload });
        if (frame.msgType === DebugMsgType.HANDSHAKE_REQ) {
          const req = decodeHandshakeReq(frame.payload);
          const respPayload = encodeHandshakeResp({
            protocolVersion: NEXORA_PROTO_VERSION,
            firmwareVersion: options.firmwareVersion ?? "nexora-fw-0.4.0",
            projectModelHash: options.modelHash ?? req.projectModelHash,
            assetManifestHash: req.assetManifestHash,
            syncMode: "design_sync",
          });
          emitRx(
            encodeDebugFrame({
              msgType: DebugMsgType.HANDSHAKE_RESP,
              seq: frame.seq,
              flags: DebugFrameFlags.IS_ACK,
              payload: respPayload,
            })
          );
        } else if (frame.msgType === DebugMsgType.VAR_SET_VALUE && options.rejectVarWrite) {
          emitRx(
            encodeDebugFrame({
              msgType: DebugMsgType.NACK,
              seq: frame.seq,
              flags: DebugFrameFlags.ERROR,
              payload: encodeNack(frame.seq, 2, "变量只读"),
            })
          );
        } else if ((frame.flags & DebugFrameFlags.ACK_REQ) !== 0) {
          emitRx(
            encodeDebugFrame({
              msgType: DebugMsgType.ACK,
              seq: frame.seq,
              flags: DebugFrameFlags.IS_ACK,
              payload: encodeAck(frame.seq, 0),
            })
          );
        }
      }
    },
  });

  return { receivedFrames };
}

describe("host-service debug protocol parser", () => {
  it("handles sticky packets, split packets, dirty prefix bytes and CRC recovery", () => {
    const parser = new DebugFrameStreamParser();
    const f1 = encodeDebugFrame({
      msgType: DebugMsgType.VAR_VALUE_REPORT,
      seq: 1,
      payload: encodeVarValueReport({ variableId: "var_temp", value: 26.5, timestampMs: 100 }),
    });
    const f2 = encodeDebugFrame({
      msgType: DebugMsgType.LOG_RECORD,
      seq: 2,
      payload: encodeLogRecord({ level: "warn", message: "heap low" }),
    });

    // 损坏帧（坏 CRC）
    const bad = new Uint8Array(f1);
    bad[bad.length - 1] ^= 0xff;

    const dirty = new Uint8Array([0x00, 0x13, 0xaa]);
    const combined = new Uint8Array(dirty.length + bad.length + f1.length + f2.length);
    let offset = 0;
    combined.set(dirty, offset); offset += dirty.length;
    combined.set(bad, offset); offset += bad.length;
    combined.set(f1, offset); offset += f1.length;
    combined.set(f2, offset);

    const errors: string[] = [];
    const decoded = [
      ...parser.feed(combined.subarray(0, 12), (e) => errors.push(e.reason)),
      ...parser.feed(combined.subarray(12), (e) => errors.push(e.reason)),
    ];

    expect(errors).toContain("bad_crc");
    expect(decoded).toHaveLength(2);
    expect(decoded[0].msgType).toBe(DebugMsgType.VAR_VALUE_REPORT);
    expect(decoded[1].msgType).toBe(DebugMsgType.LOG_RECORD);
    expect(parser.getStats().framesDecoded).toBe(2);
  });
});

describe("host-service debug domain", () => {
  it("connects via nexora_debug_agent handshake, preempts monitor portLease, syncs variables/widgets/mode and streams telemetry", async () => {
    const { dir, paths } = await makeTempPaths();
    const registry = new MockSerialRegistry();
    const port = "/dev/ttyACM0";
    const { receivedFrames } = attachFakeDebugDevice(registry, port);
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();
    const debugEvents: DebugEvent[] = [];

    const host = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", {
          acquire: async () => async () => {},
          ownerOf: () => null,
          lock,
        });
        registrar.provide("device", createDeviceHostService(registrar, { transport }));
        registrar.provide(
          "debug",
          createDebugHostService(registrar, {
            transport,
            requestTimeoutMs: 500,
            heartbeatIntervalMs: 0,
            telemetryIntervalMs: 0,
          })
        );
      },
    ]);

    const unsub = host.subscribe((ev, payload) => {
      if (ev === "debug.event") debugEvents.push(payload as DebugEvent);
    });

    try {
      // 先用串口监视器占用该端口，验证 debug.connect 能通过 portLease 自动抢占
      const openMonitor = await host.invoke("device", "open", { port, baudRate: 115200 });
      expect(openMonitor.ok).toBe(true);
      expect(lock.ownerOf(port)?.purpose).toBe("monitor");

      const project = createBlankProject();
      const connectRes = await host.invoke("debug", "connect", { port, project });
      expect(connectRes.ok).toBe(true);
      const session = (connectRes as { ok: true; result: any }).result;
      expect(session.connected).toBe(true);
      expect(session.port).toBe(port);
      expect(session.firmwareVersion).toBe("nexora-fw-0.4.0");
      expect(session.projectModelHash).toBe(computeProjectModelHash(project));
      expect(session.versionMatched).toBe(true);
      expect(session.syncMode).toBe("design_sync");
      expect(lock.ownerOf(port)?.purpose).toBe("debug");

      // 订阅变量
      const watchRes = await host.invoke("debug", "watch", { variableIds: ["var_speed", "var_mode"] });
      expect(watchRes.ok).toBe(true);
      const subFrame = receivedFrames.find((f) => f.msgType === DebugMsgType.VAR_SUBSCRIBE);
      expect(subFrame).toBeDefined();
      expect(decodeVarSubscribe(subFrame!.payload)).toEqual(["var_speed", "var_mode"]);

      // 实时写入变量
      const setVarRes = await host.invoke("debug", "sync", {
        kind: "variable",
        variableId: "var_speed",
        value: 85,
      });
      expect(setVarRes.ok).toBe(true);
      const varFrame = receivedFrames.find((f) => f.msgType === DebugMsgType.VAR_SET_VALUE);
      expect(decodeVarSetValue(varFrame!.payload)).toEqual({ variableId: "var_speed", value: 85 });

      // 同步控件属性
      const setWidgetRes = await host.invoke("debug", "sync", {
        kind: "widget",
        widgetId: "btn_start",
        property: "text",
        value: "运行中",
      });
      expect(setWidgetRes.ok).toBe(true);
      const uiFrame = receivedFrames.find((f) => f.msgType === DebugMsgType.UI_SET_PROP);
      expect(decodeUiSetProp(uiFrame!.payload)).toEqual({
        widgetId: "btn_start",
        property: "text",
        value: "运行中",
      });

      // 切换运行模式
      const modeRes = await host.invoke("debug", "sync", { kind: "mode", mode: "normal_run" });
      expect(modeRes.ok).toBe(true);
      const modeFrame = receivedFrames.find((f) => f.msgType === DebugMsgType.SET_SYNC_MODE);
      expect(decodeSetSyncMode(modeFrame!.payload).mode).toBe("normal_run");

      // 设备上报变量变化、触摸事件、内存遥测与日志
      registry.injectRx(
        port,
        encodeDebugFrame({
          msgType: DebugMsgType.VAR_VALUE_REPORT,
          seq: 101,
          payload: encodeVarValueReport({ variableId: "var_speed", value: 92, timestampMs: 1234 }),
        })
      );
      registry.injectRx(
        port,
        encodeDebugFrame({
          msgType: DebugMsgType.TOUCH_EVENT_REPORT,
          seq: 102,
          payload: encodeTouchEvent({
            widgetId: "btn_start",
            eventType: "click",
            x: 120,
            y: 80,
            value: 1,
            timestampMs: 1240,
          }),
        })
      );
      registry.injectRx(
        port,
        encodeDebugFrame({
          msgType: DebugMsgType.MEMORY_STATS_REPORT,
          seq: 103,
          payload: encodeMemoryStats({
            heapFreeBytes: 180000,
            heapTotalBytes: 320000,
            heapMinFreeBytes: 150000,
            psramFreeBytes: 6000000,
            psramTotalBytes: 8388608,
            flashUsedBytes: 1048576,
            flashTotalBytes: 16777216,
            taskCount: 12,
            timerCount: 4,
            uptimeMs: 42000,
            resetReason: 1,
          }),
        })
      );

      expect(debugEvents.some((e) => e.kind === "variable" && e.variableId === "var_speed" && e.value === 92)).toBe(true);
      expect(debugEvents.some((e) => e.kind === "touch" && e.widgetId === "btn_start" && e.eventType === "click")).toBe(true);

      const telemetryEv = debugEvents.find(
        (e) => e.kind === "log" && e.message.startsWith(TELEMETRY_LOG_PREFIX)
      );
      expect(telemetryEv).toBeDefined();
      const telemetryJson = JSON.parse(
        (telemetryEv as Extract<DebugEvent, { kind: "log" }>).message.slice(TELEMETRY_LOG_PREFIX.length)
      );
      expect(telemetryJson.heapFreeBytes).toBe(180000);
      expect(telemetryJson.heapTotalBytes).toBe(320000);
      expect(telemetryJson.taskCount).toBe(12);
      expect(telemetryJson.heapUsagePercent).toBe(43.8);

      // 断开连接并释放串口锁
      const discRes = await host.invoke("debug", "disconnect");
      expect(discRes.ok).toBe(true);
      expect(lock.ownerOf(port)).toBeNull();
    } finally {
      unsub();
      await host.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("maps device NACK and handshake timeout to HostError cleanly and releases lease", async () => {
    const { dir, paths } = await makeTempPaths();
    const registry = new MockSerialRegistry();
    const port = "/dev/ttyACM1";
    attachFakeDebugDevice(registry, port, { rejectVarWrite: true });
    const transport = new InMemorySerialTransport(registry);
    const lock = new SerialPortLock();

    const host = await createHostService(paths, [
      (registrar) => {
        registrar.provideInternal("portLease", {
          acquire: async () => async () => {},
          ownerOf: () => null,
          lock,
        });
        registrar.provide("device", createDeviceHostService(registrar, { transport }));
        registrar.provide(
          "debug",
          createDebugHostService(registrar, {
            transport,
            requestTimeoutMs: 120,
            heartbeatIntervalMs: 0,
            telemetryIntervalMs: 0,
          })
        );
      },
    ]);

    try {
      const project = createBlankProject();
      const conn = await host.invoke("debug", "connect", { port, project });
      expect(conn.ok).toBe(true);

      const nackRes = await host.invoke("debug", "sync", {
        kind: "variable",
        variableId: "var_ro",
        value: 1,
      });
      expect(nackRes.ok).toBe(false);
      expect((nackRes as { ok: false; error: any }).error.message).toContain("变量只读");

      await host.invoke("debug", "disconnect");

      // 无响应设备触发握手超时并释放锁
      const silentPort = "/dev/ttyACM2";
      registry.attachDevice({
        descriptor: { port: silentPort, vendorId: "303a", productId: "1001" },
      });
      const timeoutRes = await host.invoke("debug", "connect", { port: silentPort, project });
      expect(timeoutRes.ok).toBe(false);
      expect((timeoutRes as { ok: false; error: any }).error.code).toBe("DEVICE_MISSING");
      expect((timeoutRes as { ok: false; error: any }).error.message).toContain("超时");
      expect(lock.ownerOf(silentPort)).toBeNull();
    } finally {
      await host.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

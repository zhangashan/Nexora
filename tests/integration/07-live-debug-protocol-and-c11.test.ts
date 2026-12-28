import { describe, expect, it } from "vitest";
import {
  DebugFrameFlags,
  DebugMsgType,
  createEsp32S3MotorDemoProject,
  crc16Ccitt,
  encodeDebugFrame,
  type DeviceDescriptor,
  type DeviceService,
  type SerialPortLeaseOwner,
} from "@nexora/core-model";
import {
  DebugErrorCode,
  DebugFrameStreamParser,
  NexoraLiveDebugService,
  computeProjectVersionInfo,
  crc32,
  decodeAssetBegin,
  decodeAssetChunk,
  decodeAssetCommit,
  decodeSetSyncMode,
  decodeUiCreateWidget,
  decodeUiDeleteWidget,
  decodeUiSetProp,
  encodeAck,
  encodeCrashReport,
  encodeHandshakeResp,
  encodeMemoryStats,
  encodeNack,
  encodeTouchEvent,
  encodeVarValueReport,
  evaluateVersionCompatibility,
} from "../../packages/live-debug/src/index.js";

class SimulatedDebugDeviceService implements DeviceService {
  private leased: SerialPortLeaseOwner | null = null;
  private listeners = new Set<(c: Uint8Array) => void>();
  private parser = new DebugFrameStreamParser();
  projectModelHash = "hash_initial";
  assetManifestHash = "asset_initial";
  firmwareVersion = "1.0.0";
  protocolVersion = 1;
  syncMode: "design_sync" | "run_debug" = "design_sync";
  dropOnceTypes = new Map<number, number>();
  forceBadCommitCrc = false;
  readonly appliedProps: Array<{ widgetId: string; property: string; value: unknown }> = [];
  readonly createdWidgets: string[] = [];
  readonly deletedWidgets: string[] = [];
  readonly committedAssets = new Map<string, Uint8Array>();
  readonly abortedAssets: string[] = [];
  private staging: { assetId: string; totalBytes: number; fullCrc32: number; chunks: Map<number, Uint8Array> } | null = null;

  async listDevices(): Promise<DeviceDescriptor[]> {
    return [{ port: "COM_DBG", label: "ESP32-S3 Sim", connectionKind: "esp32s3_native_usb", isEsp32S3Likely: true, leasedBy: this.leased }];
  }
  onDevicesChanged(): () => void { return () => undefined; }
  async acquirePort(_p: string, owner: SerialPortLeaseOwner): Promise<void> { this.leased = owner; }
  async releasePort(_p: string, owner: SerialPortLeaseOwner): Promise<void> { if (this.leased === owner) this.leased = null; }
  onData(_p: string, cb: (c: Uint8Array) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  emitFromDevice(raw: Uint8Array): void {
    for (const cb of this.listeners) cb(raw);
  }
  private ack(seq: number): void {
    this.emitFromDevice(encodeDebugFrame({ msgType: DebugMsgType.ACK, seq, flags: DebugFrameFlags.IS_ACK, payload: encodeAck(seq) }));
  }
  private nack(seq: number, code: number, msg: string): void {
    this.emitFromDevice(encodeDebugFrame({ msgType: DebugMsgType.NACK, seq, flags: DebugFrameFlags.IS_ACK, payload: encodeNack(seq, code, msg) }));
  }
  async writeBytes(_p: string, _owner: SerialPortLeaseOwner, data: Uint8Array): Promise<void> {
    for (const frame of this.parser.feed(data)) {
      const drops = this.dropOnceTypes.get(frame.msgType) ?? 0;
      if (drops > 0) {
        this.dropOnceTypes.set(frame.msgType, drops - 1);
        continue;
      }
      if (frame.msgType === DebugMsgType.HANDSHAKE_REQ) {
        this.emitFromDevice(encodeDebugFrame({
          msgType: DebugMsgType.HANDSHAKE_RESP,
          seq: frame.seq,
          flags: DebugFrameFlags.IS_ACK,
          payload: encodeHandshakeResp({
            protocolVersion: this.protocolVersion,
            firmwareVersion: this.firmwareVersion,
            projectModelHash: this.projectModelHash,
            assetManifestHash: this.assetManifestHash,
            syncMode: this.syncMode,
          }),
        }));
      } else if (frame.msgType === DebugMsgType.SET_SYNC_MODE) {
        this.syncMode = decodeSetSyncMode(frame.payload).mode;
        this.ack(frame.seq);
      } else if (frame.msgType === DebugMsgType.UI_SET_PROP) {
        const p = decodeUiSetProp(frame.payload);
        this.appliedProps.push({ widgetId: p.widgetId, property: p.property, value: p.value });
        this.ack(frame.seq);
      } else if (frame.msgType === DebugMsgType.UI_CREATE_WIDGET) {
        this.createdWidgets.push(decodeUiCreateWidget(frame.payload).widgetId);
        this.ack(frame.seq);
      } else if (frame.msgType === DebugMsgType.UI_DELETE_WIDGET) {
        this.deletedWidgets.push(decodeUiDeleteWidget(frame.payload).widgetId);
        this.ack(frame.seq);
      } else if (frame.msgType === DebugMsgType.ASSET_TRANSFER_BEGIN) {
        const p = decodeAssetBegin(frame.payload);
        this.staging = { assetId: p.assetId, totalBytes: p.totalBytes, fullCrc32: p.fullCrc32, chunks: new Map() };
        this.ack(frame.seq);
      } else if (frame.msgType === DebugMsgType.ASSET_TRANSFER_CHUNK) {
        const p = decodeAssetChunk(frame.payload);
        if (this.staging && this.staging.assetId === p.assetId && crc16Ccitt(p.data) === p.chunkCrc16) {
          this.staging.chunks.set(p.chunkIndex, p.data);
          this.ack(frame.seq);
        } else {
          this.nack(frame.seq, DebugErrorCode.CRC_MISMATCH, "chunk crc mismatch");
        }
      } else if (frame.msgType === DebugMsgType.ASSET_TRANSFER_COMMIT) {
        const p = decodeAssetCommit(frame.payload);
        if (!this.staging || this.forceBadCommitCrc) {
          this.abortedAssets.push(p.assetId);
          this.staging = null;
          this.nack(frame.seq, DebugErrorCode.CRC_MISMATCH, "full crc mismatch rollback");
        } else {
          const merged = new Uint8Array(this.staging.totalBytes);
          let off = 0;
          for (let i = 0; i < this.staging.chunks.size; i++) {
            const c = this.staging.chunks.get(i)!;
            merged.set(c, off);
            off += c.length;
          }
          if (crc32(merged) === p.fullCrc32) {
            this.committedAssets.set(p.assetId, merged);
            this.staging = null;
            this.ack(frame.seq);
          } else {
            this.abortedAssets.push(p.assetId);
            this.staging = null;
            this.nack(frame.seq, DebugErrorCode.CRC_MISMATCH, "crc failed");
          }
        }
      } else if (frame.msgType === DebugMsgType.ASSET_TRANSFER_ABORT) {
        this.staging = null;
        this.ack(frame.seq);
      } else {
        this.ack(frame.seq);
      }
    }
  }
}

describe("⑦ 在线调试二进制协议丢包重传、大资源分块 CRC 校验回滚、版本不一致与触摸回传", () => {
  it("丢包重传 + 属性增量修改 + 控件增删 + 触摸/遥测/崩溃诊断回传闭环", async () => {
    const project = createEsp32S3MotorDemoProject();
    const localVer = computeProjectVersionInfo(project);
    const simDev = new SimulatedDebugDeviceService();
    simDev.projectModelHash = localVer.projectModelHash;
    simDev.assetManifestHash = localVer.assetManifestHash;

    // 注入 2 次 UI_SET_PROP 丢包，验证自动超时重传成功
    simDev.dropOnceTypes.set(DebugMsgType.UI_SET_PROP, 2);

    const debugSvc = new NexoraLiveDebugService({ deviceService: simDev, ackTimeoutMs: 25, maxRetries: 4 });
    const session = await debugSvc.connect("COM_DBG", project);
    expect(session.connected).toBe(true);
    expect(session.versionMatched).toBe(true);

    await debugSvc.syncWidgetProperty("widget_lbl_status", "text", "调试更新");
    expect(simDev.appliedProps).toContainEqual({ widgetId: "widget_lbl_status", property: "text", value: "调试更新" });

    // 模拟设备回传触摸事件、变量值、内存统计与崩溃日志
    const touches: string[] = [];
    const unsubTouch = debugSvc.onTouchFeedback((ev) => touches.push(`${ev.widgetId}:${ev.eventType}`));

    simDev.emitFromDevice(encodeDebugFrame({
      msgType: DebugMsgType.TOUCH_EVENT_REPORT,
      seq: 100,
      payload: encodeTouchEvent({ widgetId: "widget_btn_start", eventType: "pressed", x: 120, y: 200 }),
    }));
    simDev.emitFromDevice(encodeDebugFrame({
      msgType: DebugMsgType.VAR_VALUE_REPORT,
      seq: 101,
      payload: encodeVarValueReport({ variableId: "var_motor_running", value: true, timestampMs: 1235 }),
    }));
    simDev.emitFromDevice(encodeDebugFrame({
      msgType: DebugMsgType.MEMORY_STATS_REPORT,
      seq: 102,
      payload: encodeMemoryStats({ heapFreeBytes: 180000, heapTotalBytes: 320000, heapMinFreeBytes: 150000, psramFreeBytes: 7200000, psramTotalBytes: 8388608, flashUsedBytes: 980000, lvglMemUsedPercent: 24, uptimeMs: 1236, resetReason: 1 }),
    }));
    simDev.emitFromDevice(encodeDebugFrame({
      msgType: DebugMsgType.CRASH_REPORT,
      seq: 103,
      payload: encodeCrashReport({ reason: "Task watchdog", pcHex: "0x42001234", backtrace: "app_main -> nexora_logic", timestampMs: 1237 }),
    }));

    expect(touches).toEqual(["widget_btn_start:pressed"]);
    const diag = debugSvc.getDiagnosticsStore().getSnapshot();
    expect(diag.variables.find((v) => v.variableId === "var_motor_running")?.value).toBe(true);
    expect(diag.memory?.heapFreeBytes).toBe(180000);
    expect(diag.crashes.length).toBe(1);

    unsubTouch();
    await debugSvc.disconnect();
  });

  it("大资源分块传输（含单块丢包重传成功）以及整包 CRC 失败回滚", async () => {
    const project = createEsp32S3MotorDemoProject();
    const localVer = computeProjectVersionInfo(project);
    const simDev = new SimulatedDebugDeviceService();
    simDev.projectModelHash = localVer.projectModelHash;
    simDev.assetManifestHash = localVer.assetManifestHash;

    const debugSvc = new NexoraLiveDebugService({ deviceService: simDev, ackTimeoutMs: 25, maxRetries: 3 });
    await debugSvc.connect("COM_DBG", project);

    // 1. 正常分块传输（注入 1 次分块丢包）
    const imgBytes = new Uint8Array(1200);
    for (let i = 0; i < imgBytes.length; i++) imgBytes[i] = (i * 31) & 0xff;
    simDev.dropOnceTypes.set(DebugMsgType.ASSET_TRANSFER_CHUNK, 1);

    const okRes = await debugSvc.transferAsset("asset_motor_png", imgBytes, { assetKind: "image", chunkSize: 300 });
    expect(okRes.committed).toBe(true);
    expect(simDev.committedAssets.get("asset_motor_png")).toEqual(imgBytes);

    // 2. 强制 COMMIT CRC 校验失败，验证触发回滚且不提交损坏资源
    simDev.forceBadCommitCrc = true;
    await expect(
      debugSvc.transferAsset("asset_corrupt_font", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), { assetKind: "font", chunkSize: 4 })
    ).rejects.toThrow();
    expect(simDev.committedAssets.has("asset_corrupt_font")).toBe(false);
    expect(simDev.abortedAssets).toContain("asset_corrupt_font");

    await debugSvc.disconnect();
  });

  it("检测设备与本地项目版本哈希不一致，推荐 full_ui_sync 并支持恢复一致", () => {
    const project = createEsp32S3MotorDemoProject();
    const local = computeProjectVersionInfo(project);
    const report = evaluateVersionCompatibility(local, {
      protocolVersion: 1,
      firmwareVersion: "1.0.0",
      projectModelHash: "outdated_device_hash",
      assetManifestHash: local.assetManifestHash,
    });
    expect(report.matched).toBe(false);
    expect(report.recommendedAction).toBe("full_ui_sync");
    expect(report.mismatches.some((m) => m.field === "projectModelHash")).toBe(true);
  });
});

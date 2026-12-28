import { describe, expect, it } from "vitest";
import {
  createEsp32S3MotorDemoProject,
  type DeviceDescriptor,
  type DeviceService,
  type SerialPortLeaseOwner,
  type VariableId,
  type WidgetId,
} from "@nexora/core-model";
import {
  DebugErrorCode,
  DebugFrameFlags,
  DebugFrameStreamParser,
  DebugMsgType,
  NEXORA_PROTO_VERSION,
  NexoraLiveDebugService,
  StubOpenOcdAdapter,
  computeProjectVersionInfo,
  crc16Ccitt,
  crc32,
  decodeAssetBegin,
  decodeAssetChunk,
  decodeAssetCommit,
  decodeSetSyncMode,
  decodeUiCreateWidget,
  decodeUiDeleteWidget,
  decodeUiSetProp,
  describeResetReason,
  encodeAck,
  encodeCrashReport,
  encodeDebugFrame,
  encodeHandshakeResp,
  encodeMemoryStats,
  encodeNack,
  encodeTouchEvent,
  encodeVarValueReport,
  evaluateVersionCompatibility,
} from "../src/index.js";

/**
 * 内存仿真虚拟 ESP32-S3 设备端，实现 DeviceService 接口，供无硬件端到端协议测试。
 */
class MockDebugDeviceHarness implements DeviceService {
  private readonly rxListeners = new Map<string, Set<(chunk: Uint8Array) => void>>();
  private readonly parser = new DebugFrameStreamParser();
  private leasedOwner: SerialPortLeaseOwner | null = null;

  firmwareVersion = "1.0.0";
  projectModelHash = "";
  assetManifestHash = "";
  protocolVersion = NEXORA_PROTO_VERSION;
  syncMode: "design_sync" | "normal_run" = "normal_run";

  /** 测试钩子：丢弃前 N 次收到的指定命令帧以测试超时重传 */
  dropCountByMsgType = new Map<number, number>();
  /** 测试钩子：在指定资源块序号上返回一次 CRC 错误 NACK */
  failAssetChunkOnce = new Set<number>();
  /** 测试钩子：提交资源时强制返回 CRC 失败 NACK */
  forceCommitFail = false;

  readonly appliedProps: Array<{ widgetId: string; property: string; value: unknown }> = [];
  readonly createdWidgets: string[] = [];
  readonly deletedWidgets: string[] = [];
  readonly committedAssets = new Map<string, Uint8Array>();
  readonly abortedAssets: string[] = [];

  private stagingAsset: {
    assetId: string;
    totalBytes: number;
    totalChunks: number;
    fullCrc32: number;
    chunks: Map<number, Uint8Array>;
  } | null = null;

  async listDevices(): Promise<DeviceDescriptor[]> {
    return [
      {
        port: "COM_SIM",
        label: "COM_SIM (ESP32-S3 Sim)",
        connectionKind: "esp32s3_native_usb",
        isEsp32S3Likely: true,
        leasedBy: this.leasedOwner,
      },
    ];
  }

  onDevicesChanged(): () => void {
    return () => undefined;
  }

  async acquirePort(_port: string, owner: SerialPortLeaseOwner, _baudRate: number): Promise<void> {
    if (this.leasedOwner && this.leasedOwner !== owner) {
      throw new Error("port busy");
    }
    this.leasedOwner = owner;
  }

  async releasePort(_port: string, owner: SerialPortLeaseOwner): Promise<void> {
    if (this.leasedOwner === owner) {
      this.leasedOwner = null;
    }
  }

  onData(port: string, listener: (chunk: Uint8Array) => void): () => void {
    let set = this.rxListeners.get(port);
    if (!set) {
      set = new Set();
      this.rxListeners.set(port, set);
    }
    set.add(listener);
    return () => set?.delete(listener);
  }

  emitDeviceFrame(port: string, rawFrame: Uint8Array): void {
    const set = this.rxListeners.get(port);
    if (!set) return;
    for (const cb of set) {
      cb(rawFrame);
    }
  }

  async writeBytes(port: string, _owner: SerialPortLeaseOwner, data: Uint8Array): Promise<void> {
    const frames = this.parser.feed(data);
    for (const frame of frames) {
      const remainingDrops = this.dropCountByMsgType.get(frame.msgType) ?? 0;
      if (remainingDrops > 0) {
        this.dropCountByMsgType.set(frame.msgType, remainingDrops - 1);
        continue;
      }

      if (frame.msgType === DebugMsgType.HANDSHAKE_REQ) {
        const resp = encodeDebugFrame({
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
        });
        this.emitDeviceFrame(port, resp);
        continue;
      }

      if (frame.msgType === DebugMsgType.SET_SYNC_MODE) {
        const p = decodeSetSyncMode(frame.payload);
        this.syncMode = p.mode;
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.UI_SET_PROP) {
        const p = decodeUiSetProp(frame.payload);
        this.appliedProps.push({ widgetId: p.widgetId, property: p.property, value: p.value });
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.UI_CREATE_WIDGET) {
        const p = decodeUiCreateWidget(frame.payload);
        this.createdWidgets.push(p.widgetId);
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.UI_DELETE_WIDGET) {
        const p = decodeUiDeleteWidget(frame.payload);
        this.deletedWidgets.push(p.widgetId);
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.ASSET_TRANSFER_BEGIN) {
        const p = decodeAssetBegin(frame.payload);
        this.stagingAsset = {
          assetId: p.assetId,
          totalBytes: p.totalBytes,
          totalChunks: p.totalChunks,
          fullCrc32: p.fullCrc32,
          chunks: new Map(),
        };
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.ASSET_TRANSFER_CHUNK) {
        const p = decodeAssetChunk(frame.payload);
        if (this.failAssetChunkOnce.has(p.chunkIndex)) {
          this.failAssetChunkOnce.delete(p.chunkIndex);
          this.sendNack(port, frame.seq, DebugErrorCode.ASSET_CRC_MISMATCH, "模拟分块 CRC 失败");
          continue;
        }
        const calc = crc16Ccitt(p.data);
        if (calc !== p.chunkCrc16) {
          this.sendNack(port, frame.seq, DebugErrorCode.ASSET_CRC_MISMATCH, "分块 CRC16 不一致");
          continue;
        }
        this.stagingAsset?.chunks.set(p.chunkIndex, p.data);
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.ASSET_TRANSFER_COMMIT) {
        const p = decodeAssetCommit(frame.payload);
        if (this.forceCommitFail || !this.stagingAsset || this.stagingAsset.assetId !== p.assetId) {
          this.stagingAsset = null;
          this.sendNack(port, frame.seq, DebugErrorCode.ASSET_CRC_MISMATCH, "整包校验失败，已回滚");
          continue;
        }
        const merged = new Uint8Array(this.stagingAsset.totalBytes);
        let offset = 0;
        for (let i = 0; i < this.stagingAsset.totalChunks; i++) {
          const chunk = this.stagingAsset.chunks.get(i)!;
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        if (crc32(merged) !== p.fullCrc32) {
          this.stagingAsset = null;
          this.sendNack(port, frame.seq, DebugErrorCode.ASSET_CRC_MISMATCH, "整包 CRC32 不一致");
          continue;
        }
        this.committedAssets.set(p.assetId, merged);
        this.stagingAsset = null;
        this.sendAck(port, frame.seq);
        continue;
      }

      if (frame.msgType === DebugMsgType.ASSET_TRANSFER_ABORT) {
        this.abortedAssets.push(this.stagingAsset?.assetId ?? "unknown");
        this.stagingAsset = null;
        continue;
      }

      // 其余需要 ACK 的帧默认回 ACK
      if ((frame.flags & DebugFrameFlags.ACK_REQ) !== 0) {
        this.sendAck(port, frame.seq);
      }
    }
  }

  private sendAck(port: string, seq: number): void {
    const ack = encodeDebugFrame({
      msgType: DebugMsgType.ACK,
      seq,
      flags: DebugFrameFlags.IS_ACK,
      payload: encodeAck(seq, DebugErrorCode.OK),
    });
    this.emitDeviceFrame(port, ack);
  }

  private sendNack(port: string, seq: number, code: number, msg: string): void {
    const nack = encodeDebugFrame({
      msgType: DebugMsgType.NACK,
      seq,
      flags: DebugFrameFlags.IS_ACK | DebugFrameFlags.ERROR,
      payload: encodeNack(seq, code, msg),
    });
    this.emitDeviceFrame(port, nack);
  }
}

describe("@nexora/live-debug", () => {
  describe("二进制帧流式解析（粘包、半包、脏字节与 CRC 校验）", () => {
    it("正确解析粘包、逐字节半包、脏前缀恢复与损坏 CRC 帧过滤", () => {
      const f1 = encodeDebugFrame({
        msgType: DebugMsgType.HEARTBEAT,
        seq: 1,
        flags: DebugFrameFlags.NONE,
        payload: new Uint8Array([0x11, 0x22]),
      });
      const f2 = encodeDebugFrame({
        msgType: DebugMsgType.UI_SET_PROP,
        seq: 2,
        flags: DebugFrameFlags.ACK_REQ,
        payload: new Uint8Array([0x33, 0x44, 0x55]),
      });

      // 构造损坏 CRC 的假帧
      const corrupted = new Uint8Array(f1);
      corrupted[corrupted.length - 1] ^= 0xff;

      // 拼接：脏字节 + 损坏帧 + 正常帧1 + 正常帧2（粘包）
      const noise = new Uint8Array([0x00, 0x99, 0xaa, 0x01]);
      const stream = new Uint8Array(
        noise.length + corrupted.length + f1.length + f2.length
      );
      let off = 0;
      stream.set(noise, off); off += noise.length;
      stream.set(corrupted, off); off += corrupted.length;
      stream.set(f1, off); off += f1.length;
      stream.set(f2, off);

      const parser = new DebugFrameStreamParser();
      const errors: string[] = [];
      const decoded = [];

      // 按 3 字节分片喂入模拟半包
      for (let i = 0; i < stream.length; i += 3) {
        decoded.push(
          ...parser.feed(stream.subarray(i, Math.min(stream.length, i + 3)), (e) =>
            errors.push(e.reason)
          )
        );
      }

      expect(decoded).toHaveLength(2);
      expect(decoded[0].msgType).toBe(DebugMsgType.HEARTBEAT);
      expect(decoded[0].seq).toBe(1);
      expect(decoded[1].msgType).toBe(DebugMsgType.UI_SET_PROP);
      expect(decoded[1].seq).toBe(2);
      expect(errors).toContain("bad_crc");
      expect(parser.getStats().framesDecoded).toBe(2);
      expect(parser.getStats().crcErrors).toBe(1);
    });

    it("验证与 C 端对齐的黄金二进制帧向量（HEARTBEAT seq=1 payload='OK'）", () => {
      const frame = encodeDebugFrame({
        version: 0x01,
        flags: 0x01,
        msgType: 0x0001,
        seq: 0x0001,
        payload: new Uint8Array([0x4f, 0x4b]), // "OK"
      });
      // Header: AA 55 | 01 | 01 | 01 00 | 01 00 | 02 00 | 4F 4B | CRC16 LE
      expect(Array.from(frame.slice(0, 12))).toEqual([
        0xaa, 0x55, 0x01, 0x01, 0x01, 0x00, 0x01, 0x00, 0x02, 0x00, 0x4f, 0x4b,
      ]);
      const expectedCrc = crc16Ccitt(frame, 2, 10);
      expect(frame[12]).toBe(expectedCrc & 0xff);
      expect(frame[13]).toBe((expectedCrc >> 8) & 0xff);
    });
  });

  describe("可靠传输、丢包重传、UI 同步与模式切换", () => {
    it("丢包时自动超时重传成功，并支持属性增量更新、控件增删与设计/运行模式切换", async () => {
      const project = createEsp32S3MotorDemoProject();
      const localVer = computeProjectVersionInfo(project, "1.0.0");

      const harness = new MockDebugDeviceHarness();
      harness.firmwareVersion = "1.0.0";
      harness.projectModelHash = localVer.projectModelHash;
      harness.assetManifestHash = localVer.assetManifestHash;

      // 模拟前 2 次 UI_SET_PROP 丢包
      harness.dropCountByMsgType.set(DebugMsgType.UI_SET_PROP, 2);

      const live = new NexoraLiveDebugService({
        deviceService: harness,
        ackTimeoutMs: 40,
        maxRetries: 3,
        expectedFirmwareVersion: "1.0.0",
      });

      const state = await live.connect("COM_SIM", project);
      expect(state.connected).toBe(true);
      expect(state.versionMatched).toBe(true);
      expect(state.syncMode).toBe("normal_run");

      await live.setSyncMode("design_sync");
      expect(live.getSessionState().syncMode).toBe("design_sync");
      expect(harness.syncMode).toBe("design_sync");

      await live.syncWidgetProperty("widget_btn_start" as WidgetId, "text", "启动电机");
      expect(live.getRetransmitCount()).toBe(2);
      expect(harness.appliedProps[0]).toEqual({
        widgetId: "widget_btn_start",
        property: "text",
        value: "启动电机",
      });

      await live.createWidget("page_main", {
        id: "widget_badge_rpm" as WidgetId,
        type: "label",
        props: { text: "0 RPM" },
      });
      await live.deleteWidget("widget_badge_rpm" as WidgetId);
      expect(harness.createdWidgets).toContain("widget_badge_rpm");
      expect(harness.deletedWidgets).toContain("widget_badge_rpm");

      await live.setSyncMode("normal_run");
      expect(harness.syncMode).toBe("normal_run");

      await live.disconnect();
    });
  });

  describe("大资源分块传输、单块重传与原子切换/失败回滚", () => {
    it("分块传输成功（含单块失败自动重传）并完成整包 CRC32 校验切换", async () => {
      const project = createEsp32S3MotorDemoProject();
      const localVer = computeProjectVersionInfo(project);
      const harness = new MockDebugDeviceHarness();
      harness.projectModelHash = localVer.projectModelHash;
      harness.assetManifestHash = localVer.assetManifestHash;
      // 模拟第 2 块首次失败触发重传
      harness.failAssetChunkOnce.add(2);

      const live = new NexoraLiveDebugService({
        deviceService: harness,
        ackTimeoutMs: 50,
        maxRetries: 2,
      });
      await live.connect("COM_SIM", project);

      const assetBytes = new Uint8Array(400);
      for (let i = 0; i < assetBytes.length; i++) assetBytes[i] = (i * 37) & 0xff;

      const progresses: number[] = [];
      const res = await live.transferAsset("asset_logo_png", assetBytes, {
        assetKind: "image",
        chunkSize: 100,
        onProgress: (p) => progresses.push(p.percent),
      });

      expect(res.committed).toBe(true);
      expect(res.totalChunks).toBe(4);
      expect(res.retriedChunks).toBe(1);
      expect(progresses).toEqual([25, 50, 75, 100]);
      expect(harness.committedAssets.get("asset_logo_png")).toEqual(assetBytes);

      // 模拟后续更新提交校验失败时回滚，旧资源保持完整不被破坏
      harness.forceCommitFail = true;
      const newBytes = new Uint8Array(128).fill(0xab);
      await expect(
        live.transferAsset("asset_logo_png", newBytes, { chunkSize: 64 })
      ).rejects.toThrow();
      expect(harness.committedAssets.get("asset_logo_png")).toEqual(assetBytes);
      expect(harness.abortedAssets.length).toBeGreaterThanOrEqual(1);

      await live.disconnect();
    });
  });

  describe("版本核对不一致恢复策略", () => {
    it("检测到模型哈希不一致时推荐 full_ui_sync，执行全量同步后恢复一致", async () => {
      const project = createEsp32S3MotorDemoProject();
      const localVer = computeProjectVersionInfo(project, "1.0.0");

      const reportMismatch = evaluateVersionCompatibility(localVer, {
        protocolVersion: NEXORA_PROTO_VERSION,
        firmwareVersion: "1.0.0",
        projectModelHash: "deadbeef",
        assetManifestHash: localVer.assetManifestHash,
      });
      expect(reportMismatch.matched).toBe(false);
      expect(reportMismatch.recommendedAction).toBe("full_ui_sync");

      const reportFwMismatch = evaluateVersionCompatibility(localVer, {
        protocolVersion: NEXORA_PROTO_VERSION,
        firmwareVersion: "0.9.0",
        projectModelHash: localVer.projectModelHash,
        assetManifestHash: localVer.assetManifestHash,
      });
      expect(reportFwMismatch.recommendedAction).toBe("reflash_firmware");

      const harness = new MockDebugDeviceHarness();
      harness.firmwareVersion = "1.0.0";
      harness.projectModelHash = "old_hash_1234";
      harness.assetManifestHash = localVer.assetManifestHash;

      const live = new NexoraLiveDebugService({
        deviceService: harness,
        expectedFirmwareVersion: "1.0.0",
      });

      const state = await live.connect("COM_SIM", project);
      expect(state.versionMatched).toBe(false);
      expect(live.getLastVersionReport()?.recommendedAction).toBe("full_ui_sync");

      await live.fullSyncUi(project);
      expect(live.getSessionState().versionMatched).toBe(true);
      expect(harness.createdWidgets.length).toBeGreaterThan(0);

      await live.disconnect();
    });
  });

  describe("真实触摸回传、运行诊断与 JTAG 接口预留", () => {
    it("解析触摸事件、变量上报、内存遥测与崩溃报告并更新诊断仓库", async () => {
      const project = createEsp32S3MotorDemoProject();
      const localVer = computeProjectVersionInfo(project);
      const harness = new MockDebugDeviceHarness();
      harness.projectModelHash = localVer.projectModelHash;
      harness.assetManifestHash = localVer.assetManifestHash;

      const live = new NexoraLiveDebugService({ deviceService: harness });
      await live.connect("COM_SIM", project);

      const touches: Array<{ widgetId: string; eventType: string; value?: number }> = [];
      const vars: Array<{ variableId: string; value: unknown }> = [];
      live.onTouchFeedback((ev) => touches.push(ev));
      live.onVariableReport((ev) => vars.push({ variableId: ev.variableId, value: ev.value }));

      // 模拟设备端回传触摸事件
      harness.emitDeviceFrame(
        "COM_SIM",
        encodeDebugFrame({
          msgType: DebugMsgType.TOUCH_EVENT_REPORT,
          seq: 100,
          payload: encodeTouchEvent({
            widgetId: "widget_btn_start",
            eventType: "pressed",
            x: 120,
            y: 160,
            value: 1,
            timestampMs: 54321,
          }),
        })
      );

      // 模拟设备端回传变量值
      harness.emitDeviceFrame(
        "COM_SIM",
        encodeDebugFrame({
          msgType: DebugMsgType.VAR_VALUE_REPORT,
          seq: 101,
          payload: encodeVarValueReport({
            variableId: "var_motor_running" as VariableId,
            value: true,
            timestampMs: 54330,
          }),
        })
      );

      // 模拟内存遥测与崩溃报告
      harness.emitDeviceFrame(
        "COM_SIM",
        encodeDebugFrame({
          msgType: DebugMsgType.MEMORY_STATS_REPORT,
          seq: 102,
          payload: encodeMemoryStats({
            heapFreeBytes: 180000,
            heapTotalBytes: 320000,
            heapMinFreeBytes: 150000,
            psramFreeBytes: 7_500_000,
            psramTotalBytes: 8_388_608,
            flashUsedBytes: 1_200_000,
            flashTotalBytes: 16_777_216,
            taskCount: 8,
            timerCount: 3,
            uptimeMs: 60000,
            resetReason: 4, // ESP_RST_PANIC
          }),
        })
      );

      harness.emitDeviceFrame(
        "COM_SIM",
        encodeDebugFrame({
          msgType: DebugMsgType.CRASH_REPORT,
          seq: 103,
          payload: encodeCrashReport({
            resetReason: 4,
            exceptionCode: 28,
            pc: 0x42001234,
            backtrace: "0x42001234:0x3fc91000 0x42005678:0x3fc91020",
          }),
        })
      );

      expect(touches).toHaveLength(1);
      expect(touches[0].widgetId).toBe("widget_btn_start");
      expect(touches[0].eventType).toBe("pressed");
      expect(vars).toEqual([{ variableId: "var_motor_running", value: true }]);

      const diag = live.getDiagnosticsStore().getSnapshot();
      expect(diag.memory?.psramTotalBytes).toBe(8_388_608);
      expect(diag.resetReasonLabel).toContain("ESP_RST_PANIC");
      expect(describeResetReason(1)).toContain("ESP_RST_POWERON");
      expect(diag.crashes).toHaveLength(1);
      expect(diag.crashes[0].pc).toBe(0x42001234);

      // JTAG 预留接口能力区分：原生 USB vs CH343P UART
      const jtagAdapter = new StubOpenOcdAdapter();
      const capNative = await jtagAdapter.probeCapability("esp32s3_native_usb");
      const capUart = await jtagAdapter.probeCapability("ch343p_uart");
      expect(capNative.interfaceKind).toBe("esp32s3_builtin_usb_jtag");
      expect(capUart.interfaceKind).toBe("uart_only");
      const jtagSession = jtagAdapter.createSession();
      await expect(jtagSession.start({ chip: "esp32s3", elfPath: "build/app.elf" })).rejects.toThrow();

      await live.disconnect();
    });
  });
});

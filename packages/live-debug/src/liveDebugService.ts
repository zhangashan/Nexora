import type {
  AssetId,
  DebugFrame,
  DebugSessionState,
  DecodedDebugFrame,
  DeviceService,
  LiveDebugService,
  NexoraProject,
  PageId,
  PeripheralId,
  UiWidget,
  VariableId,
  WidgetId,
} from "@nexora/core-model";
import { RuntimeDiagnosticsStore } from "./diagnostics.js";
import {
  DebugErrorCode,
  DebugFrameFlags,
  DebugMsgType,
  NEXORA_PROTO_VERSION,
  crc16Ccitt,
  crc32,
  decodeCrashReport,
  decodeHandshakeResp,
  decodeMemoryStats,
  decodeTouchEvent,
  decodeVarValueReport,
  encodeAssetAbort,
  encodeAssetBegin,
  encodeAssetChunk,
  encodeAssetCommit,
  encodeHandshakeReq,
  encodeSetSyncMode,
  encodeUiCreateWidget,
  encodeUiDeleteWidget,
  encodeUiSetProp,
  encodeUiSwitchPage,
  encodeVarSetValue,
  encodeVarSubscribe,
  type AssetKind,
  type CrashReportPayload,
  type MemoryStatsPayload,
  type TouchEventPayload,
} from "./protocol.js";
import {
  ReliableFrameChannel,
  type FailedCommandRecord,
} from "./reliability.js";
import {
  computeProjectVersionInfo,
  evaluateVersionCompatibility,
  type VersionCompatibilityReport,
} from "./versioning.js";

export interface LiveDebugServiceOptions {
  deviceService: DeviceService;
  baudRate?: number;
  ackTimeoutMs?: number;
  maxRetries?: number;
  expectedFirmwareVersion?: string;
}

export interface AssetTransferOptions {
  assetKind?: AssetKind;
  chunkSize?: number;
  maxChunkRetries?: number;
  onProgress?: (progress: {
    assetId: AssetId;
    sentChunks: number;
    totalChunks: number;
    percent: number;
  }) => void;
}

export interface AssetTransferResult {
  assetId: AssetId;
  totalBytes: number;
  totalChunks: number;
  fullCrc32: number;
  committed: boolean;
  retriedChunks: number;
}

export interface TouchFeedbackEvent {
  widgetId: WidgetId;
  eventType: string;
  value?: number;
  x?: number;
  y?: number;
  timestampMs?: number;
}

/**
 * Nexora 在线调试与真实屏幕同步核心服务。
 * 严格实现 @nexora/core-model 的 LiveDebugService 契约，并支持：
 * - 版本核对与不一致恢复策略
 * - 属性增量更新、结构增删改、页面切换与全量同步
 * - 图片/字体大资源分块传输、CRC 校验、分块重传与原子切换/失败回滚
 * - 设备真实触摸回传、设计同步/正常运行模式切换与运行诊断聚合
 */
export class NexoraLiveDebugService implements LiveDebugService {
  private readonly deviceService: DeviceService;
  private readonly baudRate: number;
  private readonly ackTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly expectedFirmwareVersion?: string;

  private readonly diagnostics = new RuntimeDiagnosticsStore();
  private channel: ReliableFrameChannel | null = null;
  private offData: (() => void) | null = null;
  private activeProject: NexoraProject | null = null;
  private lastVersionReport: VersionCompatibilityReport | null = null;

  private sessionState: DebugSessionState = {
    connected: false,
    port: null,
    protocolVersion: NEXORA_PROTO_VERSION,
    versionMatched: false,
    syncMode: "normal_run",
  };

  private readonly touchListeners = new Set<(ev: TouchFeedbackEvent) => void>();
  private readonly varListeners = new Set<
    (ev: { variableId: VariableId; value: unknown; timestampMs: number }) => void
  >();
  private readonly peripheralListeners = new Set<
    (ev: { peripheralId: PeripheralId; state: Record<string, unknown> }) => void
  >();
  private readonly memoryListeners = new Set<(stats: MemoryStatsPayload) => void>();
  private readonly crashListeners = new Set<(crash: CrashReportPayload) => void>();
  private readonly sessionListeners = new Set<(state: DebugSessionState) => void>();

  constructor(options: LiveDebugServiceOptions) {
    this.deviceService = options.deviceService;
    this.baudRate = options.baudRate ?? 115200;
    this.ackTimeoutMs = options.ackTimeoutMs ?? 300;
    this.maxRetries = options.maxRetries ?? 3;
    this.expectedFirmwareVersion = options.expectedFirmwareVersion;
  }

  getDiagnosticsStore(): RuntimeDiagnosticsStore {
    return this.diagnostics;
  }

  getLastVersionReport(): VersionCompatibilityReport | null {
    return this.lastVersionReport;
  }

  getFailedCommands(): FailedCommandRecord[] {
    return this.channel?.getFailedCommands() ?? [];
  }

  getRetransmitCount(): number {
    return this.channel?.getRetransmitCount() ?? 0;
  }

  getSessionState(): DebugSessionState {
    return { ...this.sessionState };
  }

  async connect(port: string, project: NexoraProject): Promise<DebugSessionState> {
    if (this.sessionState.connected) {
      await this.disconnect();
    }

    await this.deviceService.acquirePort(port, "live_debug", this.baudRate);
    this.activeProject = project;

    const channel = new ReliableFrameChannel({
      writeBytes: (data) => this.deviceService.writeBytes(port, "live_debug", data),
      ackTimeoutMs: this.ackTimeoutMs,
      maxRetries: this.maxRetries,
      onFrameReceived: (frame) => this.handleAsyncFrame(frame),
      onParseError: (err) => {
        this.diagnostics.recordLog({
          level: "WARN",
          tag: "proto",
          message: `帧解析告警 (${err.reason}): ${err.message}`,
        });
      },
    });
    this.channel = channel;

    this.offData = this.deviceService.onData(port, (chunk) => {
      channel.feedBytes(chunk);
    });

    try {
      const localVer = computeProjectVersionInfo(project, this.expectedFirmwareVersion);
      const resp = await channel.sendReliable({
        msgType: DebugMsgType.HANDSHAKE_REQ,
        payload: encodeHandshakeReq({
          protocolVersion: localVer.protocolVersion,
          projectModelHash: localVer.projectModelHash,
          assetManifestHash: localVer.assetManifestHash,
        }),
      });

      const remote = decodeHandshakeResp(resp.payload);
      const report = evaluateVersionCompatibility(localVer, {
        protocolVersion: remote.protocolVersion,
        firmwareVersion: remote.firmwareVersion,
        projectModelHash: remote.projectModelHash,
        assetManifestHash: remote.assetManifestHash,
      });
      this.lastVersionReport = report;

      this.sessionState = {
        connected: true,
        port,
        protocolVersion: remote.protocolVersion,
        firmwareVersion: remote.firmwareVersion,
        projectModelHash: remote.projectModelHash,
        versionMatched: report.matched,
        syncMode: remote.syncMode,
      };
      this.emitSessionState();
      return this.getSessionState();
    } catch (err) {
      await this.cleanupConnection(port);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    const port = this.sessionState.port;
    await this.cleanupConnection(port);
  }

  /**
   * 断线后恢复会话：重新握手并核对版本，不盲目下发增量更新。
   */
  async reconnectAndVerify(project?: NexoraProject): Promise<{
    state: DebugSessionState;
    versionReport: VersionCompatibilityReport;
  }> {
    const targetPort = this.sessionState.port;
    const targetProject = project ?? this.activeProject;
    if (!targetPort || !targetProject) {
      throw new Error("无历史会话信息，无法执行断线恢复");
    }
    const state = await this.connect(targetPort, targetProject);
    return {
      state,
      versionReport: this.lastVersionReport!,
    };
  }

  async sendFrame(frame: DebugFrame): Promise<DecodedDebugFrame> {
    const ch = this.requireChannel();
    return ch.sendReliable(frame);
  }

  async sendHeartbeat(): Promise<void> {
    const ch = this.requireChannel();
    await ch.sendFireAndForget({
      msgType: DebugMsgType.HEARTBEAT,
      payload: new Uint8Array(0),
    });
  }

  async syncWidgetProperty(
    widgetId: WidgetId,
    property: string,
    value: unknown
  ): Promise<void> {
    const ch = this.requireChannel();
    this.ensureWritableVersion();
    await ch.sendReliable({
      msgType: DebugMsgType.UI_SET_PROP,
      payload: encodeUiSetProp(widgetId, property, value),
    });
    this.diagnostics.recordWidgetState(widgetId, {
      properties: { [property]: value },
    });
  }

  async createWidget(
    parentId: PageId | WidgetId,
    widget: Pick<UiWidget, "id" | "type" | "props"> & { index?: number }
  ): Promise<void> {
    const ch = this.requireChannel();
    this.ensureWritableVersion();
    await ch.sendReliable({
      msgType: DebugMsgType.UI_CREATE_WIDGET,
      payload: encodeUiCreateWidget({
        parentId,
        widgetId: widget.id,
        widgetType: widget.type,
        index: widget.index ?? 0,
        propsJson: JSON.stringify(widget.props ?? {}),
      }),
    });
    this.diagnostics.recordWidgetState(widget.id, {
      properties: { ...(widget.props ?? {}) },
    });
  }

  async deleteWidget(widgetId: WidgetId): Promise<void> {
    const ch = this.requireChannel();
    this.ensureWritableVersion();
    await ch.sendReliable({
      msgType: DebugMsgType.UI_DELETE_WIDGET,
      payload: encodeUiDeleteWidget(widgetId),
    });
  }

  async switchPage(pageId: PageId): Promise<void> {
    const ch = this.requireChannel();
    this.ensureWritableVersion();
    await ch.sendReliable({
      msgType: DebugMsgType.UI_SWITCH_PAGE,
      payload: encodeUiSwitchPage(pageId),
    });
  }

  /**
   * 当检测到模型版本不一致时，可执行全量 UI 同步以对齐设备端界面。
   */
  async fullSyncUi(project: NexoraProject): Promise<void> {
    const ch = this.requireChannel();
    await ch.sendReliable({
      msgType: DebugMsgType.UI_FULL_SYNC_BEGIN,
      payload: new Uint8Array(0),
    });

    for (const page of project.ui.pages) {
      await ch.sendReliable({
        msgType: DebugMsgType.UI_SWITCH_PAGE,
        payload: encodeUiSwitchPage(page.id),
      });
      for (let i = 0; i < page.widgets.length; i++) {
        const w = page.widgets[i];
        await ch.sendReliable({
          msgType: DebugMsgType.UI_CREATE_WIDGET,
          payload: encodeUiCreateWidget({
            parentId: page.id,
            widgetId: w.id,
            widgetType: w.type,
            index: i,
            propsJson: JSON.stringify({
              x: w.x,
              y: w.y,
              width: w.width,
              height: w.height,
              ...(w.props ?? {}),
            }),
          }),
        });
      }
    }

    await ch.sendReliable({
      msgType: DebugMsgType.UI_FULL_SYNC_END,
      payload: new Uint8Array(0),
    });

    const localVer = computeProjectVersionInfo(project, this.expectedFirmwareVersion);
    this.sessionState = {
      ...this.sessionState,
      projectModelHash: localVer.projectModelHash,
      versionMatched: true,
    };
    this.lastVersionReport = {
      matched: true,
      mismatches: [],
      recommendedAction: "none",
      summary: "已完成全量 UI 同步，设备端与本地模型一致。",
    };
    this.emitSessionState();
  }

  /**
   * 图片/字体等大资源分块传输：
   * 1. 发送 BEGIN（总长度、总块数、整包 CRC32）
   * 2. 逐块发送 CHUNK（块序号 + 单块 CRC16 + 数据），支持单块失败重传
   * 3. 发送 COMMIT 触发设备端整包校验与原子缓存切换；若失败发送 ABORT 回滚不影响当前界面
   */
  async transferAsset(
    assetId: AssetId,
    data: Uint8Array,
    options?: AssetTransferOptions
  ): Promise<AssetTransferResult> {
    const ch = this.requireChannel();
    const assetKind = options?.assetKind ?? "image";
    const chunkSize = Math.max(32, Math.min(options?.chunkSize ?? 512, 2048));
    const maxChunkRetries = options?.maxChunkRetries ?? 3;
    const totalBytes = data.byteLength;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
    const fullCrc32 = crc32(data);

    await ch.sendReliable({
      msgType: DebugMsgType.ASSET_TRANSFER_BEGIN,
      payload: encodeAssetBegin({
        assetId,
        assetKind,
        totalBytes,
        totalChunks,
        chunkSize,
        fullCrc32,
      }),
    });

    let retriedChunks = 0;

    try {
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const start = chunkIndex * chunkSize;
        const chunkData = data.subarray(start, Math.min(totalBytes, start + chunkSize));
        const chunkCrc16 = crc16Ccitt(chunkData);

        let chunkOk = false;
        let lastErr: Error | null = null;
        for (let attempt = 1; attempt <= maxChunkRetries + 1; attempt++) {
          if (attempt > 1) {
            retriedChunks += 1;
          }
          try {
            await ch.sendReliable({
              msgType: DebugMsgType.ASSET_TRANSFER_CHUNK,
              payload: encodeAssetChunk({
                assetId,
                chunkIndex,
                chunkCrc16,
                data: chunkData,
              }),
            });
            chunkOk = true;
            break;
          } catch (err) {
            lastErr = err instanceof Error ? err : new Error(String(err));
          }
        }

        if (!chunkOk) {
          throw lastErr ?? new Error(`资源 ${assetId} 第 ${chunkIndex} 块传输失败`);
        }

        options?.onProgress?.({
          assetId,
          sentChunks: chunkIndex + 1,
          totalChunks,
          percent: Math.round(((chunkIndex + 1) / totalChunks) * 100),
        });
      }

      await ch.sendReliable({
        msgType: DebugMsgType.ASSET_TRANSFER_COMMIT,
        payload: encodeAssetCommit(assetId, fullCrc32),
      });

      return {
        assetId,
        totalBytes,
        totalChunks,
        fullCrc32,
        committed: true,
        retriedChunks,
      };
    } catch (err) {
      // 任何阶段失败均发送 ABORT 通知设备端丢弃暂存区，保持原资源安全可用
      await ch
        .sendFireAndForget({
          msgType: DebugMsgType.ASSET_TRANSFER_ABORT,
          flags: DebugFrameFlags.ERROR,
          payload: encodeAssetAbort(assetId, DebugErrorCode.ASSET_CRC_MISMATCH),
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async watchVariables(variableIds: VariableId[]): Promise<void> {
    const ch = this.requireChannel();
    await ch.sendReliable({
      msgType: DebugMsgType.VAR_SUBSCRIBE,
      payload: encodeVarSubscribe(variableIds),
    });
  }

  async setVariableValue(variableId: VariableId, value: unknown): Promise<void> {
    const ch = this.requireChannel();
    await ch.sendReliable({
      msgType: DebugMsgType.VAR_SET_VALUE,
      payload: encodeVarSetValue(variableId, value),
    });
    this.diagnostics.recordVariable(variableId, value, Date.now());
  }

  async setSyncMode(
    mode: "design_sync" | "normal_run",
    options?: { resetTempProperties?: boolean }
  ): Promise<void> {
    const ch = this.requireChannel();
    const resetTempProperties =
      options?.resetTempProperties ?? (mode === "normal_run");
    await ch.sendReliable({
      msgType: DebugMsgType.SET_SYNC_MODE,
      payload: encodeSetSyncMode({ mode, resetTempProperties }),
    });
    this.sessionState = { ...this.sessionState, syncMode: mode };
    this.emitSessionState();
  }

  onTouchFeedback(
    listener: (ev: { widgetId: WidgetId; eventType: string; value?: number }) => void
  ): () => void {
    this.touchListeners.add(listener);
    return () => this.touchListeners.delete(listener);
  }

  onVariableReport(
    listener: (ev: { variableId: VariableId; value: unknown; timestampMs: number }) => void
  ): () => void {
    this.varListeners.add(listener);
    return () => this.varListeners.delete(listener);
  }

  onPeripheralReport(
    listener: (ev: { peripheralId: PeripheralId; state: Record<string, unknown> }) => void
  ): () => void {
    this.peripheralListeners.add(listener);
    return () => this.peripheralListeners.delete(listener);
  }

  onMemoryStats(listener: (stats: MemoryStatsPayload) => void): () => void {
    this.memoryListeners.add(listener);
    return () => this.memoryListeners.delete(listener);
  }

  onCrashReport(listener: (crash: CrashReportPayload) => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }

  onSessionStateChanged(listener: (state: DebugSessionState) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  private handleAsyncFrame(frame: DecodedDebugFrame): void {
    try {
      switch (frame.msgType) {
        case DebugMsgType.TOUCH_EVENT_REPORT: {
          const touch: TouchEventPayload = decodeTouchEvent(frame.payload);
          const widgetId = touch.widgetId as WidgetId;
          this.diagnostics.recordWidgetState(widgetId, {
            pressed: touch.eventType === "pressed",
            properties: { lastTouchX: touch.x, lastTouchY: touch.y, value: touch.value },
          });
          const ev: TouchFeedbackEvent = {
            widgetId,
            eventType: touch.eventType,
            value: touch.value,
            x: touch.x,
            y: touch.y,
            timestampMs: touch.timestampMs,
          };
          for (const listener of this.touchListeners) {
            listener(ev);
          }
          break;
        }

        case DebugMsgType.VAR_VALUE_REPORT: {
          const rep = decodeVarValueReport(frame.payload);
          const variableId = rep.variableId as VariableId;
          this.diagnostics.recordVariable(variableId, rep.value, rep.timestampMs);
          for (const listener of this.varListeners) {
            listener({
              variableId,
              value: rep.value,
              timestampMs: rep.timestampMs,
            });
          }
          break;
        }

        case DebugMsgType.GPIO_STATE_REPORT: {
          const parsed = JSON.parse(new TextDecoder().decode(frame.payload)) as {
            peripheralId: PeripheralId;
            state: Record<string, unknown>;
          };
          for (const listener of this.peripheralListeners) {
            listener(parsed);
          }
          break;
        }

        case DebugMsgType.MEMORY_STATS_REPORT: {
          const stats = decodeMemoryStats(frame.payload);
          this.diagnostics.recordMemoryStats(stats);
          for (const listener of this.memoryListeners) {
            listener(stats);
          }
          break;
        }

        case DebugMsgType.CRASH_REPORT: {
          const crash = decodeCrashReport(frame.payload);
          this.diagnostics.recordCrash(crash);
          for (const listener of this.crashListeners) {
            listener(crash);
          }
          break;
        }

        case DebugMsgType.LOG_RECORD: {
          const raw = new TextDecoder().decode(frame.payload);
          try {
            const parsed = JSON.parse(raw) as {
              level?: "DEBUG" | "INFO" | "WARN" | "ERROR";
              tag?: string;
              message?: string;
            };
            this.diagnostics.recordLog({
              level: parsed.level ?? "INFO",
              tag: parsed.tag ?? "device",
              message: parsed.message ?? raw,
            });
          } catch {
            this.diagnostics.recordLog({ level: "INFO", tag: "device", message: raw });
          }
          break;
        }

        default:
          break;
      }
    } catch (err) {
      this.diagnostics.recordLog({
        level: "ERROR",
        tag: "live-debug",
        message: `异步帧处理失败 (0x${frame.msgType.toString(16)}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
  }

  private requireChannel(): ReliableFrameChannel {
    if (!this.channel || !this.sessionState.connected) {
      throw new Error("在线调试尚未连接到设备");
    }
    return this.channel;
  }

  private ensureWritableVersion(): void {
    if (
      this.lastVersionReport &&
      !this.lastVersionReport.matched &&
      (this.lastVersionReport.recommendedAction === "readonly_diagnostics" ||
        this.lastVersionReport.recommendedAction === "reflash_firmware")
    ) {
      throw new Error(`版本不兼容，已阻止写入操作：${this.lastVersionReport.summary}`);
    }
  }

  private async cleanupConnection(port: string | null): Promise<void> {
    this.offData?.();
    this.offData = null;
    this.channel?.resetOnDisconnect("主动断开连接");
    this.channel = null;
    if (port) {
      await this.deviceService.releasePort(port, "live_debug").catch(() => undefined);
    }
    this.sessionState = {
      ...this.sessionState,
      connected: false,
    };
    this.emitSessionState();
  }

  private emitSessionState(): void {
    const snap = this.getSessionState();
    for (const listener of this.sessionListeners) {
      listener(snap);
    }
  }
}

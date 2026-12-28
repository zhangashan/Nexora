import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DebugFrameFlags,
  DebugMsgType,
  applyProjectPatch,
  checkReferentialIntegrity,
  crc16Ccitt,
  createEsp32S3MotorDemoProject,
  encodeDebugFrame,
  loadProjectFromDir,
  saveProjectToDir,
  validateProjectModel,
  type DeviceDescriptor,
  type DeviceService,
  type SerialPortLeaseOwner,
} from "@nexora/core-model";
import {
  createUiDesignerController,
  createWidgetFromCatalog,
} from "../../packages/ui-designer/src/index.js";
import { createBlocklyEditorController } from "../../packages/blockly-editor/src/index.js";
import {
  GENERATED_LOGIC_SOURCE_PATH,
  createIrSyncEngine,
  irToBlocklyWorkspace,
} from "../../packages/ir-sync/src/index.js";
import { createCodeEditorController } from "../../packages/code-editor/src/index.js";
import { analyzeHardwarePinConflicts } from "../../packages/hardware-config/src/index.js";
import {
  InMemorySerialTransport,
  MockSerialRegistry,
  UnifiedDeviceService,
  identifyPortByMetadata,
} from "../../packages/device-service/src/index.js";
import { createEspIdfCodeGenerator } from "../../packages/codegen-espidf/src/index.js";
import { createToolchainService, runPreBuildCheck } from "../../packages/toolchain-service/src/index.js";
import {
  DebugFrameStreamParser,
  NexoraLiveDebugService,
  computeProjectVersionInfo,
  crc32,
  decodeAssetBegin,
  decodeAssetChunk,
  decodeAssetCommit,
  decodeUiCreateWidget,
  decodeUiDeleteWidget,
  decodeUiSetProp,
  encodeAck,
  encodeHandshakeResp,
  encodeMemoryStats,
  encodeTouchEvent,
  encodeVarValueReport,
  evaluateVersionCompatibility,
} from "../../packages/live-debug/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-ch18-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

class Ch18SimDevice implements DeviceService {
  private lease: SerialPortLeaseOwner | null = null;
  private listeners = new Set<(c: Uint8Array) => void>();
  private parser = new DebugFrameStreamParser();
  projectModelHash = "";
  assetManifestHash = "";
  readonly propHistory: Array<{ widgetId: string; property: string; value: unknown }> = [];
  readonly createdWidgets: string[] = [];
  readonly deletedWidgets: string[] = [];
  readonly assets = new Map<string, Uint8Array>();
  private staging: { assetId: string; totalBytes: number; fullCrc32: number; chunks: Map<number, Uint8Array> } | null = null;

  async listDevices(): Promise<DeviceDescriptor[]> {
    return [{ port: "COM_ESP32S3", label: "ESP32-S3 ST7789", connectionKind: "esp32s3_native_usb", isEsp32S3Likely: true, leasedBy: this.lease }];
  }
  onDevicesChanged(): () => void { return () => undefined; }
  async acquirePort(_p: string, owner: SerialPortLeaseOwner): Promise<void> { this.lease = owner; }
  async releasePort(_p: string, owner: SerialPortLeaseOwner): Promise<void> { if (this.lease === owner) this.lease = null; }
  onData(_p: string, cb: (c: Uint8Array) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  emit(raw: Uint8Array): void { for (const cb of this.listeners) cb(raw); }
  private ack(seq: number): void {
    this.emit(encodeDebugFrame({ msgType: DebugMsgType.ACK, seq, flags: DebugFrameFlags.IS_ACK, payload: encodeAck(seq) }));
  }
  async writeBytes(_p: string, _owner: SerialPortLeaseOwner, data: Uint8Array): Promise<void> {
    for (const f of this.parser.feed(data)) {
      if (f.msgType === DebugMsgType.HANDSHAKE_REQ) {
        this.emit(encodeDebugFrame({
          msgType: DebugMsgType.HANDSHAKE_RESP,
          seq: f.seq,
          flags: DebugFrameFlags.IS_ACK,
          payload: encodeHandshakeResp({
            protocolVersion: 1,
            firmwareVersion: "1.0.0",
            projectModelHash: this.projectModelHash,
            assetManifestHash: this.assetManifestHash,
            syncMode: "design_sync",
          }),
        }));
      } else if (f.msgType === DebugMsgType.UI_SET_PROP) {
        const p = decodeUiSetProp(f.payload);
        this.propHistory.push({ widgetId: p.widgetId, property: p.property, value: p.value });
        this.ack(f.seq);
      } else if (f.msgType === DebugMsgType.UI_CREATE_WIDGET) {
        this.createdWidgets.push(decodeUiCreateWidget(f.payload).widgetId);
        this.ack(f.seq);
      } else if (f.msgType === DebugMsgType.UI_DELETE_WIDGET) {
        this.deletedWidgets.push(decodeUiDeleteWidget(f.payload).widgetId);
        this.ack(f.seq);
      } else if (f.msgType === DebugMsgType.ASSET_TRANSFER_BEGIN) {
        const p = decodeAssetBegin(f.payload);
        this.staging = { assetId: p.assetId, totalBytes: p.totalBytes, fullCrc32: p.fullCrc32, chunks: new Map() };
        this.ack(f.seq);
      } else if (f.msgType === DebugMsgType.ASSET_TRANSFER_CHUNK) {
        const p = decodeAssetChunk(f.payload);
        if (this.staging && crc16Ccitt(p.data) === p.chunkCrc16) {
          this.staging.chunks.set(p.chunkIndex, p.data);
          this.ack(f.seq);
        }
      } else if (f.msgType === DebugMsgType.ASSET_TRANSFER_COMMIT) {
        const p = decodeAssetCommit(f.payload);
        if (this.staging) {
          const buf = new Uint8Array(this.staging.totalBytes);
          let off = 0;
          for (let i = 0; i < this.staging.chunks.size; i++) {
            const c = this.staging.chunks.get(i)!;
            buf.set(c, off);
            off += c.length;
          }
          if (crc32(buf) === p.fullCrc32) {
            this.assets.set(p.assetId, buf);
            this.staging = null;
            this.ack(f.seq);
          }
        }
      } else {
        this.ack(f.seq);
      }
    }
  }
}

describe("⑨ 第 18 章基准演示工程（ESP32-S3 + ST7789 240×320 电机控制）15 步完整闭环验收", () => {
  it("同一项目实例贯通 Step 1 ~ Step 15 全链路闭环", async () => {
    // Step 1: 创建项目并选择 ESP32-S3
    let project = createEsp32S3MotorDemoProject();
    expect(project.meta.targetMcuId).toBe("mcu_esp32s3");
    expect(project.hardware.board.chip).toBe("esp32s3");

    // Step 2: 选择 2.0 英寸 ST7789 SPI 屏幕，画布自动设置为 240 x 320
    expect(project.hardware.display?.driverIc).toBe("ST7789");
    expect(project.hardware.display?.width).toBe(240);
    expect(project.hardware.display?.height).toBe(320);
    expect(project.ui.pages[0]!.width).toBe(240);
    expect(project.ui.pages[0]!.height).toBe(320);

    // Step 3: 在画布具备按钮、文字、图片、指示灯并完成布局和样式
    const designer = createUiDesignerController({
      getProject: () => project,
      dispatchPatch: (patch) => {
        const r = applyProjectPatch(project, patch);
        if (r.applied) project = r.project;
        return r;
      },
    });
    const page = designer.getActivePage()!;
    const motorImg = createWidgetFromCatalog(page.id, "image", {
      name: "电机图标",
      x: 96,
      y: 26,
      width: 48,
      height: 48,
      zIndex: 15,
    });
    designer.addWidget(page.id, motorImg);
    const widgetTypes = new Set(project.ui.pages[0]!.widgets.map((w) => w.type));
    expect(widgetTypes.has("button")).toBe(true);
    expect(widgetTypes.has("label")).toBe(true);
    expect(widgetTypes.has("image")).toBe(true);
    expect(widgetTypes.has("led")).toBe(true);

    // Step 4 & Step 5: 按钮事件绑定 + GPIO 高/低电平积木与 UI 状态文字更新
    const blockly = createBlocklyEditorController();
    blockly.loadFromProject(project);
    blockly.focusEventEntry("event_btn_start_click");
    expect(blockly.getFocusedBlockId()).toBe("blk_evt_btn_start_click");

    const irEngine = createIrSyncEngine();
    const synced = irEngine.syncGraphicalToIr(project);
    expect(synced.status.state).toBe("synced");
    const logicC = synced.generatedFiles![GENERATED_LOGIC_SOURCE_PATH]!;
    expect(logicC).toContain('nexora_periph_gpio_write("periph_motor_ctrl"');
    expect(logicC).toContain('nexora_ui_set_text("widget_lbl_status"');

    // Step 6: 切换代码模式查看 C/C++ 代码，修改受支持代码后验证模型回写同步
    const codeEditor = createCodeEditorController();
    codeEditor.openDocument({
      filePath: GENERATED_LOGIC_SOURCE_PATH,
      language: "c",
      content: logicC,
      readOnly: false,
      zone: "generated",
    });
    const editedLogicC = logicC.replace('"运行中"', '"电机运转中"');
    expect(codeEditor.updateDocumentContent(GENERATED_LOGIC_SOURCE_PATH, editedLogicC).ok).toBe(true);
    const backSynced = irEngine.syncCodeToIr(project, { [GENERATED_LOGIC_SOURCE_PATH]: editedLogicC });
    expect(backSynced.status.state).toBe("synced");
    expect(JSON.stringify(irToBlocklyWorkspace(backSynced.ir, project).workspace)).toContain("电机运转中");

    // Step 7: 配置屏幕 GPIO 与串口连接，检查引脚冲突零错误
    const pinReport = analyzeHardwarePinConflicts(project.hardware);
    expect(pinReport.valid).toBe(true);
    expect(pinReport.errorCount).toBe(0);
    expect(validateProjectModel(project).valid).toBe(true);
    expect(checkReferentialIntegrity(project).valid).toBe(true);

    // Step 8: 自动识别 ESP32-S3 原生 USB / CH343P 设备并支持手动选口
    const nativeUsb = identifyPortByMetadata({
      port: "COM3",
      vendorId: "303a",
      productId: "1001",
      manufacturer: "Espressif",
    });
    const ch343 = identifyPortByMetadata({
      port: "COM7",
      vendorId: "1a86",
      productId: "55d3",
      friendlyName: "CH343 (COM7)",
    });
    expect(nativeUsb.connectionKind).toBe("esp32s3_native_usb");
    expect(ch343.connectionKind).toBe("ch343p_uart");

    const mockReg = new MockSerialRegistry();
    mockReg.attachDevice({ descriptor: { port: "COM3", vendorId: "303a", productId: "1001" } });
    const devSvc = new UnifiedDeviceService({ transport: new InMemorySerialTransport(mockReg) });
    expect((await devSvc.listDevices())[0]?.port).toBe("COM3");

    // Step 9: 保存工程、生成完整 ESP-IDF 工程并一键编译（仿真模式）输出资源占用报告
    const projDir = await makeTempDir();
    await saveProjectToDir(project, projDir);
    const reloaded = await loadProjectFromDir(projDir);
    expect(reloaded.project.meta.id).toBe(project.meta.id);

    const genRes = await createEspIdfCodeGenerator().generateProject(project, projDir);
    expect(genRes.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(genRes.filesWritten.length).toBeGreaterThanOrEqual(15);

    const precheck = runPreBuildCheck(project);
    expect(precheck.ok).toBe(true);

    const toolchain = createToolchainService({ mode: "simulated", deviceService: devSvc });
    const buildRes = await toolchain.buildFirmware(projDir);
    expect(buildRes.success).toBe(true);
    expect(buildRes.flashUsedBytes).toBeGreaterThan(0);
    expect(buildRes.ramUsedBytes).toBeGreaterThan(0);

    // Step 10: 一键烧录固件（仿真流程验证串口独占申请与自动释放）
    const flashRes = await toolchain.flashFirmware({
      projectDir: projDir,
      chip: "esp32s3",
      port: "COM3",
      baudRate: 460800,
    });
    expect(flashRes.success).toBe(true);
    await devSvc.dispose();

    // Step 11: 在线调试增量修改文字、位置、颜色与尺寸，无需重新烧录
    const verInfo = computeProjectVersionInfo(project);
    const simDevice = new Ch18SimDevice();
    simDevice.projectModelHash = verInfo.projectModelHash;
    simDevice.assetManifestHash = verInfo.assetManifestHash;

    const liveDebug = new NexoraLiveDebugService({ deviceService: simDevice, ackTimeoutMs: 30, maxRetries: 3 });
    const session = await liveDebug.connect("COM_ESP32S3", project);
    expect(session.connected).toBe(true);
    expect(session.versionMatched).toBe(true);

    await liveDebug.syncWidgetProperty("widget_lbl_status", "text", "在线调试运行中");
    await liveDebug.syncWidgetProperty("widget_btn_start", "x", 28);
    await liveDebug.syncWidgetProperty("widget_btn_start", "backgroundColor", "#2563EB");
    await liveDebug.syncWidgetProperty("widget_btn_start", "width", 184);
    expect(simDevice.propHistory).toHaveLength(4);

    // Step 12: 新增/删除控件与图片资源分块同步
    const tempWidget = createWidgetFromCatalog(page.id, "label", { name: "临时提示", x: 10, y: 290, width: 100, height: 20, zIndex: 30 });
    await liveDebug.createWidget(page.id, tempWidget);
    expect(simDevice.createdWidgets).toContain(tempWidget.id);
    await liveDebug.deleteWidget(tempWidget.id);
    expect(simDevice.deletedWidgets).toContain(tempWidget.id);

    const iconBytes = new Uint8Array(512);
    for (let i = 0; i < iconBytes.length; i++) iconBytes[i] = (i * 17) & 0xff;
    const transferRes = await liveDebug.transferAsset("asset_motor_icon", iconBytes, { assetKind: "image", chunkSize: 128 });
    expect(transferRes.committed).toBe(true);
    expect(simDevice.assets.get("asset_motor_icon")).toEqual(iconBytes);

    // Step 13: 真实屏幕触摸按钮事件回传软件
    const touchEvents: string[] = [];
    const unsubTouch = liveDebug.onTouchFeedback((ev) => touchEvents.push(`${ev.widgetId}:${ev.eventType}`));
    simDevice.emit(encodeDebugFrame({
      msgType: DebugMsgType.TOUCH_EVENT_REPORT,
      seq: 201,
      payload: encodeTouchEvent({ widgetId: "widget_btn_start", eventType: "pressed", x: 120, y: 210 }),
    }));
    expect(touchEvents).toEqual(["widget_btn_start:pressed"]);
    unsubTouch();

    // Step 14: 查看变量值、设备版本与运行状态（内存遥测）
    simDevice.emit(encodeDebugFrame({
      msgType: DebugMsgType.VAR_VALUE_REPORT,
      seq: 202,
      payload: encodeVarValueReport({ variableId: "var_motor_running", value: true, timestampMs: 2000 }),
    }));
    simDevice.emit(encodeDebugFrame({
      msgType: DebugMsgType.MEMORY_STATS_REPORT,
      seq: 203,
      payload: encodeMemoryStats({
        heapFreeBytes: 192000,
        heapTotalBytes: 320000,
        heapMinFreeBytes: 165000,
        psramFreeBytes: 7600000,
        psramTotalBytes: 8388608,
        flashUsedBytes: 850000,
        lvglMemUsedPercent: 18,
        uptimeMs: 2000,
        resetReason: 1,
      }),
    }));
    const diag = liveDebug.getDiagnosticsStore().getSnapshot();
    expect(diag.variables.find((v) => v.variableId === "var_motor_running")?.value).toBe(true);
    expect(diag.memory?.heapFreeBytes).toBe(192000);

    // Step 15: 模拟拔插 USB 后重连并进行版本核对与恢复
    await liveDebug.disconnect();
    simDevice.projectModelHash = "stale_after_reboot";
    const recon = await liveDebug.connect("COM_ESP32S3", project);
    expect(recon.connected).toBe(true);
    expect(recon.versionMatched).toBe(false);
    const compat = evaluateVersionCompatibility(verInfo, {
      protocolVersion: 1,
      firmwareVersion: "1.0.0",
      projectModelHash: "stale_after_reboot",
      assetManifestHash: verInfo.assetManifestHash,
    });
    expect(compat.recommendedAction).toBe("full_ui_sync");
    await liveDebug.fullSyncUi(project);
    await liveDebug.disconnect();

    // 验证磁盘上生成工程入口文件完整存在
    const appMain = await readFile(path.join(projDir, "generated/firmware/main/app_main.c"), "utf8");
    expect(appMain).toContain("nexora_ui_init()");
  });
});

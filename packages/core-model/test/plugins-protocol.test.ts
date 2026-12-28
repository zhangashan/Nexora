import { describe, expect, it } from "vitest";
import {
  DebugFrameFlags,
  DebugMsgType,
  NEXORA_PROTO_VERSION,
  crc16Ccitt,
  createPluginRegistry,
  decodeDebugFrame,
  encodeDebugFrame,
  type DisplayDriverPlugin,
  type McuPlugin,
} from "../src/index.js";

describe("插件注册表", () => {
  it("支持按类别注册、查询、防重复及 schema 兼容性检查", () => {
    const registry = createPluginRegistry();

    const esp32s3: McuPlugin = {
      id: "plugin_mcu_esp32s3",
      kind: "mcu",
      name: "ESP32-S3",
      version: "1.0.0",
      description: "Espressif ESP32-S3 ESP-IDF 平台插件",
      author: "Nexora",
      compatibleSchema: "1.x",
      dependencies: [],
      permissions: ["codegen_emit", "serial_access"],
      source: "builtin",
      chip: "esp32s3",
      framework: "esp-idf",
      gpioRange: { min: 0, max: 48 },
      reservedGpios: [26, 27, 28, 29, 30, 31, 32],
      strappingGpios: [0, 3, 45, 46],
      supportedBuses: ["SPI", "I2C", "UART", "PWM", "ADC"],
    };

    const st7789: DisplayDriverPlugin = {
      id: "plugin_disp_st7789",
      kind: "display_driver",
      name: "ST7789 SPI",
      version: "1.0.0",
      description: "ST7789 TFT SPI 屏幕驱动插件",
      author: "Nexora",
      compatibleSchema: "1.x",
      dependencies: [],
      permissions: ["codegen_emit", "ui_render"],
      source: "builtin",
      driverIc: "ST7789",
      supportedInterfaces: ["SPI"],
      defaultWidth: 240,
      defaultHeight: 320,
      supportedColorFormats: ["RGB565"],
      requiredSignals: ["mosi", "sclk", "cs", "dc"],
      cHeaderInclude: "esp_lcd_panel_st7789.h",
    };

    registry.register(esp32s3);
    registry.register(st7789);

    expect(registry.has("plugin_mcu_esp32s3")).toBe(true);
    expect(registry.list()).toHaveLength(2);
    expect(registry.listByKind("display_driver")).toHaveLength(1);
    expect(registry.checkSchemaCompatibility(esp32s3, "1.0.0")).toBe(true);
    expect(registry.checkSchemaCompatibility(esp32s3, "2.0.0")).toBe(false);
    expect(() => registry.register(esp32s3)).toThrow();
  });
});

describe("二进制在线调试协议帧编解码", () => {
  it("正常帧编码与解码保持完全一致且 CRC16 校验通过", () => {
    const payload = new TextEncoder().encode(JSON.stringify({ id: "widget_lbl_status", text: "运行中" }));
    const raw = encodeDebugFrame({
      flags: DebugFrameFlags.ACK_REQ,
      msgType: DebugMsgType.UI_SET_PROP,
      seq: 42,
      payload,
    });

    const decoded = decodeDebugFrame(raw);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.bytesConsumed).toBe(raw.byteLength);
      expect(decoded.frame.version).toBe(NEXORA_PROTO_VERSION);
      expect(decoded.frame.flags).toBe(DebugFrameFlags.ACK_REQ);
      expect(decoded.frame.msgType).toBe(DebugMsgType.UI_SET_PROP);
      expect(decoded.frame.seq).toBe(42);
      expect(new TextDecoder().decode(decoded.frame.payload)).toContain("运行中");
    }
  });

  it("检测 CRC 篡改、错误 SOF 与半包", () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const raw = encodeDebugFrame({ msgType: DebugMsgType.HEARTBEAT, seq: 1, payload });

    // CRC 校验向量检查
    expect(crc16Ccitt(new TextEncoder().encode("123456789"))).toBe(0x29b1);

    // 篡改 payload
    const corrupted = new Uint8Array(raw);
    corrupted[10] ^= 0xff;
    const badCrc = decodeDebugFrame(corrupted);
    expect(badCrc.ok).toBe(false);
    if (!badCrc.ok) expect(badCrc.error).toBe("bad_crc");

    // 篡改 SOF
    const badSofBuf = new Uint8Array(raw);
    badSofBuf[0] = 0x00;
    const badSof = decodeDebugFrame(badSofBuf);
    expect(badSof.ok).toBe(false);
    if (!badSof.ok) expect(badSof.error).toBe("bad_sof");

    // 截断半包
    const partial = decodeDebugFrame(raw.slice(0, 6));
    expect(partial.ok).toBe(false);
    if (!partial.ok) expect(partial.error).toBe("incomplete");
  });
});

import type {
  BusConfig,
  BusId,
  DisplayColorFormat,
  DisplayColorOrder,
  DisplayConfig,
  DisplayDriverPlugin,
  DisplayRotation,
  HardwareModel,
  PinAssignment,
  PinId,
  TouchConfig,
} from "@nexora/core-model";

/**
 * 多屏幕驱动与触摸控制器配置抽象
 * 支持：ST7789 (SPI)、ILI9341 (SPI)、ST7796 (SPI)、SSD1306 (I2C OLED 单色)
 * 遵循需求 8.2 / 8.3 / 8.4：绝不写死具体 GPIO，所有引脚通过 PinId 映射到 hardware.pins。
 */

export type DisplayByteOrder = "big_endian" | "little_endian";
export type BacklightControlMode = "gpio" | "always_on" | "pwm";
export type DisplayBusTransport = "SPI" | "I2C" | "RGB" | "I8080";

export interface DisplayI2cPins {
  sda: PinId;
  scl: PinId;
  rst?: PinId;
}

export interface DisplayI2cConfig {
  busId: BusId;
  /** 7-bit I2C 从机地址，SSD1306 常见为 0x3C 或 0x3D */
  address: number;
  /** I2C 时钟频率，常见 400_000 (400kHz) */
  freqHz: number;
  pins: DisplayI2cPins;
}

/** 兼容 @nexora/core-model DisplayConfig 的 I2C OLED 扩展视图 */
export interface ExtendedDisplayConfig extends DisplayConfig {
  i2c?: DisplayI2cConfig;
  monochrome?: boolean;
}

export interface DisplayProfilePreset {
  profileId: string;
  name: string;
  vendor: string;
  model: string;
  sizeInch: number;
  width: number;
  height: number;
  driverIc: DisplayConfig["driverIc"];
  /** core-model DisplayInterface（I2C 屏幕在运行时通过 busTransport="I2C" 与 i2c 总线识别） */
  interface: DisplayConfig["interface"];
  busTransport: DisplayBusTransport;
  monochrome?: boolean;
  defaultRotation: DisplayRotation;
  defaultColorFormat: DisplayColorFormat;
  defaultColorOrder: DisplayColorOrder;
  defaultByteOrder: DisplayByteOrder;
  defaultInvertColors: boolean;
  defaultSpiFreqHz: number;
  defaultI2cAddress?: number;
  defaultI2cFreqHz?: number;
  defaultBufferLines: number;
  defaultDoubleBuffer: boolean;
  requiredSignals: ReadonlyArray<"mosi" | "sclk" | "cs" | "dc" | "sda" | "scl">;
  optionalSignals: ReadonlyArray<"rst" | "bl">;
  description: string;
}

export interface TouchControllerPreset {
  controller: string;
  busKind: "I2C" | "SPI";
  defaultI2cAddress?: number;
  defaultFreqHz: number;
  maxTouchPoints: number;
  supportsInt: boolean;
  supportsRst: boolean;
  description: string;
}

export interface ResolvedDisplaySpiGpios {
  busId: BusId;
  host: string;
  freqHz: number;
  mosi: number | null;
  sclk: number | null;
  cs: number | null;
  dc: number | null;
  rst: number | null;
  bl: number | null;
  backlightMode: BacklightControlMode;
  byteOrder: DisplayByteOrder;
}

export interface ResolvedDisplayI2cConfig {
  busId: BusId;
  host: string;
  address: number;
  freqHz: number;
  sdaPinId: PinId | null;
  sclPinId: PinId | null;
  rstPinId: PinId | null;
  sda: number | null;
  scl: number | null;
  rst: number | null;
  monochrome: boolean;
}

export interface ResolvedTouchPins {
  enabled: boolean;
  controller: string;
  busId: BusId | null;
  busHost: string | null;
  intGpio: number | null;
  rstGpio: number | null;
  swapXY: boolean;
  mirrorX: boolean;
  mirrorY: boolean;
  maxTouchPoints: number;
}

export const BUILTIN_DISPLAY_PROFILES: readonly DisplayProfilePreset[] = [
  {
    profileId: "disp_st7789_240x320_spi_2in",
    name: "2.0 英寸 ST7789 SPI (240×320 竖屏)",
    vendor: "Generic",
    model: "2.0 inch TFT ST7789 SPI",
    sizeInch: 2.0,
    width: 240,
    height: 320,
    driverIc: "ST7789",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "RGB",
    defaultByteOrder: "big_endian",
    defaultInvertColors: true,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "首期基准 2.0 英寸 240×320 ST7789 SPI 屏幕，引脚完全由开发板硬件配置决定。",
  },
  {
    profileId: "disp_st7789_320x240_spi_2in_landscape",
    name: "2.0 英寸 ST7789 SPI (320×240 横屏)",
    vendor: "Generic",
    model: "2.0 inch TFT ST7789 SPI (Landscape)",
    sizeInch: 2.0,
    width: 320,
    height: 240,
    driverIc: "ST7789",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 90,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "RGB",
    defaultByteOrder: "big_endian",
    defaultInvertColors: true,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "2.0 英寸 ST7789 横屏模式（90° 旋转，320×240 逻辑画布）。",
  },
  {
    profileId: "disp_st7789_240x240_spi_1_54in",
    name: "1.54 英寸 ST7789 SPI (240×240 方形)",
    vendor: "Generic",
    model: "1.54 inch TFT ST7789 SPI",
    sizeInch: 1.54,
    width: 240,
    height: 240,
    driverIc: "ST7789",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "RGB",
    defaultByteOrder: "big_endian",
    defaultInvertColors: true,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "1.54 英寸 240×240 ST7789 方屏预设。",
  },
  {
    profileId: "disp_ili9341_240x320_spi_2_4in",
    name: "2.4 英寸 ILI9341 SPI (240×320 竖屏)",
    vendor: "Generic",
    model: "2.4 inch TFT ILI9341 SPI",
    sizeInch: 2.4,
    width: 240,
    height: 320,
    driverIc: "ILI9341",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "BGR",
    defaultByteOrder: "big_endian",
    defaultInvertColors: false,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "2.4 英寸 ILI9341 SPI 屏幕预设（默认 BGR 色彩顺序，引脚动态配置）。",
  },
  {
    profileId: "disp_ili9341_240x320_spi_2_8in",
    name: "2.8 英寸 ILI9341 SPI (240×320 竖屏)",
    vendor: "Generic",
    model: "2.8 inch TFT ILI9341 SPI",
    sizeInch: 2.8,
    width: 240,
    height: 320,
    driverIc: "ILI9341",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "BGR",
    defaultByteOrder: "big_endian",
    defaultInvertColors: false,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "2.8 英寸 ILI9341 SPI 屏幕预设（默认 BGR 色彩顺序，引脚动态配置）。",
  },
  {
    profileId: "disp_st7796_320x480_spi_3_5in",
    name: "3.5 英寸 ST7796 SPI (320×480 竖屏)",
    vendor: "Generic",
    model: "3.5 inch TFT ST7796 SPI",
    sizeInch: 3.5,
    width: 320,
    height: 480,
    driverIc: "ST7796",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "BGR",
    defaultByteOrder: "big_endian",
    defaultInvertColors: false,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "3.5 英寸 320×480 ST7796 SPI 大屏预设，支持高分辨率 LVGL 界面，引脚动态配置。",
  },
  {
    profileId: "disp_st7796_480x320_spi_3_5in_landscape",
    name: "3.5 英寸 ST7796 SPI (480×320 横屏)",
    vendor: "Generic",
    model: "3.5 inch TFT ST7796 SPI (Landscape)",
    sizeInch: 3.5,
    width: 480,
    height: 320,
    driverIc: "ST7796",
    interface: "SPI",
    busTransport: "SPI",
    defaultRotation: 90,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "BGR",
    defaultByteOrder: "big_endian",
    defaultInvertColors: false,
    defaultSpiFreqHz: 40_000_000,
    defaultBufferLines: 40,
    defaultDoubleBuffer: true,
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    optionalSignals: ["rst", "bl"],
    description: "3.5 英寸 ST7796 横屏模式（90° 旋转，480×320 逻辑画布）。",
  },
  {
    profileId: "disp_ssd1306_128x64_i2c_0_96in",
    name: "0.96 英寸 SSD1306 I2C OLED (128×64 单色)",
    vendor: "Solomon Systech",
    model: "0.96 inch OLED SSD1306 I2C",
    sizeInch: 0.96,
    width: 128,
    height: 64,
    driverIc: "SSD1306",
    interface: "I8080",
    busTransport: "I2C",
    monochrome: true,
    defaultRotation: 0,
    defaultColorFormat: "RGB565",
    defaultColorOrder: "RGB",
    defaultByteOrder: "little_endian",
    defaultInvertColors: false,
    defaultSpiFreqHz: 0,
    defaultI2cAddress: 0x3c,
    defaultI2cFreqHz: 400_000,
    defaultBufferLines: 64,
    defaultDoubleBuffer: false,
    requiredSignals: ["sda", "scl"],
    optionalSignals: ["rst"],
    description: "0.96 英寸 128×64 SSD1306 单色 I2C OLED 屏幕（支持 0x3C/0x3D 地址、SDA/SCL/可选 RST 动态配置）。",
  },
];

/**
 * 对应 @nexora/core-model PluginRegistry 的内置屏幕驱动插件清单
 */
export const BUILTIN_DISPLAY_DRIVER_PLUGINS: readonly DisplayDriverPlugin[] = [
  {
    id: "plugin_disp_st7789",
    kind: "display_driver",
    name: "ST7789 SPI Display Driver",
    version: "1.0.0",
    description: "ST7789 SPI TFT 驱动插件（240×320 / 240×240）",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit", "ui_render"],
    source: "builtin",
    driverIc: "ST7789",
    supportedInterfaces: ["SPI"],
    defaultWidth: 240,
    defaultHeight: 320,
    supportedColorFormats: ["RGB565", "RGB888"],
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    cHeaderInclude: "esp_lcd_panel_vendor.h",
  },
  {
    id: "plugin_disp_ili9341",
    kind: "display_driver",
    name: "ILI9341 SPI Display Driver",
    version: "1.0.0",
    description: "ILI9341 SPI TFT 驱动插件（2.4 / 2.8 英寸 240×320）",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit", "ui_render"],
    source: "builtin",
    driverIc: "ILI9341",
    supportedInterfaces: ["SPI"],
    defaultWidth: 240,
    defaultHeight: 320,
    supportedColorFormats: ["RGB565", "RGB888"],
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    cHeaderInclude: "esp_lcd_ili9341.h",
  },
  {
    id: "plugin_disp_st7796",
    kind: "display_driver",
    name: "ST7796 SPI Display Driver",
    version: "1.0.0",
    description: "ST7796 SPI TFT 驱动插件（3.5 英寸 320×480）",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit", "ui_render"],
    source: "builtin",
    driverIc: "ST7796",
    supportedInterfaces: ["SPI"],
    defaultWidth: 320,
    defaultHeight: 480,
    supportedColorFormats: ["RGB565", "RGB888"],
    requiredSignals: ["mosi", "sclk", "cs", "dc"],
    cHeaderInclude: "esp_lcd_st7796.h",
  },
  {
    id: "plugin_disp_ssd1306",
    kind: "display_driver",
    name: "SSD1306 I2C OLED Driver",
    version: "1.0.0",
    description: "SSD1306 I2C 单色 OLED 驱动插件（0.96 英寸 128×64）",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit", "ui_render"],
    source: "builtin",
    driverIc: "SSD1306",
    supportedInterfaces: ["I8080"],
    defaultWidth: 128,
    defaultHeight: 64,
    supportedColorFormats: ["RGB565"],
    requiredSignals: ["sda", "scl"],
    cHeaderInclude: "esp_lcd_panel_ssd1306.h",
  },
];

export const BUILTIN_TOUCH_PRESETS: readonly TouchControllerPreset[] = [
  {
    controller: "CST816S",
    busKind: "I2C",
    defaultI2cAddress: 0x15,
    defaultFreqHz: 400_000,
    maxTouchPoints: 1,
    supportsInt: true,
    supportsRst: true,
    description: "常见于 1.54~2.0 英寸 ST7789 电容触摸屏模组（I2C 0x15）。",
  },
  {
    controller: "FT6336U",
    busKind: "I2C",
    defaultI2cAddress: 0x38,
    defaultFreqHz: 400_000,
    maxTouchPoints: 2,
    supportsInt: true,
    supportsRst: true,
    description: "双点电容触摸控制器（I2C 0x38）。",
  },
  {
    controller: "GT911",
    busKind: "I2C",
    defaultI2cAddress: 0x5d,
    defaultFreqHz: 400_000,
    maxTouchPoints: 5,
    supportsInt: true,
    supportsRst: true,
    description: "5 点电容触摸控制器（I2C 0x5D / 0x14）。",
  },
  {
    controller: "XPT2046",
    busKind: "SPI",
    defaultFreqHz: 2_000_000,
    maxTouchPoints: 1,
    supportsInt: true,
    supportsRst: false,
    description: "SPI 接口 4 线电阻触摸控制器。",
  },
];

function lookupPinGpio(pins: readonly PinAssignment[], pinId?: PinId): number | null {
  if (!pinId) return null;
  const found = pins.find((p) => p.id === pinId);
  return found ? found.gpio : null;
}

export function isI2cDisplay(display: DisplayConfig): boolean {
  const ext = display as ExtendedDisplayConfig;
  if (ext.i2c) return true;
  return display.driverIc.trim().toUpperCase() === "SSD1306";
}

function findDisplayI2cBus(hardware: HardwareModel): BusConfig | undefined {
  const ext = hardware.display as ExtendedDisplayConfig;
  if (ext.i2c?.busId) {
    return hardware.buses.find((b) => b.id === ext.i2c?.busId);
  }
  return (
    hardware.buses.find(
      (b) => b.kind === "I2C" && b.params.displayProfileId === hardware.display.profileId
    ) ?? hardware.buses.find((b) => b.kind === "I2C")
  );
}

/**
 * 从统一硬件模型动态解析 SPI 屏幕 (ST7789 / ILI9341 / ST7796) 实际 GPIO 映射（无任何硬编码 GPIO）
 */
export function resolveDisplaySpiGpios(hardware: HardwareModel): ResolvedDisplaySpiGpios | null {
  const { display, pins, buses } = hardware;
  if (isI2cDisplay(display) || display.interface !== "SPI" || !display.spi) {
    return null;
  }
  const bus = buses.find((b) => b.id === display.spi?.busId);
  const blPin = display.spi.pins.bl ? pins.find((p) => p.id === display.spi?.pins.bl) : undefined;
  const backlightMode: BacklightControlMode = !blPin
    ? "always_on"
    : blPin.mode === "pwm"
      ? "pwm"
      : "gpio";

  const swapBytesParam = bus?.params.swapBytes;
  const byteOrder: DisplayByteOrder =
    swapBytesParam === false || bus?.params.byteOrder === "little_endian"
      ? "little_endian"
      : "big_endian";

  return {
    busId: display.spi.busId,
    host: bus?.host ?? "SPI2_HOST",
    freqHz: display.spi.freqHz,
    mosi: lookupPinGpio(pins, display.spi.pins.mosi),
    sclk: lookupPinGpio(pins, display.spi.pins.sclk),
    cs: lookupPinGpio(pins, display.spi.pins.cs),
    dc: lookupPinGpio(pins, display.spi.pins.dc),
    rst: lookupPinGpio(pins, display.spi.pins.rst),
    bl: blPin ? blPin.gpio : null,
    backlightMode,
    byteOrder,
  };
}

/**
 * 从统一硬件模型动态解析 I2C 屏幕 (如 SSD1306 128×64 OLED) 的 SDA/SCL/RST/地址/频率配置
 */
export function resolveDisplayI2cConfig(hardware: HardwareModel): ResolvedDisplayI2cConfig | null {
  if (!isI2cDisplay(hardware.display)) {
    return null;
  }
  const ext = hardware.display as ExtendedDisplayConfig;
  const bus = findDisplayI2cBus(hardware);

  const sdaPinId: PinId | null =
    ext.i2c?.pins.sda ??
    (typeof bus?.params.sdaPinId === "string" ? (bus.params.sdaPinId as PinId) : null) ??
    bus?.pinIds[0] ??
    null;

  const sclPinId: PinId | null =
    ext.i2c?.pins.scl ??
    (typeof bus?.params.sclPinId === "string" ? (bus.params.sclPinId as PinId) : null) ??
    bus?.pinIds[1] ??
    null;

  const rstPinId: PinId | null =
    ext.i2c?.pins.rst ??
    (typeof bus?.params.rstPinId === "string" ? (bus.params.rstPinId as PinId) : null) ??
    null;

  const address =
    ext.i2c?.address ??
    (typeof bus?.params.address === "number" ? bus.params.address : 0x3c);

  const freqHz =
    ext.i2c?.freqHz ??
    (typeof bus?.params.freqHz === "number" ? bus.params.freqHz : 400_000);

  return {
    busId: ext.i2c?.busId ?? bus?.id ?? ("bus_i2c0_display" as BusId),
    host: bus?.host ?? "I2C_NUM_0",
    address,
    freqHz,
    sdaPinId,
    sclPinId,
    rstPinId,
    sda: lookupPinGpio(hardware.pins, sdaPinId ?? undefined),
    scl: lookupPinGpio(hardware.pins, sclPinId ?? undefined),
    rst: lookupPinGpio(hardware.pins, rstPinId ?? undefined),
    monochrome: ext.monochrome ?? hardware.display.driverIc.toUpperCase() === "SSD1306",
  };
}

/**
 * 解析触摸控制器配置与实际引脚
 */
export function resolveTouchPins(hardware: HardwareModel): ResolvedTouchPins {
  const touch = hardware.display.touch;
  if (!touch || !touch.enabled) {
    return {
      enabled: false,
      controller: touch?.controller ?? "none",
      busId: null,
      busHost: null,
      intGpio: null,
      rstGpio: null,
      swapXY: false,
      mirrorX: false,
      mirrorY: false,
      maxTouchPoints: 0,
    };
  }
  const bus = touch.busId ? hardware.buses.find((b) => b.id === touch.busId) : undefined;
  return {
    enabled: true,
    controller: touch.controller,
    busId: touch.busId ?? null,
    busHost: bus?.host ?? null,
    intGpio: lookupPinGpio(hardware.pins, touch.intPinId),
    rstGpio: lookupPinGpio(hardware.pins, touch.rstPinId),
    swapXY: Boolean(touch.swapXY),
    mirrorX: Boolean(touch.mirrorX),
    mirrorY: Boolean(touch.mirrorY),
    maxTouchPoints: touch.maxTouchPoints ?? 1,
  };
}

export interface DisplaySpiUpdatePatch {
  freqHz?: number;
  rotation?: DisplayRotation;
  colorFormat?: DisplayColorFormat;
  colorOrder?: DisplayColorOrder;
  invertColors?: boolean;
  byteOrder?: DisplayByteOrder;
  bufferLines?: number;
  doubleBuffer?: boolean;
  /** 修改各屏幕信号的实际 GPIO 编号（按信号名更新对应 PinAssignment） */
  signalGpios?: Partial<Record<"mosi" | "sclk" | "cs" | "dc" | "rst" | "bl", number | null>>;
}

export interface DisplayI2cUpdatePatch {
  address?: number;
  freqHz?: number;
  rotation?: DisplayRotation;
  invertColors?: boolean;
  signalGpios?: Partial<Record<"sda" | "scl" | "rst", number | null>>;
}

/**
 * 不可变更新 SPI 屏幕参数及引脚编号
 */
export function updateDisplaySpiConfig(
  hardware: HardwareModel,
  patch: DisplaySpiUpdatePatch
): HardwareModel {
  const next: HardwareModel = structuredClone(hardware);
  const disp = next.display;

  if (patch.rotation !== undefined) disp.rotation = patch.rotation;
  if (patch.colorFormat !== undefined) disp.colorFormat = patch.colorFormat;
  if (patch.colorOrder !== undefined) disp.colorOrder = patch.colorOrder;
  if (patch.invertColors !== undefined) disp.invertColors = patch.invertColors;
  if (patch.bufferLines !== undefined) disp.bufferLines = patch.bufferLines;
  if (patch.doubleBuffer !== undefined) disp.doubleBuffer = patch.doubleBuffer;

  if (disp.spi) {
    if (patch.freqHz !== undefined) {
      disp.spi.freqHz = patch.freqHz;
    }
    if (patch.byteOrder !== undefined) {
      const bus = next.buses.find((b) => b.id === disp.spi?.busId);
      if (bus) {
        bus.params.byteOrder = patch.byteOrder;
        bus.params.swapBytes = patch.byteOrder === "big_endian";
      }
    }
    if (patch.signalGpios) {
      for (const signal of ["mosi", "sclk", "cs", "dc", "rst", "bl"] as const) {
        if (!(signal in patch.signalGpios)) continue;
        const newGpio = patch.signalGpios[signal];
        const pinId = disp.spi.pins[signal];
        if (newGpio === null) {
          if (signal === "rst" || signal === "bl") {
            delete disp.spi.pins[signal];
            if (pinId) {
              next.pins = next.pins.filter((p) => p.id !== pinId);
            }
          }
          continue;
        }
        if (typeof newGpio === "number" && pinId) {
          const pin = next.pins.find((p) => p.id === pinId);
          if (pin) {
            pin.gpio = newGpio;
          }
        }
      }
    }
  }

  return next;
}

/**
 * 不可变更新 I2C 屏幕（如 SSD1306）的地址、频率与 SDA/SCL/RST 引脚编号
 */
export function updateDisplayI2cConfig(
  hardware: HardwareModel,
  patch: DisplayI2cUpdatePatch
): HardwareModel {
  const next: HardwareModel = structuredClone(hardware);
  const ext = next.display as ExtendedDisplayConfig;
  const bus = findDisplayI2cBus(next);

  if (patch.rotation !== undefined) ext.rotation = patch.rotation;
  if (patch.invertColors !== undefined) ext.invertColors = patch.invertColors;

  if (patch.address !== undefined) {
    if (ext.i2c) ext.i2c.address = patch.address;
    if (bus) bus.params.address = patch.address;
  }
  if (patch.freqHz !== undefined) {
    if (ext.i2c) ext.i2c.freqHz = patch.freqHz;
    if (bus) bus.params.freqHz = patch.freqHz;
  }

  if (patch.signalGpios) {
    const resolved = resolveDisplayI2cConfig(next);
    const pinMap: Record<"sda" | "scl" | "rst", PinId | null> = {
      sda: resolved?.sdaPinId ?? null,
      scl: resolved?.sclPinId ?? null,
      rst: resolved?.rstPinId ?? null,
    };

    for (const sig of ["sda", "scl", "rst"] as const) {
      if (!(sig in patch.signalGpios)) continue;
      const newGpio = patch.signalGpios[sig];
      const pinId = pinMap[sig];
      if (newGpio === null && sig === "rst") {
        if (ext.i2c) delete ext.i2c.pins.rst;
        if (bus) delete bus.params.rstPinId;
        if (pinId) {
          next.pins = next.pins.filter((p) => p.id !== pinId);
        }
        continue;
      }
      if (typeof newGpio === "number") {
        if (pinId) {
          const pin = next.pins.find((p) => p.id === pinId);
          if (pin) pin.gpio = newGpio;
        } else if (sig === "rst") {
          const newPinId = "pin_oled_rst" as PinId;
          next.pins.push({
            id: newPinId,
            gpio: newGpio,
            label: "OLED_RST",
            mode: "output",
            pull: "none",
            ownerId: ext.profileId,
            ownerKind: "display",
          });
          if (ext.i2c) ext.i2c.pins.rst = newPinId;
          if (bus) bus.params.rstPinId = newPinId;
        }
      }
    }
  }

  return next;
}

/**
 * 不可变更新触摸控制器配置
 */
export function updateTouchConfig(
  hardware: HardwareModel,
  touchPatch: Partial<TouchConfig>
): HardwareModel {
  const next: HardwareModel = structuredClone(hardware);
  const current: TouchConfig = next.display.touch ?? {
    enabled: false,
    controller: "CST816S",
    maxTouchPoints: 1,
  };
  next.display.touch = {
    ...current,
    ...touchPatch,
  };
  return next;
}

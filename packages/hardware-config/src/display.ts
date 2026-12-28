import type {
  BusId,
  DisplayColorFormat,
  DisplayColorOrder,
  DisplayConfig,
  DisplayRotation,
  HardwareModel,
  PinAssignment,
  PinId,
  TouchConfig,
} from "@nexora/core-model";

/**
 * 屏幕驱动与触摸控制器配置抽象
 * 遵循需求 8.2 / 8.3 / 8.4：绝不写死具体 GPIO，所有引脚通过 PinId 映射到 hardware.pins。
 */

export type DisplayByteOrder = "big_endian" | "little_endian";
export type BacklightControlMode = "gpio" | "always_on" | "pwm";

export interface DisplayProfilePreset {
  profileId: string;
  name: string;
  vendor: string;
  model: string;
  sizeInch: number;
  width: number;
  height: number;
  driverIc: DisplayConfig["driverIc"];
  interface: DisplayConfig["interface"];
  defaultRotation: DisplayRotation;
  defaultColorFormat: DisplayColorFormat;
  defaultColorOrder: DisplayColorOrder;
  defaultByteOrder: DisplayByteOrder;
  defaultInvertColors: boolean;
  defaultSpiFreqHz: number;
  defaultBufferLines: number;
  defaultDoubleBuffer: boolean;
  requiredSignals: ReadonlyArray<"mosi" | "sclk" | "cs" | "dc">;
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
    description: "2.4 英寸 ILI9341 SPI 屏幕预设（默认 BGR 色彩顺序）。",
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

/**
 * 从统一硬件模型动态解析 ST7789/SPI 屏幕实际 GPIO 映射（无任何硬编码 GPIO）
 */
export function resolveDisplaySpiGpios(hardware: HardwareModel): ResolvedDisplaySpiGpios | null {
  const { display, pins, buses } = hardware;
  if (display.interface !== "SPI" || !display.spi) {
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

/**
 * 不可变更新 ST7789/SPI 屏幕参数及引脚编号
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

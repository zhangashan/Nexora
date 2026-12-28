import type { BoardConfig, BusKind, PinMode } from "@nexora/core-model";

/**
 * ESP32-S3 芯片引脚能力、保留脚与板级模板定义
 * 参考需求第 8.1、8.5 节及 ESP32-S3 Technical Reference Manual。
 */

export const ESP32_S3_MIN_GPIO = 0;
export const ESP32_S3_MAX_GPIO = 48;

/** ESP32-S3 封装不存在的 GPIO 编号 */
export const ESP32_S3_UNAVAILABLE_GPIOS: ReadonlySet<number> = new Set([22, 23, 24, 25]);

/** ESP32-S3 启动绑带脚（外部上下拉会影响启动/下载/VDD_SPI 电压） */
export const ESP32_S3_STRAPPING_PIN_INFO: Readonly<Record<number, string>> = {
  0: "Boot 模式选择脚（拉低进入下载模式，默认内部上拉）",
  3: "JTAG 信号源选择脚（Strapping Pin，需避免上电冲突）",
  45: "VDD_SPI 电压选择脚（拉低 3.3V，拉高 1.8V，错误拉高可能导致 Flash 无法启动）",
  46: "Boot 模式与 ROM 启动日志控制脚（默认内部下拉）",
};

/** ESP32-S3 SPI Flash / Quad PSRAM 保留引脚 (SPI0/1) */
export const ESP32_S3_FLASH_RESERVED_GPIOS: ReadonlySet<number> = new Set([
  26, 27, 28, 29, 30, 31, 32,
]);

/** ESP32-S3 Octal Flash / Octal PSRAM (如 N16R8) 额外占用引脚 */
export const ESP32_S3_OCTAL_PSRAM_GPIOS: ReadonlySet<number> = new Set([
  33, 34, 35, 36, 37,
]);

/** ESP32-S3 原生 USB Serial/JTAG (D- / D+) */
export const ESP32_S3_NATIVE_USB_GPIOS: ReadonlySet<number> = new Set([19, 20]);

/** ESP32-S3 UART0 默认控制台与 CH343P 下载口 (U0TXD / U0RXD) */
export const ESP32_S3_UART0_GPIOS: ReadonlySet<number> = new Set([43, 44]);

/** ESP32-S3 ADC1 (GPIO1~10) 与 ADC2 (GPIO11~20) */
export const ESP32_S3_ADC1_GPIOS: ReadonlySet<number> = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
]);
export const ESP32_S3_ADC2_GPIOS: ReadonlySet<number> = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
]);

/** ESP32-S3 推荐优先分配的通用安全 GPIO 列表 */
export const ESP32_S3_PREFERRED_FREE_GPIOS: readonly number[] = [
  4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42, 47, 48, 1, 2,
];

/** ESP32-S3 支持的外设主机名 */
export const ESP32_S3_VALID_BUS_HOSTS: Readonly<Record<BusKind, readonly string[]>> = {
  SPI: ["SPI2_HOST", "SPI3_HOST"],
  I2C: ["I2C_NUM_0", "I2C_NUM_1"],
  UART: ["UART_NUM_0", "UART_NUM_1", "UART_NUM_2"],
  PWM: ["LEDC_LOW_SPEED_MODE", "LEDC_HIGH_SPEED_MODE", "MCPWM_UNIT_0", "MCPWM_UNIT_1"],
  ADC: ["ADC_UNIT_1", "ADC_UNIT_2"],
};

export interface Esp32S3GpioCapability {
  gpio: number;
  exists: boolean;
  isStrapping: boolean;
  strappingNote?: string;
  isFlashReserved: boolean;
  isOctalPsramReserved: boolean;
  isNativeUsb: boolean;
  isUart0: boolean;
  adcUnit: 1 | 2 | null;
  supportsOutput: boolean;
  supportsInput: boolean;
  supportsPwm: boolean;
  supportsSpi: boolean;
  supportsI2c: boolean;
  supportsUart: boolean;
}

export function getEsp32S3GpioCapability(gpio: number): Esp32S3GpioCapability {
  const exists =
    Number.isInteger(gpio) &&
    gpio >= ESP32_S3_MIN_GPIO &&
    gpio <= ESP32_S3_MAX_GPIO &&
    !ESP32_S3_UNAVAILABLE_GPIOS.has(gpio);

  const strappingNote = ESP32_S3_STRAPPING_PIN_INFO[gpio];
  const adcUnit: 1 | 2 | null = ESP32_S3_ADC1_GPIOS.has(gpio)
    ? 1
    : ESP32_S3_ADC2_GPIOS.has(gpio)
      ? 2
      : null;

  return {
    gpio,
    exists,
    isStrapping: Boolean(strappingNote),
    strappingNote,
    isFlashReserved: ESP32_S3_FLASH_RESERVED_GPIOS.has(gpio),
    isOctalPsramReserved: ESP32_S3_OCTAL_PSRAM_GPIOS.has(gpio),
    isNativeUsb: ESP32_S3_NATIVE_USB_GPIOS.has(gpio),
    isUart0: ESP32_S3_UART0_GPIOS.has(gpio),
    adcUnit,
    supportsOutput: exists,
    supportsInput: exists,
    supportsPwm: exists,
    supportsSpi: exists,
    supportsI2c: exists,
    supportsUart: exists,
  };
}

export function isGpioCapableOfMode(gpio: number, mode: PinMode): boolean {
  const cap = getEsp32S3GpioCapability(gpio);
  if (!cap.exists) return false;
  switch (mode) {
    case "adc":
      return cap.adcUnit !== null;
    case "pwm":
      return cap.supportsPwm;
    case "spi":
      return cap.supportsSpi;
    case "i2c":
      return cap.supportsI2c;
    case "uart":
      return cap.supportsUart;
    case "input":
      return cap.supportsInput;
    case "output":
    case "input_output":
    case "special":
      return cap.supportsOutput;
    default: {
      const _exhaustive: never = mode;
      return Boolean(_exhaustive);
    }
  }
}

export interface BoardTemplate {
  id: string;
  name: string;
  vendor: string;
  description: string;
  tags: string[];
  board: BoardConfig;
}

export const BUILTIN_BOARD_TEMPLATES: readonly BoardTemplate[] = [
  {
    id: "board_esp32s3_devkitc1_n16r8",
    name: "ESP32-S3-DevKitC-1 (N16R8)",
    vendor: "Espressif",
    description: "16MB Flash + 8MB Octal PSRAM，双 USB（原生 USB + CH343P 串口），首期基准推荐板卡。",
    tags: ["esp32s3", "octal-psram", "16mb", "devkit"],
    board: {
      mcuId: "mcu_esp32s3",
      chip: "esp32s3",
      boardName: "ESP32-S3-DevKitC-1 (N16R8)",
      flashSizeMB: 16,
      psramMode: "octal",
      cpuFreqMHz: 240,
      usbConnection: "both",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_SPIRAM: true,
        CONFIG_SPIRAM_MODE_OCT: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_esp32s3_devkitc1_n8",
    name: "ESP32-S3-DevKitC-1 (N8)",
    vendor: "Espressif",
    description: "8MB Flash，无外部 PSRAM，GPIO33~37 可用于常规外设。",
    tags: ["esp32s3", "no-psram", "8mb", "devkit"],
    board: {
      mcuId: "mcu_esp32s3",
      chip: "esp32s3",
      boardName: "ESP32-S3-DevKitC-1 (N8)",
      flashSizeMB: 8,
      psramMode: "none",
      cpuFreqMHz: 240,
      usbConnection: "both",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_SPIRAM: false,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_esp32s3_mini_n4r2",
    name: "ESP32-S3-MINI-1 (N4R2)",
    vendor: "Espressif",
    description: "4MB Flash + 2MB Quad PSRAM，紧凑型原生 USB 模组，GPIO33~37 自由可用。",
    tags: ["esp32s3", "quad-psram", "4mb", "native-usb"],
    board: {
      mcuId: "mcu_esp32s3",
      chip: "esp32s3",
      boardName: "ESP32-S3-MINI-1 (N4R2)",
      flashSizeMB: 4,
      psramMode: "quad",
      cpuFreqMHz: 240,
      usbConnection: "native_usb",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_SPIRAM: true,
        CONFIG_SPIRAM_MODE_QUAD: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_esp32s3_ch343p_industrial",
    name: "ESP32-S3 CH343P 工业控制底板",
    vendor: "Nexora Reference",
    description: "16MB Flash + 8MB Octal PSRAM，仅使用 CH343P 串口下载与调试，释放 GPIO19/20。",
    tags: ["esp32s3", "ch343p", "industrial"],
    board: {
      mcuId: "mcu_esp32s3",
      chip: "esp32s3",
      boardName: "ESP32-S3 CH343P 工业控制底板",
      flashSizeMB: 16,
      psramMode: "octal",
      cpuFreqMHz: 240,
      usbConnection: "ch343p_uart",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_SPIRAM: true,
        CONFIG_SPIRAM_MODE_OCT: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
];

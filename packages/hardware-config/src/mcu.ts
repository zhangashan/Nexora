import type { BoardConfig, BusKind, McuPlugin, PinMode } from "@nexora/core-model";
import {
  BUILTIN_BOARD_TEMPLATES as ESP32_S3_BOARD_TEMPLATES,
  ESP32_S3_ADC1_GPIOS,
  ESP32_S3_ADC2_GPIOS,
  ESP32_S3_FLASH_RESERVED_GPIOS,
  ESP32_S3_MAX_GPIO,
  ESP32_S3_MIN_GPIO,
  ESP32_S3_NATIVE_USB_GPIOS,
  ESP32_S3_OCTAL_PSRAM_GPIOS,
  ESP32_S3_PREFERRED_FREE_GPIOS,
  ESP32_S3_STRAPPING_PIN_INFO,
  ESP32_S3_UART0_GPIOS,
  ESP32_S3_UNAVAILABLE_GPIOS,
  ESP32_S3_VALID_BUS_HOSTS,
  type BoardTemplate,
} from "./esp32s3.js";

/**
 * 多 MCU 芯片能力表、引脚约束规则与板级模板注册表
 * 支持：ESP32-S3、ESP32-C3、ESP32 (Classic)、STM32F407 (通用 HAL 扩展占位模型)
 */

export type BuiltinChipId = "esp32s3" | "esp32c3" | "esp32" | "stm32f407";

export interface McuChipProfile {
  chip: BuiltinChipId;
  displayName: string;
  architecture: "xtensa" | "riscv" | "arm-cortex-m4";
  framework: "esp-idf" | "stm32-hal";
  minGpio: number;
  maxGpio: number;
  unavailableGpios: ReadonlySet<number>;
  inputOnlyGpios: ReadonlySet<number>;
  flashReservedGpios: ReadonlySet<number>;
  octalPsramGpios: ReadonlySet<number>;
  strappingPins: Readonly<Record<number, string>>;
  nativeUsbGpios: ReadonlySet<number>;
  uart0Gpios: ReadonlySet<number>;
  swdDebugGpios: Readonly<Record<number, string>>;
  adc1Gpios: ReadonlySet<number>;
  adc2Gpios: ReadonlySet<number>;
  preferredFreeGpios: readonly number[];
  validBusHosts: Readonly<Record<BusKind, readonly string[]>>;
  supportsPsramModes: ReadonlyArray<"none" | "quad" | "octal">;
  supportsNativeUsb: boolean;
  portPinNaming?: "stm32_port_pin";
}

/**
 * 规范化 board.chip 别名（大小写不敏感，支持连字符与常见变体）
 */
export function normalizeChipId(rawChip: string): BuiltinChipId | null {
  const key = rawChip.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (key === "esp32s3") return "esp32s3";
  if (key === "esp32c3") return "esp32c3";
  if (key === "esp32" || key === "esp32classic" || key === "esp32wroom" || key === "esp32wrover") {
    return "esp32";
  }
  if (key.startsWith("stm32f407") || key === "stm32f4") {
    return "stm32f407";
  }
  return null;
}

const STM32_PORTS = ["A", "B", "C", "D", "E"] as const;
export type Stm32PortLetter = (typeof STM32_PORTS)[number];

export interface Stm32PortPin {
  port: Stm32PortLetter;
  pin: number;
  gpio: number;
  name: string;
}

/**
 * 解析 STM32F407 端口引脚名（如 PA0..PA15 / PB0..PB15 / PC0..PC15 / PD0..PD15 / PE0..PE15）
 */
export function parseStm32PortPin(raw: string): Stm32PortPin | null {
  const match = /^P([A-E])(\d{1,2})$/i.exec(raw.trim());
  if (!match) return null;
  const port = match[1].toUpperCase() as Stm32PortLetter;
  const pin = Number.parseInt(match[2], 10);
  if (pin < 0 || pin > 15) return null;
  const portIndex = STM32_PORTS.indexOf(port);
  return {
    port,
    pin,
    gpio: portIndex * 16 + pin,
    name: `P${port}${pin}`,
  };
}

/**
 * 检测字符串是否形似 STM32 端口引脚名（用于识别非法端口如 PZ0 或越界引脚如 PA16）
 */
export function looksLikeStm32PortPin(raw: string): boolean {
  return /^P[A-Z]\d+$/i.test(raw.trim());
}

/**
 * 将线性数字编号 (0..79) 格式化为 STM32 端口引脚名 (PA0..PE15)
 */
export function formatStm32PortPin(gpio: number): string | null {
  if (!Number.isInteger(gpio) || gpio < 0 || gpio >= STM32_PORTS.length * 16) {
    return null;
  }
  const port = STM32_PORTS[Math.floor(gpio / 16)];
  const pin = gpio % 16;
  return `P${port}${pin}`;
}

// ============================================================================
// 内置 MCU 能力表定义
// ============================================================================

export const ESP32_S3_MCU_PROFILE: McuChipProfile = {
  chip: "esp32s3",
  displayName: "ESP32-S3",
  architecture: "xtensa",
  framework: "esp-idf",
  minGpio: ESP32_S3_MIN_GPIO,
  maxGpio: ESP32_S3_MAX_GPIO,
  unavailableGpios: ESP32_S3_UNAVAILABLE_GPIOS,
  inputOnlyGpios: new Set(),
  flashReservedGpios: ESP32_S3_FLASH_RESERVED_GPIOS,
  octalPsramGpios: ESP32_S3_OCTAL_PSRAM_GPIOS,
  strappingPins: ESP32_S3_STRAPPING_PIN_INFO,
  nativeUsbGpios: ESP32_S3_NATIVE_USB_GPIOS,
  uart0Gpios: ESP32_S3_UART0_GPIOS,
  swdDebugGpios: {},
  adc1Gpios: ESP32_S3_ADC1_GPIOS,
  adc2Gpios: ESP32_S3_ADC2_GPIOS,
  preferredFreeGpios: ESP32_S3_PREFERRED_FREE_GPIOS,
  validBusHosts: ESP32_S3_VALID_BUS_HOSTS,
  supportsPsramModes: ["none", "quad", "octal"],
  supportsNativeUsb: true,
};

export const ESP32_C3_MCU_PROFILE: McuChipProfile = {
  chip: "esp32c3",
  displayName: "ESP32-C3 (RISC-V)",
  architecture: "riscv",
  framework: "esp-idf",
  minGpio: 0,
  maxGpio: 21,
  unavailableGpios: new Set(),
  inputOnlyGpios: new Set(),
  flashReservedGpios: new Set([12, 13, 14, 15, 16, 17]),
  octalPsramGpios: new Set(),
  strappingPins: {
    2: "ESP32-C3 启动绑带脚（上电需保持高电平以确保 SPI Flash 正常启动）",
    8: "ESP32-C3 启动绑带与 ROM 日志脚（下载模式需为高电平）",
    9: "ESP32-C3 Boot 模式选择脚（拉低进入下载模式，默认内部上拉）",
  },
  nativeUsbGpios: new Set([18, 19]),
  uart0Gpios: new Set([20, 21]),
  swdDebugGpios: {},
  adc1Gpios: new Set([0, 1, 2, 3, 4]),
  adc2Gpios: new Set([5]),
  preferredFreeGpios: [4, 5, 6, 7, 10, 0, 1, 3],
  validBusHosts: {
    SPI: ["SPI2_HOST"],
    I2C: ["I2C_NUM_0"],
    UART: ["UART_NUM_0", "UART_NUM_1"],
    PWM: ["LEDC_LOW_SPEED_MODE"],
    ADC: ["ADC_UNIT_1", "ADC_UNIT_2"],
  },
  supportsPsramModes: ["none"],
  supportsNativeUsb: true,
};

export const ESP32_CLASSIC_MCU_PROFILE: McuChipProfile = {
  chip: "esp32",
  displayName: "ESP32 (Classic)",
  architecture: "xtensa",
  framework: "esp-idf",
  minGpio: 0,
  maxGpio: 39,
  unavailableGpios: new Set([20, 24, 28, 29, 30, 31]),
  inputOnlyGpios: new Set([34, 35, 36, 37, 38, 39]),
  flashReservedGpios: new Set([6, 7, 8, 9, 10, 11]),
  octalPsramGpios: new Set(),
  strappingPins: {
    0: "ESP32 Boot 模式选择脚（拉低进入下载模式，默认内部上拉）",
    2: "ESP32 启动绑带脚（下载模式需拉低或浮空）",
    5: "ESP32 SDIO 从机时序绑带脚（默认内部上拉）",
    12: "ESP32 MTDI / VDD_SDIO 电压选择脚（上电拉高将切换 1.8V，可能导致 3.3V Flash 启动失败）",
    15: "ESP32 MTDO / ROM 启动日志控制脚（默认内部上拉）",
  },
  nativeUsbGpios: new Set(),
  uart0Gpios: new Set([1, 3]),
  swdDebugGpios: {},
  adc1Gpios: new Set([32, 33, 34, 35, 36, 37, 38, 39]),
  adc2Gpios: new Set([0, 2, 4, 12, 13, 14, 15, 25, 26, 27]),
  preferredFreeGpios: [16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 4, 13, 14],
  validBusHosts: {
    SPI: ["SPI2_HOST", "SPI3_HOST", "HSPI_HOST", "VSPI_HOST"],
    I2C: ["I2C_NUM_0", "I2C_NUM_1"],
    UART: ["UART_NUM_0", "UART_NUM_1", "UART_NUM_2"],
    PWM: ["LEDC_LOW_SPEED_MODE", "LEDC_HIGH_SPEED_MODE", "MCPWM_UNIT_0", "MCPWM_UNIT_1"],
    ADC: ["ADC_UNIT_1", "ADC_UNIT_2"],
  },
  supportsPsramModes: ["none", "quad"],
  supportsNativeUsb: false,
};

export const STM32F407_MCU_PROFILE: McuChipProfile = {
  chip: "stm32f407",
  displayName: "STM32F407 (ARM Cortex-M4 HAL)",
  architecture: "arm-cortex-m4",
  framework: "stm32-hal",
  minGpio: 0,
  maxGpio: 79, // PA0..PA15 (0..15), PB0..PB15 (16..31), PC0..PC15 (32..47), PD0..PD15 (48..63), PE0..PE15 (64..79)
  unavailableGpios: new Set(),
  inputOnlyGpios: new Set(),
  flashReservedGpios: new Set(),
  octalPsramGpios: new Set(),
  strappingPins: {
    18: "PB2 (BOOT1) 启动配置引脚，外部强上拉可能影响 System Memory 启动模式",
  },
  nativeUsbGpios: new Set([11, 12]), // PA11 (OTG_FS_DM), PA12 (OTG_FS_DP)
  uart0Gpios: new Set(),
  swdDebugGpios: {
    13: "PA13 (SWDIO) 为 STM32 SWD 在线调试/烧录引脚，复用将导致 ST-Link/J-Link 无法连接",
    14: "PA14 (SWCLK) 为 STM32 SWD 在线调试/烧录时钟引脚，复用将导致 ST-Link/J-Link 无法连接",
  },
  adc1Gpios: new Set([0, 1, 2, 3, 4, 5, 6, 7, 16, 17, 32, 33, 34, 35, 36, 37]),
  adc2Gpios: new Set(),
  preferredFreeGpios: [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 17, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
    32, 33, 34, 35, 45, 48, 49, 50, 51, 60, 61, 62, 63,
  ],
  validBusHosts: {
    SPI: ["SPI1", "SPI2", "SPI3"],
    I2C: ["I2C1", "I2C2", "I2C3"],
    UART: ["USART1", "USART2", "USART3", "UART4", "UART5", "USART6"],
    PWM: ["TIM1", "TIM2", "TIM3", "TIM4", "TIM5", "TIM8"],
    ADC: ["ADC1", "ADC2", "ADC3"],
  },
  supportsPsramModes: ["none"],
  supportsNativeUsb: true,
  portPinNaming: "stm32_port_pin",
};

export const BUILTIN_MCU_PROFILES: Readonly<Record<BuiltinChipId, McuChipProfile>> = {
  esp32s3: ESP32_S3_MCU_PROFILE,
  esp32c3: ESP32_C3_MCU_PROFILE,
  esp32: ESP32_CLASSIC_MCU_PROFILE,
  stm32f407: STM32F407_MCU_PROFILE,
};

export function getMcuProfile(rawChip: string): McuChipProfile | null {
  const normalized = normalizeChipId(rawChip);
  return normalized ? BUILTIN_MCU_PROFILES[normalized] : null;
}

export function listMcuProfiles(): McuChipProfile[] {
  return Object.values(BUILTIN_MCU_PROFILES);
}

/**
 * 检查某 MCU 引脚是否支持指定 PinMode（含 ESP32 Classic 仅输入脚 GPIO34~39 校验）
 */
export function isMcuGpioCapableOfMode(
  profile: McuChipProfile,
  gpio: number,
  mode: PinMode
): boolean {
  if (
    !Number.isInteger(gpio) ||
    gpio < profile.minGpio ||
    gpio > profile.maxGpio ||
    profile.unavailableGpios.has(gpio)
  ) {
    return false;
  }

  if (mode === "adc") {
    return profile.adc1Gpios.has(gpio) || profile.adc2Gpios.has(gpio);
  }

  if (profile.inputOnlyGpios.has(gpio)) {
    // 仅输入脚只能作为 input 或 adc
    return mode === "input";
  }

  return true;
}

// ============================================================================
// 多 MCU 内置板级模板（在保留原有 4 套 ESP32-S3 模板基础上扩展）
// ============================================================================

export const EXTRA_MCU_BOARD_TEMPLATES: readonly BoardTemplate[] = [
  {
    id: "board_esp32c3_devkitm1_n4",
    name: "ESP32-C3-DevKitM-1 (4MB)",
    vendor: "Espressif",
    description: "RISC-V 单核 160MHz，4MB Flash，无外部 PSRAM，支持原生 USB Serial/JTAG 与 UART0。",
    tags: ["esp32c3", "riscv", "4mb", "devkit"],
    board: {
      mcuId: "mcu_esp32c3",
      chip: "esp32c3",
      boardName: "ESP32-C3-DevKitM-1 (4MB)",
      flashSizeMB: 4,
      psramMode: "none",
      cpuFreqMHz: 160,
      usbConnection: "both",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_160: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    } satisfies BoardConfig,
  },
  {
    id: "board_esp32c3_supermini",
    name: "ESP32-C3 SuperMini (Native USB)",
    vendor: "Generic",
    description: "紧凑型 ESP32-C3 RISC-V 开发板，4MB Flash，原生 USB 下载与调试。",
    tags: ["esp32c3", "riscv", "native-usb", "compact"],
    board: {
      mcuId: "mcu_esp32c3",
      chip: "esp32c3",
      boardName: "ESP32-C3 SuperMini",
      flashSizeMB: 4,
      psramMode: "none",
      cpuFreqMHz: 160,
      usbConnection: "native_usb",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_160: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_esp32_devkitv1_wroom32",
    name: "ESP32-DevKitC / WROOM-32 (4MB)",
    vendor: "Espressif",
    description: "经典双核 ESP32 (Xtensa LX6 240MHz)，4MB Flash，GPIO34~39 仅支持输入，串口下载。",
    tags: ["esp32", "classic", "wroom32", "4mb"],
    board: {
      mcuId: "mcu_esp32",
      chip: "esp32",
      boardName: "ESP32-DevKitC (WROOM-32)",
      flashSizeMB: 4,
      psramMode: "none",
      cpuFreqMHz: 240,
      usbConnection: "ch343p_uart",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_esp32_wrover_e_n16r8",
    name: "ESP32-WROVER-E (16MB + Quad PSRAM)",
    vendor: "Espressif",
    description: "经典双核 ESP32 + 16MB Flash + Quad PSRAM，适合多页面 LVGL 缓存。",
    tags: ["esp32", "wrover", "quad-psram", "16mb"],
    board: {
      mcuId: "mcu_esp32",
      chip: "esp32",
      boardName: "ESP32-WROVER-E (N16R8)",
      flashSizeMB: 16,
      psramMode: "quad",
      cpuFreqMHz: 240,
      usbConnection: "ch343p_uart",
      sdkconfigOverrides: {
        CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
        CONFIG_SPIRAM: true,
        CONFIG_LV_COLOR_DEPTH_16: true,
      },
    },
  },
  {
    id: "board_stm32f407vg_discovery",
    name: "STM32F407VG Discovery / Core Board",
    vendor: "STMicroelectronics",
    description: "ARM Cortex-M4 168MHz (1MB Flash / 192KB SRAM)，支持 PA0~PE15 端口引脚模型与 STM32 HAL 后端骨架。",
    tags: ["stm32", "stm32f407", "cortex-m4", "hal"],
    board: {
      mcuId: "mcu_stm32f407",
      chip: "stm32f407",
      boardName: "STM32F407VG Discovery",
      flashSizeMB: 1,
      psramMode: "none",
      cpuFreqMHz: 168,
      usbConnection: "ch343p_uart",
      sdkconfigOverrides: {
        NEXORA_BACKEND_TARGET: "stm32_hal",
      },
    },
  },
];

export const ALL_BUILTIN_BOARD_TEMPLATES: readonly BoardTemplate[] = [
  ...ESP32_S3_BOARD_TEMPLATES,
  ...EXTRA_MCU_BOARD_TEMPLATES,
];

/**
 * 对应 @nexora/core-model PluginRegistry 的内置 MCU 插件清单
 */
export const BUILTIN_MCU_PLUGINS: readonly McuPlugin[] = [
  {
    id: "plugin_mcu_esp32s3",
    kind: "mcu",
    name: "ESP32-S3 MCU Support",
    version: "1.0.0",
    description: "Espressif ESP32-S3 (Xtensa LX7, Octal PSRAM, Native USB)",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit"],
    source: "builtin",
    chip: "esp32s3",
    framework: "esp-idf",
    gpioRange: { min: 0, max: 48 },
    reservedGpios: [22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32],
    strappingGpios: [0, 3, 45, 46],
    supportedBuses: ["SPI", "I2C", "UART", "PWM", "ADC"],
  },
  {
    id: "plugin_mcu_esp32c3",
    kind: "mcu",
    name: "ESP32-C3 MCU Support",
    version: "1.0.0",
    description: "Espressif ESP32-C3 (RISC-V, 160MHz, Native USB)",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit"],
    source: "builtin",
    chip: "esp32c3",
    framework: "esp-idf",
    gpioRange: { min: 0, max: 21 },
    reservedGpios: [12, 13, 14, 15, 16, 17],
    strappingGpios: [2, 8, 9],
    supportedBuses: ["SPI", "I2C", "UART", "PWM", "ADC"],
  },
  {
    id: "plugin_mcu_esp32",
    kind: "mcu",
    name: "ESP32 Classic MCU Support",
    version: "1.0.0",
    description: "Espressif ESP32 Classic (Xtensa LX6, GPIO34~39 Input-Only)",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit"],
    source: "builtin",
    chip: "esp32",
    framework: "esp-idf",
    gpioRange: { min: 0, max: 39 },
    reservedGpios: [6, 7, 8, 9, 10, 11, 20, 24, 28, 29, 30, 31],
    strappingGpios: [0, 2, 5, 12, 15],
    supportedBuses: ["SPI", "I2C", "UART", "PWM", "ADC"],
  },
  {
    id: "plugin_mcu_stm32f407",
    kind: "mcu",
    name: "STM32F407 HAL Placeholder Plugin",
    version: "1.0.0",
    description: "STMicroelectronics STM32F407 (ARM Cortex-M4, PA0~PE15, STM32 HAL 骨架)",
    author: "Nexora",
    compatibleSchema: "1.x",
    dependencies: [],
    permissions: ["codegen_emit"],
    source: "builtin",
    chip: "stm32f407",
    framework: "stm32cube",
    gpioRange: { min: 0, max: 79 },
    reservedGpios: [13, 14],
    strappingGpios: [18],
    supportedBuses: ["SPI", "I2C", "UART", "PWM", "ADC"],
  },
];

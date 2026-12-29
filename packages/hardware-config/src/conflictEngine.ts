import type {
  HardwareModel,
  PinAssignment,
  PinId,
  ProjectDiagnostic,
  ValidationReport,
} from "@nexora/core-model";
import { isI2cDisplay, resolveDisplayI2cConfig } from "./display.js";
import { checkPeripheralConfig } from "./peripherals.js";
import {
  formatStm32PortPin,
  getMcuProfile,
  isMcuGpioCapableOfMode,
  looksLikeStm32PortPin,
  parseStm32PortPin,
  type McuChipProfile,
} from "./mcu.js";

/**
 * 多 MCU 引脚冲突与外设复用检查引擎
 * 按 hardware.board.chip 自动路由至对应芯片规则：
 * - ESP32-S3（GPIO0~48、封装缺失 22~25、Flash 26~32、Octal PSRAM 33~37、绑带 0/3/45/46、USB 19/20、UART0 43/44）
 * - ESP32-C3（GPIO0~21、Flash 12~17、绑带 2/8/9、USB 18/19、UART0 20/21、ADC1 0~4 / ADC2 5）
 * - ESP32 Classic（GPIO0~39、缺失 20/24/28~31、仅输入脚 34~39、Flash 6~11、绑带 0/2/5/12/15、UART0 1/3）
 * - STM32F407（PA0~PE15 端口引脚校验、SWD PA13/PA14 调试脚冲突、PB2 绑带脚、外设主机复用校验）
 */

export interface PinConflictDiagnostic extends ProjectDiagnostic {
  /** 是否允许用户通过 riskAcknowledged 确认放行 */
  acknowledgeable: boolean;
  /** 用户是否已确认该风险例外 */
  acknowledged: boolean;
  /** 关联的 GPIO 编号（如适用） */
  gpio?: number;
}

export interface PinConflictReport extends ValidationReport {
  chip: string;
  resolvedChip: string | null;
  diagnostics: PinConflictDiagnostic[];
  hardConflicts: PinConflictDiagnostic[];
  unacknowledgedRisks: PinConflictDiagnostic[];
  acknowledgedExceptions: PinConflictDiagnostic[];
}

function pinDisplayName(pin: PinAssignment, profile: McuChipProfile | null): string {
  if (profile?.portPinNaming === "stm32_port_pin") {
    const portPin = formatStm32PortPin(pin.gpio);
    return portPin ? `${portPin}(GPIO${pin.gpio})` : `GPIO${pin.gpio}`;
  }
  return `GPIO${pin.gpio}`;
}

export function analyzeHardwarePinConflicts(hardware: HardwareModel): PinConflictReport {
  const diagnostics: PinConflictDiagnostic[] = [];
  const pinById = new Map<PinId, PinAssignment>();
  const gpioUsage = new Map<number, PinAssignment[]>();
  const profile = getMcuProfile(hardware.board.chip);

  if (!profile) {
    diagnostics.push({
      code: "MCU_UNKNOWN_CHIP",
      severity: "warning",
      message: `未识别的目标芯片 "${hardware.board.chip}"，已仅执行通用重复引脚与引用完整性检查`,
      path: "hardware.board.chip",
      acknowledgeable: false,
      acknowledged: false,
    });
  }

  // 1. 逐引脚合法性与按芯片路由的特殊引脚规则检查
  for (const pin of hardware.pins) {
    if (pinById.has(pin.id)) {
      diagnostics.push({
        code: "PIN_ID_DUPLICATE",
        severity: "error",
        message: `引脚对象 ID "${pin.id}" 重复定义`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}]`,
        acknowledgeable: false,
        acknowledged: false,
        gpio: pin.gpio,
      });
    } else {
      pinById.set(pin.id, pin);
    }

    // STM32F407 端口引脚命名校验（如 PA0..PE15；若 label 形似端口名但无效如 PZ0/PA16 则报硬错）
    if (profile?.portPinNaming === "stm32_port_pin" && looksLikeStm32PortPin(pin.label)) {
      const parsed = parseStm32PortPin(pin.label);
      if (!parsed) {
        diagnostics.push({
          code: "STM32_INVALID_PORT_PIN",
          severity: "error",
          message: `STM32F407 引脚名称 "${pin.label}" 不合法（仅支持 PA0~PA15 / PB0~PB15 / PC0~PC15 / PD0~PD15 / PE0~PE15）`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].label`,
          acknowledgeable: false,
          acknowledged: false,
          gpio: pin.gpio,
        });
        continue;
      }
      if (parsed.gpio !== pin.gpio) {
        diagnostics.push({
          code: "STM32_PORT_PIN_MISMATCH",
          severity: "error",
          message: `STM32F407 引脚 "${pin.label}" 对应线性编号应为 ${parsed.gpio}，但当前 gpio=${pin.gpio}`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          acknowledgeable: false,
          acknowledged: false,
          gpio: pin.gpio,
        });
      }
    }

    const minGpio = profile?.minGpio ?? 0;
    const maxGpio = profile?.maxGpio ?? 48;
    if (!Number.isInteger(pin.gpio) || pin.gpio < minGpio || pin.gpio > maxGpio) {
      diagnostics.push({
        code: "GPIO_OUT_OF_RANGE",
        severity: "error",
        message: `引脚 ${pin.label} 的 GPIO 编号 ${pin.gpio} 超出 ${profile?.displayName ?? hardware.board.chip} 有效范围 (${minGpio}~${maxGpio})`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}].gpio`,
        suggestion: `请分配 ${minGpio}~${maxGpio} 范围内的有效 GPIO 编号`,
        acknowledgeable: false,
        acknowledged: false,
        gpio: pin.gpio,
      });
      continue;
    }

    if (profile && profile.unavailableGpios.has(pin.gpio)) {
      diagnostics.push({
        code: "GPIO_UNAVAILABLE_ON_CHIP",
        severity: "error",
        message: `GPIO${pin.gpio} (${pin.label}) 在 ${profile.displayName} 芯片封装上不存在`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}].gpio`,
        suggestion: "请更换至该芯片支持的可用 GPIO",
        acknowledgeable: false,
        acknowledged: false,
        gpio: pin.gpio,
      });
      continue;
    }

    const list = gpioUsage.get(pin.gpio) ?? [];
    list.push(pin);
    gpioUsage.set(pin.gpio, list);

    const ack = Boolean(pin.riskAcknowledged);
    const pinName = pinDisplayName(pin, profile);

    if (profile) {
      // 1a. SPI Flash 保留脚
      if (profile.flashReservedGpios.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_RESERVED_FLASH_PSRAM",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] ${pinName} (${pin.label}) 为 ${profile.displayName} SPI Flash 保留脚，可能导致系统崩溃`
            : `${pinName} (${pin.label}) 为 ${profile.displayName} SPI Flash 保留引脚，禁止常规外设使用`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请更换至空闲 GPIO",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1b. Octal PSRAM 占用脚（如 ESP32-S3 GPIO33~37）
      if (profile.octalPsramGpios.has(pin.gpio) && hardware.board.psramMode === "octal") {
        diagnostics.push({
          code: "GPIO_RESERVED_OCTAL_PSRAM",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] ${pinName} (${pin.label}) 在 Octal PSRAM 模式下被 PSRAM 占用`
            : `${pinName} (${pin.label}) 被 ${profile.displayName} Octal PSRAM 占用，当前板卡 psramMode="octal"`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请更换其他空闲 GPIO，或将无 Octal PSRAM 的板卡配置为 quad/none",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1c. 启动绑带脚
      const strappingNote = profile.strappingPins[pin.gpio];
      if (strappingNote) {
        diagnostics.push({
          code: "GPIO_STRAPPING_PIN",
          severity: "warning",
          message: ack
            ? `[已确认风险例外] ${pinName} (${pin.label}) 为启动绑带脚：${strappingNote}`
            : `${pinName} (${pin.label}) 为 ${profile.displayName} 启动绑带脚：${strappingNote}`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "如硬件设计确认上电电平安全，可确认风险例外；否则建议更换普通 GPIO",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1d. 原生 USB Serial/JTAG / OTG 引脚冲突
      if (
        profile.supportsNativeUsb &&
        profile.nativeUsbGpios.has(pin.gpio) &&
        (hardware.board.usbConnection === "native_usb" || hardware.board.usbConnection === "both")
      ) {
        diagnostics.push({
          code: "GPIO_NATIVE_USB_CONFLICT",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] ${pinName} (${pin.label}) 与原生 USB (D-/D+) 复用，可能中断 USB 调试/烧录`
            : `${pinName} (${pin.label}) 与 ${profile.displayName} 原生 USB (D-/D+) 冲突`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请改用其他 GPIO，或在仅使用串口下载时将 usbConnection 设为 ch343p_uart",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1e. STM32 SWD 调试脚冲突 (PA13 / PA14)
      const swdNote = profile.swdDebugGpios[pin.gpio];
      if (swdNote) {
        diagnostics.push({
          code: "GPIO_SWD_DEBUG_CONFLICT",
          severity: ack ? "warning" : "error",
          message: ack ? `[已确认风险例外] ${swdNote}` : swdNote,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "除非产品量产禁用 SWD，否则请避开 PA13/PA14",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1f. UART0 下载与控制台口
      if (
        profile.uart0Gpios.has(pin.gpio) &&
        (hardware.board.usbConnection === "ch343p_uart" || hardware.board.usbConnection === "both") &&
        pin.mode !== "uart"
      ) {
        diagnostics.push({
          code: "GPIO_UART0_CONSOLE_CONFLICT",
          severity: "warning",
          message: ack
            ? `[已确认风险例外] ${pinName} (${pin.label}) 与 UART0 下载/日志口复用`
            : `${pinName} (${pin.label}) 为 ${profile.displayName} 默认 UART0 下载/日志脚，用作 ${pin.mode} 可能影响串口通信`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "建议更换普通 GPIO，或确认硬件设计允许复用 UART0 引脚",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1g. 仅输入脚 (如 ESP32 Classic GPIO34~39) 输出/上下拉检查
      if (profile.inputOnlyGpios.has(pin.gpio)) {
        if (pin.mode !== "input" && pin.mode !== "adc") {
          diagnostics.push({
            code: "GPIO_INPUT_ONLY_CONFLICT",
            severity: "error",
            message: `${pinName} (${pin.label}) 在 ${profile.displayName} 上为仅输入脚 (Input-Only)，禁止用作 "${pin.mode}" 模式`,
            targetId: pin.id,
            targetKind: "pin",
            path: `hardware.pins[${pin.id}].mode`,
            suggestion: "请改用支持输出的 GPIO，或仅将其用于 input / adc 采样",
            acknowledgeable: false,
            acknowledged: false,
            gpio: pin.gpio,
          });
        } else if (pin.pull !== "none") {
          diagnostics.push({
            code: "GPIO_INPUT_ONLY_NO_PULL",
            severity: "warning",
            message: `${pinName} (${pin.label}) 无内部上下拉电阻，软件配置 pull="${pin.pull}" 不会生效`,
            targetId: pin.id,
            targetKind: "pin",
            path: `hardware.pins[${pin.id}].pull`,
            suggestion: "请在硬件原理图上外接上下拉电阻",
            acknowledgeable: true,
            acknowledged: ack,
            gpio: pin.gpio,
          });
        }
      } else if (!isMcuGpioCapableOfMode(profile, pin.gpio, pin.mode)) {
        // 1h. 其他引脚功能能力检查（如不支持 ADC 的脚）
        diagnostics.push({
          code: "GPIO_MODE_UNSUPPORTED",
          severity: "error",
          message: `${pinName} (${pin.label}) 不支持 "${pin.mode}" 模式`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].mode`,
          suggestion: "请将该外设分配至芯片支持的对应功能引脚",
          acknowledgeable: false,
          acknowledged: false,
          gpio: pin.gpio,
        });
      }

      if (pin.mode === "adc" && profile.adc2Gpios.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_ADC2_WIFI_WARNING",
          severity: "warning",
          message: `${pinName} (${pin.label}) 属于 ADC2，在启用 Wi-Fi 时不可同时采样`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "优先选用 ADC1 引脚以避免与 Wi-Fi 冲突",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }
    }
  }

  // 2. GPIO 重复分配冲突检查（不可忽略的硬冲突）
  for (const [gpio, assignedPins] of gpioUsage.entries()) {
    if (assignedPins.length > 1) {
      const desc = assignedPins.map((p) => `${p.label}(${p.id})`).join(", ");
      const gpioLabel = profile?.portPinNaming === "stm32_port_pin"
        ? `${formatStm32PortPin(gpio) ?? `GPIO${gpio}`}`
        : `GPIO${gpio}`;
      diagnostics.push({
        code: "GPIO_DUPLICATE_ASSIGNMENT",
        severity: "error",
        message: `${gpioLabel} 被重复分配给多个对象：${desc}`,
        targetId: assignedPins[0].id,
        targetKind: "pin",
        path: "hardware.pins",
        suggestion: "请在硬件配置中为冲突信号重新分配互不重复的 GPIO",
        acknowledgeable: false,
        acknowledged: false,
        gpio,
      });
    }
  }

  // 3. 总线配置与外设复用检查
  const busHostUsage = new Map<string, string[]>();
  const pinConsumers = new Map<
    PinId,
    Array<{ id: string; kind: "bus" | "peripheral" | "display" | "touch"; mode: string }>
  >();

  const addConsumer = (
    pinId: PinId,
    consumer: { id: string; kind: "bus" | "peripheral" | "display" | "touch"; mode: string }
  ) => {
    const list = pinConsumers.get(pinId) ?? [];
    list.push(consumer);
    pinConsumers.set(pinId, list);
  };

  for (const bus of hardware.buses) {
    const hostList = busHostUsage.get(bus.host) ?? [];
    hostList.push(bus.id);
    busHostUsage.set(bus.host, hostList);

    if (profile) {
      const validHosts = profile.validBusHosts[bus.kind];
      if (validHosts && !validHosts.includes(bus.host)) {
        diagnostics.push({
          code: "BUS_HOST_INVALID",
          severity: "warning",
          message: `总线 "${bus.name}" (${bus.kind}) 的主机名 "${bus.host}" 不在 ${profile.displayName} 推荐列表 (${validHosts.join(", ")}) 中`,
          targetId: bus.id,
          targetKind: "bus",
          path: `hardware.buses[${bus.id}].host`,
          acknowledgeable: false,
          acknowledged: false,
        });
      }
    }

    for (const pinId of bus.pinIds) {
      if (!pinById.has(pinId)) {
        diagnostics.push({
          code: "BUS_PIN_MISSING",
          severity: "error",
          message: `总线 "${bus.name}" 引用的引脚 "${pinId}" 不存在`,
          targetId: bus.id,
          targetKind: "bus",
          path: `hardware.buses[${bus.id}].pinIds`,
          acknowledgeable: false,
          acknowledged: false,
        });
      } else {
        addConsumer(pinId, { id: bus.id, kind: "bus", mode: bus.kind.toLowerCase() });
      }
    }
  }

  for (const [host, busIds] of busHostUsage.entries()) {
    if (busIds.length > 1) {
      diagnostics.push({
        code: "BUS_HOST_DUPLICATE",
        severity: "error",
        message: `外设总线主机 "${host}" 被重复分配给多个总线：${busIds.join(", ")}`,
        targetId: busIds[0],
        targetKind: "bus",
        path: "hardware.buses",
        suggestion: "请为其中一个总线切换至其他可用外设主机",
        acknowledgeable: false,
        acknowledged: false,
      });
    }
  }

  // 4. 屏幕配置完整性检查（支持 SPI 屏幕 ST7789/ILI9341/ST7796 及 I2C OLED SSD1306）
  const disp = hardware.display;
  if (!disp || disp.width <= 0 || disp.height <= 0) {
    diagnostics.push({
      code: "DISPLAY_INVALID_RESOLUTION",
      severity: "error",
      message: "屏幕分辨率必须为正整数",
      path: "hardware.display",
      acknowledgeable: false,
      acknowledged: false,
    });
  } else if (isI2cDisplay(disp)) {
    const i2cCfg = resolveDisplayI2cConfig(hardware);
    if (!i2cCfg || !hardware.buses.some((b) => b.id === i2cCfg.busId && b.kind === "I2C")) {
      diagnostics.push({
        code: "DISPLAY_I2C_BUS_MISSING",
        severity: "error",
        message: `I2C 屏幕 ${disp.driverIc} 未绑定有效的 I2C 总线`,
        path: "hardware.display.i2c.busId",
        acknowledgeable: false,
        acknowledged: false,
      });
    }
    if (i2cCfg) {
      if (i2cCfg.address < 0x08 || i2cCfg.address > 0x77) {
        diagnostics.push({
          code: "DISPLAY_I2C_ADDRESS_INVALID",
          severity: "error",
          message: `I2C 屏幕从机地址 0x${i2cCfg.address.toString(16)} 超出 7-bit I2C 有效范围 (0x08~0x77)`,
          path: "hardware.display.i2c.address",
          acknowledgeable: false,
          acknowledged: false,
        });
      }
      if (i2cCfg.freqHz < 10_000 || i2cCfg.freqHz > 1_000_000) {
        diagnostics.push({
          code: "DISPLAY_I2C_FREQ_INVALID",
          severity: "warning",
          message: `I2C 屏幕频率 ${i2cCfg.freqHz} Hz 超出常见范围 (10kHz ~ 1MHz)`,
          path: "hardware.display.i2c.freqHz",
          acknowledgeable: true,
          acknowledged: false,
        });
      }
      for (const sig of ["sda", "scl"] as const) {
        const pinId = sig === "sda" ? i2cCfg.sdaPinId : i2cCfg.sclPinId;
        if (!pinId || !pinById.has(pinId)) {
          diagnostics.push({
            code: "DISPLAY_I2C_PIN_MISSING",
            severity: "error",
            message: `I2C 屏幕必需信号 ${sig.toUpperCase()} 引用的引脚 "${pinId ?? ""}" 未配置或不存在`,
            targetId: pinId ?? undefined,
            targetKind: "pin",
            path: `hardware.display.i2c.pins.${sig}`,
            acknowledgeable: false,
            acknowledged: false,
          });
        } else {
          addConsumer(pinId, { id: disp.profileId, kind: "display", mode: sig });
        }
      }
      if (i2cCfg.rstPinId) {
        if (!pinById.has(i2cCfg.rstPinId)) {
          diagnostics.push({
            code: "DISPLAY_I2C_OPTIONAL_PIN_MISSING",
            severity: "error",
            message: `I2C 屏幕复位信号 RST 引用的引脚 "${i2cCfg.rstPinId}" 不存在`,
            targetId: i2cCfg.rstPinId,
            targetKind: "pin",
            path: "hardware.display.i2c.pins.rst",
            acknowledgeable: false,
            acknowledged: false,
          });
        } else {
          addConsumer(i2cCfg.rstPinId, { id: disp.profileId, kind: "display", mode: "rst" });
        }
      }
    }
  } else if (disp.interface === "SPI") {
    if (!disp.spi) {
      diagnostics.push({
        code: "DISPLAY_SPI_CONFIG_MISSING",
        severity: "error",
        message: "SPI 屏幕缺少 hardware.display.spi 配置",
        path: "hardware.display.spi",
        acknowledgeable: false,
        acknowledged: false,
      });
    } else {
      if (disp.spi.freqHz <= 0 || disp.spi.freqHz > 80_000_000) {
        diagnostics.push({
          code: "DISPLAY_SPI_FREQ_INVALID",
          severity: "warning",
          message: `${disp.driverIc}/SPI 屏幕时钟频率 ${disp.spi.freqHz} Hz 超出常规范围 (1Hz ~ 80MHz)`,
          path: "hardware.display.spi.freqHz",
          suggestion: "SPI 屏幕通常建议配置为 20MHz ~ 40MHz",
          acknowledgeable: true,
          acknowledged: false,
        });
      }

      if (!hardware.buses.some((b) => b.id === disp.spi?.busId)) {
        diagnostics.push({
          code: "DISPLAY_SPI_BUS_MISSING",
          severity: "error",
          message: `屏幕引用的 SPI 总线 "${disp.spi.busId}" 不存在`,
          targetId: disp.spi.busId,
          targetKind: "bus",
          path: "hardware.display.spi.busId",
          acknowledgeable: false,
          acknowledged: false,
        });
      }

      for (const sig of ["mosi", "sclk", "cs", "dc"] as const) {
        const pinId = disp.spi.pins[sig];
        if (!pinId || !pinById.has(pinId)) {
          diagnostics.push({
            code: "DISPLAY_SPI_PIN_MISSING",
            severity: "error",
            message: `SPI 屏幕必需信号 ${sig.toUpperCase()} 引用的引脚 "${pinId ?? ""}" 未配置或不存在`,
            targetId: pinId,
            targetKind: "pin",
            path: `hardware.display.spi.pins.${sig}`,
            acknowledgeable: false,
            acknowledged: false,
          });
        } else {
          addConsumer(pinId, { id: disp.profileId, kind: "display", mode: sig });
        }
      }

      for (const optSig of ["rst", "bl"] as const) {
        const pinId = disp.spi.pins[optSig];
        if (pinId) {
          if (!pinById.has(pinId)) {
            diagnostics.push({
              code: "DISPLAY_SPI_OPTIONAL_PIN_MISSING",
              severity: "error",
              message: `SPI 屏幕可选信号 ${optSig.toUpperCase()} 引用的引脚 "${pinId}" 不存在`,
              targetId: pinId,
              targetKind: "pin",
              path: `hardware.display.spi.pins.${optSig}`,
              acknowledgeable: false,
              acknowledged: false,
            });
          } else {
            addConsumer(pinId, { id: disp.profileId, kind: "display", mode: optSig });
          }
        }
      }
    }
  }

  // 4b. 触摸控制器校验
  if (disp?.touch?.enabled) {
    if (!disp.touch.busId || !hardware.buses.some((b) => b.id === disp.touch?.busId)) {
      diagnostics.push({
        code: "TOUCH_BUS_MISSING",
        severity: "error",
        message: `触摸控制器 ${disp.touch.controller} 已启用但未绑定有效总线`,
        path: "hardware.display.touch.busId",
        acknowledgeable: false,
        acknowledged: false,
      });
    }
    if (disp.touch.intPinId) {
      if (!pinById.has(disp.touch.intPinId)) {
        diagnostics.push({
          code: "TOUCH_INT_PIN_MISSING",
          severity: "error",
          message: `触摸中断引脚 "${disp.touch.intPinId}" 不存在`,
          targetId: disp.touch.intPinId,
          targetKind: "pin",
          path: "hardware.display.touch.intPinId",
          acknowledgeable: false,
          acknowledged: false,
        });
      } else {
        addConsumer(disp.touch.intPinId, { id: disp.touch.controller, kind: "touch", mode: "int" });
      }
    }
    if (disp.touch.rstPinId) {
      if (!pinById.has(disp.touch.rstPinId)) {
        diagnostics.push({
          code: "TOUCH_RST_PIN_MISSING",
          severity: "error",
          message: `触摸复位引脚 "${disp.touch.rstPinId}" 不存在`,
          targetId: disp.touch.rstPinId,
          targetKind: "pin",
          path: "hardware.display.touch.rstPinId",
          acknowledgeable: false,
          acknowledged: false,
        });
      } else {
        addConsumer(disp.touch.rstPinId, { id: disp.touch.controller, kind: "touch", mode: "rst" });
      }
    }
  }

  // 5. 外设引用与复用冲突检查
  for (const periph of hardware.peripherals) {
    if (periph.busId && !hardware.buses.some((b) => b.id === periph.busId)) {
      diagnostics.push({
        code: "PERIPHERAL_BUS_MISSING",
        severity: "error",
        message: `外设 "${periph.name}" 引用的总线 "${periph.busId}" 不存在`,
        targetId: periph.id,
        targetKind: "peripheral",
        path: `hardware.peripherals[${periph.id}].busId`,
        acknowledgeable: false,
        acknowledged: false,
      });
    }
    for (const pinId of periph.pinIds) {
      if (!pinById.has(pinId)) {
        diagnostics.push({
          code: "PERIPHERAL_PIN_MISSING",
          severity: "error",
          message: `外设 "${periph.name}" 引用的引脚 "${pinId}" 不存在`,
          targetId: periph.id,
          targetKind: "peripheral",
          path: `hardware.peripherals[${periph.id}].pinIds`,
          acknowledgeable: false,
          acknowledged: false,
        });
      } else {
        addConsumer(pinId, { id: periph.id, kind: "peripheral", mode: periph.kind });
      }
    }
  }

  for (const d of checkPeripheralConfig(hardware)) diagnostics.push({ ...d, acknowledgeable: false, acknowledged: false });

  // 6. 同一 PinId 被多个不兼容模块复用检查（允许 SPI 总线与屏幕共享 MOSI/SCLK，允许 I2C 总线与屏幕共享 SDA/SCL）
  for (const [pinId, consumers] of pinConsumers.entries()) {
    if (consumers.length <= 1) continue;
    const isAllowedSpiBusDisplayShare =
      consumers.length === 2 &&
      consumers.some((c) => c.kind === "bus" && c.mode === "spi") &&
      consumers.some((c) => c.kind === "display" && (c.mode === "mosi" || c.mode === "sclk"));
    const isAllowedI2cBusDisplayShare =
      consumers.length === 2 &&
      consumers.some((c) => c.kind === "bus" && c.mode === "i2c") &&
      consumers.some((c) => c.kind === "display" && (c.mode === "sda" || c.mode === "scl"));

    if (!isAllowedSpiBusDisplayShare && !isAllowedI2cBusDisplayShare) {
      const pin = pinById.get(pinId);
      diagnostics.push({
        code: "PIN_MULTIPLEX_CONFLICT",
        severity: "error",
        message: `引脚 ${pin?.label ?? pinId} (GPIO${pin?.gpio ?? "?"}) 被多个不兼容外设复用：${consumers.map((c) => `${c.kind}:${c.id}`).join(", ")}`,
        targetId: pinId,
        targetKind: "pin",
        path: `hardware.pins[${pinId}]`,
        suggestion: "请为其中一个外设分配独立的 GPIO 引脚",
        acknowledgeable: false,
        acknowledged: false,
        gpio: pin?.gpio,
      });
    }
  }

  const hardConflicts = diagnostics.filter((d) => d.severity === "error" && !d.acknowledgeable);
  const unacknowledgedRisks = diagnostics.filter(
    (d) => d.severity === "error" && d.acknowledgeable && !d.acknowledged
  );
  const acknowledgedExceptions = diagnostics.filter((d) => d.acknowledgeable && d.acknowledged);

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;

  return {
    chip: hardware.board.chip,
    resolvedChip: profile?.chip ?? null,
    valid: errorCount === 0,
    errorCount,
    warningCount,
    diagnostics,
    hardConflicts,
    unacknowledgedRisks,
    acknowledgedExceptions,
  };
}

/**
 * 不可变设置指定引脚的风险例外确认标记
 */
export function setPinRiskAcknowledged(
  hardware: HardwareModel,
  pinId: PinId,
  acknowledged: boolean,
  note?: string
): HardwareModel {
  const next: HardwareModel = structuredClone(hardware);
  const pin = next.pins.find((p) => p.id === pinId);
  if (!pin) {
    throw new Error(`未找到引脚对象 "${pinId}"`);
  }
  pin.riskAcknowledged = acknowledged;
  if (note !== undefined) {
    pin.notes = note;
  }
  return next;
}

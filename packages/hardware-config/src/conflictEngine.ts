import type {
  HardwareModel,
  PinAssignment,
  PinId,
  ProjectDiagnostic,
  ValidationReport,
} from "@nexora/core-model";
import {
  ESP32_S3_FLASH_RESERVED_GPIOS,
  ESP32_S3_MAX_GPIO,
  ESP32_S3_MIN_GPIO,
  ESP32_S3_NATIVE_USB_GPIOS,
  ESP32_S3_OCTAL_PSRAM_GPIOS,
  ESP32_S3_STRAPPING_PIN_INFO,
  ESP32_S3_UART0_GPIOS,
  ESP32_S3_UNAVAILABLE_GPIOS,
  ESP32_S3_VALID_BUS_HOSTS,
  isGpioCapableOfMode,
} from "./esp32s3.js";

/**
 * ESP32-S3 完整引脚冲突与外设复用检查引擎
 * 对应需求第 8.5 节：
 * - GPIO 重复分配（硬冲突，不可忽略）
 * - 不存在的 GPIO / 越界 GPIO（硬冲突，不可忽略）
 * - SPI Flash 保留脚 (GPIO26~32) 与 Octal PSRAM 保留脚 (GPIO33~37)
 * - 启动绑带脚 (GPIO0/3/45/46)
 * - 原生 USB Serial/JTAG (GPIO19/20) 与 UART0 下载口 (GPIO43/44) 冲突
 * - 外设/总线复用、ADC 能力与屏幕/触摸引脚完整性校验
 * - 支持用户确认风险例外 (riskAcknowledged)，并明确区分硬冲突与可放行风险。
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
  diagnostics: PinConflictDiagnostic[];
  /** 不可忽略的硬冲突 */
  hardConflicts: PinConflictDiagnostic[];
  /** 未确认的高风险项（阻止默认通过，需用户确认例外或改脚） */
  unacknowledgedRisks: PinConflictDiagnostic[];
  /** 用户已确认的风险例外（仍保留 warning 提示风险） */
  acknowledgedExceptions: PinConflictDiagnostic[];
}

export function analyzeHardwarePinConflicts(hardware: HardwareModel): PinConflictReport {
  const diagnostics: PinConflictDiagnostic[] = [];
  const pinById = new Map<PinId, PinAssignment>();
  const gpioUsage = new Map<number, PinAssignment[]>();
  const isEsp32S3 = hardware.board.chip === "esp32s3";

  // 1. 逐引脚合法性与 ESP32-S3 特殊引脚规则检查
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

    if (!Number.isInteger(pin.gpio) || pin.gpio < ESP32_S3_MIN_GPIO || pin.gpio > ESP32_S3_MAX_GPIO) {
      diagnostics.push({
        code: "GPIO_OUT_OF_RANGE",
        severity: "error",
        message: `引脚 ${pin.label} 的 GPIO 编号 ${pin.gpio} 超出有效范围 (${ESP32_S3_MIN_GPIO}~${ESP32_S3_MAX_GPIO})`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}].gpio`,
        suggestion: "请分配 0~48 范围内的有效 GPIO 编号",
        acknowledgeable: false,
        acknowledged: false,
        gpio: pin.gpio,
      });
      continue;
    }

    if (isEsp32S3 && ESP32_S3_UNAVAILABLE_GPIOS.has(pin.gpio)) {
      diagnostics.push({
        code: "GPIO_UNAVAILABLE_ON_CHIP",
        severity: "error",
        message: `GPIO${pin.gpio} (${pin.label}) 在 ESP32-S3 芯片封装上不存在（GPIO22~25 不可用）`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}].gpio`,
        suggestion: "请更换至有效 GPIO（如 GPIO4~18、GPIO21、GPIO38~42）",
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

    if (isEsp32S3) {
      // 1a. SPI Flash 保留脚 (GPIO26~32)
      if (ESP32_S3_FLASH_RESERVED_GPIOS.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_RESERVED_FLASH_PSRAM",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] GPIO${pin.gpio} (${pin.label}) 为 ESP32-S3 SPI Flash 保留脚，可能导致系统崩溃`
            : `GPIO${pin.gpio} (${pin.label}) 为 ESP32-S3 SPI Flash 保留引脚 (GPIO26~32)，禁止常规外设使用`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请更换至空闲 GPIO（如 GPIO4~18、GPIO21、GPIO38~42）",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1b. Octal PSRAM 占用脚 (GPIO33~37)
      if (
        ESP32_S3_OCTAL_PSRAM_GPIOS.has(pin.gpio) &&
        hardware.board.psramMode === "octal"
      ) {
        diagnostics.push({
          code: "GPIO_RESERVED_OCTAL_PSRAM",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] GPIO${pin.gpio} (${pin.label}) 在 Octal PSRAM 模式下被 PSRAM 占用`
            : `GPIO${pin.gpio} (${pin.label}) 被 ESP32-S3 Octal PSRAM 占用 (GPIO33~37)，当前板卡 psramMode="octal"`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请更换其他空闲 GPIO，或将无 Octal PSRAM 的板卡配置为 quad/none",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1c. 启动绑带脚 (GPIO0 / 3 / 45 / 46)
      const strappingNote = ESP32_S3_STRAPPING_PIN_INFO[pin.gpio];
      if (strappingNote) {
        diagnostics.push({
          code: "GPIO_STRAPPING_PIN",
          severity: "warning",
          message: ack
            ? `[已确认风险例外] GPIO${pin.gpio} (${pin.label}) 为启动绑带脚：${strappingNote}`
            : `GPIO${pin.gpio} (${pin.label}) 为 ESP32-S3 启动绑带脚：${strappingNote}`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "如硬件设计确认上电电平安全，可确认风险例外；否则建议更换普通 GPIO",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1d. 原生 USB Serial/JTAG (GPIO19 / 20)
      if (
        ESP32_S3_NATIVE_USB_GPIOS.has(pin.gpio) &&
        (hardware.board.usbConnection === "native_usb" || hardware.board.usbConnection === "both")
      ) {
        diagnostics.push({
          code: "GPIO_NATIVE_USB_CONFLICT",
          severity: ack ? "warning" : "error",
          message: ack
            ? `[已确认风险例外] GPIO${pin.gpio} (${pin.label}) 与原生 USB (D-/D+) 复用，可能中断 USB 调试/烧录`
            : `GPIO${pin.gpio} (${pin.label}) 与 ESP32-S3 原生 USB (D-/D+) 冲突`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请改用其他 GPIO，或在仅使用 CH343P 串口时将 usbConnection 设为 ch343p_uart",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1e. UART0 下载与控制台口 (GPIO43 / 44)
      if (
        ESP32_S3_UART0_GPIOS.has(pin.gpio) &&
        (hardware.board.usbConnection === "ch343p_uart" || hardware.board.usbConnection === "both") &&
        pin.mode !== "uart"
      ) {
        diagnostics.push({
          code: "GPIO_UART0_CONSOLE_CONFLICT",
          severity: "warning",
          message: ack
            ? `[已确认风险例外] GPIO${pin.gpio} (${pin.label}) 与 UART0 (CH343P 串口日志/下载口) 复用`
            : `GPIO${pin.gpio} (${pin.label}) 为默认 UART0 下载/日志脚，用作 ${pin.mode} 可能影响 CH343P 串口通信`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "建议更换普通 GPIO，或确认硬件设计允许复用 UART0 引脚",
          acknowledgeable: true,
          acknowledged: ack,
          gpio: pin.gpio,
        });
      }

      // 1f. 引脚功能能力检查（如 ADC 只能用于 GPIO1~20）
      if (!isGpioCapableOfMode(pin.gpio, pin.mode)) {
        diagnostics.push({
          code: "GPIO_MODE_UNSUPPORTED",
          severity: "error",
          message: `GPIO${pin.gpio} (${pin.label}) 不支持 "${pin.mode}" 模式（ESP32-S3 ADC 仅支持 GPIO1~20）`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].mode`,
          suggestion: "请将 ADC 外设分配至 ADC1 引脚（GPIO1~10）",
          acknowledgeable: false,
          acknowledged: false,
          gpio: pin.gpio,
        });
      } else if (pin.mode === "adc" && pin.gpio >= 11 && pin.gpio <= 20) {
        diagnostics.push({
          code: "GPIO_ADC2_WIFI_WARNING",
          severity: "warning",
          message: `GPIO${pin.gpio} (${pin.label}) 属于 ADC2，在启用 Wi-Fi 时不可同时采样`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "优先选用 ADC1 引脚（GPIO1~10）以避免与 Wi-Fi 冲突",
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
      diagnostics.push({
        code: "GPIO_DUPLICATE_ASSIGNMENT",
        severity: "error",
        message: `GPIO${gpio} 被重复分配给多个对象：${desc}`,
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
  const pinConsumers = new Map<PinId, Array<{ id: string; kind: "bus" | "peripheral" | "display" | "touch"; mode: string }>>();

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

    if (isEsp32S3) {
      const validHosts = ESP32_S3_VALID_BUS_HOSTS[bus.kind];
      if (validHosts && !validHosts.includes(bus.host)) {
        diagnostics.push({
          code: "BUS_HOST_INVALID",
          severity: "warning",
          message: `总线 "${bus.name}" (${bus.kind}) 的主机名 "${bus.host}" 不在 ESP32-S3 推荐列表 (${validHosts.join(", ")}) 中`,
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
        suggestion: "请为其中一个总线切换至其他可用外设主机（如 SPI3_HOST / I2C_NUM_1）",
        acknowledgeable: false,
        acknowledged: false,
      });
    }
  }

  // 4. 屏幕 SPI 引脚与频率完整性检查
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
          message: `ST7789/SPI 屏幕时钟频率 ${disp.spi.freqHz} Hz 超出常规范围 (1Hz ~ 80MHz)`,
          path: "hardware.display.spi.freqHz",
          suggestion: "ST7789 通常建议配置为 20MHz ~ 40MHz",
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

    // 4b. 触摸控制器校验
    if (disp.touch?.enabled) {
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

  // 6. 同一 PinId 被多个不兼容模块复用检查（允许 SPI 总线与挂载其上的屏幕共享 MOSI/SCLK）
  for (const [pinId, consumers] of pinConsumers.entries()) {
    if (consumers.length <= 1) continue;
    const isAllowedBusDisplayShare =
      consumers.length === 2 &&
      consumers.some((c) => c.kind === "bus" && c.mode === "spi") &&
      consumers.some((c) => c.kind === "display" && (c.mode === "mosi" || c.mode === "sclk"));

    if (!isAllowedBusDisplayShare) {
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
 * 不可变设置指定引脚的风险例外确认标记（需求 8.5 节）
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

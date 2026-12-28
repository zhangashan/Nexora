import type {
  HardwareConfigService,
  HardwareModel,
  NexoraProject,
  PinId,
  PinMode,
  ValidationReport,
} from "@nexora/core-model";
import {
  analyzeHardwarePinConflicts,
  setPinRiskAcknowledged,
  type PinConflictReport,
} from "./conflictEngine.js";
import {
  BUILTIN_DISPLAY_PROFILES,
  BUILTIN_TOUCH_PRESETS,
  resolveDisplaySpiGpios,
  resolveTouchPins,
  updateDisplaySpiConfig,
  updateTouchConfig,
  type DisplayProfilePreset,
  type DisplaySpiUpdatePatch,
  type ResolvedDisplaySpiGpios,
  type ResolvedTouchPins,
  type TouchControllerPreset,
} from "./display.js";
import {
  BUILTIN_BOARD_TEMPLATES,
  ESP32_S3_ADC1_GPIOS,
  ESP32_S3_FLASH_RESERVED_GPIOS,
  ESP32_S3_NATIVE_USB_GPIOS,
  ESP32_S3_OCTAL_PSRAM_GPIOS,
  ESP32_S3_PREFERRED_FREE_GPIOS,
  ESP32_S3_STRAPPING_PIN_INFO,
  ESP32_S3_UART0_GPIOS,
  ESP32_S3_UNAVAILABLE_GPIOS,
  isGpioCapableOfMode,
  type BoardTemplate,
} from "./esp32s3.js";

export interface SuggestFreeGpioOptions {
  mode?: PinMode;
  allowStrapping?: boolean;
  allowUart0?: boolean;
}

/**
 * Nexora 硬件配置服务默认实现（实现 @nexora/core-model 的 HardwareConfigService 契约）
 */
export class DefaultHardwareConfigService implements HardwareConfigService {
  private readonly boardTemplates = new Map<string, BoardTemplate>();
  private readonly displayProfiles = new Map<string, DisplayProfilePreset>();
  private readonly touchPresets = new Map<string, TouchControllerPreset>();

  constructor() {
    for (const tpl of BUILTIN_BOARD_TEMPLATES) {
      this.boardTemplates.set(tpl.id, structuredClone(tpl));
    }
    for (const prof of BUILTIN_DISPLAY_PROFILES) {
      this.displayProfiles.set(prof.profileId, structuredClone(prof));
    }
    for (const touch of BUILTIN_TOUCH_PRESETS) {
      this.touchPresets.set(touch.controller, structuredClone(touch));
    }
  }

  validateHardware(hardware: HardwareModel): ValidationReport {
    return analyzeHardwarePinConflicts(hardware);
  }

  analyzePinConflicts(hardware: HardwareModel): PinConflictReport {
    return analyzeHardwarePinConflicts(hardware);
  }

  suggestFreeGpio(hardware: HardwareModel, options?: SuggestFreeGpioOptions): number | null {
    const used = new Set(hardware.pins.map((p) => p.gpio));
    const mode = options?.mode ?? "output";
    const allowStrapping = options?.allowStrapping ?? false;
    const allowUart0 = options?.allowUart0 ?? false;
    const isEsp32S3 = hardware.board.chip === "esp32s3";

    const candidates: number[] =
      mode === "adc"
        ? [...ESP32_S3_ADC1_GPIOS, ...ESP32_S3_PREFERRED_FREE_GPIOS]
        : [...ESP32_S3_PREFERRED_FREE_GPIOS];

    // 补充其余 0..48 编号作为兜底
    for (let gpio = 0; gpio <= 48; gpio += 1) {
      if (!candidates.includes(gpio)) {
        candidates.push(gpio);
      }
    }

    for (const gpio of candidates) {
      if (used.has(gpio)) continue;
      if (isEsp32S3) {
        if (ESP32_S3_UNAVAILABLE_GPIOS.has(gpio)) continue;
        if (ESP32_S3_FLASH_RESERVED_GPIOS.has(gpio)) continue;
        if (hardware.board.psramMode === "octal" && ESP32_S3_OCTAL_PSRAM_GPIOS.has(gpio)) continue;
        if (
          (hardware.board.usbConnection === "native_usb" ||
            hardware.board.usbConnection === "both") &&
          ESP32_S3_NATIVE_USB_GPIOS.has(gpio)
        ) {
          continue;
        }
        if (
          !allowUart0 &&
          (hardware.board.usbConnection === "ch343p_uart" ||
            hardware.board.usbConnection === "both") &&
          ESP32_S3_UART0_GPIOS.has(gpio)
        ) {
          continue;
        }
        if (!allowStrapping && gpio in ESP32_S3_STRAPPING_PIN_INFO) continue;
        if (!isGpioCapableOfMode(gpio, mode)) continue;
      }
      return gpio;
    }

    return null;
  }

  applyDisplayProfile(project: NexoraProject, profileId: string): NexoraProject {
    const preset = this.displayProfiles.get(profileId);
    if (!preset) {
      throw new Error(`未知屏幕驱动预设 "${profileId}"`);
    }

    const next: NexoraProject = structuredClone(project);
    next.meta.displayProfileId = preset.profileId;

    const prevSpi = next.hardware.display.spi;
    const prevTouch = next.hardware.display.touch;

    next.hardware.display = {
      profileId: preset.profileId,
      vendor: preset.vendor,
      model: preset.model,
      sizeInch: preset.sizeInch,
      width: preset.width,
      height: preset.height,
      driverIc: preset.driverIc,
      interface: preset.interface,
      rotation: preset.defaultRotation,
      colorFormat: preset.defaultColorFormat,
      colorOrder: preset.defaultColorOrder,
      invertColors: preset.defaultInvertColors,
      spi:
        preset.interface === "SPI"
          ? {
              busId: prevSpi?.busId ?? "bus_spi2_display",
              freqHz: prevSpi?.freqHz ?? preset.defaultSpiFreqHz,
              pins: prevSpi?.pins ?? {
                mosi: "pin_spi2_mosi",
                sclk: "pin_spi2_sclk",
                cs: "pin_disp_cs",
                dc: "pin_disp_dc",
              },
            }
          : undefined,
      touch: prevTouch,
      bufferLines: preset.defaultBufferLines,
      doubleBuffer: preset.defaultDoubleBuffer,
    };

    // 同步更新所有归属屏幕的 PinAssignment ownerId
    for (const pin of next.hardware.pins) {
      if (pin.ownerKind === "display") {
        pin.ownerId = preset.profileId;
      }
    }

    // 同步更新 UI 页面画布尺寸与总线字节序参数
    for (const page of next.ui.pages) {
      page.width = preset.width;
      page.height = preset.height;
    }

    if (next.hardware.display.spi) {
      const bus = next.hardware.buses.find((b) => b.id === next.hardware.display.spi?.busId);
      if (bus) {
        bus.params.byteOrder = preset.defaultByteOrder;
        bus.params.swapBytes = preset.defaultByteOrder === "big_endian";
      }
    }

    return next;
  }

  listBoardTemplates(): BoardTemplate[] {
    return Array.from(this.boardTemplates.values()).map((t) => structuredClone(t));
  }

  getBoardTemplate(templateId: string): BoardTemplate | undefined {
    const tpl = this.boardTemplates.get(templateId);
    return tpl ? structuredClone(tpl) : undefined;
  }

  registerBoardTemplate(template: BoardTemplate): void {
    this.boardTemplates.set(template.id, structuredClone(template));
  }

  applyBoardTemplate(project: NexoraProject, templateId: string): NexoraProject {
    const tpl = this.boardTemplates.get(templateId);
    if (!tpl) {
      throw new Error(`未知硬件板级模板 "${templateId}"`);
    }
    const next: NexoraProject = structuredClone(project);
    next.hardware.board = structuredClone(tpl.board);
    next.meta.targetMcuId = tpl.board.mcuId;
    return next;
  }

  listDisplayProfiles(): DisplayProfilePreset[] {
    return Array.from(this.displayProfiles.values()).map((p) => structuredClone(p));
  }

  registerDisplayProfile(profile: DisplayProfilePreset): void {
    this.displayProfiles.set(profile.profileId, structuredClone(profile));
  }

  listTouchPresets(): TouchControllerPreset[] {
    return Array.from(this.touchPresets.values()).map((t) => structuredClone(t));
  }

  resolveDisplaySpiGpios(hardware: HardwareModel): ResolvedDisplaySpiGpios | null {
    return resolveDisplaySpiGpios(hardware);
  }

  resolveTouchPins(hardware: HardwareModel): ResolvedTouchPins {
    return resolveTouchPins(hardware);
  }

  updateDisplaySpi(hardware: HardwareModel, patch: DisplaySpiUpdatePatch): HardwareModel {
    return updateDisplaySpiConfig(hardware, patch);
  }

  updateTouch(hardware: HardwareModel, patch: Parameters<typeof updateTouchConfig>[1]): HardwareModel {
    return updateTouchConfig(hardware, patch);
  }

  acknowledgePinRisk(
    hardware: HardwareModel,
    pinId: PinId,
    acknowledged: boolean,
    note?: string
  ): HardwareModel {
    return setPinRiskAcknowledged(hardware, pinId, acknowledged, note);
  }
}

export function createHardwareConfigService(): DefaultHardwareConfigService {
  return new DefaultHardwareConfigService();
}

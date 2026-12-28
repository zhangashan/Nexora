import type {
  BusId,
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
  resolveDisplayI2cConfig,
  resolveDisplaySpiGpios,
  resolveTouchPins,
  updateDisplayI2cConfig,
  updateDisplaySpiConfig,
  type DisplayI2cUpdatePatch,
  type DisplayProfilePreset,
  type DisplaySpiUpdatePatch,
  type ExtendedDisplayConfig,
  type ResolvedDisplayI2cConfig,
  type ResolvedDisplaySpiGpios,
  type ResolvedTouchPins,
  type TouchControllerPreset,
  updateTouchConfig,
} from "./display.js";
import type { BoardTemplate } from "./esp32s3.js";
import {
  ALL_BUILTIN_BOARD_TEMPLATES,
  getMcuProfile,
  isMcuGpioCapableOfMode,
  listMcuProfiles,
  type McuChipProfile,
} from "./mcu.js";

export interface SuggestFreeGpioOptions {
  mode?: PinMode;
  allowStrapping?: boolean;
  allowUart0?: boolean;
}

/**
 * Nexora 多 MCU / 多屏幕硬件配置服务默认实现（实现 @nexora/core-model 的 HardwareConfigService 契约）
 */
export class DefaultHardwareConfigService implements HardwareConfigService {
  private readonly boardTemplates = new Map<string, BoardTemplate>();
  private readonly displayProfiles = new Map<string, DisplayProfilePreset>();
  private readonly touchPresets = new Map<string, TouchControllerPreset>();

  constructor() {
    for (const tpl of ALL_BUILTIN_BOARD_TEMPLATES) {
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

  listMcuProfiles(): McuChipProfile[] {
    return listMcuProfiles();
  }

  getMcuProfile(chip: string): McuChipProfile | null {
    return getMcuProfile(chip);
  }

  suggestFreeGpio(hardware: HardwareModel, options?: SuggestFreeGpioOptions): number | null {
    const used = new Set(hardware.pins.map((p) => p.gpio));
    const mode = options?.mode ?? "output";
    const allowStrapping = options?.allowStrapping ?? false;
    const allowUart0 = options?.allowUart0 ?? false;
    const profile = getMcuProfile(hardware.board.chip);

    if (!profile) {
      for (let gpio = 0; gpio <= 48; gpio += 1) {
        if (!used.has(gpio)) return gpio;
      }
      return null;
    }

    const candidates: number[] =
      mode === "adc"
        ? [...profile.adc1Gpios, ...profile.preferredFreeGpios]
        : [...profile.preferredFreeGpios];

    for (let gpio = profile.minGpio; gpio <= profile.maxGpio; gpio += 1) {
      if (!candidates.includes(gpio)) {
        candidates.push(gpio);
      }
    }

    for (const gpio of candidates) {
      if (used.has(gpio)) continue;
      if (profile.unavailableGpios.has(gpio)) continue;
      if (profile.flashReservedGpios.has(gpio)) continue;
      if (hardware.board.psramMode === "octal" && profile.octalPsramGpios.has(gpio)) continue;
      if (gpio in profile.swdDebugGpios) continue;
      if (
        profile.supportsNativeUsb &&
        (hardware.board.usbConnection === "native_usb" ||
          hardware.board.usbConnection === "both") &&
        profile.nativeUsbGpios.has(gpio)
      ) {
        continue;
      }
      if (
        !allowUart0 &&
        (hardware.board.usbConnection === "ch343p_uart" ||
          hardware.board.usbConnection === "both") &&
        profile.uart0Gpios.has(gpio)
      ) {
        continue;
      }
      if (!allowStrapping && gpio in profile.strappingPins) continue;
      if (!isMcuGpioCapableOfMode(profile, gpio, mode)) continue;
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
    const prevI2c = (next.hardware.display as ExtendedDisplayConfig).i2c;
    const prevTouch = next.hardware.display.touch;

    if (preset.busTransport === "I2C") {
      // 为 I2C OLED (如 SSD1306) 动态解析或分配 SDA / SCL 引脚（绝不写死 GPIO）
      const profile = getMcuProfile(next.hardware.board.chip);
      const defaultI2cHost = profile?.validBusHosts.I2C[0] ?? "I2C_NUM_0";

      let i2cBus = next.hardware.buses.find((b) => b.kind === "I2C");
      const sdaPinId: PinId = prevI2c?.pins.sda ?? ("pin_i2c0_sda" as PinId);
      const sclPinId: PinId = prevI2c?.pins.scl ?? ("pin_i2c0_scl" as PinId);

      if (!next.hardware.pins.some((p) => p.id === sdaPinId)) {
        const freeSda = this.suggestFreeGpio(next.hardware, { mode: "i2c" });
        if (freeSda !== null) {
          next.hardware.pins.push({
            id: sdaPinId,
            gpio: freeSda,
            label: "OLED_SDA",
            mode: "i2c",
            pull: "up",
            ownerId: i2cBus?.id ?? ("bus_i2c0_display" as BusId),
            ownerKind: "bus",
          });
        }
      }
      if (!next.hardware.pins.some((p) => p.id === sclPinId)) {
        const freeScl = this.suggestFreeGpio(next.hardware, { mode: "i2c" });
        if (freeScl !== null) {
          next.hardware.pins.push({
            id: sclPinId,
            gpio: freeScl,
            label: "OLED_SCL",
            mode: "i2c",
            pull: "up",
            ownerId: i2cBus?.id ?? ("bus_i2c0_display" as BusId),
            ownerKind: "bus",
          });
        }
      }

      if (!i2cBus) {
        i2cBus = {
          id: "bus_i2c0_display" as BusId,
          name: "I2C OLED Display Bus",
          kind: "I2C",
          host: defaultI2cHost,
          pinIds: [sdaPinId, sclPinId],
          params: {},
        };
        next.hardware.buses.push(i2cBus);
      }

      const address = prevI2c?.address ?? preset.defaultI2cAddress ?? 0x3c;
      const freqHz = prevI2c?.freqHz ?? preset.defaultI2cFreqHz ?? 400_000;
      i2cBus.params.displayProfileId = preset.profileId;
      i2cBus.params.address = address;
      i2cBus.params.freqHz = freqHz;
      i2cBus.params.sdaPinId = sdaPinId;
      i2cBus.params.sclPinId = sclPinId;
      if (prevI2c?.pins.rst) {
        i2cBus.params.rstPinId = prevI2c.pins.rst;
      }

      const nextDisp: ExtendedDisplayConfig = {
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
        spi: undefined,
        i2c: {
          busId: i2cBus.id,
          address,
          freqHz,
          pins: {
            sda: sdaPinId,
            scl: sclPinId,
            ...(prevI2c?.pins.rst ? { rst: prevI2c.pins.rst } : {}),
          },
        },
        monochrome: Boolean(preset.monochrome),
        touch: prevTouch,
        bufferLines: preset.defaultBufferLines,
        doubleBuffer: preset.defaultDoubleBuffer,
      };
      next.hardware.display = nextDisp;
    } else {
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
                busId: prevSpi?.busId ?? ("bus_spi2_display" as BusId),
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

      if (next.hardware.display.spi) {
        const bus = next.hardware.buses.find((b) => b.id === next.hardware.display.spi?.busId);
        if (bus) {
          bus.params.byteOrder = preset.defaultByteOrder;
          bus.params.swapBytes = preset.defaultByteOrder === "big_endian";
        }
      }
    }

    for (const pin of next.hardware.pins) {
      if (pin.ownerKind === "display") {
        pin.ownerId = preset.profileId;
      }
    }

    for (const page of next.ui.pages) {
      page.width = preset.width;
      page.height = preset.height;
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

  resolveDisplayI2cConfig(hardware: HardwareModel): ResolvedDisplayI2cConfig | null {
    return resolveDisplayI2cConfig(hardware);
  }

  resolveTouchPins(hardware: HardwareModel): ResolvedTouchPins {
    return resolveTouchPins(hardware);
  }

  updateDisplaySpi(hardware: HardwareModel, patch: DisplaySpiUpdatePatch): HardwareModel {
    return updateDisplaySpiConfig(hardware, patch);
  }

  updateDisplayI2c(hardware: HardwareModel, patch: DisplayI2cUpdatePatch): HardwareModel {
    return updateDisplayI2cConfig(hardware, patch);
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

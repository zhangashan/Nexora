import type {
  DisplayColorFormat,
  DisplayColorOrder,
  DisplayRotation,
  HardwareModel,
  PinId,
  TouchConfig,
} from "@nexora/core-model";
import type { PinConflictReport } from "./conflictEngine.js";
import type {
  DisplayByteOrder,
  DisplayI2cUpdatePatch,
  DisplayProfilePreset,
  ResolvedDisplayI2cConfig,
  ResolvedDisplaySpiGpios,
  ResolvedTouchPins,
  TouchControllerPreset,
} from "./display.js";
import type { BoardTemplate } from "./esp32s3.js";
import type { McuChipProfile } from "./mcu.js";
import { DefaultHardwareConfigService } from "./service.js";

export interface HardwareConfigPanelViewModel {
  mcuProfiles: McuChipProfile[];
  activeMcuProfile: McuChipProfile | null;
  boardTemplates: BoardTemplate[];
  displayProfiles: DisplayProfilePreset[];
  touchPresets: TouchControllerPreset[];
  displaySpi: ResolvedDisplaySpiGpios | null;
  displayI2c: ResolvedDisplayI2cConfig | null;
  touchPins: ResolvedTouchPins;
  conflictReport: PinConflictReport;
  suggestedFreeGpio: number | null;
}

export interface HardwareConfigPanelActions {
  selectBoardTemplate(templateId: string): HardwareModel;
  updateDisplayParams(patch: {
    freqHz?: number;
    rotation?: DisplayRotation;
    colorFormat?: DisplayColorFormat;
    colorOrder?: DisplayColorOrder;
    byteOrder?: DisplayByteOrder;
    invertColors?: boolean;
  }): HardwareModel;
  updateDisplayI2cParams(patch: DisplayI2cUpdatePatch): HardwareModel;
  updateDisplaySignalGpio(
    signal: "mosi" | "sclk" | "cs" | "dc" | "rst" | "bl",
    gpio: number | null
  ): HardwareModel;
  updateTouch(patch: Partial<TouchConfig>): HardwareModel;
  togglePinRiskAcknowledge(pinId: PinId, acknowledged: boolean, note?: string): HardwareModel;
  suggestFreeGpio(): number | null;
}

export function createHardwareConfigPanelState(
  hardware: HardwareModel,
  service: DefaultHardwareConfigService = new DefaultHardwareConfigService()
): {
  viewModel: HardwareConfigPanelViewModel;
  actions: HardwareConfigPanelActions;
} {
  const viewModel: HardwareConfigPanelViewModel = {
    mcuProfiles: service.listMcuProfiles(),
    activeMcuProfile: service.getMcuProfile(hardware.board.chip),
    boardTemplates: service.listBoardTemplates(),
    displayProfiles: service.listDisplayProfiles(),
    touchPresets: service.listTouchPresets(),
    displaySpi: service.resolveDisplaySpiGpios(hardware),
    displayI2c: service.resolveDisplayI2cConfig(hardware),
    touchPins: service.resolveTouchPins(hardware),
    conflictReport: service.analyzePinConflicts(hardware),
    suggestedFreeGpio: service.suggestFreeGpio(hardware),
  };

  const actions: HardwareConfigPanelActions = {
    selectBoardTemplate(templateId: string): HardwareModel {
      const tpl = service.getBoardTemplate(templateId);
      if (!tpl) {
        throw new Error(`未知板级模板 "${templateId}"`);
      }
      const next = structuredClone(hardware);
      next.board = structuredClone(tpl.board);
      return next;
    },
    updateDisplayParams(patch): HardwareModel {
      return service.updateDisplaySpi(hardware, patch);
    },
    updateDisplayI2cParams(patch): HardwareModel {
      return service.updateDisplayI2c(hardware, patch);
    },
    updateDisplaySignalGpio(signal, gpio): HardwareModel {
      return service.updateDisplaySpi(hardware, {
        signalGpios: { [signal]: gpio },
      });
    },
    updateTouch(patch): HardwareModel {
      return service.updateTouch(hardware, patch);
    },
    togglePinRiskAcknowledge(pinId, acknowledged, note): HardwareModel {
      return service.acknowledgePinRisk(hardware, pinId, acknowledged, note);
    },
    suggestFreeGpio(): number | null {
      return service.suggestFreeGpio(hardware);
    },
  };

  return { viewModel, actions };
}

export type VueCreateVNodeFn = (
  type: string,
  props?: Record<string, unknown> | null,
  children?: unknown
) => unknown;

export interface HardwareConfigPanelProps {
  hardware: HardwareModel;
  readonly?: boolean;
}

export interface VueComponentDefinition {
  name: string;
  props: {
    hardware: { type: ObjectConstructor; required: true };
    readonly: { type: BooleanConstructor; default: boolean };
  };
  emits: readonly ["update:hardware", "validate"];
  setup(
    props: HardwareConfigPanelProps,
    ctx: { emit: (event: "update:hardware" | "validate", payload: unknown) => void }
  ): Record<string, unknown>;
}

export function createHardwareConfigPanelComponent(
  h: VueCreateVNodeFn,
  service: DefaultHardwareConfigService = new DefaultHardwareConfigService()
): VueComponentDefinition & { render: (ctx: Record<string, unknown>) => unknown } {
  return {
    name: "HardwareConfigPanel",
    props: {
      hardware: { type: Object, required: true },
      readonly: { type: Boolean, default: false },
    },
    emits: ["update:hardware", "validate"] as const,
    setup(props, { emit }) {
      const getState = () => createHardwareConfigPanelState(props.hardware, service);
      const emitHardware = (next: HardwareModel) => {
        emit("update:hardware", next);
        emit("validate", service.analyzePinConflicts(next));
      };
      return {
        getState,
        onSelectBoardTemplate(templateId: string) {
          emitHardware(getState().actions.selectBoardTemplate(templateId));
        },
        onTogglePinRisk(pinId: PinId, acknowledged: boolean) {
          emitHardware(getState().actions.togglePinRiskAcknowledge(pinId, acknowledged));
        },
        onUpdateDisplaySignal(
          signal: "mosi" | "sclk" | "cs" | "dc" | "rst" | "bl",
          gpio: number | null
        ) {
          emitHardware(getState().actions.updateDisplaySignalGpio(signal, gpio));
        },
      };
    },
    render(ctx) {
      const getState = ctx.getState as () => ReturnType<typeof createHardwareConfigPanelState>;
      const { viewModel } = getState();
      const { conflictReport, displaySpi, displayI2c } = viewModel;
      return h("section", { class: "nexora-hardware-config-panel", "data-valid": String(conflictReport.valid) }, [
        h("header", { class: "nexora-hw-header" }, [
          h("h3", null, "硬件配置与引脚冲突检查"),
          h(
            "span",
            { class: conflictReport.valid ? "badge-ok" : "badge-error" },
            conflictReport.valid
              ? `校验通过 (${conflictReport.warningCount} 警告)`
              : `${conflictReport.errorCount} 错误 / ${conflictReport.warningCount} 警告`
          ),
        ]),
        displaySpi
          ? h("div", { class: "nexora-hw-display-summary" }, [
              h(
                "p",
                null,
                `SPI (${displaySpi.host}, ${Math.round(displaySpi.freqHz / 1_000_000)}MHz) · MOSI=GPIO${displaySpi.mosi ?? "-"} SCLK=GPIO${displaySpi.sclk ?? "-"} CS=GPIO${displaySpi.cs ?? "-"} DC=GPIO${displaySpi.dc ?? "-"}`
              ),
            ])
          : displayI2c
            ? h("div", { class: "nexora-hw-display-summary" }, [
                h(
                  "p",
                  null,
                  `I2C OLED (${displayI2c.host}, 0x${displayI2c.address.toString(16)}, ${Math.round(displayI2c.freqHz / 1000)}kHz) · SDA=GPIO${displayI2c.sda ?? "-"} SCL=GPIO${displayI2c.scl ?? "-"}`
                ),
              ])
            : null,
        h(
          "ul",
          { class: "nexora-hw-diagnostics" },
          conflictReport.diagnostics.map((d) =>
            h("li", { key: `${d.code}-${d.targetId ?? ""}`, class: `diag-${d.severity}` }, d.message)
          )
        ),
      ]);
    },
  };
}

export const HardwareConfigPanel: VueComponentDefinition = {
  name: "HardwareConfigPanel",
  props: {
    hardware: { type: Object, required: true },
    readonly: { type: Boolean, default: false },
  },
  emits: ["update:hardware", "validate"] as const,
  setup(props, { emit }) {
    const service = new DefaultHardwareConfigService();
    const state = createHardwareConfigPanelState(props.hardware, service);
    return {
      ...state.viewModel,
      ...state.actions,
      applyAndEmit(next: HardwareModel) {
        emit("update:hardware", next);
        emit("validate", service.analyzePinConflicts(next));
      },
    };
  },
};

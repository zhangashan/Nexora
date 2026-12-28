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
  BoardTemplate,
} from "./esp32s3.js";
import type {
  DisplayByteOrder,
  DisplayProfilePreset,
  ResolvedDisplaySpiGpios,
  ResolvedTouchPins,
  TouchControllerPreset,
} from "./display.js";
import { DefaultHardwareConfigService } from "./service.js";

/**
 * 硬件配置器 Vue 3 面板状态模型与组件导出
 * 设计原则：
 * 1. 纯 TypeScript 零外部 vue 运行时依赖，可在任意包中独立 typecheck 与 Vitest 单测；
 * 2. 提供 Vue 3 标准 Options/Composition 组件定义与 createHardwareConfigPanelComponent(h) 渲染工厂，
 *    同时提供 SFC 文件 src/components/HardwareConfigPanel.vue 供 apps/desktop Vite 主工作区直接挂载。
 */

export interface HardwareConfigPanelViewModel {
  boardTemplates: BoardTemplate[];
  displayProfiles: DisplayProfilePreset[];
  touchPresets: TouchControllerPreset[];
  displaySpi: ResolvedDisplaySpiGpios | null;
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
    boardTemplates: service.listBoardTemplates(),
    displayProfiles: service.listDisplayProfiles(),
    touchPresets: service.listTouchPresets(),
    displaySpi: service.resolveDisplaySpiGpios(hardware),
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

/** 最小化的 Vue 3 h() 函数签名，兼容 Vue 3.5+ runtime-core 的 h */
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

/**
 * 供主工作区直接挂载或通过 Vue 3 runtime-only 构建的渲染工厂组件
 */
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
      const { conflictReport, displaySpi } = viewModel;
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
                `ST7789 SPI (${displaySpi.host}, ${Math.round(displaySpi.freqHz / 1_000_000)}MHz) · MOSI=GPIO${displaySpi.mosi ?? "-"} SCLK=GPIO${displaySpi.sclk ?? "-"} CS=GPIO${displaySpi.cs ?? "-"} DC=GPIO${displaySpi.dc ?? "-"}`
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

/**
 * 标准 Vue 3 组件元定义（不含外部 vue import，方便主工作区按需包装或直接使用 SFC）
 */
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

export type {
  CanvasViewportState,
  UiDesignerController,
  UiPage,
  UiWidget,
  UiWidgetStyle,
  UiWidgetType,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/ui-designer" as const;

export * from "./canvas/viewport.js";
export * from "./canvas/snap.js";
export * from "./canvas/layout.js";
export * from "./canvas/operations.js";
export * from "./widgets/registry.js";
export * from "./controller.js";

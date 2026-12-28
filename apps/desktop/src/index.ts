export { default as WorkspaceShell } from "./components/workspace/WorkspaceShell.vue";
export { default as DesignerCanvas } from "./components/designer/DesignerCanvas.vue";
export { default as PropertyInspector } from "./components/designer/PropertyInspector.vue";
export { default as WidgetPalette } from "./components/designer/WidgetPalette.vue";
export { default as WidgetTree } from "./components/designer/WidgetTree.vue";
export { default as PageManager } from "./components/designer/PageManager.vue";
export { default as AssetManagerView } from "./components/assets/AssetManagerView.vue";
export { useProjectStore } from "./stores/projectStore";
export { useLayoutStore, DEFAULT_LAYOUT_STATE } from "./stores/layoutStore";
export type {
  BottomPanelTab,
  CenterWorkspaceView,
  LeftNavTab,
  RightPanelTab,
  WorkspaceSlotContext,
  WorkspaceSlots,
} from "./types/workspaceSlots";

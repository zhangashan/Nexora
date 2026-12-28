import { defineStore } from "pinia";
import { ref, shallowRef, computed } from "vue";
import {
  createEsp32S3MotorDemoProject,
  createPatchHistory,
  validateProjectModel,
  type AssetEntry,
  type AssetId,
  type CanvasViewportState,
  type EditorMode,
  type NexoraProject,
  type PageId,
  type PatchApplyResult,
  type ProjectDiagnostic,
  type ProjectPatch,
  type UiPage,
  type UiWidget,
  type WidgetId,
} from "@nexora/core-model";
import type { PinConflictReport } from "@nexora/hardware-config";
import {
  createDesktopDeviceStack,
  mergeHardwareDiagnostics,
} from "../services/desktopIntegration";
import {
  createUiDesignerController,
  type DesignerTool,
} from "@nexora/ui-designer";
import {
  cleanupUnusedAssets,
  createAssetManagerService,
  estimateResourceBudget,
  findUnusedAssets,
  groupAssetReferences,
  type BudgetEstimationOptions,
} from "@nexora/asset-manager";

export const useProjectStore = defineStore("project", () => {
  const initial = createEsp32S3MotorDemoProject();
  const history = createPatchHistory(initial);
  const project = shallowRef<NexoraProject>(history.getCurrent());
  const historyRevision = ref(0);
  const activeMode = ref<EditorMode>(initial.meta.activeMode);
  const aiDrawerOpen = ref(false);
  const aiSettingsOpen = ref(false);
  const statusMessage = ref<string>("就绪");
  const hardwarePinReport = ref<PinConflictReport | null>(null);
  const deviceStack = createDesktopDeviceStack();
  const projectDir = ref<string | null>(null);

  const assetService = createAssetManagerService();
  const budgetOptions = ref<BudgetEstimationOptions>({
    bufferMode: "partial",
    preferPsramForBuffers: false,
  });

  function syncFromHistory() {
    project.value = history.getCurrent();
    historyRevision.value += 1;
  }

  function applyPatch(patch: ProjectPatch): PatchApplyResult {
    const res = history.apply(patch);
    if (res.applied) {
      syncFromHistory();
      statusMessage.value = patch.title;
    } else if (res.executionErrors.length > 0) {
      statusMessage.value = `变更未应用：${res.executionErrors[0]}`;
    }
    return res;
  }

  const uiDesigner = createUiDesignerController({
    getProject: () => project.value,
    dispatchPatch: applyPatch,
  });

  const activePageId = ref<PageId | null>(uiDesigner.getActivePageId());
  const selectedWidgetIds = ref<WidgetId[]>(uiDesigner.getSelectedWidgetIds());
  const viewport = ref<CanvasViewportState>(uiDesigner.getViewport());
  const activeTool = ref<DesignerTool>(uiDesigner.getTool());

  uiDesigner.onPageChanged((pid) => {
    activePageId.value = pid;
  });
  uiDesigner.onSelectionChanged((ids) => {
    selectedWidgetIds.value = ids;
  });

  const validationReport = computed(() => {
    void historyRevision.value;
    return validateProjectModel(project.value);
  });

  const combinedDiagnostics = computed<ProjectDiagnostic[]>(() => {
    void historyRevision.value;
    void hardwarePinReport.value;
    return mergeHardwareDiagnostics(validationReport.value, hardwarePinReport.value);
  });

  const canUndo = computed(() => {
    void historyRevision.value;
    return history.canUndo();
  });

  const canRedo = computed(() => {
    void historyRevision.value;
    return history.canRedo();
  });

  const activePage = computed<UiPage | null>(() => {
    const pid = activePageId.value;
    if (pid) {
      const found = project.value.ui.pages.find((p) => p.id === pid);
      if (found) return found;
    }
    return project.value.ui.pages[0] ?? null;
  });

  const selectedWidgets = computed<UiWidget[]>(() => {
    const page = activePage.value;
    if (!page) return [];
    const set = new Set(selectedWidgetIds.value);
    return page.widgets.filter((w) => set.has(w.id));
  });

  const resourceBudget = computed(() => {
    void historyRevision.value;
    return estimateResourceBudget(project.value, budgetOptions.value);
  });

  const assetReferences = computed(() => {
    void historyRevision.value;
    return groupAssetReferences(project.value);
  });

  const unusedAssetIds = computed<AssetId[]>(() => {
    void historyRevision.value;
    return findUnusedAssets(project.value);
  });

  function setMode(mode: EditorMode) {
    activeMode.value = mode;
    project.value.meta.activeMode = mode;
  }

  function undo() {
    const prev = history.undo();
    if (prev) {
      syncFromHistory();
      statusMessage.value = "已撤销上一步操作";
    }
  }

  function redo() {
    const next = history.redo();
    if (next) {
      syncFromHistory();
      statusMessage.value = "已重做操作";
    }
  }

  function selectPage(pageId: PageId) {
    uiDesigner.selectPage(pageId);
    activePageId.value = uiDesigner.getActivePageId();
  }

  function selectWidgets(ids: WidgetId[]) {
    uiDesigner.selectWidgets(ids);
  }

  function toggleWidgetSelection(id: WidgetId, additive = false) {
    uiDesigner.toggleWidgetSelection(id, additive);
  }

  function setViewport(patch: Partial<CanvasViewportState>) {
    uiDesigner.setViewport(patch);
    viewport.value = uiDesigner.getViewport();
  }

  function setTool(tool: DesignerTool) {
    uiDesigner.setTool(tool);
    activeTool.value = tool;
  }

  function addAssetEntry(entry: AssetEntry) {
    project.value = {
      ...project.value,
      assets: {
        entries: [...project.value.assets.entries, entry],
      },
    };
    historyRevision.value += 1;
    statusMessage.value = `已导入资源 "${entry.name}"`;
  }

  function updateAssetEntry(assetId: AssetId, patch: Partial<AssetEntry>) {
    project.value = {
      ...project.value,
      assets: {
        entries: project.value.assets.entries.map((item) =>
          item.id === assetId ? { ...item, ...patch } : item
        ),
      },
    };
    historyRevision.value += 1;
  }

  async function removeAssetById(assetId: AssetId) {
    const clone = structuredClone(project.value);
    const res = await assetService.removeAsset(clone, assetId);
    if (res.removed) {
      project.value = clone;
      historyRevision.value += 1;
      statusMessage.value = `已删除资源 ${assetId}`;
    } else if (res.blockedBy.length > 0) {
      statusMessage.value = `资源正在被引用，无法删除：${res.blockedBy[0]}`;
    }
    return res;
  }

  function cleanUnusedAssets() {
    const res = cleanupUnusedAssets(project.value);
    if (res.removedIds.length > 0) {
      project.value = res.updatedProject;
      historyRevision.value += 1;
      statusMessage.value = `已清理 ${res.removedIds.length} 个未使用资源`;
    } else {
      statusMessage.value = "没有可清理的未使用资源";
    }
    return res;
  }

  function setHardwarePinReport(report: PinConflictReport | null) {
    hardwarePinReport.value = report;
  }

  return {
    project,
    activeMode,
    aiDrawerOpen,
    aiSettingsOpen,
    statusMessage,
    hardwarePinReport,
    combinedDiagnostics,
    deviceStack,
    projectDir,
    uiDesigner,
    assetService,
    budgetOptions,
    activePageId,
    activePage,
    selectedWidgetIds,
    selectedWidgets,
    viewport,
    activeTool,
    validationReport,
    resourceBudget,
    assetReferences,
    unusedAssetIds,
    canUndo,
    canRedo,
    setMode,
    applyPatch,
    undo,
    redo,
    selectPage,
    selectWidgets,
    toggleWidgetSelection,
    setViewport,
    setTool,
    addAssetEntry,
    updateAssetEntry,
    removeAssetById,
    cleanUnusedAssets,
    setHardwarePinReport,
  };
});

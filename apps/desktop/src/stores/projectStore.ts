import { defineStore } from "pinia";
import { ref, computed } from "vue";
import {
  createEsp32S3MotorDemoProject,
  createPatchHistory,
  validateProjectModel,
  type EditorMode,
  type NexoraProject,
  type PatchApplyResult,
  type ProjectPatch,
} from "@nexora/core-model";

export const useProjectStore = defineStore("project", () => {
  const initial = createEsp32S3MotorDemoProject();
  const history = createPatchHistory(initial);
  const project = ref<NexoraProject>(history.getCurrent());
  const activeMode = ref<EditorMode>(initial.meta.activeMode);
  const aiDrawerOpen = ref(false);
  const aiSettingsOpen = ref(false);

  const validationReport = computed(() => validateProjectModel(project.value));
  const canUndo = computed(() => history.canUndo());
  const canRedo = computed(() => history.canRedo());

  function setMode(mode: EditorMode) {
    activeMode.value = mode;
    project.value.meta.activeMode = mode;
  }

  function applyPatch(patch: ProjectPatch): PatchApplyResult {
    const res = history.apply(patch);
    if (res.applied) {
      project.value = history.getCurrent();
    }
    return res;
  }

  function undo() {
    const prev = history.undo();
    if (prev) project.value = prev;
  }

  function redo() {
    const next = history.redo();
    if (next) project.value = next;
  }

  return {
    project,
    activeMode,
    aiDrawerOpen,
    aiSettingsOpen,
    validationReport,
    canUndo,
    canRedo,
    setMode,
    applyPatch,
    undo,
    redo,
  };
});

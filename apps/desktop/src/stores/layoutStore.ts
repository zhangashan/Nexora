import { defineStore } from "pinia";
import { ref, watch } from "vue";
import {
  applyThemeToDocument,
  clampPanelSize,
  type ThemeMode,
} from "@nexora/design-system";
import type {
  BottomPanelTab,
  CenterWorkspaceView,
  LeftNavTab,
  RightPanelTab,
} from "../types/workspaceSlots";

const STORAGE_KEY = "nexora.desktop.layout.v1";

export interface PersistedLayoutState {
  theme: ThemeMode;
  leftOpen: boolean;
  leftWidth: number;
  leftTab: LeftNavTab;
  rightOpen: boolean;
  rightWidth: number;
  rightTab: RightPanelTab;
  bottomOpen: boolean;
  bottomHeight: number;
  bottomTab: BottomPanelTab;
  centerView: CenterWorkspaceView;
}

export const DEFAULT_LAYOUT_STATE: PersistedLayoutState = {
  theme: "dark",
  leftOpen: true,
  leftWidth: 268,
  leftTab: "widgets",
  rightOpen: true,
  rightWidth: 320,
  rightTab: "inspector",
  bottomOpen: true,
  bottomHeight: 196,
  bottomTab: "problems",
  centerView: "design",
};

function loadPersistedLayout(): PersistedLayoutState {
  try {
    if (typeof localStorage === "undefined") {
      return { ...DEFAULT_LAYOUT_STATE };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LAYOUT_STATE };
    const parsed = JSON.parse(raw) as Partial<PersistedLayoutState>;
    return {
      ...DEFAULT_LAYOUT_STATE,
      ...parsed,
      leftWidth: clampPanelSize(parsed.leftWidth ?? DEFAULT_LAYOUT_STATE.leftWidth, 190, 460),
      rightWidth: clampPanelSize(parsed.rightWidth ?? DEFAULT_LAYOUT_STATE.rightWidth, 240, 520),
      bottomHeight: clampPanelSize(parsed.bottomHeight ?? DEFAULT_LAYOUT_STATE.bottomHeight, 120, 420),
    };
  } catch {
    return { ...DEFAULT_LAYOUT_STATE };
  }
}

export const useLayoutStore = defineStore("layout", () => {
  const initial = loadPersistedLayout();

  const theme = ref<ThemeMode>(initial.theme);
  const leftOpen = ref(initial.leftOpen);
  const leftWidth = ref(initial.leftWidth);
  const leftTab = ref<LeftNavTab>(initial.leftTab);

  const rightOpen = ref(initial.rightOpen);
  const rightWidth = ref(initial.rightWidth);
  const rightTab = ref<RightPanelTab>(initial.rightTab);

  const bottomOpen = ref(initial.bottomOpen);
  const bottomHeight = ref(initial.bottomHeight);
  const bottomTab = ref<BottomPanelTab>(initial.bottomTab);

  const centerView = ref<CenterWorkspaceView>(initial.centerView);

  function persist() {
    try {
      if (typeof localStorage === "undefined") return;
      const snapshot: PersistedLayoutState = {
        theme: theme.value,
        leftOpen: leftOpen.value,
        leftWidth: leftWidth.value,
        leftTab: leftTab.value,
        rightOpen: rightOpen.value,
        rightWidth: rightWidth.value,
        rightTab: rightTab.value,
        bottomOpen: bottomOpen.value,
        bottomHeight: bottomHeight.value,
        bottomTab: bottomTab.value,
        centerView: centerView.value,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }

  watch(
    [theme, leftOpen, leftWidth, leftTab, rightOpen, rightWidth, rightTab, bottomOpen, bottomHeight, bottomTab, centerView],
    () => persist()
  );

  watch(
    theme,
    (next) => {
      applyThemeToDocument(next);
    },
    { immediate: true }
  );

  function setTheme(next: ThemeMode) {
    theme.value = next;
  }

  function toggleTheme() {
    theme.value = theme.value === "dark" ? "light" : "dark";
  }

  function setLeftWidth(px: number) {
    leftWidth.value = clampPanelSize(px, 190, 460);
  }

  function setRightWidth(px: number) {
    rightWidth.value = clampPanelSize(px, 240, 520);
  }

  function setBottomHeight(px: number) {
    bottomHeight.value = clampPanelSize(px, 120, 420);
  }

  function resetDefaultLayout() {
    theme.value = DEFAULT_LAYOUT_STATE.theme;
    leftOpen.value = DEFAULT_LAYOUT_STATE.leftOpen;
    leftWidth.value = DEFAULT_LAYOUT_STATE.leftWidth;
    leftTab.value = DEFAULT_LAYOUT_STATE.leftTab;
    rightOpen.value = DEFAULT_LAYOUT_STATE.rightOpen;
    rightWidth.value = DEFAULT_LAYOUT_STATE.rightWidth;
    rightTab.value = DEFAULT_LAYOUT_STATE.rightTab;
    bottomOpen.value = DEFAULT_LAYOUT_STATE.bottomOpen;
    bottomHeight.value = DEFAULT_LAYOUT_STATE.bottomHeight;
    bottomTab.value = DEFAULT_LAYOUT_STATE.bottomTab;
    centerView.value = DEFAULT_LAYOUT_STATE.centerView;
  }

  return {
    theme,
    leftOpen,
    leftWidth,
    leftTab,
    rightOpen,
    rightWidth,
    rightTab,
    bottomOpen,
    bottomHeight,
    bottomTab,
    centerView,
    setTheme,
    toggleTheme,
    setLeftWidth,
    setRightWidth,
    setBottomHeight,
    resetDefaultLayout,
  };
});

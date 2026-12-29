import type { EventType, VariableValue } from "@nexora/core-model";
import type { SimRuntime, VmBridge } from "./blocks.js";
import type { Unsubscribe } from "./common.js";
import type { HostClient } from "./host.js";
import type { NexoraProjectV2, UiPageV2 } from "./model.js";
import type { DispatchOptions, DispatchResult, PatchInput, PatchPreview, PatchSelectOptions, RuntimeValues, WidgetOverrides } from "./patch.js";

/** 所有挂载组件唯一的 props。 */
export interface MountProps<VM = unknown> {
  vm: VM;
}

/** 内部标签索引（方案 7.2）。 */
export const TAB_INDEX = { blocks: 0, screen: 1, ai: 2, code: 3 } as const;
export type ViewName = keyof typeof TAB_INDEX;
export type ConsoleTab = "serial" | "build" | "flash" | "debug";
export type ModalName = "deviceLibrary" | "login" | "settings" | "toolchainWizard" | "newVariable";

export type NavTarget =
  | { view: ViewName }
  | { view: "blocks"; blockId: string }
  | { view: "screen"; pageId?: string; widgetId?: string }
  | { view: "code"; file: string; line?: number; column?: number }
  | { view: "console"; tab: ConsoleTab };

export interface ProjectStoreState {
  project: NexoraProjectV2;
  dirty: boolean;
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
  activePageId: string | null;
  selectedWidgetIds: string[];
  fileName?: string | null;
}

export interface UndoHandler {
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
}

export interface BusEvents {
  "project.loaded": { projectId: string };
  "project.changed": { revision: number; patchId: string };
  "nav.changed": { target: NavTarget };
  "modal.changed": { name: ModalName; open: boolean; params?: Record<string, unknown> };
  "console.print": { source: "sim" | "app"; level: "info" | "warn" | "error"; text: string; timestamp: number };
  "sim.state": { running: boolean };
}

export interface EventBus {
  on<E extends keyof BusEvents>(event: E, listener: (payload: BusEvents[E]) => void): Unsubscribe;
  emit<E extends keyof BusEvents>(event: E, payload: BusEvents[E]): void;
}

/** 模块间直接调用的服务，经 provideService / getService 交换。 */
export interface FrontendServices {
  vmBridge: VmBridge;
  sim: SimRuntime;
}

/** apps/gui/src/nexora/core 的公共 API。 */
export interface CoreApi {
  useProject<T>(selector: (state: ProjectStoreState) => T): T;
  getProjectState(): ProjectStoreState;
  subscribeProject(listener: () => void): Unsubscribe;
  /** 一次调用 = 一条撤销记录 */
  dispatchPatch(input: PatchInput, options?: DispatchOptions): DispatchResult;
  previewPatch(project: NexoraProjectV2, input: PatchInput, options?: PatchSelectOptions): PatchPreview;
  setActivePage(pageId: string): void;
  setSelection(widgetIds: string[]): void;
  host: HostClient;
  bus: EventBus;
  openModal(name: ModalName, params?: Record<string, unknown>): void;
  closeModal(name: ModalName): void;
  useModal(name: ModalName): { open: boolean; params: Record<string, unknown> };
  navigateTo(target: NavTarget | ViewName): void;
  registerUndo(view: ViewName, handler: UndoHandler): Unsubscribe;
  undo(): void;
  redo(): void;
  /** 不经视图路由，直接撤销/重做补丁栈 */
  undoPatch(): void;
  redoPatch(): void;
  getCurrentView(): ViewName;
  toggleCodeMode(): void;
  /** 编译、AI 请求前调用，把积木快照写入 ProjectStore */
  flushBlocks(): Promise<void>;
  renameProject(name: string): void;
  t(id: string, locale?: string): string;
  useT(): (id: string) => string;
  provideService<K extends keyof FrontendServices>(key: K, impl: FrontendServices[K]): Unsubscribe;
  getService<K extends keyof FrontendServices>(key: K): FrontendServices[K] | null;
}

/** screen-render/ScreenRenderer.jsx（共享渲染器，不是挂载点）。 */
export interface ScreenRendererProps {
  page: UiPageV2;
  values?: RuntimeValues;
  /** 运行时覆盖。优先级：绑定变量值 > widgetOverrides > widget.props */
  widgetOverrides?: WidgetOverrides;
  scale?: number;
  mode: "design" | "run";
  onWidgetEvent?: (widgetId: string, eventType: EventType, value?: VariableValue) => void;
}

/** 底座传给 stage/NexoraStage.jsx 的可选运行时 props。 */
export interface StageRuntimeProps {
  values?: RuntimeValues;
  widgetOverrides?: WidgetOverrides;
  onWidgetEvent?: ScreenRendererProps["onWidgetEvent"];
}

/** 每个模块 messages.js 的默认导出。键以 nexora.<模块>. 开头。 */
export type ModuleMessages = Record<"zh-cn" | "en", Record<string, string>>;

export interface MountPoint {
  file: string;
  location: string;
  owner: "ai" | "ui" | "blocks" | "build" | "device";
}

export const MOUNT_POINTS: readonly MountPoint[] = [
  { file: "ai/AiChatTab.jsx", location: "AI 标签页", owner: "ai" },
  { file: "ai/AiSettings.jsx", location: "设置页", owner: "ai" },
  { file: "designer/ScreenDesigner.jsx", location: "屏幕标签页", owner: "ui" },
  { file: "stage/NexoraStage.jsx", location: "舞台", owner: "ui" },
  { file: "stage/StageControls.jsx", location: "舞台头部", owner: "ui" },
  { file: "device-library/DeviceLibraryModal.jsx", location: "全局弹窗层", owner: "ui" },
  { file: "code-mode/CodeModeButton.jsx", location: "顶栏右侧", owner: "blocks" },
  { file: "code-mode/CodeModeView.jsx", location: "编辑区", owner: "blocks" },
  { file: "blocks/register.js", location: "src/reducers/vm.js", owner: "blocks" },
  { file: "build/BuildButtons.jsx", location: "顶栏", owner: "build" },
  { file: "build/ToolchainSettings.jsx", location: "设置页", owner: "build" },
  { file: "console/ConsolePanel.jsx", location: "右下", owner: "device" },
  { file: "console/DeviceStatus.jsx", location: "顶栏", owner: "device" },
];

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { UiWidget, WidgetId } from "@nexora/core-model";
import {
  ZOOM_PRESETS,
  buildMoveWidgetsPatch,
  buildResizeWidgetPatch,
  computeSmartAlignmentGuides,
  createWidgetFromCatalog,
  hitTestMarquee,
  normalizeRect,
  screenToLogical,
  snapValueToGrid,
  toggleResolutionOrientation,
  type AlignmentGuide,
  type LogicalRect,
} from "@nexora/ui-designer";
import { useProjectStore } from "../../stores/projectStore";
import NxIcon from "../ds/NxIcon.vue";

const store = useProjectStore();
const stageEl = ref<HTMLElement | null>(null);
const guides = ref<AlignmentGuide[]>([]);
const marqueeRect = ref<LogicalRect | null>(null);
const spacePressed = ref(false);

type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface DragState {
  kind: "move" | "resize" | "pan" | "marquee";
  startScreenX: number;
  startScreenY: number;
  startLogicalX: number;
  startLogicalY: number;
  initialPanX: number;
  initialPanY: number;
  handle?: ResizeHandle;
  initialRects: Map<WidgetId, LogicalRect>;
  currentOffsets?: Map<WidgetId, LogicalRect>;
}

const dragState = ref<DragState | null>(null);

const page = computed(() => store.activePage);
const vp = computed(() => store.viewport);
const selectedSet = computed(() => new Set(store.selectedWidgetIds));

const sortedWidgets = computed(() => {
  if (!page.value) return [];
  return [...page.value.widgets].sort((a, b) => a.zIndex - b.zIndex);
});

const singleSelected = computed<UiWidget | null>(() => {
  return store.selectedWidgets.length === 1 ? store.selectedWidgets[0] : null;
});

function getWidgetRenderRect(w: UiWidget): LogicalRect {
  const override = dragState.value?.currentOffsets?.get(w.id);
  if (override) return override;
  return { x: w.x, y: w.y, width: w.width, height: w.height };
}

function getStagePoint(ev: MouseEvent | WheelEvent | DragEvent) {
  const rect = stageEl.value?.getBoundingClientRect();
  if (!rect) return { x: 0, y: 0 };
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

function handleWheel(ev: WheelEvent) {
  ev.preventDefault();
  const pt = getStagePoint(ev);
  const factor = ev.deltaY < 0 ? 1.12 : 0.89;
  const next = store.uiDesigner.zoomAtPoint(vp.value.zoom * factor, pt.x, pt.y);
  store.setViewport(next);
}

function handleFitToStage() {
  const rect = stageEl.value?.getBoundingClientRect();
  if (!rect) return;
  const next = store.uiDesigner.fitToContainer({ width: rect.width, height: rect.height }, 48);
  store.setViewport(next);
}

function handleReset100() {
  const rect = stageEl.value?.getBoundingClientRect();
  const next = store.uiDesigner.resetZoom(
    rect ? { width: rect.width, height: rect.height } : undefined
  );
  store.setViewport(next);
}

function handleSetZoomPreset(zoom: number) {
  const rect = stageEl.value?.getBoundingClientRect();
  if (rect) {
    const next = store.uiDesigner.zoomAtPoint(zoom, rect.width / 2, rect.height / 2);
    store.setViewport(next);
  } else {
    store.setViewport({ zoom });
  }
}

function handleToggleOrientation() {
  if (!page.value) return;
  const next = toggleResolutionOrientation(page.value.width, page.value.height);
  store.uiDesigner.resizeActivePageWithLayout(next.width, next.height);
}

function handleStageMouseDown(ev: MouseEvent) {
  const pt = getStagePoint(ev);
  const logical = screenToLogical(pt, vp.value);

  if (ev.button === 1 || spacePressed.value || store.activeTool === "pan") {
    dragState.value = {
      kind: "pan",
      startScreenX: pt.x,
      startScreenY: pt.y,
      startLogicalX: logical.x,
      startLogicalY: logical.y,
      initialPanX: vp.value.panX,
      initialPanY: vp.value.panY,
      initialRects: new Map(),
    };
    return;
  }

  // 点击空白处：开始框选
  if (ev.button === 0) {
    store.uiDesigner.clearSelection();
    marqueeRect.value = { x: logical.x, y: logical.y, width: 0, height: 0 };
    dragState.value = {
      kind: "marquee",
      startScreenX: pt.x,
      startScreenY: pt.y,
      startLogicalX: logical.x,
      startLogicalY: logical.y,
      initialPanX: vp.value.panX,
      initialPanY: vp.value.panY,
      initialRects: new Map(),
    };
  }
}

function handleWidgetMouseDown(ev: MouseEvent, widget: UiWidget) {
  if (spacePressed.value || store.activeTool === "pan" || ev.button === 1) return;
  ev.stopPropagation();

  const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
  if (!selectedSet.value.has(widget.id)) {
    store.toggleWidgetSelection(widget.id, additive);
  } else if (additive) {
    store.toggleWidgetSelection(widget.id, true);
    return;
  }

  if (widget.locked) return;

  const pt = getStagePoint(ev);
  const logical = screenToLogical(pt, vp.value);
  const initialRects = new Map<WidgetId, LogicalRect>();
  for (const w of store.selectedWidgets) {
    if (!w.locked) {
      initialRects.set(w.id, { x: w.x, y: w.y, width: w.width, height: w.height });
    }
  }
  dragState.value = {
    kind: "move",
    startScreenX: pt.x,
    startScreenY: pt.y,
    startLogicalX: logical.x,
    startLogicalY: logical.y,
    initialPanX: vp.value.panX,
    initialPanY: vp.value.panY,
    initialRects,
    currentOffsets: new Map(initialRects),
  };
}

function handleResizeMouseDown(ev: MouseEvent, widget: UiWidget, handle: ResizeHandle) {
  if (widget.locked) return;
  ev.stopPropagation();
  const pt = getStagePoint(ev);
  const logical = screenToLogical(pt, vp.value);
  const initialRects = new Map<WidgetId, LogicalRect>([
    [widget.id, { x: widget.x, y: widget.y, width: widget.width, height: widget.height }],
  ]);
  dragState.value = {
    kind: "resize",
    handle,
    startScreenX: pt.x,
    startScreenY: pt.y,
    startLogicalX: logical.x,
    startLogicalY: logical.y,
    initialPanX: vp.value.panX,
    initialPanY: vp.value.panY,
    initialRects,
    currentOffsets: new Map(initialRects),
  };
}

function handleWindowMouseMove(ev: MouseEvent) {
  const ds = dragState.value;
  if (!ds || !page.value) return;
  const pt = getStagePoint(ev);
  const logical = screenToLogical(pt, vp.value);

  if (ds.kind === "pan") {
    store.setViewport({
      panX: ds.initialPanX + (pt.x - ds.startScreenX),
      panY: ds.initialPanY + (pt.y - ds.startScreenY),
    });
    return;
  }

  if (ds.kind === "marquee") {
    const rect = normalizeRect(ds.startLogicalX, ds.startLogicalY, logical.x, logical.y);
    marqueeRect.value = rect;
    const hitIds = hitTestMarquee(rect, page.value.widgets);
    store.selectWidgets(hitIds);
    return;
  }

  if (ds.kind === "move") {
    const rawDx = logical.x - ds.startLogicalX;
    const rawDy = logical.y - ds.startLogicalY;
    const movingIds = new Set(ds.initialRects.keys());
    const siblings = page.value.widgets.filter((w) => !movingIds.has(w.id));
    const firstEntry = ds.initialRects.entries().next().value as [WidgetId, LogicalRect] | undefined;
    if (!firstEntry) return;

    const [, firstInit] = firstEntry;
    const candidateRect: LogicalRect = {
      x: firstInit.x + rawDx,
      y: firstInit.y + rawDy,
      width: firstInit.width,
      height: firstInit.height,
    };

    const snapped = computeSmartAlignmentGuides(
      candidateRect,
      siblings,
      { width: page.value.width, height: page.value.height },
      {
        snapToGuides: true,
        snapToGrid: vp.value.snapToGrid,
        gridSize: vp.value.gridSize,
        threshold: 4,
      }
    );

    const appliedDx = snapped.x - firstInit.x;
    const appliedDy = snapped.y - firstInit.y;
    guides.value = snapped.guides;

    const nextOffsets = new Map<WidgetId, LogicalRect>();
    for (const [id, r] of ds.initialRects.entries()) {
      nextOffsets.set(id, {
        x: Math.round(r.x + appliedDx),
        y: Math.round(r.y + appliedDy),
        width: r.width,
        height: r.height,
      });
    }
    ds.currentOffsets = nextOffsets;
    return;
  }

  if (ds.kind === "resize" && ds.handle) {
    const entry = ds.initialRects.entries().next().value as [WidgetId, LogicalRect] | undefined;
    if (!entry) return;
    const [id, init] = entry;
    let dx = logical.x - ds.startLogicalX;
    let dy = logical.y - ds.startLogicalY;
    if (vp.value.snapToGrid) {
      dx = snapValueToGrid(dx, vp.value.gridSize);
      dy = snapValueToGrid(dy, vp.value.gridSize);
    }

    let x = init.x;
    let y = init.y;
    let w = init.width;
    let h = init.height;

    if (ds.handle.includes("e")) w = Math.max(8, init.width + dx);
    if (ds.handle.includes("s")) h = Math.max(8, init.height + dy);
    if (ds.handle.includes("w")) {
      const nextW = Math.max(8, init.width - dx);
      x = init.x + (init.width - nextW);
      w = nextW;
    }
    if (ds.handle.includes("n")) {
      const nextH = Math.max(8, init.height - dy);
      y = init.y + (init.height - nextH);
      h = nextH;
    }

    ds.currentOffsets = new Map([[id, { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }]]);
  }
}

function handleWindowMouseUp() {
  const ds = dragState.value;
  if (!ds) return;

  if (ds.kind === "move" && ds.currentOffsets) {
    const moves: Array<{ widgetId: WidgetId; x: number; y: number }> = [];
    for (const [id, rect] of ds.currentOffsets.entries()) {
      const init = ds.initialRects.get(id);
      if (init && (init.x !== rect.x || init.y !== rect.y)) {
        moves.push({ widgetId: id, x: rect.x, y: rect.y });
      }
    }
    if (moves.length > 0) {
      store.applyPatch(buildMoveWidgetsPatch(moves));
    }
  } else if (ds.kind === "resize" && ds.currentOffsets) {
    const entry = ds.currentOffsets.entries().next().value as [WidgetId, LogicalRect] | undefined;
    if (entry) {
      const [id, rect] = entry;
      const init = ds.initialRects.get(id);
      if (
        init &&
        (init.x !== rect.x || init.y !== rect.y || init.width !== rect.width || init.height !== rect.height)
      ) {
        store.applyPatch(buildResizeWidgetPatch(id, rect));
      }
    }
  }

  dragState.value = null;
  guides.value = [];
  marqueeRect.value = null;
}

function handleDropFromPalette(ev: DragEvent) {
  ev.preventDefault();
  if (!page.value) return;
  const widgetType = ev.dataTransfer?.getData("application/x-nexora-widget");
  if (!widgetType) return;

  const pt = getStagePoint(ev);
  const logical = screenToLogical(pt, vp.value);
  const maxZ = page.value.widgets.reduce((acc, w) => Math.max(acc, w.zIndex), 0);
  const baseWidget = createWidgetFromCatalog(page.value.id, widgetType, { zIndex: maxZ + 1 });
  let x = Math.round(logical.x - baseWidget.width / 2);
  let y = Math.round(logical.y - baseWidget.height / 2);
  if (vp.value.snapToGrid) {
    x = snapValueToGrid(x, vp.value.gridSize);
    y = snapValueToGrid(y, vp.value.gridSize);
  }
  baseWidget.x = Math.max(0, Math.min(page.value.width - baseWidget.width, x));
  baseWidget.y = Math.max(0, Math.min(page.value.height - baseWidget.height, y));
  store.uiDesigner.addWidget(page.value.id, baseWidget);
}

function handleKeyDown(ev: KeyboardEvent) {
  if (ev.code === "Space" && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement)) {
    spacePressed.value = true;
  }
}

function handleKeyUp(ev: KeyboardEvent) {
  if (ev.code === "Space") {
    spacePressed.value = false;
  }
}

onMounted(() => {
  window.addEventListener("mousemove", handleWindowMouseMove);
  window.addEventListener("mouseup", handleWindowMouseUp);
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("keyup", handleKeyUp);
  requestAnimationFrame(() => handleFitToStage());
});

onUnmounted(() => {
  window.removeEventListener("mousemove", handleWindowMouseMove);
  window.removeEventListener("mouseup", handleWindowMouseUp);
  window.removeEventListener("keydown", handleKeyDown);
  window.removeEventListener("keyup", handleKeyUp);
});

const RESIZE_HANDLES: ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
</script>

<template>
  <div class="designer-root">
    <!-- 画布顶部快捷工具条 -->
    <div class="canvas-bar">
      <div class="bar-group">
        <button
          class="tool-btn"
          :class="{ active: store.activeTool === 'select' }"
          title="选择工具 (V)"
          @click="store.setTool('select')"
        >
          <NxIcon name="cursor" :size="14" />
        </button>
        <button
          class="tool-btn"
          :class="{ active: store.activeTool === 'pan' }"
          title="平移画布 (Space+拖拽)"
          @click="store.setTool('pan')"
        >
          <NxIcon name="hand" :size="14" />
        </button>
        <span class="divider" />
        <button
          class="tool-btn"
          :class="{ active: vp.showGrid }"
          title="显示/隐藏网格"
          @click="store.setViewport({ showGrid: !vp.showGrid })"
        >
          <NxIcon name="grid" :size="14" />
        </button>
        <button
          class="tool-btn"
          :class="{ active: vp.snapToGrid }"
          title="网格吸附开关"
          @click="store.setViewport({ snapToGrid: !vp.snapToGrid })"
        >
          <NxIcon name="magnet" :size="14" />
        </button>
        <button class="tool-btn" title="横竖屏方向切换" @click="handleToggleOrientation">
          <NxIcon name="rotate" :size="14" />
          <span class="mini-label" v-if="page">{{ page.width }}×{{ page.height }}</span>
        </button>
      </div>

      <div class="bar-group" v-if="store.selectedWidgetIds.length > 0">
        <button
          class="tool-btn"
          title="组合选中控件"
          :disabled="store.selectedWidgetIds.length < 2"
          @click="store.uiDesigner.groupSelectedWidgets()"
        >
          <NxIcon name="group" :size="14" />
        </button>
        <button
          class="tool-btn"
          title="解组容器"
          :disabled="!(singleSelected && singleSelected.type === 'container')"
          @click="store.uiDesigner.ungroupSelectedWidget()"
        >
          <NxIcon name="ungroup" :size="14" />
        </button>
        <button class="tool-btn" title="上移一层" @click="store.uiDesigner.reorderSelectedLayers('forward')">
          <NxIcon name="layerUp" :size="14" />
        </button>
        <button class="tool-btn" title="下移一层" @click="store.uiDesigner.reorderSelectedLayers('backward')">
          <NxIcon name="layerDown" :size="14" />
        </button>
        <button
          class="tool-btn"
          title="复制并粘贴"
          @click="() => { store.uiDesigner.copySelectedWidgets(); store.uiDesigner.pasteClipboard(); }"
        >
          <NxIcon name="copy" :size="14" />
        </button>
        <button
          class="tool-btn danger"
          title="删除选中控件"
          @click="store.uiDesigner.deleteWidgets(store.selectedWidgetIds)"
        >
          <NxIcon name="trash" :size="14" />
        </button>
      </div>

      <div class="bar-group">
        <button class="tool-btn" title="缩小" @click="store.setViewport(store.uiDesigner.zoomOut())">
          <NxIcon name="zoomOut" :size="14" />
        </button>
        <select
          class="zoom-select"
          :value="vp.zoom"
          @change="handleSetZoomPreset(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="z in ZOOM_PRESETS" :key="z" :value="z">{{ Math.round(z * 100) }}%</option>
          <option v-if="!ZOOM_PRESETS.includes(vp.zoom as 1)" :value="vp.zoom">
            {{ Math.round(vp.zoom * 100) }}%
          </option>
        </select>
        <button class="tool-btn" title="放大" @click="store.setViewport(store.uiDesigner.zoomIn())">
          <NxIcon name="zoomIn" :size="14" />
        </button>
        <button class="tool-btn" title="一键 100%" @click="handleReset100">100%</button>
        <button class="tool-btn" title="一键适应窗口" @click="handleFitToStage">
          <NxIcon name="zoomFit" :size="14" />
        </button>
      </div>
    </div>

    <!-- 主画布视口区 -->
    <div
      ref="stageEl"
      class="canvas-stage"
      :class="{ panning: spacePressed || store.activeTool === 'pan' }"
      @wheel="handleWheel"
      @mousedown="handleStageMouseDown"
      @dragover.prevent
      @drop="handleDropFromPalette"
    >
      <div
        v-if="page"
        class="screen-frame"
        :style="{
          width: page.width + 'px',
          height: page.height + 'px',
          backgroundColor: page.backgroundColor,
          transform: `translate(${vp.panX}px, ${vp.panY}px) scale(${vp.zoom})`,
        }"
      >
        <!-- 屏幕分辨率标尺角标 -->
        <div class="screen-badge" :style="{ transform: `scale(${1 / vp.zoom})` }">
          {{ page.name }} · {{ page.width }}×{{ page.height }} px · {{ store.project.hardware.display.driverIc }}
        </div>

        <!-- SVG 网格层 -->
        <svg
          v-if="vp.showGrid"
          class="svg-overlay grid-layer"
          :width="page.width"
          :height="page.height"
          :viewBox="`0 0 ${page.width} ${page.height}`"
        >
          <defs>
            <pattern
              :id="'nx-grid-' + page.id"
              :width="vp.gridSize"
              :height="vp.gridSize"
              patternUnits="userSpaceOnUse"
            >
              <path
                :d="`M ${vp.gridSize} 0 L 0 0 0 ${vp.gridSize}`"
                fill="none"
                stroke="rgba(148, 163, 184, 0.16)"
                :stroke-width="1 / vp.zoom"
              />
            </pattern>
          </defs>
          <rect width="100%" height="100%" :fill="`url(#nx-grid-${page.id})`" />
        </svg>

        <!-- 控件渲染层（严格逻辑像素坐标） -->
        <div
          v-for="w in sortedWidgets"
          :key="w.id"
          v-show="w.visible"
          class="widget-node"
          :class="{
            selected: selectedSet.has(w.id),
            locked: w.locked,
            disabled: w.disabled,
          }"
          :style="{
            left: getWidgetRenderRect(w).x + 'px',
            top: getWidgetRenderRect(w).y + 'px',
            width: getWidgetRenderRect(w).width + 'px',
            height: getWidgetRenderRect(w).height + 'px',
            zIndex: w.zIndex,
            backgroundColor: w.style.backgroundColor ?? 'transparent',
            color: w.style.textColor ?? '#F8FAFC',
            fontSize: (w.style.fontSize ?? 14) + 'px',
            fontWeight: w.style.fontWeight ?? 'normal',
            borderColor: w.style.borderColor ?? 'transparent',
            borderWidth: (w.style.borderWidth ?? 0) + 'px',
            borderStyle: w.style.borderWidth ? 'solid' : 'none',
            borderRadius: (w.style.borderRadius ?? 0) + 'px',
            padding: (w.style.padding ?? 0) + 'px',
            opacity: w.disabled ? 0.5 : (w.style.backgroundOpacity ?? 1),
          }"
          @mousedown="handleWidgetMouseDown($event, w)"
        >
          <!-- 按控件类型的 LVGL 风格可视化预览 -->
          <template v-if="w.type === 'switch'">
            <div class="lv-switch" :class="{ on: Boolean(w.props.checked) }">
              <span class="lv-switch-knob" />
            </div>
          </template>
          <template v-else-if="w.type === 'slider' || w.type === 'bar'">
            <div class="lv-bar-track">
              <div
                class="lv-bar-fill"
                :style="{
                  width: Math.min(100, Math.max(0, Number(w.props.value ?? 50))) + '%',
                  backgroundColor: w.style.textColor ?? '#3B82F6',
                }"
              />
            </div>
          </template>
          <template v-else-if="w.type === 'led'">
            <div
              class="lv-led"
              :style="{
                backgroundColor: w.props.on === false ? '#334155' : (w.style.backgroundColor ?? '#22C55E'),
                boxShadow: w.props.on === false ? 'none' : `0 0 10px ${w.style.backgroundColor ?? '#22C55E'}`,
              }"
            />
          </template>
          <template v-else-if="w.type === 'gauge' || w.type === 'arc'">
            <div class="lv-gauge">
              <span>{{ w.props.value ?? 50 }}{{ w.props.unit ? ' ' + w.props.unit : '%' }}</span>
            </div>
          </template>
          <template v-else-if="w.type === 'chart'">
            <svg width="100%" height="100%" viewBox="0 0 100 50" preserveAspectRatio="none">
              <polyline
                fill="none"
                :stroke="w.style.textColor ?? '#38BDF8'"
                stroke-width="2"
                points="0,40 15,32 30,36 45,18 60,24 75,12 90,20 100,14"
              />
            </svg>
          </template>
          <template v-else-if="w.type === 'checkbox' || w.type === 'radio'">
            <div class="lv-check">
              <span class="lv-check-box" :class="{ round: w.type === 'radio', checked: Boolean(w.props.checked) }" />
              <span>{{ w.props.text ?? w.name }}</span>
            </div>
          </template>
          <template v-else-if="w.type === 'image' || w.type === 'image_button'">
            <div class="lv-image-placeholder">
              <NxIcon name="image" :size="16" />
              <span>{{ w.props.text || w.name }}</span>
            </div>
          </template>
          <template v-else-if="w.type === 'container'">
            <span class="lv-container-tag">{{ w.name }}</span>
          </template>
          <template v-else>
            <span
              class="lv-text"
              :style="{ justifyContent: w.style.textAlign === 'center' ? 'center' : w.style.textAlign === 'right' ? 'flex-end' : 'flex-start' }"
            >
              {{ w.props.text ?? (w.type === 'label' || w.type === 'button' ? w.name : w.type) }}
            </span>
          </template>

          <!-- 8点缩放手柄（仅单选且未锁定时显示） -->
          <template v-if="singleSelected?.id === w.id && !w.locked">
            <span
              v-for="handle in RESIZE_HANDLES"
              :key="handle"
              class="resize-handle"
              :class="'handle-' + handle"
              :style="{ transform: `translate(-50%, -50%) scale(${1 / vp.zoom})` }"
              @mousedown="handleResizeMouseDown($event, w, handle)"
            />
          </template>
        </div>

        <!-- SVG 智能对齐辅助线与框选叠加层 -->
        <svg
          class="svg-overlay guides-layer"
          :width="page.width"
          :height="page.height"
          :viewBox="`0 0 ${page.width} ${page.height}`"
        >
          <template v-for="(g, idx) in guides" :key="idx">
            <line
              v-if="g.orientation === 'vertical'"
              :x1="g.position"
              :y1="g.start"
              :x2="g.position"
              :y2="g.end"
              stroke="var(--nx-color-guide-line, #F43F5E)"
              :stroke-width="1.2 / vp.zoom"
              :stroke-dasharray="`${3 / vp.zoom} ${2 / vp.zoom}`"
            />
            <line
              v-else
              :x1="g.start"
              :y1="g.position"
              :x2="g.end"
              :y2="g.position"
              stroke="var(--nx-color-guide-line, #F43F5E)"
              :stroke-width="1.2 / vp.zoom"
              :stroke-dasharray="`${3 / vp.zoom} ${2 / vp.zoom}`"
            />
          </template>

          <rect
            v-if="marqueeRect"
            :x="marqueeRect.x"
            :y="marqueeRect.y"
            :width="marqueeRect.width"
            :height="marqueeRect.height"
            fill="var(--nx-color-selection-fill, rgba(56, 189, 248, 0.16))"
            stroke="var(--nx-color-selection-stroke, #38BDF8)"
            :stroke-width="1 / vp.zoom"
          />
        </svg>
      </div>
    </div>
  </div>
</template>

<style scoped>
.designer-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--nx-color-canvas-backdrop);
  user-select: none;
}
.canvas-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--nx-color-background-elevated);
  border-bottom: 1px solid var(--nx-color-border-subtle);
  flex-wrap: wrap;
}
.bar-group {
  display: flex;
  align-items: center;
  gap: 4px;
}
.divider {
  width: 1px;
  height: 16px;
  background: var(--nx-color-border);
  margin: 0 4px;
}
.tool-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: var(--nx-radius-sm);
  background: transparent;
  color: var(--nx-color-text-secondary);
  font-size: var(--nx-font-size-xs);
  cursor: pointer;
}
.tool-btn:hover:not(:disabled) {
  background: var(--nx-color-surface-hover);
  color: var(--nx-color-text);
}
.tool-btn.active {
  background: var(--nx-color-primary-muted);
  border-color: var(--nx-color-primary);
  color: var(--nx-color-primary);
}
.tool-btn.danger:hover:not(:disabled) {
  background: var(--nx-color-danger-muted);
  color: var(--nx-color-danger);
}
.tool-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.mini-label {
  font-family: var(--nx-font-mono);
  font-size: 11px;
}
.zoom-select {
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 11px;
  font-family: var(--nx-font-mono);
}
.canvas-stage {
  position: relative;
  flex: 1;
  overflow: hidden;
  cursor: default;
}
.canvas-stage.panning {
  cursor: grab;
}
.screen-frame {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  box-shadow: var(--nx-shadow-canvas);
  outline: 1px solid var(--nx-color-border);
}
.screen-badge {
  position: absolute;
  top: -24px;
  left: 0;
  transform-origin: 0 100%;
  font-size: 11px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
  white-space: nowrap;
  pointer-events: none;
}
.svg-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.guides-layer {
  z-index: 9999;
}
.widget-node {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: visible;
  cursor: move;
}
.widget-node.locked {
  cursor: not-allowed;
}
.widget-node.selected {
  outline: 1.5px solid var(--nx-color-selection-stroke);
  outline-offset: 0.5px;
}
.lv-text {
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
}
.lv-switch {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: #475569;
  position: relative;
}
.lv-switch.on {
  background: #22C55E;
}
.lv-switch-knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: calc(50% - 3px);
  height: calc(100% - 6px);
  border-radius: 999px;
  background: #fff;
}
.lv-switch.on .lv-switch-knob {
  left: auto;
  right: 3px;
}
.lv-bar-track {
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: rgba(148, 163, 184, 0.25);
  overflow: hidden;
}
.lv-bar-fill {
  height: 100%;
  border-radius: inherit;
}
.lv-led {
  width: 100%;
  height: 100%;
  border-radius: 999px;
}
.lv-gauge {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  border: 4px solid currentColor;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-family: var(--nx-font-mono);
}
.lv-check {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  font-size: 12px;
}
.lv-check-box {
  width: 14px;
  height: 14px;
  border: 1.5px solid #94A3B8;
  border-radius: 3px;
  flex-shrink: 0;
}
.lv-check-box.round {
  border-radius: 999px;
}
.lv-check-box.checked {
  background: #3B82F6;
  border-color: #3B82F6;
}
.lv-image-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 10px;
  color: #94A3B8;
  width: 100%;
  height: 100%;
}
.lv-container-tag {
  position: absolute;
  top: 2px;
  left: 4px;
  font-size: 9px;
  color: #94A3B8;
  pointer-events: none;
}
.resize-handle {
  position: absolute;
  width: 8px;
  height: 8px;
  background: #FFFFFF;
  border: 1.5px solid var(--nx-color-selection-stroke);
  border-radius: 2px;
  z-index: 10000;
}
.handle-nw { top: 0; left: 0; cursor: nwse-resize; }
.handle-n  { top: 0; left: 50%; cursor: ns-resize; }
.handle-ne { top: 0; left: 100%; cursor: nesw-resize; }
.handle-e  { top: 50%; left: 100%; cursor: ew-resize; }
.handle-se { top: 100%; left: 100%; cursor: nwse-resize; }
.handle-s  { top: 100%; left: 50%; cursor: ns-resize; }
.handle-sw { top: 100%; left: 0; cursor: nesw-resize; }
.handle-w  { top: 50%; left: 0; cursor: ew-resize; }
</style>

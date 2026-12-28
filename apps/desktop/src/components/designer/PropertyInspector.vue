<script setup lang="ts">
import { computed, ref } from "vue";
import {
  UI_EVENT_TYPES,
  createObjectId,
  type EventId,
  type LayoutMode,
  type UiEventType,
  type UiWidget,
  type UiWidgetLayout,
  type UiWidgetStyle,
  type VariableBinding,
  type VariableBindingDirection,
  type VariableId,
} from "@nexora/core-model";
import {
  buildAddEventPatch,
  buildRemoveEventPatch,
  buildUpdatePagePatch,
  buildUpdateWidgetBindingsPatch,
  buildUpdateWidgetPatch,
  buildUpdateWidgetStylePatch,
  getWidgetCatalogItem,
} from "@nexora/ui-designer";
import { useProjectStore } from "../../stores/projectStore";
import NxBadge from "../ds/NxBadge.vue";

type InspectorTab = "props" | "style" | "state" | "events" | "bindings";

const store = useProjectStore();
const activeTab = ref<InspectorTab>("props");
const previewState = ref<"default" | "pressed" | "focused" | "checked">("default");

const newEventType = ref<UiEventType>("onClick");
const newBindVarId = ref<string>("");
const newBindProp = ref<string>("text");
const newBindDir = ref<VariableBindingDirection>("two_way");

const widget = computed<UiWidget | null>(() =>
  store.selectedWidgets.length === 1 ? store.selectedWidgets[0] : null
);
const page = computed(() => store.activePage);

const catalogItem = computed(() =>
  widget.value ? getWidgetCatalogItem(widget.value.type) : undefined
);

const widgetEvents = computed(() => {
  if (!widget.value) return [];
  return store.project.logic.events.filter((e) => e.sourceId === widget.value!.id);
});

function patchWidget(patch: Partial<Omit<UiWidget, "id" | "pageId">>) {
  if (!widget.value) return;
  store.applyPatch(buildUpdateWidgetPatch(widget.value.id, patch));
}

function patchStyle(stylePatch: Partial<UiWidgetStyle>) {
  if (!widget.value) return;
  store.applyPatch(buildUpdateWidgetStylePatch(widget.value, stylePatch));
}

function patchProp(key: string, value: string | number | boolean | null) {
  if (!widget.value) return;
  patchWidget({
    props: { ...widget.value.props, [key]: value },
  });
}

function patchLayout(layoutPatch: Partial<UiWidgetLayout>) {
  if (!widget.value) return;
  patchWidget({
    layout: {
      mode: widget.value.layout?.mode ?? "fixed",
      ...widget.value.layout,
      ...layoutPatch,
    },
  });
}

function handleAddEvent() {
  if (!widget.value) return;
  const evId = createObjectId("event", `${widget.value.type}_${newEventType.value.toLowerCase()}`);
  store.applyPatch(
    buildAddEventPatch({
      id: evId,
      name: `${widget.value.name}_${newEventType.value}`,
      eventType: newEventType.value,
      sourceKind: "widget",
      sourceId: widget.value.id,
      handlerKind: "blockly",
      enabled: true,
    })
  );
}

function handleRemoveEvent(eventId: EventId) {
  store.applyPatch(buildRemoveEventPatch(eventId));
}

function handleAddBinding() {
  if (!widget.value) return;
  const varId = (newBindVarId.value || store.project.logic.variables[0]?.id) as VariableId | undefined;
  if (!varId) return;
  const nextBindings: VariableBinding[] = [
    ...widget.value.bindings,
    {
      widgetId: widget.value.id,
      variableId: varId,
      property: newBindProp.value.trim() || "text",
      direction: newBindDir.value,
    },
  ];
  store.applyPatch(buildUpdateWidgetBindingsPatch(widget.value.id, nextBindings));
}

function handleRemoveBinding(index: number) {
  if (!widget.value) return;
  const next = widget.value.bindings.filter((_, idx) => idx !== index);
  store.applyPatch(buildUpdateWidgetBindingsPatch(widget.value.id, next));
}
</script>

<template>
  <div class="inspector">
    <!-- 未选中单个控件时展示页面属性 -->
    <template v-if="!widget">
      <div class="insp-header">
        <span class="title">{{ store.selectedWidgets.length > 1 ? `已多选 ${store.selectedWidgets.length} 个控件` : "页面属性" }}</span>
        <NxBadge v-if="page" tone="neutral">{{ page.width }}×{{ page.height }}</NxBadge>
      </div>
      <div v-if="page" class="insp-body">
        <label class="field">
          <span>页面 ID</span>
          <input :value="page.id" disabled />
        </label>
        <label class="field">
          <span>页面名称</span>
          <input
            :value="page.name"
            @change="store.applyPatch(buildUpdatePagePatch(page.id, { name: ($event.target as HTMLInputElement).value }))"
          />
        </label>
        <label class="field">
          <span>背景色</span>
          <div class="color-row">
            <input
              type="color"
              :value="page.backgroundColor"
              @input="store.applyPatch(buildUpdatePagePatch(page.id, { backgroundColor: ($event.target as HTMLInputElement).value }))"
            />
            <input
              :value="page.backgroundColor"
              @change="store.applyPatch(buildUpdatePagePatch(page.id, { backgroundColor: ($event.target as HTMLInputElement).value }))"
            />
          </div>
        </label>
        <label class="field">
          <span>页面布局模式</span>
          <select
            :value="page.layoutMode"
            @change="store.applyPatch(buildUpdatePagePatch(page.id, { layoutMode: ($event.target as HTMLSelectElement).value as LayoutMode }))"
          >
            <option value="fixed">固定像素 (fixed)</option>
            <option value="anchor">锚点约束 (anchor)</option>
            <option value="flex_row">弹性横向 (flex_row)</option>
            <option value="flex_col">弹性纵向 (flex_col)</option>
          </select>
        </label>
      </div>
    </template>

    <!-- 选中单个控件 -->
    <template v-else>
      <div class="insp-header">
        <div class="title-col">
          <span class="title">{{ widget.name }}</span>
          <span class="sub-id">{{ widget.id }}</span>
        </div>
        <NxBadge tone="primary">{{ widget.type }}</NxBadge>
      </div>

      <div class="insp-tabs">
        <button
          v-for="tab in [
            { id: 'props', label: '属性' },
            { id: 'style', label: '样式' },
            { id: 'state', label: '状态' },
            { id: 'events', label: `事件(${widgetEvents.length})` },
            { id: 'bindings', label: `绑定(${widget.bindings.length})` },
          ]"
          :key="tab.id"
          :class="{ active: activeTab === tab.id }"
          @click="activeTab = tab.id as InspectorTab"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- 1. 属性与布局 -->
      <div v-if="activeTab === 'props'" class="insp-body">
        <label class="field">
          <span>控件名称</span>
          <input
            :value="widget.name"
            @change="patchWidget({ name: ($event.target as HTMLInputElement).value })"
          />
        </label>

        <div class="section-label">几何坐标（逻辑像素）</div>
        <div class="grid-2">
          <label class="field">
            <span>X</span>
            <input type="number" :value="widget.x" @change="patchWidget({ x: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>Y</span>
            <input type="number" :value="widget.y" @change="patchWidget({ y: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>宽度 W</span>
            <input type="number" min="4" :value="widget.width" @change="patchWidget({ width: Math.max(4, Number(($event.target as HTMLInputElement).value)) })" />
          </label>
          <label class="field">
            <span>高度 H</span>
            <input type="number" min="4" :value="widget.height" @change="patchWidget({ height: Math.max(4, Number(($event.target as HTMLInputElement).value)) })" />
          </label>
        </div>

        <div class="section-label">自适应布局</div>
        <label class="field">
          <span>布局模式</span>
          <select
            :value="widget.layout?.mode ?? 'fixed'"
            @change="patchLayout({ mode: ($event.target as HTMLSelectElement).value as LayoutMode })"
          >
            <option value="fixed">固定像素 (fixed)</option>
            <option value="anchor">锚点 (anchor)</option>
            <option value="flex_row">弹性横向 (flex_row)</option>
            <option value="flex_col">弹性纵向 (flex_col)</option>
          </select>
        </label>

        <label v-if="widget.layout?.mode === 'anchor'" class="field">
          <span>锚点位置</span>
          <select
            :value="widget.layout?.anchor ?? 'top_left'"
            @change="patchLayout({ anchor: ($event.target as HTMLSelectElement).value as UiWidgetLayout['anchor'] })"
          >
            <option value="top_left">左上 (top_left)</option>
            <option value="top_center">顶部居中 (top_center)</option>
            <option value="top_right">右上 (top_right)</option>
            <option value="center">正中 (center)</option>
            <option value="bottom_left">左下 (bottom_left)</option>
            <option value="bottom_center">底部居中 (bottom_center)</option>
            <option value="bottom_right">右下 (bottom_right)</option>
          </select>
        </label>

        <div class="grid-2">
          <label class="field">
            <span>宽度 %</span>
            <input
              type="number"
              min="0"
              max="100"
              placeholder="留空=固定"
              :value="widget.layout?.widthPercent ?? ''"
              @change="patchLayout({ widthPercent: ($event.target as HTMLInputElement).value ? Number(($event.target as HTMLInputElement).value) : undefined })"
            />
          </label>
          <label class="field">
            <span>高度 %</span>
            <input
              type="number"
              min="0"
              max="100"
              placeholder="留空=固定"
              :value="widget.layout?.heightPercent ?? ''"
              @change="patchLayout({ heightPercent: ($event.target as HTMLInputElement).value ? Number(($event.target as HTMLInputElement).value) : undefined })"
            />
          </label>
        </div>

        <div class="section-label">控件特有属性</div>
        <label v-if="'text' in widget.props || widget.type === 'label' || widget.type === 'button'" class="field">
          <span>文本内容 (text)</span>
          <input
            :value="String(widget.props.text ?? '')"
            @change="patchProp('text', ($event.target as HTMLInputElement).value)"
          />
        </label>
        <label v-if="'value' in widget.props" class="field">
          <span>当前值 (value)</span>
          <input
            type="number"
            :value="Number(widget.props.value ?? 0)"
            @change="patchProp('value', Number(($event.target as HTMLInputElement).value))"
          />
        </label>
        <label v-if="'checked' in widget.props" class="check-field">
          <input
            type="checkbox"
            :checked="Boolean(widget.props.checked)"
            @change="patchProp('checked', ($event.target as HTMLInputElement).checked)"
          />
          <span>默认选中 (checked)</span>
        </label>
      </div>

      <!-- 2. 样式 -->
      <div v-else-if="activeTab === 'style'" class="insp-body">
        <label class="field">
          <span>背景颜色</span>
          <div class="color-row">
            <input
              type="color"
              :value="widget.style.backgroundColor ?? '#1E293B'"
              @input="patchStyle({ backgroundColor: ($event.target as HTMLInputElement).value })"
            />
            <input
              :value="widget.style.backgroundColor ?? ''"
              placeholder="transparent"
              @change="patchStyle({ backgroundColor: ($event.target as HTMLInputElement).value || undefined })"
            />
          </div>
        </label>
        <label class="field">
          <span>文字颜色</span>
          <div class="color-row">
            <input
              type="color"
              :value="widget.style.textColor ?? '#F8FAFC'"
              @input="patchStyle({ textColor: ($event.target as HTMLInputElement).value })"
            />
            <input
              :value="widget.style.textColor ?? '#F8FAFC'"
              @change="patchStyle({ textColor: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </label>
        <div class="grid-2">
          <label class="field">
            <span>字号 (px)</span>
            <input type="number" min="8" max="72" :value="widget.style.fontSize ?? 14" @change="patchStyle({ fontSize: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>字重</span>
            <select
              :value="widget.style.fontWeight ?? 'normal'"
              @change="patchStyle({ fontWeight: ($event.target as HTMLSelectElement).value as UiWidgetStyle['fontWeight'] })"
            >
              <option value="normal">常规</option>
              <option value="medium">中等</option>
              <option value="bold">加粗</option>
            </select>
          </label>
          <label class="field">
            <span>圆角 (px)</span>
            <input type="number" min="0" :value="widget.style.borderRadius ?? 0" @change="patchStyle({ borderRadius: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>边框宽度</span>
            <input type="number" min="0" :value="widget.style.borderWidth ?? 0" @change="patchStyle({ borderWidth: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>内边距</span>
            <input type="number" min="0" :value="widget.style.padding ?? 0" @change="patchStyle({ padding: Number(($event.target as HTMLInputElement).value) })" />
          </label>
          <label class="field">
            <span>不透明度</span>
            <input type="number" step="0.1" min="0" max="1" :value="widget.style.backgroundOpacity ?? 1" @change="patchStyle({ backgroundOpacity: Number(($event.target as HTMLInputElement).value) })" />
          </label>
        </div>
        <label class="field">
          <span>文本对齐</span>
          <select
            :value="widget.style.textAlign ?? 'left'"
            @change="patchStyle({ textAlign: ($event.target as HTMLSelectElement).value as UiWidgetStyle['textAlign'] })"
          >
            <option value="left">左对齐</option>
            <option value="center">居中</option>
            <option value="right">右对齐</option>
          </select>
        </label>
      </div>

      <!-- 3. 状态 -->
      <div v-else-if="activeTab === 'state'" class="insp-body">
        <label class="check-field">
          <input type="checkbox" :checked="widget.visible" @change="patchWidget({ visible: ($event.target as HTMLInputElement).checked })" />
          <span>可见 (visible)</span>
        </label>
        <label class="check-field">
          <input type="checkbox" :checked="widget.locked" @change="patchWidget({ locked: ($event.target as HTMLInputElement).checked })" />
          <span>锁定位置 (locked)</span>
        </label>
        <label class="check-field">
          <input type="checkbox" :checked="widget.disabled" @change="patchWidget({ disabled: ($event.target as HTMLInputElement).checked })" />
          <span>禁用交互 (disabled)</span>
        </label>
        <div class="section-label">状态预览</div>
        <div class="state-pills">
          <button
            v-for="s in (['default', 'pressed', 'focused', 'checked'] as const)"
            :key="s"
            :class="{ active: previewState === s }"
            @click="previewState = s"
          >
            {{ s }}
          </button>
        </div>
      </div>

      <!-- 4. 事件 -->
      <div v-else-if="activeTab === 'events'" class="insp-body">
        <div class="inline-add">
          <select v-model="newEventType">
            <option v-for="et in (catalogItem?.supportedEvents.length ? catalogItem.supportedEvents : UI_EVENT_TYPES)" :key="et" :value="et">
              {{ et }}
            </option>
          </select>
          <button class="primary-btn" @click="handleAddEvent">添加事件</button>
        </div>
        <div v-for="ev in widgetEvents" :key="ev.id" class="list-card">
          <div class="card-main">
            <strong>{{ ev.eventType }}</strong>
            <span class="sub-id">{{ ev.id }} · {{ ev.handlerKind }}</span>
          </div>
          <button class="danger-link" @click="handleRemoveEvent(ev.id)">移除</button>
        </div>
        <div v-if="widgetEvents.length === 0" class="empty-tip">暂无事件绑定，添加后可在图形化编程中生成对应事件入口积木</div>
      </div>

      <!-- 5. 数据绑定 -->
      <div v-else-if="activeTab === 'bindings'" class="insp-body">
        <div class="field">
          <span>目标变量</span>
          <select v-model="newBindVarId">
            <option value="" disabled>选择项目变量</option>
            <option v-for="v in store.project.logic.variables" :key="v.id" :value="v.id">
              {{ v.name }} ({{ v.type }})
            </option>
          </select>
        </div>
        <div class="grid-2">
          <label class="field">
            <span>绑定属性</span>
            <input v-model="newBindProp" placeholder="text / value / checked" />
          </label>
          <label class="field">
            <span>同步方向</span>
            <select v-model="newBindDir">
              <option value="read">只读 (read)</option>
              <option value="write">只写 (write)</option>
              <option value="two_way">双向 (two_way)</option>
            </select>
          </label>
        </div>
        <button class="primary-btn" :disabled="store.project.logic.variables.length === 0" @click="handleAddBinding">
          添加数据绑定
        </button>

        <div v-for="(b, idx) in widget.bindings" :key="idx" class="list-card">
          <div class="card-main">
            <strong>{{ b.property }}</strong>
            <span class="sub-id">{{ b.variableId }} ({{ b.direction }})</span>
          </div>
          <button class="danger-link" @click="handleRemoveBinding(idx)">解绑</button>
        </div>
        <div v-if="widget.bindings.length === 0" class="empty-tip">暂无数据绑定</div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.inspector {
  display: flex;
  flex-direction: column;
  height: 100%;
  font-size: 12px;
}
.insp-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px;
  border-bottom: 1px solid var(--nx-color-border-subtle);
}
.title-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.title {
  font-size: 13px;
  font-weight: 600;
  color: var(--nx-color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sub-id {
  font-size: 10px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
}
.insp-tabs {
  display: flex;
  border-bottom: 1px solid var(--nx-color-border-subtle);
  background: var(--nx-color-background-elevated);
}
.insp-tabs button {
  flex: 1;
  padding: 7px 4px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--nx-color-text-muted);
  font-size: 11px;
  cursor: pointer;
}
.insp-tabs button.active {
  color: var(--nx-color-primary);
  border-bottom-color: var(--nx-color-primary);
  font-weight: 600;
}
.insp-body {
  flex: 1;
  overflow: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--nx-color-text-muted);
  padding-top: 4px;
  border-top: 1px solid var(--nx-color-border-subtle);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field span {
  font-size: 11px;
  color: var(--nx-color-text-secondary);
}
.field input,
.field select {
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 12px;
}
.grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.color-row {
  display: flex;
  gap: 6px;
}
.color-row input[type="color"] {
  width: 34px;
  padding: 2px;
}
.color-row input:not([type="color"]) {
  flex: 1;
}
.check-field {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  color: var(--nx-color-text-secondary);
}
.state-pills {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
.state-pills button {
  padding: 5px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text-secondary);
  cursor: pointer;
}
.state-pills button.active {
  border-color: var(--nx-color-primary);
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
}
.inline-add {
  display: flex;
  gap: 6px;
}
.inline-add select {
  flex: 1;
  height: 28px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
}
.primary-btn {
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-primary);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.primary-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.list-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 8px;
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
}
.card-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.danger-link {
  border: none;
  background: transparent;
  color: var(--nx-color-danger);
  font-size: 11px;
  cursor: pointer;
}
.empty-tip {
  color: var(--nx-color-text-muted);
  font-size: 11px;
  text-align: center;
  padding: 12px 4px;
}
</style>

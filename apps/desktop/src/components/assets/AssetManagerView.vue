<script setup lang="ts">
import { computed, ref } from "vue";
import type { AssetEntry, AssetId, AssetKind } from "@nexora/core-model";
import {
  RESOURCE_BUDGET_DISCLAIMER,
  collectProjectCharacters,
  computeCropAndResizePlan,
  createAssetEntryFromMetadata,
  estimateImageByteSize,
  formatBytes,
  subsetFontCharset,
  type EmbeddedColorFormat,
} from "@nexora/asset-manager";
import { useProjectStore } from "../../stores/projectStore";
import NxIcon from "../ds/NxIcon.vue";
import NxBadge from "../ds/NxBadge.vue";

const store = useProjectStore();
const activeCategory = ref<"all" | AssetKind>("all");
const search = ref("");
const selectedAssetId = ref<AssetId | null>(null);

// 导入表单状态
const importName = ref("motor_icon.png");
const importKind = ref<AssetKind>("image");
const importWidth = ref(64);
const importHeight = ref(64);
const importSizeBytes = ref(8192);
const importColorFormat = ref<AssetEntry["colorFormat"]>("RGB565");

// 转换与裁剪预览参数
const targetColorFormat = ref<EmbeddedColorFormat>("RGB565_LE");
const resizeTargetW = ref(64);
const resizeTargetH = ref(64);
const fontSizePx = ref(16);
const fontBpp = ref<1 | 2 | 4 | 8>(4);
const extraCharset = ref("电机运行停止温度转速");

const categories: Array<{ id: "all" | AssetKind; label: string }> = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片/动画帧" },
  { id: "icon", label: "图标" },
  { id: "font", label: "字体" },
  { id: "audio", label: "音频" },
  { id: "binary", label: "二进制" },
];

const filteredAssets = computed(() => {
  const q = search.value.trim().toLowerCase();
  return store.project.assets.entries.filter((a) => {
    if (activeCategory.value !== "all" && a.kind !== activeCategory.value) return false;
    if (q && !a.name.toLowerCase().includes(q) && !a.id.toLowerCase().includes(q)) return false;
    return true;
  });
});

const selectedAsset = computed<AssetEntry | null>(() => {
  if (!selectedAssetId.value) return filteredAssets.value[0] ?? null;
  return store.project.assets.entries.find((a) => a.id === selectedAssetId.value) ?? null;
});

const selectedRefs = computed(() => {
  if (!selectedAsset.value) return [];
  return store.assetReferences.get(selectedAsset.value.id) ?? [];
});

const conversionPreview = computed(() => {
  const asset = selectedAsset.value;
  if (!asset || (asset.kind !== "image" && asset.kind !== "icon")) return null;
  const srcW = asset.width ?? 64;
  const srcH = asset.height ?? 64;
  const plan = computeCropAndResizePlan(srcW, srcH, {
    targetWidth: resizeTargetW.value,
    targetHeight: resizeTargetH.value,
    fit: "contain",
  });
  const convertedBytes = estimateImageByteSize(
    plan.outputWidth,
    plan.outputHeight,
    targetColorFormat.value
  );
  return { plan, convertedBytes };
});

const fontSubsetPreview = computed(() => {
  const sources = collectProjectCharacters(store.project, extraCharset.value);
  return subsetFontCharset({
    textSources: sources,
    fontSizePx: fontSizePx.value,
    bpp: fontBpp.value,
    includeAscii: true,
  });
});

function handleImportAsset() {
  if (!importName.value.trim()) return;
  const isVisual = importKind.value === "image" || importKind.value === "icon";
  const entry = createAssetEntryFromMetadata({
    name: importName.value.trim(),
    kind: importKind.value,
    sizeBytes: isVisual
      ? estimateImageByteSize(importWidth.value, importHeight.value, importColorFormat.value ?? "RGB565")
      : importSizeBytes.value,
    width: isVisual ? importWidth.value : undefined,
    height: isVisual ? importHeight.value : undefined,
    colorFormat: isVisual ? importColorFormat.value : undefined,
  });
  store.addAssetEntry(entry);
  selectedAssetId.value = entry.id;
}

function handleApplyConversion() {
  if (!selectedAsset.value || !conversionPreview.value) return;
  const mappedFormat: AssetEntry["colorFormat"] =
    targetColorFormat.value === "ARGB8888"
      ? "ARGB8888"
      : targetColorFormat.value === "INDEXED_8"
        ? "INDEXED_8"
        : "RGB565";
  store.updateAssetEntry(selectedAsset.value.id, {
    width: conversionPreview.value.plan.outputWidth,
    height: conversionPreview.value.plan.outputHeight,
    colorFormat: mappedFormat,
    sizeBytes: conversionPreview.value.convertedBytes,
  });
}

function getToneForStatus(status: "ok" | "warning" | "critical") {
  if (status === "critical") return "danger" as const;
  if (status === "warning") return "warning" as const;
  return "success" as const;
}
</script>

<template>
  <div class="asset-view">
    <!-- 顶部资源预算总览卡片 -->
    <section class="budget-banner">
      <div class="budget-head">
        <div class="budget-title">
          <strong>内存与存储资源预算</strong>
          <NxBadge tone="warning">估算值（非实测）</NxBadge>
        </div>
        <div class="budget-controls">
          <label class="inline-opt">
            <span>LVGL 缓冲模式：</span>
            <select v-model="store.budgetOptions.bufferMode">
              <option value="partial">局部行缓冲 ({{ store.project.hardware.display.bufferLines }} 行)</option>
              <option value="full_screen">全屏缓冲 ({{ store.project.hardware.display.height }} 行)</option>
            </select>
          </label>
          <button
            class="clean-btn"
            :disabled="store.unusedAssetIds.length === 0"
            @click="store.cleanUnusedAssets()"
          >
            <NxIcon name="trash" :size="13" />
            清理未使用资源 ({{ store.unusedAssetIds.length }})
          </button>
        </div>
      </div>

      <div class="quota-grid">
        <div class="quota-card">
          <div class="q-row">
            <span>Flash（估算）</span>
            <NxBadge :tone="getToneForStatus(store.resourceBudget.flash.status)">
              {{ store.resourceBudget.flash.utilizationPercent }}%
            </NxBadge>
          </div>
          <div class="bar-bg">
            <div class="bar-fg" :style="{ width: Math.min(100, store.resourceBudget.flash.utilizationPercent) + '%' }" />
          </div>
          <div class="q-meta">
            {{ formatBytes(store.resourceBudget.flash.usedBytes) }} / {{ formatBytes(store.resourceBudget.flash.limitBytes) }}
          </div>
        </div>

        <div class="quota-card">
          <div class="q-row">
            <span>内部 RAM（估算）</span>
            <NxBadge :tone="getToneForStatus(store.resourceBudget.ram.status)">
              {{ store.resourceBudget.ram.utilizationPercent }}%
            </NxBadge>
          </div>
          <div class="bar-bg">
            <div class="bar-fg" :style="{ width: Math.min(100, store.resourceBudget.ram.utilizationPercent) + '%' }" />
          </div>
          <div class="q-meta">
            {{ formatBytes(store.resourceBudget.ram.usedBytes) }} / {{ formatBytes(store.resourceBudget.ram.limitBytes) }}
          </div>
        </div>

        <div class="quota-card">
          <div class="q-row">
            <span>PSRAM（估算）</span>
            <NxBadge :tone="getToneForStatus(store.resourceBudget.psram.status)">
              {{ store.resourceBudget.psram.utilizationPercent }}%
            </NxBadge>
          </div>
          <div class="bar-bg">
            <div class="bar-fg" :style="{ width: Math.min(100, store.resourceBudget.psram.utilizationPercent) + '%' }" />
          </div>
          <div class="q-meta">
            {{ formatBytes(store.resourceBudget.psram.usedBytes) }} / {{ formatBytes(store.resourceBudget.psram.limitBytes) }}
          </div>
        </div>

        <div class="quota-card">
          <div class="q-row">
            <span>LVGL 绘制缓冲（估算）</span>
            <NxBadge tone="info">{{ store.resourceBudget.lvglBuffer.placedIn === 'psram' ? 'PSRAM' : '内部RAM' }}</NxBadge>
          </div>
          <div class="q-big">{{ formatBytes(store.resourceBudget.lvglBufferBytes) }}</div>
          <div class="q-meta">
            {{ store.resourceBudget.lvglBuffer.lines }} 行 · {{ store.resourceBudget.lvglBuffer.doubleBuffer ? '双缓冲' : '单缓冲' }} · {{ store.resourceBudget.lvglBuffer.bytesPerPixel * 8 }}bpp
          </div>
        </div>
      </div>

      <p class="disclaimer">{{ RESOURCE_BUDGET_DISCLAIMER }}</p>
    </section>

    <!-- 主体双栏：左侧资源列表与导入 / 右侧转换、子集裁剪与引用检查 -->
    <div class="asset-main">
      <div class="asset-left">
        <div class="toolbar-row">
          <div class="cat-tabs">
            <button
              v-for="cat in categories"
              :key="cat.id"
              :class="{ active: activeCategory === cat.id }"
              @click="activeCategory = cat.id"
            >
              {{ cat.label }}
            </button>
          </div>
          <input v-model="search" class="search-input" placeholder="搜索资源..." />
        </div>

        <!-- 快速导入表单 -->
        <div class="import-bar">
          <input v-model="importName" placeholder="文件名，如 logo.png" />
          <select v-model="importKind">
            <option value="image">图片/动画帧</option>
            <option value="icon">图标</option>
            <option value="font">字体</option>
            <option value="audio">音频</option>
            <option value="binary">二进制</option>
          </select>
          <input v-if="importKind === 'image' || importKind === 'icon'" v-model.number="importWidth" type="number" min="1" class="num" placeholder="宽" />
          <input v-if="importKind === 'image' || importKind === 'icon'" v-model.number="importHeight" type="number" min="1" class="num" placeholder="高" />
          <button class="primary-btn" @click="handleImportAsset">
            <NxIcon name="upload" :size="13" /> 导入资源
          </button>
        </div>

        <div class="asset-table">
          <div
            v-for="a in filteredAssets"
            :key="a.id"
            class="asset-row"
            :class="{ selected: selectedAsset?.id === a.id }"
            @click="selectedAssetId = a.id"
          >
            <div class="a-info">
              <strong>{{ a.name }}</strong>
              <span class="mono">{{ a.relativePath }} · {{ a.kind }} {{ a.width && a.height ? `· ${a.width}×${a.height}` : '' }}</span>
            </div>
            <div class="a-right">
              <NxBadge v-if="(store.assetReferences.get(a.id)?.length ?? 0) === 0" tone="warning">未引用</NxBadge>
              <NxBadge v-else tone="success">引用 {{ store.assetReferences.get(a.id)?.length }}</NxBadge>
              <span class="mono">{{ formatBytes(a.sizeBytes) }}</span>
              <button class="icon-del" title="删除资源" @click.stop="store.removeAssetById(a.id)">
                <NxIcon name="trash" :size="13" />
              </button>
            </div>
          </div>
          <div v-if="filteredAssets.length === 0" class="empty">暂无匹配资源，可使用上方表单导入</div>
        </div>
      </div>

      <div class="asset-right">
        <div v-if="selectedAsset" class="inspector-card">
          <h4>资源详情与引用检查</h4>
          <div class="meta-line"><span>ID：</span><span class="mono">{{ selectedAsset.id }}</span></div>
          <div class="meta-line"><span>MIME：</span><span>{{ selectedAsset.mimeType }}</span></div>
          <div class="meta-line"><span>大小：</span><span class="mono">{{ formatBytes(selectedAsset.sizeBytes) }}</span></div>
          <div class="ref-section">
            <strong>引用位置 ({{ selectedRefs.length }})</strong>
            <ul v-if="selectedRefs.length > 0">
              <li v-for="(r, i) in selectedRefs" :key="i">{{ r.ownerName }} ({{ r.location }})</li>
            </ul>
            <p v-else class="muted">当前未被任何控件或样式引用，可安全清理。</p>
          </div>
        </div>

        <div v-if="conversionPreview" class="inspector-card">
          <h4>图片裁剪缩放与色彩格式转换</h4>
          <div class="grid-2">
            <label>目标宽 <input v-model.number="resizeTargetW" type="number" min="1" /></label>
            <label>目标高 <input v-model.number="resizeTargetH" type="number" min="1" /></label>
          </div>
          <label>
            目标色彩格式
            <select v-model="targetColorFormat">
              <option value="RGB565_LE">RGB565 (Little-Endian, LVGL 推荐)</option>
              <option value="RGB565_BE">RGB565 (Big-Endian, SPI 字节交换)</option>
              <option value="RGB888">RGB888 (24-bit)</option>
              <option value="ARGB8888">ARGB8888 (32-bit 透明)</option>
              <option value="MONO_1BPP">1-bit 单色位图</option>
              <option value="INDEXED_8">8-bit 索引色</option>
            </select>
          </label>
          <div class="meta-line">
            <span>输出尺寸：</span>
            <span class="mono">{{ conversionPreview.plan.outputWidth }}×{{ conversionPreview.plan.outputHeight }} px</span>
          </div>
          <div class="meta-line">
            <span>转换后估算体积：</span>
            <span class="mono">{{ formatBytes(conversionPreview.convertedBytes) }}</span>
          </div>
          <button class="primary-btn" @click="handleApplyConversion">应用转换到资源元数据</button>
        </div>

        <div class="inspector-card">
          <h4>字体子集裁剪估算（LVGL 字符集）</h4>
          <div class="grid-2">
            <label>字号 (px) <input v-model.number="fontSizePx" type="number" min="8" max="64" /></label>
            <label>
              抗锯齿位深
              <select v-model.number="fontBpp">
                <option :value="1">1 bpp</option>
                <option :value="2">2 bpp</option>
                <option :value="4">4 bpp (推荐)</option>
                <option :value="8">8 bpp</option>
              </select>
            </label>
          </div>
          <label>
            附加自定义字符
            <input v-model="extraCharset" />
          </label>
          <div class="meta-line"><span>唯一字形数：</span><span class="mono">{{ fontSubsetPreview.glyphCount }} 个</span></div>
          <div class="meta-line"><span>子集预估体积：</span><span class="mono">{{ formatBytes(fontSubsetPreview.estimatedTotalBytes) }}（估算）</span></div>
          <div class="meta-line"><span>较完整 CJK 节省：</span><NxBadge tone="success">{{ fontSubsetPreview.estimatedSavingsPercent }}%</NxBadge></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.asset-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--nx-color-background);
  padding: 12px;
  gap: 12px;
}
.budget-banner {
  background: var(--nx-color-background-elevated);
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.budget-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.budget-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.budget-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}
.inline-opt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--nx-color-text-secondary);
}
.inline-opt select {
  height: 26px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 11px;
}
.clean-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 12px;
  cursor: pointer;
}
.clean-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.quota-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.quota-card {
  padding: 9px 10px;
  background: var(--nx-color-surface);
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.q-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
}
.bar-bg {
  height: 6px;
  border-radius: 3px;
  background: var(--nx-color-surface-active);
  overflow: hidden;
}
.bar-fg {
  height: 100%;
  background: var(--nx-color-primary);
}
.q-big {
  font-size: 16px;
  font-weight: 600;
  font-family: var(--nx-font-mono);
}
.q-meta {
  font-size: 11px;
  font-family: var(--nx-font-mono);
  color: var(--nx-color-text-muted);
}
.disclaimer {
  margin: 0;
  font-size: 11px;
  color: var(--nx-color-warning);
}
.asset-main {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 340px;
  gap: 12px;
  min-height: 0;
}
.asset-left {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  background: var(--nx-color-background-elevated);
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md);
  padding: 10px;
}
.toolbar-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.cat-tabs {
  display: flex;
  gap: 4px;
}
.cat-tabs button {
  padding: 4px 9px;
  border: 1px solid transparent;
  border-radius: var(--nx-radius-sm);
  background: transparent;
  color: var(--nx-color-text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.cat-tabs button.active {
  background: var(--nx-color-primary-muted);
  color: var(--nx-color-primary);
  border-color: var(--nx-color-primary);
}
.search-input {
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 12px;
}
.import-bar {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.import-bar input,
.import-bar select {
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  color: var(--nx-color-text);
  font-size: 12px;
}
.import-bar .num { width: 64px; }
.primary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-primary);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.asset-table {
  flex: 1;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.asset-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm);
  background: var(--nx-color-surface);
  cursor: pointer;
}
.asset-row.selected {
  border-color: var(--nx-color-primary);
  background: var(--nx-color-primary-muted);
}
.a-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.a-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.icon-del {
  border: none;
  background: transparent;
  color: var(--nx-color-text-muted);
  cursor: pointer;
}
.icon-del:hover { color: var(--nx-color-danger); }
.asset-right {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: auto;
}
.inspector-card {
  background: var(--nx-color-background-elevated);
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12px;
}
.inspector-card h4 {
  margin: 0;
  font-size: 12px;
  color: var(--nx-color-text);
}
.inspector-card label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--nx-color-text-secondary);
}
.inspector-card input,
.inspector-card select {
  height: 26px;
  padding: 0 6px;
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
.meta-line {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
}
.mono {
  font-family: var(--nx-font-mono);
  font-size: 11px;
  color: var(--nx-color-text-muted);
}
.ref-section ul {
  margin: 4px 0 0;
  padding-left: 16px;
  font-size: 11px;
}
.muted, .empty {
  color: var(--nx-color-text-muted);
  font-size: 12px;
  margin: 0;
}
.empty { text-align: center; padding: 24px; }
</style>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  PluginPackageError,
  type InstalledPluginRecord,
  type PluginPackageManifest,
} from "@nexora/core-model";
import NxBadge from "../ds/NxBadge.vue";
import NxIcon from "../ds/NxIcon.vue";
import {
  bootstrapPluginManager,
  createHighRiskSamplePluginManifest,
  createSamplePluginManifest,
  getDesktopPluginManager,
  isHighRiskPermission,
  partitionPluginPermissions,
  persistPluginMirror,
  setPluginPermissionConfirm,
} from "../../services/pluginManagerService";

const records = ref<InstalledPluginRecord[]>([]);
const manifestText = ref("");
const statusMsg = ref("");
const statusTone = ref<"success" | "danger" | "warning" | "info">("info");
const busy = ref(false);
const pendingHighRisk = ref<string[]>([]);

const mgr = getDesktopPluginManager();

const sorted = computed(() =>
  [...records.value].sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, "zh-CN"))
);

async function refresh() {
  records.value = mgr.listInstalled();
}

onMounted(async () => {
  busy.value = true;
  try {
    await bootstrapPluginManager();
    await refresh();
    if (!manifestText.value) {
      manifestText.value = JSON.stringify(createSamplePluginManifest(), null, 2);
    }
  } finally {
    busy.value = false;
  }
});

function fillSample() {
  manifestText.value = JSON.stringify(createSamplePluginManifest(), null, 2);
  pendingHighRisk.value = [];
  statusMsg.value = "已填入示例插件清单（仅低危权限），可直接点「安装清单」。";
  statusTone.value = "info";
}

function fillHighRiskSample() {
  const sample = createHighRiskSamplePluginManifest();
  manifestText.value = JSON.stringify(sample, null, 2);
  pendingHighRisk.value = partitionPluginPermissions(sample.permissions).highRisk;
  statusMsg.value = `示例含高危权限：${pendingHighRisk.value.join(", ")} — 安装时会要求确认。`;
  statusTone.value = "warning";
}

function previewHighRiskFromText(): string[] {
  try {
    const parsed = JSON.parse(manifestText.value) as PluginPackageManifest;
    if (!Array.isArray(parsed.permissions)) return [];
    return partitionPluginPermissions(parsed.permissions).highRisk;
  } catch {
    return [];
  }
}

async function installFromJson() {
  busy.value = true;
  statusMsg.value = "";
  try {
    const parsed = JSON.parse(manifestText.value) as PluginPackageManifest;
    const { highRisk } = partitionPluginPermissions(parsed.permissions ?? []);
    pendingHighRisk.value = highRisk;

    if (highRisk.length > 0) {
      const ok = window.confirm(
        `插件 "${parsed.name}" 请求高危权限：\n\n${highRisk.join("\n")}\n\n默认策略为拒绝。是否仍要授权安装？`
      );
      if (!ok) {
        statusTone.value = "warning";
        statusMsg.value = `已取消安装：用户拒绝高危权限 [${highRisk.join(", ")}]`;
        return;
      }
      setPluginPermissionConfirm(async (req) => {
        // Only approve the specific high-risk set the user just confirmed
        return req.highRisk.every((p) => highRisk.includes(p));
      });
    } else {
      setPluginPermissionConfirm(undefined);
    }

    // Recreate manager so confirm callback is wired, then install
    const activeMgr = getDesktopPluginManager();
    const validation = await activeMgr.validatePackage(parsed);
    if (!validation.ok) {
      statusTone.value = "danger";
      statusMsg.value = validation.issues.map((i) => `[${i.code}] ${i.message}`).join("；");
      return;
    }
    await activeMgr.installFromManifest(parsed);
    await persistPluginMirror(activeMgr);
    await refresh();
    statusTone.value = "success";
    statusMsg.value =
      highRisk.length > 0
        ? `已安装插件 "${parsed.name}" v${parsed.version}（用户已确认高危权限）`
        : `已安装插件 "${parsed.name}" v${parsed.version}`;
  } catch (err) {
    statusTone.value = "danger";
    if (err instanceof PluginPackageError) {
      statusMsg.value = `[${err.code}] ${err.message}`;
    } else if (err instanceof SyntaxError) {
      statusMsg.value = `清单 JSON 解析失败: ${err.message}`;
    } else {
      statusMsg.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    setPluginPermissionConfirm(undefined);
    busy.value = false;
  }
}

async function toggleEnabled(rec: InstalledPluginRecord) {
  busy.value = true;
  try {
    const activeMgr = getDesktopPluginManager();
    if (rec.enabled) await activeMgr.disable(rec.manifest.id);
    else await activeMgr.enable(rec.manifest.id);
    await persistPluginMirror(activeMgr);
    await refresh();
    statusTone.value = "success";
    statusMsg.value = rec.enabled
      ? `已禁用 "${rec.manifest.name}"`
      : `已启用 "${rec.manifest.name}"`;
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function uninstall(rec: InstalledPluginRecord) {
  busy.value = true;
  try {
    const activeMgr = getDesktopPluginManager();
    await activeMgr.uninstall(rec.manifest.id);
    await persistPluginMirror(activeMgr);
    await refresh();
    statusTone.value = "success";
    statusMsg.value = `已卸载 "${rec.manifest.name}"`;
  } catch (err) {
    statusTone.value = "danger";
    statusMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

const liveHighRisk = computed(() => previewHighRiskFromText());
</script>

<template>
  <div class="plugin-panel">
    <div class="head">
      <div>
        <h3>插件管理器</h3>
        <p class="sub">基于 @nexora/core-model PluginPackageManager · 高危权限（shell:exec / fs:write / network:access）默认拒绝</p>
      </div>
      <NxBadge tone="primary">已安装 {{ records.length }}</NxBadge>
    </div>

    <div v-if="statusMsg" class="status" :class="'tone-' + statusTone">
      <NxBadge :tone="statusTone">{{ statusTone === 'danger' ? '错误' : statusTone === 'success' ? '成功' : statusTone === 'warning' ? '警告' : '提示' }}</NxBadge>
      <span>{{ statusMsg }}</span>
    </div>

    <div class="grid">
      <section class="card list-card">
        <div class="card-title">已安装插件</div>
        <div v-if="sorted.length === 0" class="empty">暂无插件。右侧粘贴清单或点击「填入示例」后安装。</div>
        <div v-for="rec in sorted" :key="rec.manifest.id" class="plugin-row">
          <div class="meta">
            <div class="name-row">
              <strong>{{ rec.manifest.name }}</strong>
              <NxBadge :tone="rec.enabled ? 'success' : 'neutral'">{{ rec.enabled ? '已启用' : '已禁用' }}</NxBadge>
              <NxBadge tone="info">v{{ rec.manifest.version }}</NxBadge>
            </div>
            <div class="id">{{ rec.manifest.id }}</div>
            <div class="desc">{{ rec.manifest.description }}</div>
            <div class="perms">
              <NxBadge
                v-for="p in rec.grantedPermissions"
                :key="p"
                :tone="isHighRiskPermission(p) ? 'danger' : 'warning'"
              >
                {{ isHighRiskPermission(p) ? '高危 · ' : '' }}{{ p }}
              </NxBadge>
            </div>
          </div>
          <div class="actions">
            <button class="btn" :disabled="busy" @click="toggleEnabled(rec)">
              {{ rec.enabled ? '禁用' : '启用' }}
            </button>
            <button class="btn danger" :disabled="busy" @click="uninstall(rec)">
              <NxIcon name="trash" :size="13" /> 卸载
            </button>
          </div>
        </div>
      </section>

      <section class="card install-card">
        <div class="card-title">从清单 JSON 安装</div>
        <div class="toolbar">
          <button class="btn" :disabled="busy" @click="fillSample">
            <NxIcon name="file" :size="13" /> 填入示例
          </button>
          <button class="btn" :disabled="busy" @click="fillHighRiskSample">
            <NxIcon name="warning" :size="13" /> 高危示例
          </button>
          <button class="btn primary" :disabled="busy" @click="installFromJson">
            <NxIcon name="upload" :size="13" /> 安装清单
          </button>
        </div>
        <div v-if="liveHighRisk.length" class="risk-banner">
          <NxBadge tone="danger">高危权限</NxBadge>
          <span>{{ liveHighRisk.join(", ") }} — 安装时需显式确认，默认拒绝</span>
        </div>
        <textarea
          v-model="manifestText"
          class="manifest"
          spellcheck="false"
          placeholder="粘贴 nexora-plugin.json / PluginPackageManifest JSON…"
        />
      </section>
    </div>
  </div>
</template>

<style scoped>
.plugin-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 10px;
  padding: 12px;
  overflow: auto;
  background: var(--nx-color-background);
  color: var(--nx-color-text);
}
.head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.head h3 { margin: 0; font-size: 15px; }
.sub { margin: 4px 0 0; font-size: 11px; color: var(--nx-color-text-muted); }
.status {
  display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-radius: var(--nx-radius-sm); font-size: 12px;
  border: 1px solid var(--nx-color-border-subtle);
  background: var(--nx-color-surface);
}
.tone-danger { border-color: var(--nx-color-danger); }
.tone-success { border-color: var(--nx-color-success); }
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
  gap: 10px;
  min-height: 0;
  flex: 1;
}
.risk-banner {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px;
  border: 1px solid var(--nx-color-danger); border-radius: var(--nx-radius-sm);
  font-size: 11px; color: var(--nx-color-text); background: var(--nx-color-surface);
}
.card {
  background: var(--nx-color-background-elevated);
  border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-md);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.card-title { font-size: 12px; font-weight: 600; color: var(--nx-color-text-muted); }
.list-card { overflow: auto; }
.plugin-row {
  display: flex; justify-content: space-between; gap: 10px;
  padding: 8px; border: 1px solid var(--nx-color-border-subtle);
  border-radius: var(--nx-radius-sm); background: var(--nx-color-surface);
}
.name-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.id, .desc { font-size: 11px; color: var(--nx-color-text-muted); margin-top: 2px; }
.id { font-family: var(--nx-font-mono); }
.perms { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.actions { display: flex; flex-direction: column; gap: 4px; }
.toolbar { display: flex; gap: 6px; }
.btn {
  height: 28px; padding: 0 10px; border: 1px solid var(--nx-color-border);
  border-radius: var(--nx-radius-sm); background: var(--nx-color-surface);
  color: var(--nx-color-text); font-size: 12px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
}
.btn.primary { background: var(--nx-color-primary); border-color: var(--nx-color-primary); color: #fff; }
.btn.danger:hover { color: var(--nx-color-danger); border-color: var(--nx-color-danger); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.manifest {
  flex: 1; min-height: 260px; resize: vertical; padding: 8px;
  border: 1px solid var(--nx-color-border); border-radius: var(--nx-radius-sm);
  background: var(--nx-color-canvas-backdrop); color: var(--nx-color-text);
  font-family: var(--nx-font-mono); font-size: 11px; line-height: 1.45;
}
.empty { font-size: 12px; color: var(--nx-color-text-muted); padding: 16px 4px; }
@media (max-width: 960px) {
  .grid { grid-template-columns: 1fr; }
}
</style>


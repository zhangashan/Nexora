<script setup lang="ts">
import { useProjectStore } from "./stores/projectStore";
import type { EditorMode } from "@nexora/core-model";

const store = useProjectStore();

const modes: Array<{ id: EditorMode; label: string }> = [
  { id: "design", label: "设计模式" },
  { id: "blockly", label: "图形化编程" },
  { id: "code", label: "代码模式" },
];
</script>

<template>
  <div class="nexora-shell">
    <header class="nexora-toolbar">
      <div class="brand">Nexora · {{ store.project.meta.name }}</div>
      <nav class="mode-switcher">
        <button
          v-for="m in modes"
          :key="m.id"
          :class="{ active: store.activeMode === m.id }"
          @click="store.setMode(m.id)"
        >
          {{ m.label }}
        </button>
      </nav>
      <div class="actions">
        <button :disabled="!store.canUndo" @click="store.undo()">撤销</button>
        <button :disabled="!store.canRedo" @click="store.redo()">重做</button>
        <button @click="store.aiDrawerOpen = !store.aiDrawerOpen">AI 助手</button>
        <button @click="store.aiSettingsOpen = !store.aiSettingsOpen">AI 模型配置</button>
      </div>
    </header>

    <main class="nexora-workspace">
      <aside class="panel-left">
        <h3>页面与控件树</h3>
        <ul>
          <li v-for="page in store.project.ui.pages" :key="page.id">
            <strong>{{ page.name }}</strong> ({{ page.width }}×{{ page.height }})
            <ul>
              <li v-for="w in page.widgets" :key="w.id">{{ w.name }} [{{ w.type }}]</li>
            </ul>
          </li>
        </ul>
      </aside>

      <section class="panel-center">
        <p class="mode-banner">
          当前视图：{{ store.activeMode }} ｜ 目标板卡：{{ store.project.hardware.board.boardName }} ｜
          屏幕：{{ store.project.hardware.display.driverIc }}
          {{ store.project.hardware.display.width }}×{{ store.project.hardware.display.height }}
        </p>
        <p class="status-line">
          模型校验状态：{{ store.validationReport.valid ? "通过 (0 错误)" : store.validationReport.errorCount + " 个错误" }}
        </p>
      </section>

      <aside class="panel-right">
        <h3>{{ store.aiDrawerOpen ? "AI 对话式开发 (预留接入位)" : "属性检查器" }}</h3>
        <p v-if="store.aiSettingsOpen">AI 模型 API 配置入口（支持 OpenAI 兼容 / Anthropic / 本地 Ollama）</p>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.nexora-shell { display: flex; flex-direction: column; height: 100vh; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
.nexora-toolbar { display: flex; align-items: center; justify-content: space-between; padding: 8px 16px; background: #1e293b; border-bottom: 1px solid #334155; }
.mode-switcher button, .actions button { margin: 0 4px; padding: 6px 12px; background: #334155; color: #f8fafc; border: none; border-radius: 6px; cursor: pointer; }
.mode-switcher button.active { background: #3b82f6; }
.nexora-workspace { display: grid; grid-template-columns: 260px 1fr 320px; flex: 1; overflow: hidden; }
.panel-left, .panel-right { padding: 12px; background: #111827; border-right: 1px solid #1f2937; overflow: auto; }
.panel-right { border-right: none; border-left: 1px solid #1f2937; }
.panel-center { padding: 24px; overflow: auto; }
</style>

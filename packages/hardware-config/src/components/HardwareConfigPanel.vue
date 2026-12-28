<script setup lang="ts">
import { computed } from "vue";
import type {
  DisplayColorFormat,
  DisplayColorOrder,
  DisplayRotation,
  HardwareModel,
  PinId,
} from "@nexora/core-model";
import {
  createHardwareConfigPanelState,
  DefaultHardwareConfigService,
  type DisplayByteOrder,
  type PinConflictReport,
} from "../index";

const props = withDefaults(
  defineProps<{
    hardware: HardwareModel;
    readonly?: boolean;
  }>(),
  {
    readonly: false,
  }
);

const emit = defineEmits<{
  "update:hardware": [hardware: HardwareModel];
  validate: [report: PinConflictReport];
}>();

const service = new DefaultHardwareConfigService();

const panelState = computed(() => createHardwareConfigPanelState(props.hardware, service));
const viewModel = computed(() => panelState.value.viewModel);

function commit(next: HardwareModel) {
  if (props.readonly) return;
  emit("update:hardware", next);
  emit("validate", service.analyzePinConflicts(next));
}

function onBoardTemplateChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  if (!target.value) return;
  commit(panelState.value.actions.selectBoardTemplate(target.value));
}

function onDisplayRotationChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  const rotation = Number(target.value) as DisplayRotation;
  commit(panelState.value.actions.updateDisplayParams({ rotation }));
}

function onColorOrderChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  commit(panelState.value.actions.updateDisplayParams({ colorOrder: target.value as DisplayColorOrder }));
}

function onColorFormatChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  commit(panelState.value.actions.updateDisplayParams({ colorFormat: target.value as DisplayColorFormat }));
}

function onByteOrderChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  commit(panelState.value.actions.updateDisplayParams({ byteOrder: target.value as DisplayByteOrder }));
}

function onI2cAddressChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  const addr = Number.parseInt(target.value, 16);
  if (!Number.isNaN(addr)) {
    commit(panelState.value.actions.updateDisplayI2cParams({ address: addr }));
  }
}

function onToggleRisk(pinId: PinId, event: Event) {
  const target = event.target as HTMLInputElement;
  commit(panelState.value.actions.togglePinRiskAcknowledge(pinId, target.checked));
}
</script>

<template>
  <section class="nexora-hardware-panel">
    <header class="panel-header">
      <h3>硬件配置与引脚冲突检查</h3>
      <span :class="['status-pill', viewModel.conflictReport.valid ? 'ok' : 'error']">
        {{
          viewModel.conflictReport.valid
            ? `通过 (${viewModel.conflictReport.warningCount} 警告)`
            : `${viewModel.conflictReport.errorCount} 错误 / ${viewModel.conflictReport.warningCount} 警告`
        }}
      </span>
    </header>

    <div class="section-block">
      <h4>1. MCU 与板级模板 ({{ viewModel.activeMcuProfile?.displayName ?? hardware.board.chip }})</h4>
      <label class="field-row">
        <span>板卡预设</span>
        <select :disabled="readonly" @change="onBoardTemplateChange">
          <option value="">当前：{{ hardware.board.boardName }}</option>
          <option v-for="tpl in viewModel.boardTemplates" :key="tpl.id" :value="tpl.id">
            [{{ tpl.board.chip.toUpperCase() }}] {{ tpl.name }} ({{ tpl.board.flashSizeMB }}MB / PSRAM: {{ tpl.board.psramMode }})
          </option>
        </select>
      </label>
      <p class="meta-line">
        芯片: {{ hardware.board.chip }} · Flash: {{ hardware.board.flashSizeMB }}MB · PSRAM:
        {{ hardware.board.psramMode }} · USB: {{ hardware.board.usbConnection }} · 推荐空闲脚:
        GPIO{{ viewModel.suggestedFreeGpio ?? "无" }}
      </p>
    </div>

    <div v-if="viewModel.displaySpi" class="section-block">
      <h4>2. {{ hardware.display.driverIc }} SPI 屏幕驱动 ({{ hardware.display.width }}×{{ hardware.display.height }})</h4>
      <div class="field-grid">
        <label class="field-row">
          <span>旋转方向</span>
          <select :value="hardware.display.rotation" :disabled="readonly" @change="onDisplayRotationChange">
            <option :value="0">0° (竖屏)</option>
            <option :value="90">90° (横屏)</option>
            <option :value="180">180°</option>
            <option :value="270">270°</option>
          </select>
        </label>
        <label class="field-row">
          <span>色彩顺序</span>
          <select :value="hardware.display.colorOrder" :disabled="readonly" @change="onColorOrderChange">
            <option value="RGB">RGB</option>
            <option value="BGR">BGR</option>
          </select>
        </label>
        <label class="field-row">
          <span>色深格式</span>
          <select :value="hardware.display.colorFormat" :disabled="readonly" @change="onColorFormatChange">
            <option value="RGB565">RGB565 (16-bit)</option>
            <option value="RGB888">RGB888 (24-bit)</option>
          </select>
        </label>
        <label class="field-row">
          <span>字节序</span>
          <select :value="viewModel.displaySpi.byteOrder" :disabled="readonly" @change="onByteOrderChange">
            <option value="big_endian">Big Endian (Swap Bytes)</option>
            <option value="little_endian">Little Endian</option>
          </select>
        </label>
      </div>
      <p class="meta-line">
        总线: {{ viewModel.displaySpi.host }} @ {{ Math.round(viewModel.displaySpi.freqHz / 1_000_000) }}MHz ·
        MOSI=GPIO{{ viewModel.displaySpi.mosi ?? "-" }} · SCLK=GPIO{{ viewModel.displaySpi.sclk ?? "-" }} ·
        CS=GPIO{{ viewModel.displaySpi.cs ?? "-" }} · DC=GPIO{{ viewModel.displaySpi.dc ?? "-" }} ·
        RST=GPIO{{ viewModel.displaySpi.rst ?? "未接" }} · BL={{ viewModel.displaySpi.bl !== null ? `GPIO${viewModel.displaySpi.bl}` : "常开" }}
      </p>
    </div>

    <div v-else-if="viewModel.displayI2c" class="section-block">
      <h4>2. {{ hardware.display.driverIc }} I2C OLED 屏幕驱动 ({{ hardware.display.width }}×{{ hardware.display.height }} 单色)</h4>
      <div class="field-grid">
        <label class="field-row">
          <span>I2C 地址</span>
          <select :value="viewModel.displayI2c.address.toString(16)" :disabled="readonly" @change="onI2cAddressChange">
            <option value="3c">0x3C (默认)</option>
            <option value="3d">0x3D</option>
          </select>
        </label>
      </div>
      <p class="meta-line">
        总线: {{ viewModel.displayI2c.host }} @ {{ Math.round(viewModel.displayI2c.freqHz / 1000) }}kHz ·
        SDA=GPIO{{ viewModel.displayI2c.sda ?? "-" }} · SCL=GPIO{{ viewModel.displayI2c.scl ?? "-" }} ·
        RST={{ viewModel.displayI2c.rst !== null ? `GPIO${viewModel.displayI2c.rst}` : "未接" }}
      </p>
    </div>

    <div class="section-block">
      <h4>3. 引脚分配与风险例外确认</h4>
      <ul class="pin-list">
        <li v-for="pin in hardware.pins" :key="pin.id" class="pin-item">
          <span class="pin-name">GPIO{{ pin.gpio }} · {{ pin.label }} ({{ pin.mode }})</span>
          <label class="ack-toggle">
            <input
              type="checkbox"
              :checked="Boolean(pin.riskAcknowledged)"
              :disabled="readonly"
              @change="onToggleRisk(pin.id, $event)"
            />
            确认风险例外
          </label>
        </li>
      </ul>
    </div>

    <div v-if="viewModel.conflictReport.diagnostics.length > 0" class="section-block">
      <h4>4. 冲突检查结果</h4>
      <ul class="diag-list">
        <li
          v-for="(diag, idx) in viewModel.conflictReport.diagnostics"
          :key="`${diag.code}-${idx}`"
          :class="['diag-item', `diag-${diag.severity}`]"
        >
          <strong>[{{ diag.code }}]</strong> {{ diag.message }}
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.nexora-hardware-panel { display: flex; flex-direction: column; gap: 12px; color: #f8fafc; font-size: 13px; }
.panel-header { display: flex; justify-content: space-between; align-items: center; }
.status-pill { padding: 2px 8px; border-radius: 999px; font-size: 12px; }
.status-pill.ok { background: #14532d; color: #bbf7d0; }
.status-pill.error { background: #7f1d1d; color: #fecaca; }
.section-block { padding: 10px; background: #1e293b; border: 1px solid #334155; border-radius: 8px; }
.field-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.field-row { display: flex; flex-direction: column; gap: 4px; }
.meta-line { margin-top: 8px; color: #94a3b8; font-size: 12px; }
.pin-list, .diag-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
.pin-item { display: flex; justify-content: space-between; align-items: center; padding: 4px 6px; background: #0f172a; border-radius: 4px; }
.diag-error { color: #fca5a5; }
.diag-warning { color: #fde68a; }
</style>

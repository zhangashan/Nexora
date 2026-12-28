import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import {
  BLOCK_CATEGORIES,
  NEXORA_BLOCK_DEFINITIONS,
  addProjectVariable,
  buildProjectReferenceOptions,
  createBlocklyEditorController,
  defineCustomFunctionBlock,
  ensureWidgetEventEntry,
  getBlocksByCategory,
  resolveWidgetDisplayLabel,
  searchToolboxBlocks,
  syncUiEventsToWorkspace,
  validateWorkspaceReferences,
} from "../src/index.js";

describe("@nexora/blockly-editor", () => {
  it("provides all 8 Scratch-style block categories and search filtering", () => {
    expect(BLOCK_CATEGORIES.length).toBe(8);
    for (const cat of BLOCK_CATEGORIES) {
      expect(getBlocksByCategory(cat.id).length).toBeGreaterThan(0);
    }
    expect(NEXORA_BLOCK_DEFINITIONS.length).toBeGreaterThanOrEqual(40);
    expect(searchToolboxBlocks("MQTT").some((b) => b.type === "nexora_net_mqtt_publish")).toBe(true);
    expect(searchToolboxBlocks("PWM", "hardware").some((b) => b.type === "nexora_pwm_set")).toBe(true);
  });

  it("auto-generates event entry blocks bound to stable widgetId and survives widget rename/move", () => {
    const project = createEsp32S3MotorDemoProject();
    // 为电机状态文字控件新增 onLongPress 事件
    const created = ensureWidgetEventEntry(project, "widget_lbl_status", "onLongPress");
    expect(created.created).toBe(true);
    expect(created.event.sourceId).toBe("widget_lbl_status");
    expect(created.blockId).toBeTruthy();

    // 在 UI 设计器中重命名并移动按钮控件
    const btn = project.ui.pages[0]!.widgets.find((w) => w.id === "widget_btn_start")!;
    btn.name = "紧急启停总开关";
    btn.x = 12;
    btn.y = 240;

    // 绑定不断裂，且展示标签自动跟随更新
    expect(resolveWidgetDisplayLabel(project, "widget_btn_start")).toContain("紧急启停总开关");
    const syncRes = syncUiEventsToWorkspace(project);
    expect(syncRes.orphanEventIds).toEqual([]);
    expect(syncRes.updatedBlockIds).toContain("blk_evt_btn_start_click");
  });

  it("links hardware configs, unified variables, custom function blocks, and validates dangling refs", () => {
    const project = createEsp32S3MotorDemoProject();
    const opts = buildProjectReferenceOptions(project);
    expect(opts.peripherals.some((p) => p.value === "periph_motor_ctrl")).toBe(true);
    expect(opts.pins.some((p) => p.value === "pin_motor_ctrl")).toBe(true);
    expect(opts.variables.some((v) => v.value === "var_motor_running")).toBe(true);

    // 统一变量与自定义积木封装
    const tempVar = addProjectVariable(project, {
      name: "电机温度",
      type: "float32",
      initialValue: 26.5,
    });
    expect(project.logic.variables.some((v) => v.id === tempVar.id)).toBe(true);

    const { fn, entryBlockId } = defineCustomFunctionBlock(project, {
      name: "safety_stop",
      params: [{ name: "reason", type: "int32" }],
      returnType: "void",
    });
    expect(fn.id.startsWith("fn_")).toBe(true);
    expect(entryBlockId).toContain(fn.id);

    // 默认工程引用全部有效
    expect(validateWorkspaceReferences(project)).toEqual([]);

    // 删除外设后应准确检出悬空硬件引用错误
    project.hardware.peripherals = [];
    const diags = validateWorkspaceReferences(project);
    expect(diags.some((d) => d.code === "BLOCK_MISSING_PERIPHERAL")).toBe(true);
  });

  it("supports workspace controller CRUD, nesting, undo/redo, zoom, and event focus", () => {
    const project = createEsp32S3MotorDemoProject();
    const ctrl = createBlocklyEditorController();
    let emitCount = 0;
    const unsub = ctrl.onWorkspaceChanged(() => {
      emitCount += 1;
    });

    ctrl.loadFromProject(project);
    ctrl.focusEventEntry("event_btn_start_click");
    expect(ctrl.getFocusedBlockId()).toBe("blk_evt_btn_start_click");

    const ifBlk = ctrl.addTopBlock("nexora_ctrl_if", { CONDITION: "g_motor_running" });
    const nested = ctrl.nestBlockInInput(ifBlk.id, "THEN", "nexora_ctrl_delay", { MS: 200 });
    expect(nested).not.toBeNull();
    expect(ctrl.canUndo()).toBe(true);
    expect(emitCount).toBe(2);

    ctrl.undo();
    expect(ctrl.canRedo()).toBe(true);
    ctrl.redo();
    expect(ctrl.deleteBlock(nested!.id)).toBe(true);

    ctrl.setZoom(1.5);
    expect(ctrl.getZoom()).toBe(1.5);
    ctrl.setZoom(5);
    expect(ctrl.getZoom()).toBe(2);

    const serialized = ctrl.serializeWorkspace();
    expect(serialized.version).toBe("1.0.0");
    unsub();
  });
});

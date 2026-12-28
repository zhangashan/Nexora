import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import { createBlocklyEditorController } from "../../packages/blockly-editor/src/index.js";
import {
  GENERATED_LOGIC_SOURCE_PATH,
  applyManualMerge,
  computeThreeWayDiff,
  createIrSyncEngine,
  generateLogicCCode,
  irToBlocklyWorkspace,
  parseCCodeToIr,
} from "../../packages/ir-sync/src/index.js";
import { createCodeEditorController } from "../../packages/code-editor/src/index.js";

describe("③ Blockly 代码生成与 IR 双向同步及冲突解决", () => {
  it("Blockly 积木编辑 -> IR -> C 代码生成 -> 受支持语法修改回写同步回积木", () => {
    const project = createEsp32S3MotorDemoProject();
    const blockly = createBlocklyEditorController();
    blockly.loadFromProject(project);
    blockly.focusEventEntry("event_btn_start_click");

    const engine = createIrSyncEngine();
    const initial = engine.syncGraphicalToIr(project);
    expect(initial.status.state).toBe("synced");

    const generatedC = initial.generatedFiles![GENERATED_LOGIC_SOURCE_PATH]!;
    expect(generatedC).toContain("g_motor_running = !g_motor_running;");
    expect(generatedC).toContain('nexora_periph_gpio_write("periph_motor_ctrl"');

    const codeEditor = createCodeEditorController();
    codeEditor.openDocument({
      filePath: GENERATED_LOGIC_SOURCE_PATH,
      language: "c",
      content: generatedC,
      readOnly: false,
      zone: "generated",
    });

    const editedC = generatedC
      .replace('"运行中"', '"电机运行中"')
      .replace(
        'nexora_ui_set_led_state("widget_led_status", g_motor_running);',
        'nexora_ui_set_led_state("widget_led_status", g_motor_running);\n  vTaskDelay(pdMS_TO_TICKS(150));\n  nexora_dev_backlight(85);'
      );
    const updateRes = codeEditor.updateDocumentContent(GENERATED_LOGIC_SOURCE_PATH, editedC);
    expect(updateRes.ok).toBe(true);

    const back = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: editedC,
    });
    expect(back.status.state).toBe("synced");
    expect(back.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 150)).toBe(true);
    expect(back.ir.nodes.some((n) => n.op === "device.backlight" && n.params.brightness === 85)).toBe(true);

    const ws = irToBlocklyWorkspace(back.ir, project);
    const wsText = JSON.stringify(ws.workspace);
    expect(wsText).toContain("nexora_ctrl_delay");
    expect(wsText).toContain("nexora_dev_backlight");
  });

  it("不可转换的任意 C 代码必须保留为 CustomCodeNode 且重新生成不丢失", () => {
    const project = createEsp32S3MotorDemoProject();
    const rawCode = [
      "/* @nexora:event ir_evt_raw op=event.on_boot target=system */",
      "static void nexora_handle_evt_raw(void) {",
      '  nexora_ui_set_text("widget_lbl_status", "初始化硬件");',
      '  __asm__ volatile("memw");',
      "  *(volatile uint32_t *)0x60004004 |= (1U << 5);",
      "}",
    ].join("\n");

    const parsed = parseCCodeToIr(rawCode, GENERATED_LOGIC_SOURCE_PATH, project);
    expect(parsed.unrepresentableNodes).toHaveLength(2);
    expect(parsed.unrepresentableNodes[0]!.kind).toBe("custom_code");
    expect(parsed.unrepresentableNodes[0]!.rawCode).toContain('__asm__ volatile("memw");');
    expect(parsed.unrepresentableNodes[1]!.rawCode).toContain("*(volatile uint32_t *)0x60004004 |= (1U << 5);");

    const regen = generateLogicCCode(project, parsed.ir).files[GENERATED_LOGIC_SOURCE_PATH]!;
    expect(regen).toContain('__asm__ volatile("memw");');
    expect(regen).toContain("*(volatile uint32_t *)0x60004004 |= (1U << 5);");
  });

  it("并发修改图形侧与代码侧时准确检出冲突，并支持 keep_code / keep_graphical / manual_merge 解决", () => {
    const project = createEsp32S3MotorDemoProject();
    const engine = createIrSyncEngine();
    const base = engine.syncGraphicalToIr(project);
    const baseCode = base.generatedFiles![GENERATED_LOGIC_SOURCE_PATH]!;

    const topBlocks = (
      project.logic.blockly.workspace as {
        blocks: { blocks: Array<{ next?: { block?: Record<string, unknown> } }> };
      }
    ).blocks.blocks;
    topBlocks[0]!.next = {
      block: { type: "nexora_ctrl_delay", id: "blk_concurrent_g", fields: { MS: 400 } },
    };

    const codeEdited = baseCode.replace(
      "g_motor_running = !g_motor_running;",
      "g_motor_running = !g_motor_running;\n  vTaskDelay(pdMS_TO_TICKS(777));"
    );

    const conflict = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: codeEdited,
    });
    expect(conflict.status.state).toBe("conflict");
    expect(conflict.conflicts.some((c) => c.kind === "concurrent_edit")).toBe(true);

    const cid1 = conflict.conflicts.find((c) => c.kind === "concurrent_edit")!.id;
    const diff = engine.getThreeWayDiff(cid1);
    expect(diff).not.toBeNull();
    expect(diff!.conflictHunkCount).toBeGreaterThan(0);

    const keepCode = engine.resolveConflict(project, cid1, "keep_code");
    expect(keepCode.status.state).toBe("synced");
    expect(keepCode.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 777)).toBe(true);

    const topBlocks2 = (project.logic.blockly.workspace as { blocks: { blocks: Array<{ next?: { block?: Record<string, unknown> } }> } }).blocks.blocks;
    topBlocks2[0]!.next = {
      block: { type: "nexora_ctrl_delay", id: "blk_concurrent_g2", fields: { MS: 222 } },
    };
    const conflict2 = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: codeEdited.replace("777", "666"),
    });
    expect(conflict2.status.state).toBe("conflict");
    const keepGraphical = engine.resolveConflict(project, conflict2.conflicts[0]!.id, "keep_graphical");
    expect(keepGraphical.status.state).toBe("synced");
    expect(keepGraphical.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 222)).toBe(true);

    const threeWay = computeThreeWayDiff(
      "a\nb\nc",
      "a\nb_graphical\nc",
      "a\nb_code\nc",
      GENERATED_LOGIC_SOURCE_PATH,
      "c_manual"
    );
    const merged = applyManualMerge(threeWay, {
      hunk_2: { side: "custom", customText: "b_merged" },
    });
    expect(merged).toBe("a\nb_merged\nc");
  });
});

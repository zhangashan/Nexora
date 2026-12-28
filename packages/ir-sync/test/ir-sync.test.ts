import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject, type NexoraProject } from "@nexora/core-model";
import {
  GENERATED_LOGIC_HEADER_PATH,
  GENERATED_LOGIC_SOURCE_PATH,
  applyManualMerge,
  assertWritableByGenerator,
  assertWritableByUser,
  blocklyWorkspaceToIr,
  classifyFileZone,
  computeThreeWayDiff,
  createIrSyncEngine,
  filterProtectedGeneratorWrites,
  generateLogicCCode,
  irToBlocklyWorkspace,
  parseCCodeToIr,
} from "../src/index.js";

function createFull8CategoryProject(): NexoraProject {
  const project = createEsp32S3MotorDemoProject();
  project.logic.functions.push({
    id: "fn_calc_pwm",
    name: "计算占空比",
    cSymbol: "calc_pwm",
    params: [{ name: "rpm", type: "int32" }],
    returnType: "int32",
    implementationKind: "blockly",
  });

  project.logic.blockly = {
    version: "1.0.0",
    workspace: {
      blocks: {
        languageVersion: 0,
        blocks: [
          {
            type: "nexora_on_boot",
            id: "blk_evt_boot",
            x: 40,
            y: 40,
            next: {
              block: {
                type: "nexora_var_set",
                id: "blk_var_set",
                fields: { VAR_ID: "var_motor_speed", VALUE: 1500 },
                next: {
                  block: {
                    type: "nexora_ctrl_if",
                    id: "blk_ctrl_if",
                    fields: { CONDITION: "g_motor_speed > 1000" },
                    inputs: {
                      THEN: {
                        block: {
                          type: "nexora_ui_set_text",
                          id: "blk_ui_txt",
                          fields: { WIDGET_ID: "widget_lbl_status", TEXT: "高速运行" },
                          next: {
                            block: {
                              type: "nexora_pwm_set",
                              id: "blk_hw_pwm",
                              fields: { PERIPH_ID: "periph_motor_ctrl", DUTY: 75, FREQ_HZ: 5000 },
                              next: {
                                block: {
                                  type: "nexora_dev_buzzer",
                                  id: "blk_dev_buz",
                                  fields: { PERIPH_ID: "periph_motor_ctrl", FREQ_HZ: 2400, DURATION_MS: 150 },
                                  next: {
                                    block: {
                                      type: "nexora_net_wifi_connect",
                                      id: "blk_net_wifi",
                                      fields: { SSID: "NexoraLab", PASSWORD: "secret" },
                                      next: {
                                        block: {
                                          type: "nexora_net_mqtt_publish",
                                          id: "blk_net_mqtt",
                                          fields: { TOPIC: "nexora/motor", PAYLOAD: "running", QOS: 1 },
                                          next: {
                                            block: {
                                              type: "nexora_fn_call",
                                              id: "blk_fn_call",
                                              fields: { FN_ID: "fn_calc_pwm", NAME: "calc_pwm", ARGS: "g_motor_speed" },
                                              next: {
                                                block: {
                                                  type: "nexora_ctrl_delay",
                                                  id: "blk_delay",
                                                  fields: { MS: 250 },
                                                },
                                              },
                                            },
                                          },
                                        },
                                      },
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          {
            type: "nexora_fn_define",
            id: "blk_fn_def",
            x: 40,
            y: 300,
            fields: { FN_ID: "fn_calc_pwm", NAME: "calc_pwm", PARAMS: "int32_t rpm", RETURN_TYPE: "int32" },
            inputs: {
              DO: {
                block: {
                  type: "nexora_fn_return",
                  id: "blk_fn_ret",
                  fields: { VALUE: "rpm / 20" },
                },
              },
            },
          },
        ],
      },
    },
  };
  return project;
}

describe("@nexora/ir-sync", () => {
  it("generates structured C/C++ code covering all 8 block categories and Demo template", () => {
    const demo = createEsp32S3MotorDemoProject();
    const demoEngine = createIrSyncEngine();
    const demoRes = demoEngine.syncGraphicalToIr(demo);
    expect(demoRes.status.state).toBe("synced");
    expect(demoRes.generatedFiles?.[GENERATED_LOGIC_SOURCE_PATH]).toContain("g_motor_running = !g_motor_running;");
    expect(demoRes.generatedFiles?.[GENERATED_LOGIC_SOURCE_PATH]).toContain('nexora_periph_gpio_write("periph_motor_ctrl"');
    expect(demoRes.generatedFiles?.[GENERATED_LOGIC_SOURCE_PATH]).toContain('nexora_ui_bind_event("widget_btn_start", "onClick"');
    expect(demoRes.generatedFiles?.[GENERATED_LOGIC_HEADER_PATH]).toContain("extern bool g_motor_running;");

    const fullProj = createFull8CategoryProject();
    const ir = blocklyWorkspaceToIr(fullProj);
    const out = generateLogicCCode(fullProj, ir);
    const c = out.files[GENERATED_LOGIC_SOURCE_PATH]!;

    expect(c).toContain("g_motor_speed = 1500;");
    expect(c).toContain("if (g_motor_speed > 1000) {");
    expect(c).toContain('nexora_ui_set_text("widget_lbl_status", "高速运行");');
    expect(c).toContain('nexora_pwm_set("periph_motor_ctrl", 75, 5000);');
    expect(c).toContain('nexora_dev_buzzer("periph_motor_ctrl", 2400, 150);');
    expect(c).toContain('nexora_net_wifi_connect("NexoraLab", "secret");');
    expect(c).toContain('nexora_net_mqtt_publish("nexora/motor", "running", 1);');
    expect(c).toContain("calc_pwm(g_motor_speed);");
    expect(c).toContain("vTaskDelay(pdMS_TO_TICKS(250));");
    expect(c).toContain("int32_t calc_pwm(int32_t rpm) {");
    expect(c).toContain("return rpm / 20;");
    expect(c).toContain("nexora_user_on_boot();");
  });

  it("supports round-trip bidirectional sync (Blockly <-> IR <-> C/C++) for supported syntax subset", () => {
    const project = createEsp32S3MotorDemoProject();
    const engine = createIrSyncEngine();
    const first = engine.syncGraphicalToIr(project);
    const originalC = first.generatedFiles![GENERATED_LOGIC_SOURCE_PATH]!;

    const modifiedC = originalC
      .replace('"运行中"', '"运转中"')
      .replace(
        'nexora_ui_set_led_state("widget_led_status", g_motor_running);',
        'nexora_ui_set_led_state("widget_led_status", g_motor_running);\n  vTaskDelay(pdMS_TO_TICKS(300));\n  nexora_dev_backlight(95);'
      );

    const backRes = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: modifiedC,
    });
    expect(backRes.status.state).toBe("synced");
    expect(backRes.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 300)).toBe(true);
    expect(backRes.ir.nodes.some((n) => n.op === "device.backlight" && n.params.brightness === 95)).toBe(true);

    const regenerated = generateLogicCCode(project, backRes.ir).files[GENERATED_LOGIC_SOURCE_PATH]!;
    expect(regenerated).toContain('"运转中"');
    expect(regenerated).toContain("vTaskDelay(pdMS_TO_TICKS(300));");
    expect(regenerated).toContain("nexora_dev_backlight(95);");

    const ws = irToBlocklyWorkspace(backRes.ir, project);
    const serialized = JSON.stringify(ws.workspace);
    expect(serialized).toContain("nexora_ctrl_delay");
    expect(serialized).toContain("nexora_dev_backlight");
  });

  it("preserves unrepresentable C/C++ syntax as CustomCodeNode without silent loss", () => {
    const project = createEsp32S3MotorDemoProject();
    const cWithRaw = [
      "/* @nexora:event ir_evt_custom op=event.on_boot target=system */",
      "static void nexora_handle_evt_custom(void) {",
      '  nexora_ui_set_text("widget_lbl_status", "准备中");',
      '  __asm__ volatile("nop");',
      "  *(volatile uint32_t *)0x3FF44004 |= (1U << 5);",
      "}",
    ].join("\n");

    const parsed = parseCCodeToIr(cWithRaw, GENERATED_LOGIC_SOURCE_PATH, project);
    expect(parsed.unrepresentableNodes.length).toBe(2);
    expect(parsed.unrepresentableNodes[0]!.kind).toBe("custom_code");
    expect(parsed.unrepresentableNodes[0]!.rawCode).toContain('__asm__ volatile("nop");');
    expect(parsed.unrepresentableNodes[1]!.rawCode).toContain("*(volatile uint32_t *)0x3FF44004 |= (1U << 5);");
    expect(parsed.diagnostics.every((d) => d.kind === "unrepresentable_code")).toBe(true);

    const regenerated = generateLogicCCode(project, parsed.ir).files[GENERATED_LOGIC_SOURCE_PATH]!;
    expect(regenerated).toContain('__asm__ volatile("nop");');
    expect(regenerated).toContain("*(volatile uint32_t *)0x3FF44004 |= (1U << 5);");
  });

  it("strictly protects user/ directory and read-only framework/ zones (including Windows Chinese paths)", () => {
    expect(classifyFileZone("generated/logic/nexora_logic.c")).toBe("generated");
    expect(classifyFileZone("user/src/motor_pid.c")).toBe("user");
    expect(classifyFileZone("F:\\嵌入式\\demo\\user\\src\\hooks.c")).toBe("user");
    expect(classifyFileZone("framework/esp-idf/components/driver/gpio.c")).toBe("framework");

    expect(assertWritableByGenerator("generated/logic/nexora_logic.c").allowed).toBe(true);
    const userGuard = assertWritableByGenerator("user/src/motor_pid.c");
    expect(userGuard.allowed).toBe(false);
    expect(userGuard.code).toBe("USER_ZONE_PROTECTED");

    const fwGuard = assertWritableByUser("components/lvgl/lv_obj.c");
    expect(fwGuard.allowed).toBe(false);
    expect(fwGuard.code).toBe("FRAMEWORK_ZONE_READONLY");

    const filtered = filterProtectedGeneratorWrites({
      "generated/logic/nexora_logic.c": "/* ok */",
      "user/src/custom.c": "/* must not overwrite */",
      "sdk/esp_system.h": "/* readonly */",
    });
    expect(Object.keys(filtered.allowedFiles)).toEqual(["generated/logic/nexora_logic.c"]);
    expect(filtered.blocked.length).toBe(2);
  });

  it("detects concurrent edits and resolves conflicts via keep_graphical, keep_code, and manual_merge", () => {
    const project = createEsp32S3MotorDemoProject();
    const engine = createIrSyncEngine();
    const baseSync = engine.syncGraphicalToIr(project);
    const baseCode = baseSync.generatedFiles![GENERATED_LOGIC_SOURCE_PATH]!;

    const blocks = (project.logic.blockly.workspace as { blocks: { blocks: Array<{ next?: { block?: Record<string, unknown> } }> } }).blocks.blocks;
    blocks[0]!.next = {
      block: {
        type: "nexora_ctrl_delay",
        id: "blk_graphical_edit",
        fields: { MS: 500 },
      },
    };

    const codeEdited = baseCode.replace(
      "g_motor_running = !g_motor_running;",
      "g_motor_running = !g_motor_running;\n  vTaskDelay(pdMS_TO_TICKS(999));"
    );

    const conflictRes = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: codeEdited,
    });
    expect(conflictRes.status.state).toBe("conflict");
    expect(conflictRes.conflicts.some((c) => c.kind === "concurrent_edit")).toBe(true);
    const conflictId = conflictRes.conflicts.find((c) => c.kind === "concurrent_edit")!.id;
    const diff = engine.getThreeWayDiff(conflictId);
    expect(diff).not.toBeNull();
    expect(diff!.conflictHunkCount).toBeGreaterThan(0);

    const sampleDiff = computeThreeWayDiff(
      "line1\nline2\nline3",
      "line1\nline2_graphical\nline3",
      "line1\nline2_code\nline3",
      GENERATED_LOGIC_SOURCE_PATH,
      "c_test"
    );
    const mergedText = applyManualMerge(sampleDiff, {
      hunk_2: { side: "custom", customText: "line2_merged" },
    });
    expect(mergedText).toBe("line1\nline2_merged\nline3");

    const resolvedCode = engine.resolveConflict(project, conflictId, "keep_code");
    expect(resolvedCode.status.state).toBe("synced");
    expect(resolvedCode.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 999)).toBe(true);

    (project.logic.blockly.workspace as { blocks: { blocks: Array<{ next?: { block?: Record<string, unknown> } }> } }).blocks.blocks[0]!.next = {
      block: { type: "nexora_ctrl_delay", id: "blk_g2", fields: { MS: 123 } },
    };
    const conflict2 = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: codeEdited.replace("999", "888"),
    });
    expect(conflict2.status.state).toBe("conflict");
    const cid2 = conflict2.conflicts[0]!.id;
    const resolvedGraphical = engine.resolveConflict(project, cid2, "keep_graphical");
    expect(resolvedGraphical.status.state).toBe("synced");
    expect(resolvedGraphical.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 123)).toBe(true);

    (project.logic.blockly.workspace as { blocks: { blocks: Array<{ next?: { block?: Record<string, unknown> } }> } }).blocks.blocks[0]!.next = {
      block: { type: "nexora_ctrl_delay", id: "blk_g3", fields: { MS: 456 } },
    };
    const conflict3 = engine.syncCodeToIr(project, {
      [GENERATED_LOGIC_SOURCE_PATH]: codeEdited.replace("999", "777"),
    });
    expect(conflict3.status.state).toBe("conflict");
    const cid3 = conflict3.conflicts[0]!.id;
    const resolvedManual = engine.resolveConflict(project, cid3, "manual_merge", {
      mergedCode: baseCode.replace(
        "g_motor_running = !g_motor_running;",
        "g_motor_running = !g_motor_running;\n  vTaskDelay(pdMS_TO_TICKS(654));"
      ),
    });
    expect(resolvedManual.status.state).toBe("synced");
    expect(resolvedManual.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params.ms === 654)).toBe(true);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  createObjectId,
  type ProjectPatch,
} from "@nexora/core-model";
import {
  buildPatchDiffPreview,
  buildRichProjectContext,
  DefaultAiAssistantService,
  DefaultAiProviderConfigService,
  filterPatchByAcceptedActions,
  formatProjectContextForPrompt,
  parseAiPatchResponse,
  validateAiPatchSafety,
} from "../src/index.js";

function makeSseResponse(text: string): Response {
  const encoder = new TextEncoder();
  const payload = `data: ${JSON.stringify({
    choices: [{ delta: { content: text }, finish_reason: "stop" }],
  })}\n\ndata: [DONE]\n\n`;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } }
  );
}

describe("Project context builder & conversational ProjectPatch engine", () => {
  it("builds rich context with screen spec, UI tree, GPIO, variables, errors and respects attachment switches", () => {
    const project = createEsp32S3MotorDemoProject();
    const rich = buildRichProjectContext({
      project,
      activePageId: "page_main",
      compileErrors: ["user/src/motor_filter.c:12: error: undeclared identifier 'pwm_duty'"],
      serialLogs: ["[I] nexora: ST7789 initialized 240x320", "[W] motor_ctrl: overcurrent"],
    });

    expect(rich.summary.chip).toBe("esp32s3");
    expect(rich.summary.display).toContain("ST7789");
    expect(rich.summary.display).toContain("240x320");
    expect(rich.pagesDetail?.[0].id).toBe("page_main");
    expect(rich.suggestedFreeGpios).toBeDefined();
    expect(rich.suggestedFreeGpios).not.toContain(26);
    expect(rich.suggestedFreeGpios).not.toContain(12);

    const promptText = formatProjectContextForPrompt(rich);
    expect(promptText).toContain("ST7789 240x320 SPI");
    expect(promptText).toContain("GPIO12");
    expect(promptText).toContain("pwm_duty");
    expect(promptText).toContain("overcurrent");

    const minimal = buildRichProjectContext({
      project,
      serialLogs: ["should-not-appear"],
      attachments: { includeUi: false, includeSerialLogs: false },
    });
    expect(minimal.pagesDetail).toBeUndefined();
    expect(minimal.serialLogs).toHaveLength(0);
  });

  it("enforces generated/ vs user/ isolation and warns before overwriting existing user/ code", () => {
    const project = createEsp32S3MotorDemoProject();
    project.user.customNodes.push({
      id: "code_existing_filter",
      name: "已有滤波模块",
      filePath: "src/filter.c",
      language: "c",
      exportedSymbols: ["filter_step"],
      content: "int filter_step(int x) { return x; }",
      preserveOnSync: true,
    });

    const badGeneratedPatch: ProjectPatch = {
      id: createObjectId("patch", "bad_gen"),
      title: "尝试篡改 generated",
      source: "ai",
      createdAt: "2026-12-29T00:00:00Z",
      actions: [
        {
          type: "user.upsert_custom_code_node",
          node: {
            id: "code_hack",
            name: "hack",
            filePath: "generated/firmware/main.c",
            language: "c",
            exportedSymbols: [],
            content: "// bad",
            preserveOnSync: true,
          },
        },
      ],
    };
    const genSafety = validateAiPatchSafety(project, badGeneratedPatch);
    expect(genSafety.safe).toBe(false);
    expect(genSafety.errors[0]).toContain("generated/");

    const traversalPatch: ProjectPatch = {
      ...badGeneratedPatch,
      actions: [
        {
          type: "user.upsert_custom_code_node",
          node: {
            id: "code_traversal",
            name: "traversal",
            filePath: "../generated/app_main.c",
            language: "c",
            exportedSymbols: [],
            content: "// bad",
            preserveOnSync: true,
          },
        },
      ],
    };
    expect(validateAiPatchSafety(project, traversalPatch).safe).toBe(false);

    const overwriteUserPatch: ProjectPatch = {
      id: createObjectId("patch", "update_filter"),
      title: "优化滤波算法",
      source: "ai",
      createdAt: "2026-12-29T00:00:00Z",
      actions: [
        {
          type: "user.upsert_custom_code_node",
          node: {
            id: "code_existing_filter",
            name: "已有滤波模块",
            filePath: "src/filter.c",
            language: "c",
            exportedSymbols: ["filter_step"],
            content: "int filter_step(int x) { return x >> 1; }",
            preserveOnSync: true,
          },
        },
      ],
    };
    const overwriteSafety = validateAiPatchSafety(project, overwriteUserPatch);
    expect(overwriteSafety.safe).toBe(true);
    expect(overwriteSafety.requiresOverwriteConfirmation).toBe(true);
    expect(overwriteSafety.warnings.length).toBeGreaterThan(0);

    const assistant = new DefaultAiAssistantService();
    const blockedRes = assistant.applyPatch(project, badGeneratedPatch);
    expect(blockedRes.applied).toBe(false);
    expect(blockedRes.executionErrors.some((e) => e.includes("generated/"))).toBe(true);
  });

  it("runs full flow: natural language AI stream -> parse ProjectPatch -> Diff preview -> partial accept -> atomic apply -> undo/rollback", async () => {
    const project = createEsp32S3MotorDemoProject();
    const initialWidgetCount = project.ui.pages[0].widgets.length;
    const initialVarCount = project.logic.variables.length;

    const aiResponseMarkdown = [
      "已为你生成「转速调节滑块 + 转速变量 + 自定义滤波代码」变更方案：",
      "```nexora-patch",
      JSON.stringify(
        {
          title: "新增转速滑块与滤波驱动",
          description: "在主页面添加滑块控件、新增 var_motor_rpm 变量并在 user/src/ 新增滤波模块",
          actions: [
            {
              type: "logic.add_variable",
              variable: {
                id: "var_motor_rpm",
                name: "motor_rpm",
                cName: "g_motor_rpm",
                type: "int32",
                scope: "global",
                initialValue: 1200,
                persistent: false,
                watchable: true,
              },
            },
            {
              type: "ui.add_widget",
              pageId: "page_main",
              widget: {
                id: "widget_slider_rpm",
                pageId: "page_main",
                name: "转速滑块",
                type: "slider",
                x: 20,
                y: 250,
                width: 200,
                height: 24,
                zIndex: 10,
                visible: true,
                locked: false,
                disabled: false,
                style: { backgroundColor: "#334155" },
                props: { min: 0, max: 3000, value: 1200 },
                bindings: [],
                assetRefs: [],
              },
            },
            {
              type: "user.upsert_custom_code_node",
              node: {
                id: "code_rpm_filter",
                name: "RPM 滑动平均滤波",
                filePath: "src/rpm_filter.c",
                language: "c",
                exportedSymbols: ["rpm_filter_update"],
                content: "int rpm_filter_update(int raw) { return raw; }",
                preserveOnSync: true,
              },
            },
          ],
        },
        null,
        2
      ),
      "```",
    ].join("\n");

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(makeSseResponse(aiResponseMarkdown));
    const configService = new DefaultAiProviderConfigService({ fetchImpl: mockFetch });
    const profile = createAiProviderProfile({
      name: "Mock OpenAI",
      protocol: "openai_compatible",
      model: "gpt-4.1",
      isDefault: true,
    });
    await configService.saveProfile(profile);
    await configService.setApiKey(profile.id, "sk-mock-valid-1234567890");

    const assistant = new DefaultAiAssistantService(configService);
    let extractedPatch: ProjectPatch | null = null;
    let diffPreview = undefined as ReturnType<typeof buildPatchDiffPreview> | undefined;

    for await (const ev of assistant.streamChatWithProject({
      profileId: profile.id,
      messages: [
        { id: "m1", role: "user", content: "加一个电机转速滑块和滤波代码", createdAt: "2026-12-29T00:00:00Z" },
      ],
      contextInput: { project, activePageId: "page_main" },
    })) {
      if (ev.type === "patch_extracted") {
        extractedPatch = ev.parsed.patch;
        diffPreview = ev.diffPreview;
      }
    }

    expect(extractedPatch).not.toBeNull();
    expect(diffPreview?.canApply).toBe(true);
    expect(diffPreview?.diffs).toHaveLength(3);
    expect(diffPreview?.allAffectedObjectIds).toContain("widget_slider_rpm");
    expect(diffPreview?.allAffectedObjectIds).toContain("var_motor_rpm");
    expect(diffPreview?.allAffectedObjectIds).toContain("code_rpm_filter");

    const partialPatch = filterPatchByAcceptedActions(extractedPatch!, [0, 1]);
    expect(partialPatch.actions).toHaveLength(2);

    const history = assistant.createHistory(project);
    const applyRes = history.apply(partialPatch);
    expect(applyRes.applied).toBe(true);
    expect(applyRes.appliedActionCount).toBe(2);

    const afterApply = history.getCurrent();
    expect(afterApply.ui.pages[0].widgets).toHaveLength(initialWidgetCount + 1);
    expect(afterApply.logic.variables).toHaveLength(initialVarCount + 1);
    expect(afterApply.user.customNodes.some((n) => n.id === "code_rpm_filter")).toBe(false);

    expect(history.canUndo()).toBe(true);
    const undone = history.undo();
    expect(undone).not.toBeNull();
    expect(undone!.ui.pages[0].widgets).toHaveLength(initialWidgetCount);
    expect(undone!.logic.variables).toHaveLength(initialVarCount);

    expect(history.canRedo()).toBe(true);
    const redone = history.redo();
    expect(redone!.ui.pages[0].widgets).toHaveLength(initialWidgetCount + 1);

    const rolledBack = assistant.rollbackPatch(applyRes);
    expect(rolledBack.ui.pages[0].widgets).toHaveLength(initialWidgetCount);
  });

  it("diagnoses ESP32-S3 reserved GPIO conflict and applies AI fix patch cleanly", () => {
    const project = createEsp32S3MotorDemoProject();
    const motorPin = project.hardware.pins.find((p) => p.id === "pin_motor_ctrl");
    expect(motorPin).toBeDefined();
    motorPin!.gpio = 26;

    const ctx = buildRichProjectContext({ project });
    expect(ctx.diagnostics.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM")).toBe(true);

    const parsed = parseAiPatchResponse("检测到 GPIO26 为 Flash 保留脚，建议改为 GPIO6。", [
      {
        id: "call_fix_pin",
        name: "apply_project_patch",
        argumentsJson: JSON.stringify({
          title: "修复电机引脚冲突 (GPIO26 -> GPIO6)",
          actions: [
            {
              type: "hardware.upsert_pin",
              pin: { ...motorPin!, gpio: 6 },
            },
          ],
        }),
      },
    ]);

    expect(parsed.patch).not.toBeNull();
    const assistant = new DefaultAiAssistantService();
    const preview = assistant.previewPatchWithDiff(project, parsed.patch!);
    expect(preview.canApply).toBe(true);
    expect(preview.diffs[0].changedFields).toContain("gpio");

    const applied = assistant.applyPatch(project, parsed.patch!);
    expect(applied.applied).toBe(true);
    expect(applied.validation.valid).toBe(true);
    expect(applied.project.hardware.pins.find((p) => p.id === "pin_motor_ctrl")?.gpio).toBe(6);
  });
});

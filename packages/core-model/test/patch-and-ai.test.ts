import { describe, expect, it } from "vitest";
import {
  applyProjectPatch,
  createAiProviderProfile,
  createEsp32S3MotorDemoProject,
  createObjectId,
  createPatchHistory,
  previewProjectPatch,
  rollbackProjectPatch,
  sanitizeAiProfileForStorage,
  validateAiProviderProfile,
  type ProjectPatch,
} from "../src/index.js";

describe("声明式 ProjectPatch / ModelAction 原子应用、预览与 Undo/Redo", () => {
  it("支持预览、原子应用与无损回滚（UI + 变量 + 用户代码）", () => {
    const project = createEsp32S3MotorDemoProject();
    const patch: ProjectPatch = {
      id: createObjectId("patch", "ai_add_speed_label", { deterministic: true }),
      title: "AI 建议：新增转速标签并添加用户滤波函数",
      source: "ai",
      createdAt: "2026-12-28T12:00:00.000Z",
      actions: [
        {
          type: "ui.add_widget",
          pageId: "page_main",
          widget: {
            id: "widget_lbl_rpm",
            pageId: "page_main",
            name: "转速显示",
            type: "label",
            x: 24,
            y: 170,
            width: 192,
            height: 28,
            zIndex: 5,
            visible: true,
            locked: false,
            disabled: false,
            style: { textColor: "#38BDF8", fontSize: 14, textAlign: "center" },
            props: { text: "1200 RPM" },
            bindings: [
              {
                widgetId: "widget_lbl_rpm",
                property: "text",
                variableId: "var_motor_speed",
                direction: "read",
                format: "{value} RPM",
              },
            ],
            assetRefs: [],
          },
        },
        {
          type: "user.upsert_custom_code_node",
          node: {
            id: "code_rpm_filter",
            name: "转速滤波模块",
            filePath: "src/rpm_filter.c",
            language: "c",
            exportedSymbols: ["nx_filter_rpm"],
            content: "int nx_filter_rpm(int raw) { return raw; }\n",
            preserveOnSync: true,
          },
        },
      ],
    };

    const preview = previewProjectPatch(project, patch);
    expect(preview.valid).toBe(true);
    expect(preview.items).toHaveLength(2);
    // 预览不应修改原项目
    expect(project.ui.pages[0].widgets.some((w) => w.id === "widget_lbl_rpm")).toBe(false);

    const applied = applyProjectPatch(project, patch);
    expect(applied.applied).toBe(true);
    expect(applied.appliedActionCount).toBe(2);
    expect(applied.project.ui.pages[0].widgets.some((w) => w.id === "widget_lbl_rpm")).toBe(true);
    expect(applied.project.user.customNodes).toHaveLength(1);

    const rolledBack = rollbackProjectPatch(applied);
    expect(rolledBack.ui.pages[0].widgets.some((w) => w.id === "widget_lbl_rpm")).toBe(false);
    expect(rolledBack.user.customNodes).toHaveLength(0);
  });

  it("当补丁引入 GPIO 冲突或悬空引用时原子拒绝且不修改原项目", () => {
    const project = createEsp32S3MotorDemoProject();
    const badPatch: ProjectPatch = {
      id: "patch_bad_gpio",
      title: "错误补丁：分配冲突引脚",
      source: "ai",
      createdAt: "2026-12-28T12:00:00.000Z",
      actions: [
        {
          type: "ui.update_widget",
          widgetId: "widget_lbl_status",
          patch: { props: { text: "这条修改必须随整批回滚" } },
        },
        {
          type: "hardware.upsert_pin",
          pin: {
            id: "pin_bad_dup",
            gpio: 12, // 与 LCD_SCLK 冲突
            label: "DUP_SCLK",
            mode: "output",
            pull: "none",
            ownerId: "periph_motor_ctrl",
            ownerKind: "peripheral",
          },
        },
      ],
    };

    const res = applyProjectPatch(project, badPatch);
    expect(res.applied).toBe(false);
    expect(res.appliedActionCount).toBe(0);
    expect(res.validation.diagnostics.some((d) => d.code === "GPIO_DUPLICATE_ASSIGNMENT")).toBe(true);
    // 第一条动作的修改绝不能泄漏到返回项目中
    expect(res.project.ui.pages[0].widgets.find((w) => w.id === "widget_lbl_status")?.props.text).toBe("已停止");
  });

  it("PatchHistoryStack 支持连续 apply / undo / redo", () => {
    const history = createPatchHistory(createEsp32S3MotorDemoProject());
    expect(history.canUndo()).toBe(false);

    const p1: ProjectPatch = {
      id: "patch_step_1",
      title: "修改标题",
      source: "user",
      createdAt: "2026-12-28T12:00:00.000Z",
      actions: [
        {
          type: "ui.update_widget",
          widgetId: "widget_lbl_title",
          patch: { props: { text: "新标题" } },
        },
      ],
    };

    expect(history.apply(p1).applied).toBe(true);
    expect(history.canUndo()).toBe(true);
    expect(history.getCurrent().ui.pages[0].widgets[0].props.text).toBe("新标题");

    const undone = history.undo();
    expect(undone?.ui.pages[0].widgets[0].props.text).toBe("电机控制面板");
    expect(history.canRedo()).toBe(true);

    const redone = history.redo();
    expect(redone?.ui.pages[0].widgets[0].props.text).toBe("新标题");
  });
});

describe("AiProviderProfile 配置与密钥安全约束", () => {
  it("支持 OpenAI 兼容、Anthropic 与本地 Ollama 配置创建和校验", () => {
    const openai = createAiProviderProfile({
      name: "DeepSeek Gateway",
      protocol: "openai_compatible",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      isDefault: true,
    });
    const anthropic = createAiProviderProfile({
      name: "Claude",
      protocol: "anthropic",
      model: "claude-sonnet-4-20250514",
    });
    const ollama = createAiProviderProfile({
      name: "本地 Ollama",
      protocol: "ollama",
      model: "mimo-v2.6",
    });

    expect(validateAiProviderProfile(openai).valid).toBe(true);
    expect(validateAiProviderProfile(anthropic).valid).toBe(true);
    expect(validateAiProviderProfile(ollama).valid).toBe(true);
    expect(ollama.baseUrl).toBe("http://localhost:11434");
  });

  it("严格拒绝包含明文 apiKey 的 Profile，并支持 sanitizeAiProfileForStorage 净化", () => {
    const profile = createAiProviderProfile({
      name: "Unsafe Test",
      protocol: "openai_compatible",
      model: "gpt-4o",
    });
    const polluted = { ...profile, apiKey: "sk-plaintext-secret-12345" };

    const check = validateAiProviderProfile(polluted);
    expect(check.valid).toBe(false);
    expect(check.errors.some((e) => e.field === "apiKey")).toBe(true);

    const clean = sanitizeAiProfileForStorage(polluted);
    expect("apiKey" in clean).toBe(false);
    expect(validateAiProviderProfile(clean).valid).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  PROJECT_SCHEMA_VERSION,
  analyzeDeletionImpact,
  checkReferentialIntegrity,
  createEsp32S3MotorDemoProject,
  migrateProjectModel,
  validateProjectModel,
} from "../src/index.js";

describe("模型校验、引用完整性、删除影响分析与版本迁移", () => {
  it("基准演示工程模型校验与引用完整性均为零错误", () => {
    const project = createEsp32S3MotorDemoProject();
    const val = validateProjectModel(project);
    expect(val.valid).toBe(true);
    expect(val.errorCount).toBe(0);

    const integrity = checkReferentialIntegrity(project);
    expect(integrity.valid).toBe(true);
    expect(integrity.danglingReferences).toHaveLength(0);
  });

  it("能捕获重复 ID、GPIO 冲突、ESP32-S3 保留引脚与非法 C 标识符", () => {
    const project = createEsp32S3MotorDemoProject();
    // 1. 制造 GPIO 重复分配冲突（与 LCD_DC GPIO9 冲突）
    project.hardware.pins.push({
      id: "pin_conflict_test",
      gpio: 9,
      label: "CONFLICT_PIN",
      mode: "output",
      pull: "none",
      ownerId: "periph_motor_ctrl",
      ownerKind: "peripheral",
    });
    // 2. 使用 ESP32-S3 SPI Flash 保留引脚 GPIO26
    project.hardware.pins.push({
      id: "pin_flash_reserved",
      gpio: 26,
      label: "BAD_FLASH_PIN",
      mode: "output",
      pull: "none",
      ownerId: "periph_motor_ctrl",
      ownerKind: "peripheral",
    });
    // 3. 非法变量 C 符号名
    project.logic.variables[0].cSymbol = "int";
    // 4. 重复控件 ID
    project.ui.pages[0].widgets.push(structuredClone(project.ui.pages[0].widgets[0]));

    const val = validateProjectModel(project);
    expect(val.valid).toBe(false);
    const codes = new Set(val.diagnostics.map((d) => d.code));
    expect(codes.has("GPIO_DUPLICATE_ASSIGNMENT")).toBe(true);
    expect(codes.has("GPIO_RESERVED_FLASH_PSRAM")).toBe(true);
    expect(codes.has("VAR_INVALID_C_SYMBOL")).toBe(true);
    expect(codes.has("ID_DUPLICATE")).toBe(true);
  });

  it("能检测 UI/事件/变量/外设/资源的悬空引用", () => {
    const project = createEsp32S3MotorDemoProject();
    project.ui.pages[0].widgets[0].assetRefs.push("asset_missing_logo");
    project.logic.events[0].sourceId = "widget_non_existent";

    const integrity = checkReferentialIntegrity(project);
    expect(integrity.valid).toBe(false);
    expect(integrity.danglingReferences.some((r) => r.toId === "asset_missing_logo")).toBe(true);
    expect(integrity.danglingReferences.some((r) => r.toId === "widget_non_existent")).toBe(true);
  });

  it("删除影响分析能准确列出所有依赖对象", () => {
    const project = createEsp32S3MotorDemoProject();

    const varImpact = analyzeDeletionImpact(project, "var_motor_running");
    expect(varImpact.targetExists).toBe(true);
    expect(varImpact.canDeleteSafely).toBe(false);
    expect(varImpact.impacts.some((i) => i.dependentId === "widget_led_status")).toBe(true);
    expect(varImpact.impacts.some((i) => i.dependentId === "ir_stmt_toggle_motor")).toBe(true);

    const btnImpact = analyzeDeletionImpact(project, "widget_btn_start");
    expect(btnImpact.canDeleteSafely).toBe(false);
    expect(btnImpact.impacts.some((i) => i.dependentId === "event_btn_start_click")).toBe(true);

    const pageImpact = analyzeDeletionImpact(project, "page_main");
    expect(pageImpact.canDeleteSafely).toBe(false);
    expect(pageImpact.impacts.some((i) => i.severity === "cascades")).toBe(true);

    // 标题文字无任何逻辑/事件引用，可安全删除
    const titleImpact = analyzeDeletionImpact(project, "widget_lbl_title");
    expect(titleImpact.canDeleteSafely).toBe(true);
  });

  it("支持从 0.9.0 版本模型迁移至 1.0.0", () => {
    const base = createEsp32S3MotorDemoProject();
    const legacyRaw: Record<string, unknown> = {
      meta: {
        ...base.meta,
        schemaVersion: "0.9.0",
        toolchain: undefined,
        settings: undefined,
      },
      hardware: base.hardware,
      ui: {
        screens: base.ui.pages,
      },
      logic: {
        variables: base.logic.variables,
      },
    };

    const res = migrateProjectModel(legacyRaw);
    expect(res.migrated).toBe(true);
    expect(res.fromVersion).toBe("0.9.0");
    expect(res.toVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(res.appliedSteps).toHaveLength(1);
    expect(res.project.ui.pages).toHaveLength(1);
    expect(res.project.debug.session.protocolVersion).toBe(1);
    expect(validateProjectModel(res.project).valid).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  ObjectIdRegistry,
  buildSourceMapIndex,
  createEmptyIrGraph,
  createObjectId,
  createVariable,
  findIrNodesByObjectId,
  getEventSemantics,
  isValidCIdentifier,
  isValidObjectId,
  parseObjectId,
  toSafeCSymbol,
  validateVariableValue,
} from "../src/index.js";

describe("稳定对象 ID 体系", () => {
  it("支持所有前缀生成、解析与校验", () => {
    const pageId = createObjectId("page", "Main Screen", { deterministic: true });
    expect(pageId).toBe("page_main_screen");
    expect(isValidObjectId(pageId, "page")).toBe(true);
    expect(isValidObjectId(pageId, "widget")).toBe(false);
    expect(parseObjectId(pageId)).toEqual({ prefix: "page", body: "main_screen" });

    const aiId = createObjectId("ai_profile", "Local Ollama");
    expect(isValidObjectId(aiId, "ai_profile")).toBe(true);
    expect(parseObjectId(aiId)?.prefix).toBe("ai_profile");

    const randWidgetId = createObjectId("widget");
    expect(isValidObjectId(randWidgetId, "widget")).toBe(true);
    expect(parseObjectId("invalid_prefix_123")).toBeNull();
    expect(parseObjectId("page_INVALID UPPER")).toBeNull();
  });

  it("ObjectIdRegistry 阻止重复与非法 ID", () => {
    const reg = new ObjectIdRegistry();
    expect(reg.register("widget_btn_1")).toEqual({ ok: true });
    expect(reg.register("widget_btn_1")).toEqual({ ok: false, reason: "duplicate" });
    expect(reg.register("bad_id")).toEqual({ ok: false, reason: "invalid_format" });
    expect(reg.listByPrefix("widget")).toEqual(["widget_btn_1"]);
  });
});

describe("统一变量系统、事件语义与 IR 辅助", () => {
  it("校验 C 标识符并能生成安全 C 符号名", () => {
    expect(isValidCIdentifier("g_motor_speed")).toBe(true);
    expect(isValidCIdentifier("123bad")).toBe(false);
    expect(isValidCIdentifier("while")).toBe(false);
    expect(toSafeCSymbol("123 电机速度")).toBe("nx_var_123");
    expect(toSafeCSymbol("return")).toBe("nx_var_return");
  });

  it("按变量类型校验初始值", () => {
    expect(validateVariableValue("bool", true).valid).toBe(true);
    expect(validateVariableValue("bool", 1).valid).toBe(false);
    expect(validateVariableValue("int32", 42).valid).toBe(true);
    expect(validateVariableValue("int32", 3.14).valid).toBe(false);
    expect(validateVariableValue("color", "#3B82F6").valid).toBe(true);
    expect(validateVariableValue("color", "blue").valid).toBe(false);
    expect(validateVariableValue("enum", "RUN", ["STOP", "RUN"]).valid).toBe(true);
    expect(validateVariableValue("enum", "ERR", ["STOP", "RUN"]).valid).toBe(false);

    const v = createVariable({ name: "Motor RPM", type: "int32", initialValue: 1500 });
    expect(v.cSymbol).toBe("Motor_RPM");
    expect(v.initialValue).toBe(1500);
  });

  it("事件语义目录明确区分 LVGL 回调与后台任务上下文", () => {
    const clickSem = getEventSemantics("onClick");
    expect(clickSem.executionContext).toBe("lvgl_callback");
    expect(clickSem.allowBlocking).toBe(false);

    const bootSem = getEventSemantics("onBoot");
    expect(bootSem.executionContext).toBe("background_task");
    expect(bootSem.allowBlocking).toBe(true);
  });

  it("统一 IR 索引与反向查表正常工作", () => {
    const ir = createEmptyIrGraph("2026-12-28T00:00:00.000Z");
    ir.nodes.push({
      id: "ir_n1",
      kind: "ui_op",
      op: "ui.set_text",
      targetObjectId: "widget_lbl_1",
      params: { text: "OK" },
    });
    ir.sourceMap.push({
      irNodeId: "ir_n1",
      uiObjectId: "widget_lbl_1",
      blockId: "blk_1",
    });

    expect(findIrNodesByObjectId(ir, "widget_lbl_1")).toHaveLength(1);
    const idx = buildSourceMapIndex(ir);
    expect(idx.byBlockId.get("blk_1")?.irNodeId).toBe("ir_n1");
    expect(idx.byUiObjectId.get("widget_lbl_1")).toHaveLength(1);
  });
});

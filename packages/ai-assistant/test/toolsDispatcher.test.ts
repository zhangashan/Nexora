import { describe, expect, it } from "vitest";
import demoProject from "../../../fixtures/demo-project.json";
import { AI_TOOL_DEFINITIONS, AiToolDispatcher, createMockToolInterfaces, mergeProposedPatches, toProviderToolSpecs, validateJsonSchema } from "../src/tools/index.js";

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const pageId = (demoProject as any).ui.pages[0].id as string;

function setup(extra = {}) {
  const io = createMockToolInterfaces(clone(demoProject), extra);
  const dispatcher = new AiToolDispatcher({ interfaces: io });
  return { io, dispatcher };
}

describe("AI tool definitions", () => {
  it("defines unique tool names with object schemas and safety rules", () => {
    const names = AI_TOOL_DEFINITIONS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of AI_TOOL_DEFINITIONS) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.safety).toBeDefined();
      if (t.kind === "propose") {
        expect(t.safety.requiresPreview).toBe(true);
        expect(t.safety.requiresConfirmation).toBe(true);
        expect(t.safety.undoable).toBe(true);
      }
    }
    for (const required of ["ui_add_widget", "ui_move_widget", "blocks_insert_script", "variable_create", "hardware_update_display", "hardware_set_pin", "user_code_upsert", "build_compile", "build_read_errors", "device_read_serial_log", "history_undo", "history_redo"]) {
      expect(names).toContain(required);
    }
    expect(toProviderToolSpecs()).toHaveLength(AI_TOOL_DEFINITIONS.length);
  });

  it("validates JSON schema subset", () => {
    const schema = { type: "object" as const, required: ["a"], additionalProperties: false, properties: { a: { type: "integer" as const, minimum: 0 }, b: { type: "string" as const, enum: ["x"] } } };
    expect(validateJsonSchema(schema, { a: 1, b: "x" })).toEqual([]);
    expect(validateJsonSchema(schema, { a: -1 }).length).toBe(1);
    expect(validateJsonSchema(schema, { b: "y" }).length).toBe(2);
    expect(validateJsonSchema(schema, { a: 1, c: 1 })[0]).toContain("c");
  });
});

describe("AI tool dispatcher", () => {
  it("reads project context without mutating", async () => {
    const { io, dispatcher } = setup();
    const before = JSON.stringify(io.snapshot.project);
    const res = await dispatcher.dispatch({ name: "project_get_context", arguments: {} });
    expect(res.status).toBe("ok");
    expect((res.data as any).pages[0].id).toBe(pageId);
    expect(JSON.stringify(io.snapshot.project)).toBe(before);
  });

  it("proposes ui.add_widget and never applies it directly", async () => {
    const { io, dispatcher } = setup();
    const before = JSON.stringify(io.snapshot.project);
    const res = await dispatcher.dispatch({ name: "ui_add_widget", arguments: JSON.stringify({ pageId, widget: { type: "label", name: "温度显示", x: 20, y: 40, text: "温度：25℃" } }) });
    expect(res.status).toBe("proposed");
    expect(res.requiresConfirmation).toBe(true);
    expect(res.proposedPatch?.source).toBe("ai");
    const action = res.proposedPatch!.actions[0] as any;
    expect(action.type).toBe("ui.add_widget");
    expect(action.widget.props.text).toBe("温度：25℃");
    expect(JSON.stringify(io.snapshot.project)).toBe(before);
    expect(io.calls).toContain("dryRunPatch");
  });

  it("rejects invalid arguments, unknown tools and missing targets", async () => {
    const { dispatcher } = setup();
    expect((await dispatcher.dispatch({ name: "nope", arguments: {} })).errors).toEqual(["UNKNOWN_TOOL"]);
    expect((await dispatcher.dispatch({ name: "ui_add_widget", arguments: "{bad" })).errors).toEqual(["INVALID_JSON"]);
    expect((await dispatcher.dispatch({ name: "ui_add_widget", arguments: { pageId } })).status).toBe("invalid");
    expect((await dispatcher.dispatch({ name: "ui_add_widget", arguments: { pageId, widget: { type: "hologram" } } })).status).toBe("invalid");
    expect((await dispatcher.dispatch({ name: "ui_remove_widget", arguments: { widgetId: "widget_missing" } })).status).toBe("rejected");
    expect((await dispatcher.dispatch({ name: "ui_move_widget", arguments: { widgetId: (demoProject as any).ui.pages[0].widgets[0].id } })).status).toBe("rejected");
  });

  it("maps move to ui.update_widget and variables to logic actions", async () => {
    const { dispatcher } = setup();
    const widgetId = (demoProject as any).ui.pages[0].widgets[0].id;
    const mv = await dispatcher.dispatch({ name: "ui_move_widget", arguments: { widgetId, x: 5, y: 6 } });
    expect(mv.proposedPatch!.actions[0]).toMatchObject({ type: "ui.update_widget", widgetId, patch: { x: 5, y: 6 } });
    const v = await dispatcher.dispatch({ name: "variable_create", arguments: { name: "temperature", type: "int32", initialValue: 25 } });
    expect((v.proposedPatch!.actions[0] as any).variable).toMatchObject({ name: "temperature", type: "int32", initialValue: 25 });
    const dup = await dispatcher.dispatch({ name: "variable_create", arguments: { name: (demoProject as any).logic.variables[0].name, type: "bool" } });
    expect(dup.status).toBe("rejected");
  });

  it("proposes block scripts and rejects duplicate block ids", async () => {
    const { dispatcher } = setup();
    const script = { rootId: "ai_blk_1", blocks: { ai_blk_1: { opcode: "event_whenflagclicked", next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true } } };
    const res = await dispatcher.dispatch({ name: "blocks_insert_script", arguments: { script } });
    expect((res.proposedPatch!.actions[0] as any).type).toBe("logic.insert_script");
    const existing = Object.keys((demoProject as any).logic.blocks.vmProject.targets[0].blocks)[0];
    if (existing) {
      const dup = await dispatcher.dispatch({ name: "blocks_insert_script", arguments: { script: { rootId: existing, blocks: { [existing]: { opcode: "x" } } } } });
      expect(dup.status).toBe("rejected");
    }
    const evt = await dispatcher.dispatch({ name: "blocks_create_event_script", arguments: { sourceId: "widget_a", eventType: "click" } });
    expect(evt.status).toBe("proposed");
  });

  it("detects GPIO conflicts", async () => {
    const { dispatcher } = setup();
    const used = (demoProject as any).hardware.pins[0];
    const res = await dispatcher.dispatch({ name: "hardware_set_pin", arguments: { pin: { gpio: used.gpio } } });
    expect(res.status).toBe("rejected");
    expect(res.message).toContain("占用");
    const ok = await dispatcher.dispatch({ name: "hardware_update_display", arguments: { patch: { rotation: 90 } } });
    expect((ok.proposedPatch!.actions[0] as any).type).toBe("hardware.update_display");
  });

  it("enforces generated/ and user/ isolation for custom code", async () => {
    const { dispatcher } = setup();
    for (const filePath of ["generated/ui_gen.c", "../secret.c", "/etc/passwd.c", "user/../../x.c", "user/readme.txt"]) {
      const res = await dispatcher.dispatch({ name: "user_code_upsert", arguments: { filePath, content: "int x;" } });
      expect(["rejected", "invalid"], filePath).toContain(res.status);
    }
    const ok = await dispatcher.dispatch({ name: "user_code_upsert", arguments: { filePath: "user/motor.c", content: "void motor_init(void) {}" } });
    expect(ok.status).toBe("proposed");
    const node = (ok.proposedPatch!.actions[0] as any).node;
    expect(node.filePath).toBe("motor.c");
    expect(node.language).toBe("c");
  });

  it("rejects tool arguments containing API keys", async () => {
    const { dispatcher } = setup();
    const res = await dispatcher.dispatch({ name: "user_code_upsert", arguments: { filePath: "user/a.c", content: "// key sk-abcdefghijklmnopqrstuvwxyz" } });
    expect(res.status).toBe("rejected");
    expect(res.errors).toEqual(["SECRET_DETECTED"]);
  });

  it("routes compile, diagnostics, serial log and undo/redo to injected interfaces", async () => {
    const { io, dispatcher } = setup();
    expect((await dispatcher.dispatch({ name: "build_compile", arguments: { mode: "release" } })).data).toEqual({ jobId: "job_mock_release" });
    expect(((await dispatcher.dispatch({ name: "build_read_errors", arguments: {} })).data as any).diagnostics).toHaveLength(1);
    expect(((await dispatcher.dispatch({ name: "device_read_serial_log", arguments: { maxLines: 1 } })).data as any).lines).toHaveLength(1);
    await dispatcher.dispatch({ name: "history_undo", arguments: {} });
    await dispatcher.dispatch({ name: "history_redo", arguments: {} });
    expect(io.undoCount).toBe(1);
    expect(io.redoCount).toBe(1);
  });

  it("reports unavailable when an interface is not wired", async () => {
    const io = createMockToolInterfaces(clone(demoProject), { compile: undefined, undo: undefined });
    const dispatcher = new AiToolDispatcher({ interfaces: io });
    expect((await dispatcher.dispatch({ name: "build_compile", arguments: {} })).status).toBe("unavailable");
    expect((await dispatcher.dispatch({ name: "history_undo", arguments: {} })).status).toBe("unavailable");
  });

  it("propagates dry-run validation failures and merges proposals", async () => {
    const { dispatcher } = setup({ dryRunPatch: () => ({ ok: false, errors: ["模型校验失败"] }) });
    const bad = await dispatcher.dispatch({ name: "ui_add_page", arguments: { name: "设置页" } });
    expect(bad.status).toBe("rejected");

    const { dispatcher: d2 } = setup();
    const a = await d2.dispatch({ name: "ui_add_page", arguments: { name: "设置页" } });
    const b = await d2.dispatch({ name: "variable_create", arguments: { name: "counter", type: "int32" } });
    const merged = mergeProposedPatches([a, b], "组合变更");
    expect(merged?.actions).toHaveLength(2);
    expect(merged?.title).toBe("[AI] 组合变更");
  });
});

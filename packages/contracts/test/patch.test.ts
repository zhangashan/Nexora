import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPatch, applyWidgetOverrides, createBlankProject, createBlankVmProject, decodeNexora, deriveEvents, encodeNexora,
  PatchHistory, previewPatch, SUPPORTED_ACTIONS, toWidgetOverrides, type NexoraProjectV2,
} from "../src/index.js";

const demo = JSON.parse(readFileSync(resolve(__dirname, "../../../fixtures/demo-project.json"), "utf8")) as NexoraProjectV2;
const blk = (opcode: string, extra: any = {}) => ({ opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0, ...extra });
const script = (id: string, opcode = "event_whenflagclicked") => ({ rootId: id, blocks: { [id]: blk(opcode) } });

describe("补丁引擎", () => {
  const page = { ...demo.ui.pages[0], id: "page_x", isEntryPage: false, widgets: [] };
  const widget = { ...demo.ui.pages[0].widgets[0], id: "widget_x", pageId: "page_x", bindings: [] };
  const variable = { ...demo.logic.variables[0], id: "var_x" };
  const actions: any[] = [
    { type: "ui.add_page", page },
    { type: "ui.update_page", pageId: "page_x", patch: { name: "X" } },
    { type: "ui.add_widget", pageId: "page_x", widget },
    { type: "ui.update_widget", widgetId: "widget_x", patch: { x: 4 } },
    { type: "logic.add_variable", variable },
    { type: "logic.update_variable", variableId: "var_x", patch: { name: "V" } },
    { type: "ui.set_binding", widgetId: "widget_x", property: "on", binding: { widgetId: "widget_x", property: "on", variableId: "var_x", direction: "read" } },
    { type: "ui.remove_widget", widgetId: "widget_x" },
    { type: "ui.remove_page", pageId: "page_x" },
    { type: "logic.remove_variable", variableId: "var_x" },
    { type: "logic.upsert_ir_node", node: { ...demo.logic.ir.nodes[0], id: "ir_x" } },
    { type: "logic.remove_ir_node", nodeId: "ir_x" },
    { type: "logic.insert_script", script: script("s1") },
    { type: "logic.replace_script", rootId: "s1", script: script("s2") },
    { type: "logic.remove_script", rootId: "s2" },
    { type: "hardware.update_display", patch: { rotation: 90 } },
    { type: "hardware.upsert_pin", pin: { ...demo.hardware.pins[0], id: "pin_x", gpio: 40 } },
    { type: "hardware.remove_pin", pinId: "pin_x" },
    { type: "hardware.upsert_peripheral", peripheral: { ...demo.hardware.peripherals[0], id: "periph_x" } },
    { type: "hardware.remove_peripheral", peripheralId: "periph_x" },
    { type: "hardware.upsert_bus", bus: { ...demo.hardware.buses[0], id: "bus_x" } },
    { type: "user.upsert_custom_code_node", node: { id: "code_x", filePath: "user/a.c", language: "c", content: "int a;" } },
    { type: "user.remove_custom_code_node", codeNodeId: "code_x" },
  ];

  it("覆盖全部动作且预览不改原项目", () => {
    expect(new Set(actions.map((a) => a.type))).toEqual(new Set(SUPPORTED_ACTIONS));
    const p = createBlankProject();
    const snap = JSON.stringify(p);
    const r = previewPatch(p, actions);
    expect(r.errors).toEqual([]);
    expect(r.diff).toHaveLength(actions.length);
    expect(JSON.stringify(p)).toBe(snap);
  });
  it("局部应用与原子失败", () => {
    const p = createBlankProject();
    const r = applyPatch(p, actions, { actionIds: ["a0", "a12"] });
    expect(r.ui.pages).toHaveLength(2);
    expect(r.logic.events[0].eventType).toBe("onBoot");
    expect(previewPatch(p, actions, { actionIds: ["a1"] }).ok).toBe(false);
    expect(previewPatch(p, actions, { actionIds: ["a99"] }).ok).toBe(false);
    expect(previewPatch(p, [{ type: "toString" }] as any).ok).toBe(false);
  });
  it("用户代码路径与确认", () => {
    const p = applyPatch(createBlankProject(), [actions[21]]);
    expect(p.user.customNodes[0]).toMatchObject({ filePath: "a.c", name: "a.c", exportedSymbols: [] });
    expect(decodeNexora(encodeNexora(p)).project.user.customNodes[0].content).toBe("int a;");
    expect(previewPatch(p, [actions[21]]).diff[0].requiresConfirmation).toBe(true);
    for (const filePath of ["../a.c", "/etc/a.c", "generated/a.c", "C:/a.c"])
      expect(previewPatch(p, [{ ...actions[21], node: { ...actions[21].node, filePath } }]).ok).toBe(false);
  });
  it("撤销历史", () => {
    const h = new PatchHistory();
    const a = createBlankProject(), b = applyPatch(a, actions);
    h.push({ project: a, patchId: "p", syncVm: true });
    expect(h.undo(b)!.project).toBe(a);
    expect(h.canUndo).toBe(false);
    expect(h.redo(a)!.project).toBe(b);
  });
});

describe("deriveEvents", () => {
  it("识别定时、引脚沿、串口接收", () => {
    const vm = createBlankVmProject();
    vm.targets[0].blocks = {
      t1: blk("nxtimer_every", { inputs: { MS: [1, [4, "250"]] } }),
      t2: blk("nxtimer_once", { inputs: { MS: [1, [4, "3000"]] } }),
      g1: blk("nxgpio_whenEdge", { inputs: { PIN: [1, "g1m"], EDGE: [1, "g1e"] } }),
      g1m: blk("nxgpio_menu_PIN", { topLevel: false, shadow: true, parent: "g1", fields: { PIN: ["pin_btn", null] } }),
      g1e: blk("nxgpio_menu_EDGE", { topLevel: false, shadow: true, parent: "g1", fields: { EDGE: ["falling", null] } }),
      g2: blk("nxgpio_whenEdge", { fields: { PIN: ["__none__", null] } }),
      u1: blk("nxserial_whenLine", { fields: { BUS: ["bus_uart1", null] } }),
      c1: blk("nxdisp_configureSpi"),
    };
    const ev = deriveEvents(vm);
    expect(ev).toHaveLength(4);
    expect(ev[0]).toMatchObject({ eventType: "onTimer", intervalMs: 250, sourceKind: "system" });
    expect(ev[1]).toMatchObject({ eventType: "onTimer", intervalMs: 3000, oneShot: true });
    expect(ev[2]).toMatchObject({ eventType: "onGpioEdge", sourceKind: "pin", sourceId: "pin_btn", edge: "falling" });
    expect(ev[3]).toMatchObject({ eventType: "onUartReceive", busId: "bus_uart1" });
  });
});

it("widgetOverrides", () => {
  const page = demo.ui.pages[0], id = page.widgets[0].id;
  const o = toWidgetOverrides({ [id + ".text"]: "hi" });
  expect(o).toEqual({ [id]: { text: "hi" } });
  expect(applyWidgetOverrides(page, o).widgets[0].props.text).toBe("hi");
  expect(page.widgets[0].props.text).not.toBe("hi");
});

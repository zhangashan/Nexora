import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BLOCK_SPECS, buildGuiSnapshot } from "@nexora/block-catalog";
import { ROOT, guiRequire, loadGui } from "./gui-harness.js";

const VM = guiRequire("scratch-vm");
const demo = () => JSON.parse(readFileSync(join(ROOT, "fixtures/demo-project.json"), "utf8"));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let g: any;
let cleanup: () => void;
const vms: any[] = [];

function makeVm(project = demo()) {
  const vm = new VM();
  const subs = new Set<() => void>();
  const printed: any[] = [];
  const ctx = { vm, project, printed, change: () => subs.forEach((f) => f()) };
  const provider = { getProject: () => ctx.project, subscribe: (f: () => void) => { subs.add(f); return () => subs.delete(f); } };
  const bus = { on: () => () => {}, emit: (e: string, p: any) => { if (e === "console.print") printed.push(p); } };
  expect(g.registerNexoraBlocks(vm, { provider, bus, exposeSim: false, locale: "zh-cn" })).toBe(vm);
  vms.push(vm);
  return { ...ctx, ctx, nx: g.getNexoraBlocks(vm) };
}
const category = (vm: any, id: string) => vm.runtime._blockInfo.find((c: any) => c.id === id);
const menuOf = (vm: any, ext: string, name: string) => category(vm, ext).menuInfo[name].items();
const run = (vm: any) => { vm.runtime.currentStepTime = 1000 / 60; for (let i = 0; i < 5; i++) vm.runtime._step(); };

beforeAll(async () => {
  // 同进程创建多个 VM 时 scratch-vm 会打印替换全局 dispatch 的告警
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  ({ mod: g, cleanup } = await loadGui(`
    export * from './nexora/blocks/register';
    export {default as makeToolboxXML} from './lib/make-toolbox-xml';
    export * from './nexora/blocks/scratch-blocks';
  `));
});
afterAll(() => {
  for (const vm of vms) { g.getNexoraBlocks(vm)?.dispose(); vm.quit(); }
  vi.restoreAllMocks();
  cleanup?.();
});

describe("registerNexoraBlocks", () => {
  it("以内置扩展方式注册，且幂等", async () => {
    const { vm, nx } = makeVm();
    const snap = buildGuiSnapshot();
    for (const c of snap.categories) expect(vm.extensionManager.isExtensionLoaded(c.extensionId)).toBe(true);
    for (const b of snap.blocks) {
      if (b.shape === "hat") expect(vm.runtime._hats[b.opcode]).toEqual({ edgeActivated: false, restartExistingThreads: false });
      else expect(typeof vm.runtime._primitives[b.opcode]).toBe("function");
    }
    const n = vm.runtime._blockInfo.length;
    g.registerNexoraBlocks(vm);
    expect(vm.runtime._blockInfo.length).toBe(n);
    expect(g.getNexoraBlocks(vm)).toBe(nx);
    expect(g.getRegisteredCategories(vm).length).toBe(n);
  });

  it("拒绝未知扩展和外部 URL", async () => {
    const { vm } = makeVm();
    await expect(vm.extensionManager.loadExtensionURL("nxui")).resolves.toBeUndefined();
    await expect(vm.extensionManager.loadExtensionURL("pen")).rejects.toThrow();
    await expect(vm.extensionManager.loadExtensionURL("https://example.com/x.js")).rejects.toThrow();
  });
});

describe("动态下拉菜单", () => {
  it("控件与变量菜单：值为稳定 ID，显示为名称，并随项目变化", async () => {
    const { vm, ctx } = makeVm();
    expect(menuOf(vm, "nxevent", "WIDGET")).toContainEqual(["电机启动按钮", "widget_btn_start"]);
    expect(menuOf(vm, "nxserial", "VARIABLE")).toEqual([["电机运行状态", "var_motor_running"], ["电机目标转速", "var_motor_speed"]]);
    expect(menuOf(vm, "nxui", "WIDGET").map((x: any) => x[1])).not.toContain("widget_led_status");
    expect(menuOf(vm, "nxgpio", "PIN")).toEqual([["GPIO5 MOTOR_CTRL", "pin_motor_ctrl"]]);
    expect(menuOf(vm, "nxgpio", "PIN2")[0][1]).toBe("__none__");

    ctx.project.ui.pages[0].widgets[3].name = "新名字";
    ctx.project.logic.variables.push({ id: "var_new", name: "新变量", type: "int32", initialValue: 3 });
    ctx.change();
    await tick();
    expect(menuOf(vm, "nxevent", "WIDGET")).toContainEqual(["新名字", "widget_btn_start"]);
    expect(menuOf(vm, "nxserial", "VARIABLE")).toContainEqual(["新变量", "var_new"]);
  });

  it("项目变量以相同 ID 同步到 VM 舞台", async () => {
    const { vm, ctx } = makeVm();
    const data = demo().logic.blocks.vmProject;
    data.targets[0].variables = {};
    data.targets[0].blocks = {};
    data.extensions = [];
    await vm.loadProject(data);
    const stage = vm.runtime.getTargetForStage();
    expect(stage.lookupVariableById("var_motor_speed").value).toBe(1200);
    ctx.project.logic.variables[1].name = "转速";
    ctx.change();
    expect(stage.lookupVariableById("var_motor_speed").name).toBe("转速");
  });
});

describe("事件触发与积木执行", () => {
  it("按钮点击只触发匹配的帽子积木", async () => {
    const { vm, nx } = makeVm();
    await vm.loadProject(demo().logic.blocks.vmProject);
    expect(g.triggerWidgetEvent(vm, "widget_lbl_title", "onClick")).toBe(0);
    expect(g.triggerWidgetEvent(vm, "widget_btn_start", "onLongPress")).toBe(0);
    expect(g.triggerWidgetEvent(vm, "widget_btn_start", "onClick")).toBe(1);
    run(vm);
    expect(nx.sim.getState().values.var_motor_running).toBe(true);
    expect(nx.sim.getInput("periph_motor_ctrl", "on")).toBe(true);
    expect(nx.sim.getWidgetValue("widget_lbl_status")).toBe("运行中");
    nx.sim.triggerEvent("widget_btn_start", "onClick");
    run(vm);
    expect(nx.sim.getState().values.var_motor_running).toBe(false);
    expect(nx.sim.getWidgetValue("widget_lbl_status")).toBe("已停止");
  });

  it("启动事件打印到串口；绑定控件读写共享变量", async () => {
    const { vm, nx, printed } = makeVm();
    await vm.loadProject(demo().logic.blocks.vmProject);
    await nx.sim.start();
    run(vm);
    expect(printed[0]).toMatchObject({ source: "sim", text: "Nexora motor demo ready" });
    const p = vm.runtime._primitives;
    expect(p.nxui_getValue({ WIDGET: "widget_bar_speed" })).toBe(1200);
    nx.sim.setWidgetValue("widget_bar_speed", null, 500);
    expect(vm.runtime.getTargetForStage().lookupVariableById("var_motor_speed").value).toBe(500);
    p.nxserial_printVariable({ VARIABLE: "var_motor_speed" });
    expect(printed[1].text).toBe("电机目标转速=500");
    p.nxgpio_digitalWrite({ PIN: "pin_motor_ctrl", LEVEL: "1" });
    expect(p.nxgpio_digitalRead({ PIN: "pin_motor_ctrl" })).toBe(true);
    await nx.sim.stop();
    expect(nx.sim.getState()).toMatchObject({ running: false, values: { var_motor_speed: 1200 } });
  });
});

describe("保存与重新加载", () => {
  const norm = (blocks: any) => Object.fromEntries(Object.entries<any>(blocks).map(([id, b]) => [id, {
    opcode: b.opcode, next: b.next, parent: b.parent, inputs: b.inputs,
    fields: Object.fromEntries(Object.entries<any>(b.fields).map(([k, v]) => [k, v[0]])),
  }]));

  it("project JSON 往返后积木与字段完好", async () => {
    const src = demo().logic.blocks.vmProject;
    const a = makeVm();
    await a.vm.loadProject(src);
    const saved = a.vm.toJSON();
    expect(JSON.parse(saved).extensions.sort()).toEqual(["nxdev", "nxevent", "nxserial", "nxui"]);
    const b = makeVm();
    await b.vm.loadProject(saved);
    const out = JSON.parse(b.vm.toJSON());
    expect(norm(out.targets[0].blocks)).toEqual(norm(src.targets[0].blocks));
    expect(Object.keys(out.targets[0].variables)).toEqual(Object.keys(src.targets[0].variables));
    expect(g.triggerWidgetEvent(b.vm, "widget_btn_start", "onClick")).toBe(1);
  });

  it("sb3 往返后积木与字段完好", async () => {
    const src = demo().logic.blocks.vmProject;
    const a = makeVm();
    await a.vm.loadProject(src);
    const blob = await a.vm.saveProjectSb3();
    const buf = Buffer.from(await blob.arrayBuffer());
    const b = makeVm();
    await b.vm.loadProject(buf);
    expect(norm(JSON.parse(b.vm.toJSON()).targets[0].blocks)).toEqual(norm(src.targets[0].blocks));
  });
});

describe("工具箱", () => {
  it("移除角色类分类并按顺序排列", () => {
    const { vm } = makeVm();
    const xml: string = g.makeToolboxXML(false, true, "t", [...vm.runtime.getBlocksXML(null), { id: "pen", xml: '<category id="pen"><block type="pen_clear"/></category>' }]);
    const ids = [...xml.matchAll(/<category[^>]*?\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["events", "nxui", "nxdisp", "nxgpio", "nxsensor", "nxdev", "nxtimer", "nxserial", "nxbus", "nxnet", "control", "operators", "variables", "myBlocks"]);
    expect(xml).not.toMatch(/type="(motion|looks|sound|sensing|pen)_|clone|event_whenkeypressed/);
    expect(xml.indexOf("nxevent_whenWidgetEvent")).toBeLessThan(xml.indexOf('id="nxui"'));
    expect(g.makeToolboxXML(true)).not.toContain('id="motion"');
  });

  it("工具箱中的积木都登记在目录里", () => {
    const { vm } = makeVm();
    const xml: string = g.makeToolboxXML(false, true, "t", vm.runtime.getBlocksXML(null));
    const types = [...xml.matchAll(/<block[^>]*?type="([^"]+)"/g)].map((m) => m[1]);
    const live = new Set(BLOCK_SPECS.filter((b) => b.p1 === "toolbox").map((b) => b.opcode));
    for (const t of types) expect(live.has(t), t).toBe(true);
    expect(live.size).toBe(81);
    const dynamic = /^(data_|procedures_|argument_)/;
    for (const t of live) if (!dynamic.test(t)) expect(types, t).toContain(t);
  });

  it("变量分类隐藏列表；绿旗积木改为设备启动", () => {
    const el = (attrs: Record<string, string>) => ({ getAttribute: (k: string) => attrs[k] ?? null });
    expect(g.isKeptDataItem(el({ callbackKey: "CREATE_VARIABLE" }))).toBe(true);
    expect(g.isKeptDataItem(el({ callbackKey: "CREATE_LIST" }))).toBe(false);
    expect(g.isKeptDataItem(el({ type: "data_showvariable" }))).toBe(false);
    const sb: any = { Blocks: { event_whenflagclicked: {} }, Categories: { event: "event" }, ScratchMsgs: { currentLocale_: "zh-cn" } };
    g.customizeScratchBlocks(sb);
    let def: any;
    sb.Blocks.event_whenflagclicked.init.call({ jsonInit: (d: any) => { def = d; } });
    expect(def.message0).toBe("当设备启动时");
    const opts = [["a", "all"], ["b", "this script"], ["c", "other scripts in sprite"]];
    expect(g.filterStopOptions(opts, "all")).toHaveLength(2);
    expect(g.filterStopOptions(opts, "other scripts in sprite")).toHaveLength(3);
  });
});

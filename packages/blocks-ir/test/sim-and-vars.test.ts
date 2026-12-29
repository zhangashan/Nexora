import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyPatch, type NexoraProjectV2 } from "@nexora/contracts";
import { ROOT, guiRequire, loadGui } from "./gui-harness.js";

const VM = guiRequire("scratch-vm");
const loadDemo = (): NexoraProjectV2 => JSON.parse(readFileSync(join(ROOT, "fixtures/demo-project.json"), "utf8"));
const runSteps = (vm: any, steps = 5) => {
  vm.runtime.currentStepTime = 1000 / 60;
  for (let i = 0; i < steps; i++) vm.runtime._step();
};

let g: any;
let cleanup: () => void;
const vms: any[] = [];

function makeHarness(initialProject = loadDemo()) {
  const vm = new VM();
  const subs = new Set<() => void>();
  const printed: any[] = [];
  const state = { project: initialProject };
  const emitProject = () => subs.forEach((f) => f());
  const provider = {
    getProject: () => state.project,
    subscribe: (f: () => void) => {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
  const dispatchPatch = (input: any) => {
    state.project = applyPatch(state.project, input);
    emitProject();
    return { applied: true, patchId: "test", errors: [], diagnostics: [] };
  };
  const bus = {
    on: () => () => {},
    emit: (e: string, p: any) => {
      if (e === "console.print") printed.push(p);
    },
  };
  g.registerNexoraBlocks(vm, { provider, bus, exposeSim: false, locale: "zh-cn", dispatchPatch });
  vms.push(vm);
  return { vm, state, printed, emitProject, dispatchPatch, nx: g.getNexoraBlocks(vm) };
}

beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  ({ mod: g, cleanup } = await loadGui(`
    export * from './nexora/blocks/register';
    export * from './nexora/blocks/variables';
    export * from './nexora/blocks/scratch-blocks';
  `));
});

afterAll(() => {
  for (const vm of vms) {
    g.getNexoraBlocks(vm)?.dispose();
    vm.quit();
  }
  vi.restoreAllMocks();
  cleanup?.();
});

describe("积木变量 ⇄ 项目模型双向同步", () => {
  it("支持新建、重命名、删除变量，中文变量生成唯一合法 C 符号且共享 ID", async () => {
    const h = makeHarness();
    await h.vm.loadProject(h.state.project.logic.blocks.vmProject);
    const stage = h.vm.runtime.getTargetForStage();

    // 在 VM 中新建两个中文变量
    stage.createVariable("var_temp_1", "温度", "");
    h.vm.emit("PROJECT_CHANGED");
    stage.createVariable("var_humid_1", "湿度", "");
    h.vm.emit("PROJECT_CHANGED");

    const vTemp = h.state.project.logic.variables.find((v) => v.id === "var_temp_1");
    const vHumid = h.state.project.logic.variables.find((v) => v.id === "var_humid_1");
    expect(vTemp).toBeDefined();
    expect(vHumid).toBeDefined();
    expect(vTemp!.name).toBe("温度");
    expect(vTemp!.cSymbol).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    expect(vHumid!.cSymbol).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    expect(vTemp!.cSymbol).not.toBe(vHumid!.cSymbol);

    // VM 重命名同步回项目模型
    stage.renameVariable("var_temp_1", "环境温度");
    h.vm.emit("PROJECT_CHANGED");
    expect(h.state.project.logic.variables.find((v) => v.id === "var_temp_1")?.name).toBe("环境温度");

    // VM 删除同步回项目模型
    stage.deleteVariable("var_humid_1");
    h.vm.emit("PROJECT_CHANGED");
    expect(h.state.project.logic.variables.some((v) => v.id === "var_humid_1")).toBe(false);

    // 模型侧删除同步删除 VM 变量
    h.dispatchPatch([{ type: "logic.remove_variable", variableId: "var_temp_1" }]);
    expect(stage.lookupVariableById("var_temp_1")).toBeUndefined();
  });

  it("项目切换窗口不会误删或误导入变量", async () => {
    const h = makeHarness();
    await h.vm.loadProject(h.state.project.logic.blocks.vmProject);
    const stage = h.vm.runtime.getTargetForStage();
    expect(stage.lookupVariableById("var_motor_speed")).toBeDefined();

    // 切换到新项目（meta.id 改变）
    const nextProj = loadDemo();
    nextProj.meta.id = "proj_switched_2";
    nextProj.logic.variables = [
      {
        id: "var_only_in_proj2",
        name: "电压",
        cSymbol: "g_voltage",
        type: "float32",
        scope: "global",
        initialValue: 3.3,
        persistent: false,
        debugWatch: true,
      },
    ];
    h.state.project = nextProj;
    h.emitProject();

    expect(h.state.project.logic.variables.map((v) => v.id)).toEqual(["var_only_in_proj2"]);
    expect(stage.lookupVariableById("var_only_in_proj2")).toBeDefined();
    expect(stage.lookupVariableById("var_motor_speed")).toBeUndefined();
  });

  it("自制积木分类回调追加 nxfunc_* 积木", () => {
    const fakeSb = {
      Procedures: { flyoutCategory: () => [{ tag: "btn" }] },
      Xml: { textToDom: (s: string) => ({ firstChild: { xml: s } }) },
    };
    const items = g.buildProcedureCategoryBlocks(fakeSb, {});
    expect(items).toHaveLength(4);
    expect(items[1].xml).toContain("nxfunc_return");
    expect(items[2].xml).toContain("nxfunc_callC");
    expect(items[3].xml).toContain("nxfunc_rawC");
  });
});

describe("舞台模拟器：切页、实时模拟传感器、GPIO 边沿、定时与串口", () => {
  it("支持 nxui_navigate 积木切页、按钮属性直接切页及 onPageEnter/onPageExit 事件", async () => {
    const proj = loadDemo();
    proj.ui.pages.push({
      id: "page_settings",
      name: "设置页",
      width: 240,
      height: 320,
      backgroundColor: "#111827",
      layoutMode: "fixed",
      isEntryPage: false,
      order: 1,
      widgets: [
        {
          id: "widget_btn_back",
          pageId: "page_settings",
          name: "返回首页",
          type: "button",
          x: 20,
          y: 20,
          width: 100,
          height: 40,
          zIndex: 1,
          visible: true,
          locked: false,
          disabled: false,
          style: {},
          props: { text: "返回", navigateToPageId: "page_main" },
          bindings: [],
          assetRefs: [],
        },
      ],
    });
    // 给项目加上页面进入/离开日志积木
    const blocks = proj.logic.blocks.vmProject.targets[0].blocks;
    blocks.hat_enter_settings = {
      opcode: "nxevent_whenPageEvent",
      next: "print_enter",
      parent: null,
      inputs: { PAGE: [1, "hat_enter_p"], EVENT: [1, "hat_enter_e"] },
      fields: {},
      shadow: false,
      topLevel: true,
    };
    blocks.hat_enter_p = {
      opcode: "nxevent_menu_PAGE",
      next: null,
      parent: "hat_enter_settings",
      inputs: {},
      fields: { PAGE: ["page_settings", null] },
      shadow: true,
      topLevel: false,
    };
    blocks.hat_enter_e = {
      opcode: "nxevent_menu_EVENT",
      next: null,
      parent: "hat_enter_settings",
      inputs: {},
      fields: { EVENT: ["onPageEnter", null] },
      shadow: true,
      topLevel: false,
    };
    blocks.print_enter = {
      opcode: "nxserial_print",
      next: null,
      parent: "hat_enter_settings",
      inputs: { TEXT: [1, [10, "ENTER_SETTINGS"]] },
      fields: {},
      shadow: false,
      topLevel: false,
    };

    const h = makeHarness(proj);
    await h.vm.loadProject(proj.logic.blocks.vmProject);
    await h.nx.sim.start();
    expect(h.nx.sim.getState().pageId).toBe("page_main");
    expect(h.nx.sim.getState().simulated).toBe(true);

    // 积木切页到 page_settings
    const p = h.vm.runtime._primitives;
    p.nxui_navigate({ PAGE: "page_settings" });
    expect(h.nx.sim.getState().pageId).toBe("page_settings");
    expect(p.nxui_isPage({ PAGE: "page_settings" })).toBe(true);
    runSteps(h.vm);
    expect(h.printed.some((x) => x.text === "ENTER_SETTINGS")).toBe(true);

    // 按钮直接属性切页回 page_main
    h.nx.sim.triggerEvent("widget_btn_back", "onClick");
    expect(h.nx.sim.getState().pageId).toBe("page_main");

    // 停止后不修改原始项目数据
    await h.nx.sim.stop();
    expect(h.state.project.ui.pages[0].isEntryPage).toBe(true);
    expect(h.nx.sim.getState().running).toBe(false);
  });

  it("支持实时模拟传感器更新、手动覆盖、GPIO 边沿触发与串口注入", async () => {
    const proj = loadDemo();
    proj.hardware.peripherals.push({
      id: "periph_dht22",
      name: "温湿度",
      kind: "sensor",
      pinIds: [],
      config: { driver: "dht22" },
    });
    proj.hardware.pins.push({
      id: "pin_adc",
      gpio: 1,
      label: "ADC1",
      mode: "adc",
      pull: "none",
      ownerId: "sys",
      ownerKind: "system",
    });
    proj.hardware.pins.push({
      id: "pin_btn",
      gpio: 2,
      label: "BTN",
      mode: "input",
      pull: "up",
      ownerId: "sys",
      ownerKind: "system",
    });
    proj.hardware.buses.push({
      id: "bus_uart1",
      name: "UART1",
      kind: "UART",
      host: "UART_NUM_1",
      pinIds: [],
      params: { baudRate: 115200 },
    });

    const blocks = proj.logic.blocks.vmProject.targets[0].blocks;
    blocks.hat_edge = {
      opcode: "nxgpio_whenEdge",
      next: "print_edge",
      parent: null,
      inputs: { PIN: [1, "hat_edge_p"], EDGE: [1, "hat_edge_e"] },
      fields: {},
      shadow: false,
      topLevel: true,
    };
    blocks.hat_edge_p = {
      opcode: "nxgpio_menu_PIN",
      next: null,
      parent: "hat_edge",
      inputs: {},
      fields: { PIN: ["pin_btn", null] },
      shadow: true,
      topLevel: false,
    };
    blocks.hat_edge_e = {
      opcode: "nxgpio_menu_EDGE",
      next: null,
      parent: "hat_edge",
      inputs: {},
      fields: { EDGE: ["rising", null] },
      shadow: true,
      topLevel: false,
    };
    blocks.print_edge = {
      opcode: "nxserial_print",
      next: null,
      parent: "hat_edge",
      inputs: { TEXT: [1, [10, "RISING_EDGE"]] },
      fields: {},
      shadow: false,
      topLevel: false,
    };
    blocks.hat_uart = {
      opcode: "nxserial_whenLine",
      next: "print_uart",
      parent: null,
      inputs: { BUS: [1, "hat_uart_b"] },
      fields: {},
      shadow: false,
      topLevel: true,
    };
    blocks.hat_uart_b = {
      opcode: "nxserial_menu_BUS",
      next: null,
      parent: "hat_uart",
      inputs: {},
      fields: { BUS: ["bus_uart1", null] },
      shadow: true,
      topLevel: false,
    };
    blocks.print_uart = {
      opcode: "nxserial_print",
      next: null,
      parent: "hat_uart",
      inputs: { TEXT: [3, "uart_recv", [10, ""]] },
      fields: {},
      shadow: false,
      topLevel: false,
    };
    blocks.uart_recv = {
      opcode: "nxserial_received",
      next: null,
      parent: "print_uart",
      inputs: {},
      fields: {},
      shadow: false,
      topLevel: false,
    };

    const h = makeHarness(proj);
    await h.vm.loadProject(proj.logic.blocks.vmProject);
    await h.nx.sim.start();

    const p = h.vm.runtime._primitives;
    // 自动模拟传感器有合理初始值
    const t0 = p.nxsensor_read({ SENSOR: "periph_dht22", METRIC: "temperature" });
    expect(t0).toBeGreaterThan(15);
    expect(t0).toBeLessThan(35);
    const chipT = p.nxsensor_chipTemp();
    expect(chipT).toBeGreaterThan(25);
    const adcMv = p.nxgpio_analogRead({ PIN: "pin_adc", UNIT: "mv" });
    expect(adcMv).toBeGreaterThanOrEqual(0);
    expect(adcMv).toBeLessThanOrEqual(3300);

    // 手动覆盖立即生效并通知订阅者
    let notified = 0;
    const off = h.nx.sim.subscribe(() => { notified += 1; });
    h.nx.sim.setInput("periph_dht22", "temperature", 31.4);
    expect(p.nxsensor_read({ SENSOR: "periph_dht22", METRIC: "temperature" })).toBe(31.4);
    expect(notified).toBeGreaterThan(0);
    off();

    // GPIO 上升沿触发帽子积木
    h.nx.sim.setInput("pin_btn", "level", 0);
    h.nx.sim.setInput("pin_btn", "level", 1);
    runSteps(h.vm);
    expect(h.printed.some((x) => x.text === "RISING_EDGE")).toBe(true);

    // 串口注入触发 nxserial_whenLine 且 nxserial_received 返回该行
    h.nx.sim.injectSerial("CMD_PING\r\n", "bus_uart1");
    runSteps(h.vm);
    expect(p.nxserial_received()).toBe("CMD_PING");
    expect(h.printed.filter((x) => x.text === "CMD_PING").length).toBeGreaterThanOrEqual(2);

    // 其他新增积木在模拟器中正常工作
    p.nxgpio_toggle({ PIN: "pin_motor_ctrl" });
    expect(p.nxgpio_digitalRead({ PIN: "pin_motor_ctrl" })).toBe(true);
    p.nxbus_i2cWrite({ BUS: "bus_spi2_display", ADDR: 60, REG: 1, VALUE: 171 });
    expect(p.nxbus_i2cRead({ BUS: "bus_spi2_display", ADDR: 60, REG: 1 })).toBe(171);
    p.nxnet_wifiConnect({ SSID: "LabWiFi", CRED: "cred_1" });
    expect(p.nxnet_isConnected()).toBe(true);
    expect(p.nxtimer_millis()).toBeGreaterThanOrEqual(0);
    p.nxtimer_reset();

    await h.nx.sim.stop();
    expect(p.nxnet_isConnected()).toBe(false);
    expect(h.nx.sim.getState().widgetOverrides).toEqual({});
  });
});

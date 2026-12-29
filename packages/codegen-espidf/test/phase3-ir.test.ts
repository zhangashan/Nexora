import { describe, expect, it } from "vitest";
import { planEspIdfProjectFiles } from "../src/index.js";
import { loadFixture } from "./coverageProject.js";

function generateFromFixture(mutate: (p: any) => void) {
  const p = loadFixture();
  mutate(p);
  const res = planEspIdfProjectFiles(p, "2026-12-29T00:00:00Z");
  const get = (suffix: string) => res.files.find((f) => f.relativePath.endsWith(suffix))!.content;
  return {
    errors: res.backendDiagnostics.filter((d) => d.severity === "error"),
    logicC: get("nexora_logic.c"),
    bspC: get("nexora_bsp.c"),
    uiC: get("nexora_ui.c"),
    sdkconfig: get("sdkconfig.defaults"),
  };
}

describe("Phase 3 高频 IR 操作与中文字体代码生成", () => {
  it("支持 DHT11/DHT22/DS18B20 传感器读取与芯片内部温度", () => {
    const out = generateFromFixture((p) => {
      p.hardware.pins.push(
        { id: "pin_dht", gpio: 41, label: "DHT", mode: "input_output", pull: "up", ownerId: "x", ownerKind: "peripheral" },
        { id: "pin_ds18", gpio: 42, label: "DS18", mode: "input_output", pull: "up", ownerId: "x", ownerKind: "peripheral" }
      );
      p.hardware.peripherals.push(
        { id: "periph_dht", name: "DHT22", kind: "sensor", pinIds: ["pin_dht"], config: { driver: "dht22" } },
        { id: "periph_ds18", name: "DS18B20", kind: "sensor", pinIds: ["pin_ds18"], config: { driver: "ds18b20" } }
      );
      p.logic.events = [];
      p.logic.ir = {
        ...p.logic.ir,
        edges: [],
        sourceMap: [],
        nodes: [
          { id: "boot", kind: "event_handler", op: "event.on_boot", params: {}, children: ["s1", "s2", "s3"] },
          { id: "s1", kind: "logic_statement", op: "var.set", params: { varId: "var_motor_speed", value: { $expr: "e1" } } },
          { id: "e1", kind: "logic_expression", op: "sensor.read", params: { periphId: "periph_dht", metric: "humidity" } },
          { id: "s2", kind: "logic_statement", op: "var.set", params: { varId: "var_motor_speed", value: { $expr: "e2" } } },
          { id: "e2", kind: "logic_expression", op: "sensor.read", params: { periphId: "periph_ds18", metric: "temperature" } },
          { id: "s3", kind: "logic_statement", op: "var.set", params: { varId: "var_motor_speed", value: { $expr: "e3" } } },
          { id: "e3", kind: "logic_expression", op: "sensor.chip_temp", params: {} },
        ],
      };
    });

    expect(out.errors).toEqual([]);
    expect(out.logicC).toContain("nexora_bsp_sensor_read_dht(NEXORA_PERIPH_PERIPH_DHT_GPIO, true, true)");
    expect(out.logicC).toContain("nexora_bsp_sensor_read_ds18b20(NEXORA_PERIPH_PERIPH_DS18_GPIO)");
    expect(out.logicC).toContain("nexora_bsp_sensor_read_chip_temp()");
    expect(out.bspC).toContain("temperature_sensor_get_celsius");
  });

  it("支持 UART 发送、按行接收事件与收到的文本表达式", () => {
    const out = generateFromFixture((p) => {
      p.hardware.pins.push(
        { id: "pin_utx", gpio: 43, label: "TX", mode: "output", pull: "none", ownerId: "x", ownerKind: "bus" },
        { id: "pin_urx", gpio: 44, label: "RX", mode: "input", pull: "up", ownerId: "x", ownerKind: "bus" }
      );
      p.hardware.buses.push({
        id: "bus_u1",
        name: "UART1",
        kind: "UART",
        host: "UART_NUM_1",
        pinIds: ["pin_utx", "pin_urx"],
        params: { baudRate: 115200 },
      });
      p.logic.variables.push({
        id: "var_rx",
        name: "rx",
        cSymbol: "g_rx_line",
        type: "string",
        scope: "global",
        initialValue: "",
        persistent: false,
        debugWatch: false,
      });
      p.logic.events = [];
      p.logic.ir = {
        ...p.logic.ir,
        edges: [],
        sourceMap: [],
        nodes: [
          { id: "boot", kind: "event_handler", op: "event.on_boot", params: {}, children: ["s_send"] },
          { id: "s_send", kind: "hardware_op", op: "uart.send", params: { busId: "bus_u1", payload: "READY" } },
          { id: "ev_rx", kind: "event_handler", op: "event.on_uart_line", params: { busId: "bus_u1" }, children: ["s_save"] },
          { id: "s_save", kind: "logic_statement", op: "var.set", params: { varId: "var_rx", value: { $expr: "e_rx" } } },
          { id: "e_rx", kind: "logic_expression", op: "uart.received_line", params: {} },
        ],
      };
    });

    expect(out.errors).toEqual([]);
    expect(out.logicC).toContain('nexora_bsp_uart_send(1, 43, 44, 115200, "READY")');
    expect(out.logicC).toContain("nexora_bsp_uart_read_line(1, 43, 44, 115200, s_nx_uart_line, sizeof(s_nx_uart_line))");
    expect(out.logicC).toContain("nexora_rt_strcpy(g_rx_line, sizeof(g_rx_line), s_nx_uart_line)");
  });

  it("支持自定义函数定义、形参读取、返回、调用及外部 C 函数调用", () => {
    const out = generateFromFixture((p) => {
      p.logic.events = [];
      p.logic.ir = {
        ...p.logic.ir,
        edges: [],
        sourceMap: [],
        nodes: [
          { id: "fn1", kind: "logic_statement", op: "fn.define", params: { name: "calc_speed", params: ["base"] }, children: ["ret1"] },
          { id: "ret1", kind: "logic_statement", op: "fn.return", params: { value: { $expr: "e_add" } } },
          { id: "e_add", kind: "logic_expression", op: "expr.add", params: { left: { $expr: "e_arg" }, right: 10 } },
          { id: "e_arg", kind: "logic_expression", op: "fn.arg", params: { name: "base" } },
          { id: "boot", kind: "event_handler", op: "event.on_boot", params: {}, children: ["c1", "c2"] },
          { id: "c1", kind: "function_call", op: "fn.call", params: { name: "calc_speed", args: [50] } },
          { id: "c2", kind: "function_call", op: "fn.call_c", params: { name: "my_user_hook" } },
        ],
      };
    });

    expect(out.errors).toEqual([]);
    expect(out.logicC).toContain("extern void my_user_hook(void);");
    expect(out.logicC).toContain("static float nx_fn_calc_speed_0(float nx_arg_0_base)");
    expect(out.logicC).toContain("return (float)(((float)(nx_arg_0_base) + (float)(10)));");
    expect(out.logicC).toContain("nx_fn_calc_speed_0((float)(50));");
    expect(out.logicC).toContain("my_user_hook();");
  });

  it("检测 UI 中文文本时自动启用 LVGL 9.6.1 SourceHanSansSC 16 CJK 字体", () => {
    const out = generateFromFixture((p) => {
      p.ui.pages[0].widgets[0].props.text = "温湿度监控";
    });
    expect(out.errors).toEqual([]);
    expect(out.sdkconfig).toContain("CONFIG_LV_FONT_SOURCE_HAN_SANS_SC_16_CJK=y");
    expect(out.uiC).toContain("&lv_font_source_han_sans_sc_16_cjk");
  });
});

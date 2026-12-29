import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEXORA_DRIVERS_SOURCES,
  NEXORA_RT_SOURCES,
  planEspIdfProjectFiles,
} from "../src/index.js";
import { loadFixture } from "./coverageProject.js";

const root = resolve(__dirname, "../../..");

const plan = (p: any) => {
  const r = planEspIdfProjectFiles(p, "2026-12-29T00:00:00Z");
  return { ...r, get: (s: string) => r.files.find((f) => f.relativePath.endsWith(s))?.content ?? "" };
};

describe("Phase 4 固件高级能力补齐", () => {
  it("nexora_rt 与 nexora_drivers 嵌入源码与 firmware/components/ 逐字节一致", () => {
    for (const [rel, content] of Object.entries(NEXORA_RT_SOURCES)) {
      expect(readFileSync(join(root, "firmware/components/nexora_rt", rel), "utf8")).toBe(content);
    }
    for (const [rel, content] of Object.entries(NEXORA_DRIVERS_SOURCES)) {
      expect(readFileSync(join(root, "firmware/components/nexora_drivers", rel), "utf8")).toBe(content);
    }
  });

  it("触摸驱动支持 XPT2046 / CST816 / GT911 并初始化 LVGL lv_indev 输入设备", () => {
    for (const [controller, expectedEnum, busKind, host, addr] of [
      ["XPT2046", "NEXORA_TOUCH_CTRL_XPT2046", "SPI", "SPI2_HOST", undefined],
      ["CST816", "NEXORA_TOUCH_CTRL_CST816", "I2C", "I2C_NUM_0", 0x15],
      ["GT911", "NEXORA_TOUCH_CTRL_GT911", "I2C", "I2C_NUM_0", 0x5d],
    ] as const) {
      const p = loadFixture();
      p.hardware.pins.push(
        { id: "pin_tp_a", gpio: 15, label: "TP_A", mode: busKind === "SPI" ? "spi" : "i2c", pull: "up", ownerId: "bus_touch", ownerKind: "bus" },
        { id: "pin_tp_b", gpio: 16, label: "TP_B", mode: busKind === "SPI" ? "spi" : "i2c", pull: "up", ownerId: "bus_touch", ownerKind: "bus" },
        { id: "pin_tp_int", gpio: 17, label: "TP_INT", mode: "input", pull: "up", ownerId: "disp_st7789", ownerKind: "display" },
        { id: "pin_tp_rst", gpio: 18, label: "TP_RST", mode: "output", pull: "none", ownerId: "disp_st7789", ownerKind: "display" }
      );
      p.hardware.buses.push({
        id: "bus_touch",
        name: "Touch Bus",
        kind: busKind,
        host,
        pinIds: ["pin_tp_a", "pin_tp_b"],
        params: busKind === "I2C" ? { sdaPinId: "pin_tp_a", sclPinId: "pin_tp_b", address: addr, freqHz: 400000 } : { csPinId: "pin_tp_a", misoPinId: "pin_tp_b", freqHz: 2000000 },
      });
      p.hardware.display.touch = {
        enabled: true,
        controller,
        busId: "bus_touch",
        intPinId: "pin_tp_int",
        rstPinId: "pin_tp_rst",
        swapXY: true,
        mirrorX: false,
        mirrorY: true,
      };
      const r = plan(p);
      expect(r.backendDiagnostics.some((d) => d.code === "CODEGEN_TOUCH_DRIVER_MISSING")).toBe(false);
      expect(r.get("nexora_bsp.h")).toContain(expectedEnum);
      expect(r.get("nexora_bsp.h")).toContain("lv_indev_t *nexora_bsp_get_indev(void);");
      expect(r.get("nexora_bsp.c")).toContain("nexora_touch_init(&tcfg)");
      expect(r.get("nexora_bsp.c")).toContain("lv_indev_create()");
      expect(r.get("nexora_bsp.c")).toContain("LV_INDEV_TYPE_POINTER");
      expect(r.get("nexora_bsp.c")).toContain("lv_indev_set_read_cb(s_lvgl_indev, nexora_lvgl_touch_read_cb)");
      expect(r.get("nexora_bsp.c")).toContain("lv_indev_set_display(s_lvgl_indev, s_lvgl_disp)");
      expect(r.get("nexora_touch.c")).toContain("NEXORA_TOUCH_CTRL_XPT2046");
      expect(r.get("nexora_touch.c")).toContain("NEXORA_TOUCH_CTRL_CST816");
      expect(r.get("nexora_touch.c")).toContain("NEXORA_TOUCH_CTRL_GT911");
    }

    // 未知触摸控制器仍应告警
    const pBad = loadFixture();
    pBad.hardware.display.touch = { enabled: true, controller: "UNKNOWN_TP" };
    expect(plan(pBad).backendDiagnostics.some((d) => d.code === "CODEGEN_TOUCH_DRIVER_MISSING")).toBe(true);
  });

  it("实体 GPIO 按键防抖输入支持触发控件事件与页面切换", () => {
    const p = loadFixture();
    p.ui.pages.push({
      id: "page_settings",
      name: "设置页",
      width: 240,
      height: 320,
      backgroundColor: "#000000",
      layoutMode: "fixed",
      isEntryPage: false,
      order: 1,
      widgets: [],
    });
    p.hardware.pins.push(
      { id: "pin_btn_ok", gpio: 0, label: "BTN_OK", mode: "input", pull: "up", ownerId: "periph_btn_ok", ownerKind: "peripheral" },
      { id: "pin_btn_next", gpio: 21, label: "BTN_NEXT", mode: "input", pull: "up", ownerId: "periph_btn_next", ownerKind: "peripheral" }
    );
    p.hardware.peripherals.push(
      {
        id: "periph_btn_ok",
        name: "确认键",
        kind: "gpio_input",
        pinIds: ["pin_btn_ok"],
        config: { activeLow: true, debounceMs: 40, targetWidgetId: "widget_btn_start" },
      },
      {
        id: "periph_btn_next",
        name: "下一页键",
        kind: "gpio_input",
        pinIds: ["pin_btn_next"],
        config: { activeLow: true, debounceMs: 35, action: "navigate_next" },
      }
    );

    const r = plan(p);
    const logicC = r.get("nexora_logic.c");
    expect(logicC).toContain('#include "nexora_button.h"');
    expect(logicC).toContain("nexora_button_register(&_bcfg)");
    expect(logicC).toContain(".debounce_ms = 40");
    expect(logicC).toContain(".debounce_ms = 35");
    expect(logicC).toContain("lv_obj_send_event(ui_widget_btn_start, LV_EVENT_CLICKED, NULL);");
    expect(logicC).toContain("nexora_ui_switch_page(pages[(i + 1) % 2]);");
    expect(logicC).toContain("nexora_button_poll_all(nexora_rt_millis());");
  });

  it("图片与音频资源转为 C 常量数组和 LVGL lv_image_dsc_t 嵌入且移除缺失告警", () => {
    const p = loadFixture();
    // 2x2 RGB565 (8 bytes)
    const rawRgb565Base64 = Buffer.from([0x1f, 0x00, 0xe0, 0x07, 0x00, 0xf8, 0xff, 0xff]).toString("base64");
    p.assets.entries.push(
      {
        id: "asset_logo",
        name: "Logo",
        kind: "image",
        relativePath: "images/logo.png",
        mimeType: "image/png",
        sizeBytes: 8,
        width: 2,
        height: 2,
        colorFormat: "RGB565",
        dataBase64: "data:image/png;base64," + rawRgb565Base64,
      } as any,
      {
        id: "asset_beep",
        name: "Beep",
        kind: "audio",
        relativePath: "audio/beep.pcm",
        mimeType: "audio/pcm",
        sizeBytes: 8,
        bytes: [0x00, 0x10, 0x00, 0x20, 0x00, 0xf0, 0x00, 0xe0],
        sampleRate: 16000,
        channels: 1,
        bitsPerSample: 16,
      } as any
    );
    p.ui.pages[0].widgets.push({
      id: "widget_img_logo",
      pageId: "page_main",
      name: "Logo Image",
      type: "image",
      x: 10,
      y: 10,
      width: 32,
      height: 32,
      zIndex: 1,
      visible: true,
      locked: false,
      disabled: false,
      style: {},
      props: {},
      bindings: [],
      assetRefs: ["asset_logo"],
    });

    const r = plan(p);
    expect(r.backendDiagnostics.some((d) => d.code === "CODEGEN_ASSETS_NOT_EMBEDDED")).toBe(false);
    const assetsH = r.get("nexora_assets.h");
    const assetsC = r.get("nexora_assets.c");
    const uiC = r.get("nexora_ui.c");
    expect(assetsH).toContain("extern const lv_image_dsc_t nexora_img_asset_logo;");
    expect(assetsH).toContain("extern const nexora_audio_asset_t nexora_audio_asset_beep;");
    expect(assetsC).toContain("static const uint8_t nexora_img_asset_logo_map[8]");
    expect(assetsC).toContain("LV_IMAGE_HEADER_MAGIC");
    expect(assetsC).toContain("LV_COLOR_FORMAT_RGB565");
    expect(assetsC).toContain("static const uint8_t nexora_audio_asset_beep_data[8]");
    expect(assetsC).toContain("nexora_assets_find_image");
    expect(assetsC).toContain("nexora_assets_find_audio");
    expect(uiC).toContain("lv_image_set_src(ui_widget_img_logo, &nexora_img_asset_logo);");
  });

  it("非阻塞任务调度器将包含 delay/forever/repeat 的事件派发到独立 FreeRTOS 任务并加 UI 锁", () => {
    const p = loadFixture();
    p.logic.ir.nodes.push(
      { id: "ir_delay_demo", kind: "logic_statement", op: "ctrl.delay_ms", params: { ms: 500 }, children: [] },
      { id: "ir_loop_body", kind: "logic_statement", op: "log.print", params: { text: "tick" }, children: [] },
      { id: "ir_repeat_demo", kind: "logic_statement", op: "ctrl.repeat", params: { times: 5, body: ["ir_loop_body"] }, children: [] }
    );
    p.logic.ir.nodes[0].children.push("ir_delay_demo", "ir_repeat_demo");

    const r = plan(p);
    const logicC = r.get("nexora_logic.c");
    expect(logicC).toContain("static void nexora_on_event_btn_start_click_body(void)");
    expect(logicC).toContain("static void nexora_on_event_btn_start_click_worker(void *arg)");
    expect(logicC).toContain("nexora_rt_ui_lock(-1);");
    expect(logicC).toContain("nexora_rt_ui_unlock();");
    expect(logicC).toContain("nexora_rt_spawn_task(");
    expect(logicC).toContain("nexora_rt_yield();");
    expect(r.get("nexora_rt.h")).toContain("nexora_rt_spawn_task");
    expect(r.get("nexora_rt.h")).toContain("nexora_rt_schedule_periodic");
  });

  it("NVS 掉电持久化变量在启动加载且仅在值变化时写入提交", () => {
    const p = loadFixture();
    p.logic.variables[1].persistent = true; // g_motor_speed (int32)
    p.logic.variables.push(
      { id: "var_boot_flag", name: "flag", cSymbol: "g_boot_flag", type: "bool", scope: "global", initialValue: false, persistent: true, debugWatch: false },
      { id: "var_temp_cal", name: "cal", cSymbol: "g_temp_cal", type: "float32", scope: "global", initialValue: 1.5, persistent: true, debugWatch: false },
      { id: "var_device_tag", name: "tag", cSymbol: "g_device_tag", type: "string", scope: "global", initialValue: "nexora", persistent: true, debugWatch: false }
    );
    p.logic.ir.nodes.push(
      { id: "ir_set_speed", kind: "logic_statement", op: "var.set", targetObjectId: "var_motor_speed", params: { value: 1800 }, children: [] },
      { id: "ir_chg_speed", kind: "logic_statement", op: "var.change", targetObjectId: "var_motor_speed", params: { delta: 50 }, children: [] }
    );
    p.logic.ir.nodes[0].children.push("ir_set_speed", "ir_chg_speed");

    const r = plan(p);
    const logicCmake = r.get("nexora_logic/CMakeLists.txt");
    const logicH = r.get("nexora_logic.h");
    const logicC = r.get("nexora_logic.c");
    expect(logicCmake).toContain("nvs_flash");
    expect(logicH).toContain("void nexora_vars_load_nvs(void);");
    expect(logicH).toContain("void nexora_vars_save_nvs(void);");
    expect(logicC).toContain('#include "nvs.h"');
    expect(logicC).toContain('nvs_open(NEXORA_NVS_NAMESPACE, NVS_READWRITE, &h)');
    expect(logicC).toContain("nvs_get_i32");
    expect(logicC).toContain("nvs_get_u8");
    expect(logicC).toContain("nvs_get_u32");
    expect(logicC).toContain("nvs_get_str");
    expect(logicC).toContain("nvs_set_i32");
    expect(logicC).toContain("nvs_commit(h)");
    expect(logicC).toContain("g_motor_speed = 1800; nexora_nvs_save_g_motor_speed();");
    expect(logicC).toContain("g_motor_speed = nexora_rt_iadd(g_motor_speed, 50); nexora_nvs_save_g_motor_speed();");
    expect(logicC).toContain("    nexora_vars_load_nvs();");
    expect(logicC).toContain("    nexora_vars_save_nvs();");
  });
});

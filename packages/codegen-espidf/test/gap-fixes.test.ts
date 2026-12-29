import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bindingFormat, createEspIdfCodeGenerator, LOCKED_TOOLCHAIN, lvglEventEnum, NEXORA_RT_SOURCES,
  planEspIdfProjectFiles, SUPPORTED_IR_EXPRS, SUPPORTED_IR_OPS,
} from "../src/index.js";
import { buildCoverageProject, loadFixture } from "./coverageProject.js";

const root = resolve(__dirname, "../../..");
const plan = (p: any) => {
  const r = planEspIdfProjectFiles(p, "2026-12-29T00:00:00Z");
  return { ...r, get: (s: string) => r.files.find((f) => f.relativePath.endsWith(s))?.content ?? "" };
};
const withStmt = (node: any) => {
  const p = loadFixture();
  p.logic.ir.nodes.push({ id: "ir_x", kind: "logic_statement", params: {}, ...node });
  p.logic.ir.nodes[0].children.push("ir_x");
  p.logic.ir.sourceMap.push({ irNodeId: "ir_x", blockId: "blk_x" });
  return p;
};

describe("P1 实编缺口修复", () => {
  it("声明锁定版本的 LVGL 依赖，且不再 REQUIRES lvgl", () => {
    const lock = JSON.parse(readFileSync(join(root, "toolchain.lock.json"), "utf8"));
    expect(lock.lvgl.version).toBe(LOCKED_TOOLCHAIN.lvglVersion);
    expect(lock.espIdf.version).toBe(LOCKED_TOOLCHAIN.espIdfVersion);
    const r = plan(loadFixture());
    expect(r.get("main/idf_component.yml")).toContain('version: "==9.6.1"');
    expect(r.get("nexora_bsp/idf_component.yml")).toContain("public: true");
    for (const f of r.files.filter((f) => f.relativePath.endsWith("CMakeLists.txt"))) expect(f.content).not.toMatch(/REQUIRES.*\blvgl\b/);
  });

  it("ILI9341/ST7796 声明驱动组件", () => {
    for (const [ic, d] of Object.entries(LOCKED_TOOLCHAIN.displayDrivers)) {
      const p = loadFixture();
      p.hardware.display.driverIc = ic;
      expect(plan(p).get("nexora_bsp/idf_component.yml")).toContain(d.component);
    }
  });

  it("内嵌运行库与 firmware/ 一致", () => {
    for (const [rel, c] of Object.entries(NEXORA_RT_SOURCES)) expect(readFileSync(join(root, "firmware/components/nexora_rt", rel), "utf8")).toBe(c);
  });

  it("BSP 提供 tick、字节交换、DMA 缓冲和完成回调", () => {
    const c = plan(loadFixture()).get("nexora_bsp.c");
    for (const s of ["lv_tick_set_cb", "lv_draw_rgb565_swap", "spi_bus_dma_memory_alloc", "on_color_trans_done"]) expect(c).toContain(s);
    expect(c).not.toContain("calloc(");
  });

  it("RGB888 使用 18bpp 且不被遗留覆盖项干扰", () => {
    const p = loadFixture();
    p.hardware.display.colorFormat = "RGB888";
    const r = plan(p);
    expect(r.get("sdkconfig.defaults")).toContain("CONFIG_LV_COLOR_DEPTH_24=y");
    expect(r.get("sdkconfig.defaults")).not.toContain("CONFIG_LV_COLOR_DEPTH_16");
  });

  it("事件名与 core-model 一致", () => {
    expect(lvglEventEnum("onPressed")).toBe("LV_EVENT_PRESSED");
    expect(lvglEventEnum("onReleased")).toBe("LV_EVENT_RELEASED");
    expect(lvglEventEnum("onValueChanged")).toBe("LV_EVENT_VALUE_CHANGED");
    expect(lvglEventEnum("onPageExit")).toBe("LV_EVENT_SCREEN_UNLOADED");
    expect(lvglEventEnum("nope")).toBeUndefined();
  });

  it("启动事件、绑定、控件初值和字体", () => {
    const r = plan(loadFixture());
    const logic = r.get("nexora_logic.c");
    expect(logic).toContain("    nexora_on_event_boot(NULL);");
    expect(logic).toContain("nexora_ui_set_checked(ui_widget_led_status, (g_motor_running) != 0);");
    expect(r.get("nexora_ui.c")).toContain("lv_bar_set_range(ui_widget_bar_speed, 0, 3000);");
    expect(r.get("sdkconfig.defaults")).toContain("CONFIG_LV_FONT_MONTSERRAT_20=y");
    expect(r.get("app_main.c")).toContain("nexora_rt_lvgl_lock(-1);");
    expect(r.backendDiagnostics.map((d) => d.code)).toContain("CODEGEN_NO_TOUCH_INPUT");
  });

  it("格式串只接受受限占位符", () => {
    const v = loadFixture().logic.variables[1];
    expect(bindingFormat(v, "%n {value}%")).toBe("%%n %ld%%");
    expect(bindingFormat({ ...v, type: "float32" }, "{value:.1f}")).toBe("%.1f");
  });

  it("未知操作和非法表达式报错并带 blockId", () => {
    for (const [node, code] of [
      [{ op: "net.wifi_connect" }, "CODEGEN_UNSUPPORTED_IR_OP"],
      [{ op: "ctrl.if", params: { condition: "system(1)" } }, "CODEGEN_INVALID_IR_PARAM"],
      [{ op: "ctrl.break" }, "CODEGEN_INVALID_IR_PARAM"],
    ] as const) {
      const d = plan(withStmt(node)).backendDiagnostics.find((x) => x.code === code);
      expect(d).toMatchObject({ severity: "error", targetId: "blk_x", targetKind: "block" });
    }
  });

  it("接受旧别名与字符串形式的数值", () => {
    const r = plan(withStmt({ op: "var.set", targetObjectId: "var_motor_speed", params: { value: "42" } }));
    expect(r.get("nexora_logic.c")).toContain("g_motor_speed = 42;");
    expect(plan(withStmt({ op: "ui.switch_page", params: { pageId: "page_main" } })).get("nexora_logic.c")).toContain("nexora_ui_switch_page(ui_page_main);");
  });

  it("覆盖工程包含全部已支持操作且无错误", () => {
    const p = buildCoverageProject();
    const used = new Set(p.logic.ir.nodes.map((n) => n.op));
    for (const op of [...Object.keys(SUPPORTED_IR_OPS), ...SUPPORTED_IR_EXPRS]) expect(used.has(op), op).toBe(true);
    const r = plan(p);
    expect(r.backendDiagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(r.get("nexora_logic.c")).toContain("block=a* /b");
    expect(r.get("nexora_logic.c")).toContain("char g_var_s[NEXORA_STR_CAP]");
  });

  it("重复生成不重写未变文件，sdkconfig.defaults 变化时清除旧 sdkconfig", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nx-"));
    try {
      const g = createEspIdfCodeGenerator();
      const p = loadFixture();
      await g.generateProject(p, dir);
      const fw = join(dir, "generated/firmware");
      utimesSync(join(fw, "main/app_main.c"), 1000, 1000);
      writeFileSync(join(fw, "sdkconfig"), "x");
      await g.generateProject(p, dir);
      expect(statSync(join(fw, "main/app_main.c")).mtimeMs).toBe(1000000);
      expect(existsSync(join(fw, "sdkconfig"))).toBe(true);
      p.hardware.board.psramMode = "none";
      await g.generateProject(p, dir);
      expect(existsSync(join(fw, "sdkconfig"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

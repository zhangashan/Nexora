import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEsp32S3MotorDemoProject,
  loadProjectFromDir,
} from "@nexora/core-model";
import {
  createEspIdfCodeGenerator,
  planEspIdfProjectFiles,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-codegen-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("@nexora/codegen-espidf", () => {
  const generator = createEspIdfCodeGenerator();

  it("应对基准演示工程 esp32s3-st7789-motor-demo 生成完整 ESP-IDF + LVGL 工程", async () => {
    const templateDir = path.resolve(process.cwd(), "templates/esp32s3-st7789-motor-demo");
    const { project } = await loadProjectFromDir(templateDir);
    const outDir = await makeTempDir();

    const result = await generator.generateProject(project, outDir);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);
    expect(result.manifest.projectModelHash).toBeTruthy();
    expect(result.filesWritten.length).toBeGreaterThanOrEqual(15);

    const readGen = (rel: string) => readFile(path.join(outDir, "generated", rel), "utf8");

    const topCmake = await readGen("firmware/CMakeLists.txt");
    expect(topCmake).toContain("../../user/include");
    expect(topCmake).toContain("../../user/src");
    expect(topCmake).toContain("project.cmake");

    const sdkconfig = await readGen("firmware/sdkconfig.defaults");
    expect(sdkconfig).toContain('CONFIG_IDF_TARGET="esp32s3"');
    expect(sdkconfig).toContain("CONFIG_ESPTOOLPY_FLASHSIZE_16MB=y");
    expect(sdkconfig).toContain("CONFIG_SPIRAM_MODE_OCT=y");
    expect(sdkconfig).toContain("CONFIG_LV_COLOR_DEPTH_16=y");

    const appMain = await readGen("firmware/main/app_main.c");
    expect(appMain).toContain("nexora_bsp_init()");
    expect(appMain).toContain("nexora_ui_init()");
    expect(appMain).toContain("nexora_logic_init()");
    expect(appMain).toContain("nexora_debug_agent_init()");
    expect(appMain).toContain("nexora_user_on_boot()");

    const bspHeader = await readGen("firmware/components/nexora_bsp/include/nexora_bsp.h");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_MOSI (11)");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_SCLK (12)");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_CS (10)");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_DC (9)");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_RST (14)");
    expect(bspHeader).toContain("#define NEXORA_DISP_PIN_BL (21)");
    expect(bspHeader).toContain("#define NEXORA_PERIPH_PERIPH_MOTOR_CTRL_GPIO (5)");

    const uiSrc = await readGen("firmware/components/nexora_ui/nexora_ui.c");
    expect(uiSrc).toContain("ui_widget_btn_start = lv_button_create(ui_page_main);");
    expect(uiSrc).toContain("ui_widget_lbl_status = lv_label_create(ui_page_main);");
    expect(uiSrc).toContain("ui_widget_led_status = lv_led_create(ui_page_main);");
    expect(uiSrc).toContain("/* @nexora-map widget=widget_btn_start page=page_main */");
    expect(uiSrc).toContain("nexora_on_event_btn_start_click");

    const logicSrc = await readGen("firmware/components/nexora_logic/nexora_logic.c");
    expect(logicSrc).toContain("bool g_motor_running = false;");
    expect(logicSrc).toContain("int32_t g_motor_speed = 1200;");
    expect(logicSrc).toContain("g_motor_running = (!g_motor_running);");
    expect(logicSrc).toContain("nexora_bsp_gpio_write(NEXORA_PERIPH_PERIPH_MOTOR_CTRL_GPIO, g_motor_running);");
    expect(logicSrc).toContain("/* @nexora-map ir=ir_stmt_toggle_motor block=blk_toggle_motor_var */");

    const debugHeader = await readGen("firmware/components/nexora_debug_agent/include/nexora_debug_agent.h");
    expect(debugHeader).toContain("#define NEXORA_DEBUG_PROTO_SOF_0      (0xAA)");
    expect(debugHeader).toContain("#define NEXORA_DEBUG_PROTO_SOF_1      (0x55)");
    expect(debugHeader).toContain(result.manifest.projectModelHash!);

    const sourceMapRaw = await readGen("source-map.json");
    const sourceMap = JSON.parse(sourceMapRaw) as { entries: Array<{ widgetId?: string; blockId?: string }> };
    expect(sourceMap.entries.some((e) => e.widgetId === "widget_btn_start")).toBe(true);
    expect(sourceMap.entries.some((e) => e.blockId === "blk_write_motor_gpio")).toBe(true);
  });

  it("ST7789 BSP 引脚宏应严格随硬件模型变化而非写死", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.pins.find((p) => p.id === "pin_spi2_mosi")!.gpio = 17;
    project.hardware.pins.find((p) => p.id === "pin_spi2_sclk")!.gpio = 18;
    project.hardware.display.rotation = 90;
    project.hardware.display.colorOrder = "BGR";

    const planned = planEspIdfProjectFiles(project);
    const bspH = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.h"))!.content;
    expect(bspH).toContain("#define NEXORA_DISP_PIN_MOSI (17)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_SCLK (18)");
    expect(bspH).toContain("#define NEXORA_DISP_ROTATION          (90)");
    expect(bspH).toContain("#define NEXORA_DISP_COLOR_ORDER_BGR   (1)");
  });

  it("重复生成时必须严格保护 user/ 文件不被覆盖，同时清理过期 generated/ 文件", async () => {
    const project = createEsp32S3MotorDemoProject();
    const outDir = await makeTempDir();

    // 预置用户代码文件
    const userHooksPath = path.join(outDir, "user", "include", "user_hooks.h");
    const userDriverPath = path.join(outDir, "user", "src", "my_motor_pid.c");
    await mkdir(path.dirname(userHooksPath), { recursive: true });
    await mkdir(path.dirname(userDriverPath), { recursive: true });

    const customHooksContent = "#pragma once\n// CUSTOM USER HOOKS DO NOT TOUCH\nvoid nexora_user_on_boot(void);\n";
    const customDriverContent = '#include "user_hooks.h"\nvoid nexora_user_on_boot(void) { /* user pid */ }\n';
    await writeFile(userHooksPath, customHooksContent, "utf8");
    await writeFile(userDriverPath, customDriverContent, "utf8");

    // 第一次生成
    const first = await generator.generateProject(project, outDir);
    expect(first.preservedUserFiles).toContain("user/include/user_hooks.h");
    expect(first.preservedUserFiles).toContain("user/src/my_motor_pid.c");

    // 模拟一个旧的过期生成文件记录在 manifest.json 中
    const staleRel = "firmware/components/nexora_ui/obsolete_screen.c";
    const staleAbs = path.join(outDir, "generated", staleRel);
    await writeFile(staleAbs, "// stale file\n", "utf8");
    const manifestAbs = path.join(outDir, "generated", "manifest.json");
    const manifestObj = JSON.parse(await readFile(manifestAbs, "utf8")) as {
      files: Array<{ path: string; sha256: string; sourceIrIds: string[] }>;
    };
    manifestObj.files.push({ path: staleRel, sha256: "deadbeef", sourceIrIds: [] });
    await writeFile(manifestAbs, JSON.stringify(manifestObj, null, 2), "utf8");

    // 修改模型并第二次生成
    project.ui.pages[0].widgets[0].props.text = "更新后的标题";
    const second = await generator.generateProject(project, outDir);
    expect(second.manifest.projectModelHash).not.toBe(first.manifest.projectModelHash);

    // 验证 user/ 文件逐字节未被修改
    expect(await readFile(userHooksPath, "utf8")).toBe(customHooksContent);
    expect(await readFile(userDriverPath, "utf8")).toBe(customDriverContent);

    // 验证 generated/ 更新且过期文件被清理
    const uiSrc = await readFile(
      path.join(outDir, "generated/firmware/components/nexora_ui/nexora_ui.c"),
      "utf8"
    );
    expect(uiSrc).toContain("更新后的标题");
    await expect(readFile(staleAbs, "utf8")).rejects.toThrow();
  });
});

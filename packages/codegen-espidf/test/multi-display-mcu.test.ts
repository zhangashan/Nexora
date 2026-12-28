import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject, type BusId, type PinId } from "@nexora/core-model";
import { createEspIdfCodeGenerator, planEspIdfProjectFiles } from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-codegen-multi-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("@nexora/codegen-espidf — 多屏幕驱动与多 MCU 代码生成", () => {
  const generator = createEspIdfCodeGenerator();

  it("ILI9341 屏幕应分发生成 esp_lcd_new_panel_ili9341 且引脚零硬编码", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.display.driverIc = "ILI9341";
    project.hardware.display.colorOrder = "BGR";
    project.hardware.pins.find((p) => p.id === "pin_spi2_mosi")!.gpio = 15;
    project.hardware.pins.find((p) => p.id === "pin_disp_cs")!.gpio = 8;

    const planned = planEspIdfProjectFiles(project);
    const bspH = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.h"))!.content;
    const bspC = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!.content;

    expect(bspH).toContain("#define NEXORA_DISP_DRIVER_ILI9341    (1)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_MOSI (15)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_CS (8)");
    expect(bspC).toContain('#include "esp_lcd_ili9341.h"');
    expect(bspC).toContain("esp_lcd_new_panel_ili9341(");
  });

  it("ST7796 3.5 英寸 320×480 屏幕应分发生成 esp_lcd_new_panel_st7796", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.display.driverIc = "ST7796";
    project.hardware.display.width = 320;
    project.hardware.display.height = 480;
    project.hardware.pins.find((p) => p.id === "pin_spi2_sclk")!.gpio = 13;

    const planned = planEspIdfProjectFiles(project);
    const bspH = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.h"))!.content;
    const bspC = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!.content;

    expect(bspH).toContain("#define NEXORA_DISP_DRIVER_ST7796     (1)");
    expect(bspH).toContain("#define NEXORA_DISP_HOR_RES           (320)");
    expect(bspH).toContain("#define NEXORA_DISP_VER_RES           (480)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_SCLK (13)");
    expect(bspC).toContain('#include "esp_lcd_st7796.h"');
    expect(bspC).toContain("esp_lcd_new_panel_st7796(");
  });

  it("SSD1306 0.96 英寸 128×64 I2C OLED 应生成 I2C 总线、0x3C 地址与 1-bit 单色 LVGL 初始化", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.display.driverIc = "SSD1306";
    project.hardware.display.profileId = "disp_ssd1306_128x64_i2c_0_96in";
    project.hardware.display.width = 128;
    project.hardware.display.height = 64;
    project.hardware.display.spi = undefined;
    project.hardware.pins.push(
      {
        id: "pin_oled_sda" as PinId,
        gpio: 6,
        label: "OLED_SDA",
        mode: "i2c",
        pull: "up",
        ownerId: "bus_i2c0_display",
        ownerKind: "bus",
      },
      {
        id: "pin_oled_scl" as PinId,
        gpio: 7,
        label: "OLED_SCL",
        mode: "i2c",
        pull: "up",
        ownerId: "bus_i2c0_display",
        ownerKind: "bus",
      }
    );
    project.hardware.buses.push({
      id: "bus_i2c0_display" as BusId,
      name: "I2C0 OLED",
      kind: "I2C",
      host: "I2C_NUM_0",
      pinIds: ["pin_oled_sda" as PinId, "pin_oled_scl" as PinId],
      params: {
        displayProfileId: "disp_ssd1306_128x64_i2c_0_96in",
        address: 0x3c,
        freqHz: 400_000,
        sdaPinId: "pin_oled_sda",
        sclPinId: "pin_oled_scl",
      },
    });

    const planned = planEspIdfProjectFiles(project);
    const bspH = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.h"))!.content;
    const bspC = planned.files.find((f) => f.relativePath.endsWith("nexora_bsp.c"))!.content;
    const sdkconfig = planned.files.find((f) => f.relativePath.endsWith("sdkconfig.defaults"))!.content;

    expect(bspH).toContain("#define NEXORA_DISP_DRIVER_SSD1306    (1)");
    expect(bspH).toContain("#define NEXORA_DISP_MONOCHROME        (1)");
    expect(bspH).toContain("#define NEXORA_DISP_I2C_ADDR          (0x3C)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_SDA (6)");
    expect(bspH).toContain("#define NEXORA_DISP_PIN_SCL (7)");
    expect(bspC).toContain('#include "esp_lcd_panel_ssd1306.h"');
    expect(bspC).toContain("i2c_new_master_bus(");
    expect(bspC).toContain("esp_lcd_new_panel_ssd1306(");
    expect(bspC).toContain("LV_COLOR_FORMAT_I1");
    expect(sdkconfig).toContain("CONFIG_LV_COLOR_DEPTH_1=y");
  });

  it("ESP32-C3 与 ESP32 Classic 应生成匹配的 CONFIG_IDF_TARGET 与芯片安全 sdkconfig.defaults", () => {
    const c3Proj = createEsp32S3MotorDemoProject();
    c3Proj.hardware.board.chip = "ESP32-C3";
    c3Proj.hardware.board.cpuFreqMHz = 160;
    c3Proj.hardware.board.flashSizeMB = 4;
    c3Proj.hardware.board.psramMode = "octal"; // 即使误配也绝不在 C3 上启用 PSRAM
    const c3Sdk = planEspIdfProjectFiles(c3Proj).files.find((f) =>
      f.relativePath.endsWith("sdkconfig.defaults")
    )!.content;
    expect(c3Sdk).toContain('CONFIG_IDF_TARGET="esp32c3"');
    expect(c3Sdk).toContain("CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_160=y");
    expect(c3Sdk).toContain("# CONFIG_SPIRAM is not set");
    expect(c3Sdk).not.toContain("CONFIG_SPIRAM_MODE_OCT=y");

    const esp32Proj = createEsp32S3MotorDemoProject();
    esp32Proj.hardware.board.chip = "esp32";
    esp32Proj.hardware.board.psramMode = "quad";
    const esp32Sdk = planEspIdfProjectFiles(esp32Proj).files.find((f) =>
      f.relativePath.endsWith("sdkconfig.defaults")
    )!.content;
    expect(esp32Sdk).toContain('CONFIG_IDF_TARGET="esp32"');
    expect(esp32Sdk).toContain("CONFIG_SPIRAM=y");
    expect(esp32Sdk).toContain("CONFIG_SPIRAM_MODE_QUAD=y");
    expect(esp32Sdk).toContain("CONFIG_ESP_CONSOLE_UART_DEFAULT=y");
    expect(esp32Sdk).not.toContain("CONFIG_SPIRAM_MODE_OCT=y");
  });

  it("STM32F407 等非 ESP-IDF 芯片应输出后端插件提示、生成 STM32 HAL 骨架并严格保护 user/", async () => {
    const stmProj = createEsp32S3MotorDemoProject();
    stmProj.hardware.board.chip = "stm32f407";
    stmProj.hardware.board.boardName = "STM32F407VG Discovery";
    stmProj.hardware.board.cpuFreqMHz = 168;
    stmProj.hardware.board.flashSizeMB = 1;
    stmProj.hardware.board.psramMode = "none";

    const outDir = await makeTempDir();
    const userHookPath = path.join(outDir, "user", "include", "user_hooks.h");
    await mkdir(path.dirname(userHookPath), { recursive: true });
    const customUserContent = "#pragma once\n// STM32 USER CODE KEEP\nvoid nexora_user_on_boot(void);\n";
    await writeFile(userHookPath, customUserContent, "utf8");

    const result = await generator.generateProject(stmProj, outDir);
    expect(result.diagnostics.some((d) => d.code === "CODEGEN_NON_ESPIDF_TARGET")).toBe(true);
    expect(result.preservedUserFiles).toContain("user/include/user_hooks.h");
    expect(await readFile(userHookPath, "utf8")).toBe(customUserContent);

    const readme = await readFile(
      path.join(outDir, "generated/firmware/stm32_hal_skeleton/README_BACKEND_PLUGIN.md"),
      "utf8"
    );
    expect(readme).toContain("STM32F407");
    expect(readme).toContain("@nexora/codegen-stm32hal");

    const halH = await readFile(
      path.join(outDir, "generated/firmware/stm32_hal_skeleton/include/nexora_hal_bsp.h"),
      "utf8"
    );
    expect(halH).toContain('#define NEXORA_TARGET_CHIP            "stm32f407"');
    expect(halH).toContain("GPIOA");

    const halC = await readFile(
      path.join(outDir, "generated/firmware/stm32_hal_skeleton/src/nexora_hal_bsp.c"),
      "utf8"
    );
    expect(halC).toContain("nexora_hal_bsp_init");
    expect(halC).toContain("nexora_user_on_boot()");
  });
});

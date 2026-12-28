import type { NexoraProject, PinAssignment, PinId } from "@nexora/core-model";
import { escapeCString, MappedCodeBuilder, sanitizeCIdentifier, type EmittedFile } from "./utils.js";

export type TargetBackendInfo =
  | { kind: "espidf"; idfTarget: "esp32s3" | "esp32c3" | "esp32"; displayName: string }
  | { kind: "stm32_hal"; chip: string; displayName: string }
  | { kind: "unsupported"; chip: string; displayName: string };

/**
 * 按 board.chip 识别目标代码生成后端（ESP-IDF 芯片 vs STM32 HAL 骨架 vs 其他）
 */
export function resolveTargetBackend(rawChip: string): TargetBackendInfo {
  const key = rawChip.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (key === "esp32s3") {
    return { kind: "espidf", idfTarget: "esp32s3", displayName: "ESP32-S3" };
  }
  if (key === "esp32c3") {
    return { kind: "espidf", idfTarget: "esp32c3", displayName: "ESP32-C3" };
  }
  if (key === "esp32" || key === "esp32classic" || key === "esp32wroom" || key === "esp32wrover") {
    return { kind: "espidf", idfTarget: "esp32", displayName: "ESP32 (Classic)" };
  }
  if (key.startsWith("stm32")) {
    return { kind: "stm32_hal", chip: rawChip, displayName: rawChip.toUpperCase() };
  }
  return { kind: "unsupported", chip: rawChip, displayName: rawChip };
}

const STM32_PORTS = ["A", "B", "C", "D", "E"] as const;

function formatStm32Pin(pin: PinAssignment): { port: string; pinNum: number; name: string } {
  const labelMatch = /^P([A-E])(\d{1,2})$/i.exec(pin.label.trim());
  if (labelMatch) {
    const port = labelMatch[1].toUpperCase();
    const pinNum = Number.parseInt(labelMatch[2], 10);
    return { port: `GPIO${port}`, pinNum, name: `P${port}${pinNum}` };
  }
  if (Number.isInteger(pin.gpio) && pin.gpio >= 0 && pin.gpio < STM32_PORTS.length * 16) {
    const portLetter = STM32_PORTS[Math.floor(pin.gpio / 16)];
    const pinNum = pin.gpio % 16;
    return { port: `GPIO${portLetter}`, pinNum, name: `P${portLetter}${pinNum}` };
  }
  return { port: "GPIOA", pinNum: pin.gpio, name: `GPIO${pin.gpio}` };
}

function findPin(project: NexoraProject, pinId?: PinId): PinAssignment | undefined {
  if (!pinId) return undefined;
  return project.hardware.pins.find((p) => p.id === pinId);
}

/**
 * 为非 ESP-IDF 芯片（如 STM32F407）生成 STM32 HAL 骨架文件与后端插件提示说明
 */
export function emitStm32HalSkeleton(project: NexoraProject): EmittedFile[] {
  const { board, display, peripherals } = project.hardware;
  const projectCName = sanitizeCIdentifier(project.meta.id || project.meta.name || "nexora_stm32_app");

  const readmeContent = [
    `# Nexora 非 ESP-IDF 后端插件提示 (${board.chip.toUpperCase()})`,
    "",
    `当前工程目标芯片为 **${board.boardName}** (\`${board.chip}\`)，不属于 ESP-IDF 目标平台。`,
    "`@nexora/codegen-espidf` 已自动为您生成 **STM32 HAL 骨架代码**（位于 `generated/firmware/stm32_hal_skeleton/`），",
    "并完整保留 `user/` 目录隔离约定与 `generated/manifest.json` / `generated/source-map.json`。",
    "",
    "## 推荐后续步骤",
    "1. 安装或启用专用后端代码生成插件（例如 `@nexora/codegen-stm32hal` / STM32CubeMX 桥接插件）以生成完整可烧录的 STM32CubeIDE / CMake + ARM-GCC 工程。",
    "2. 在未安装专用插件前，可将本目录中的 `include/nexora_hal_bsp.h` 与 `src/nexora_hal_bsp.c` 直接接入现有 STM32Cube HAL 工程。",
    "",
    "## 当前硬件摘要",
    `- MCU: ${board.chip} (${board.cpuFreqMHz} MHz, Flash ${board.flashSizeMB} MB)`,
    `- 屏幕驱动: ${display.driverIc} (${display.width}x${display.height})`,
    `- 已配置引脚数: ${project.hardware.pins.length}`,
    "",
  ].join("\n");

  const cmakeContent = [
    "cmake_minimum_required(VERSION 3.16)",
    `project(${projectCName}_stm32_hal C)`,
    "",
    "# Mount user/include and user/src without modifying user/ files",
    'set(NEXORA_USER_INCLUDE_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../user/include")',
    'file(GLOB NEXORA_USER_C_SRCS "${CMAKE_CURRENT_LIST_DIR}/../../../user/src/*.c" "${CMAKE_CURRENT_LIST_DIR}/../../../user/src/*.cpp")',
    "",
    "add_library(nexora_hal_bsp STATIC",
    "    src/nexora_hal_bsp.c",
    "    ${NEXORA_USER_C_SRCS}",
    ")",
    "target_include_directories(nexora_hal_bsp PUBLIC",
    "    include",
    "    ${NEXORA_USER_INCLUDE_DIR}",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/stm32_hal_skeleton/include/nexora_hal_bsp.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line("#include <stdint.h>");
  hb.line("");
  hb.line("/* Auto-generated STM32 HAL Skeleton by @nexora/codegen-espidf */");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line(`#define NEXORA_TARGET_CHIP            "${escapeCString(board.chip)}"`);
  hb.line(`#define NEXORA_BOARD_NAME             "${escapeCString(board.boardName)}"`);
  hb.line(`#define NEXORA_CPU_FREQ_MHZ           (${board.cpuFreqMHz})`);
  hb.line(`#define NEXORA_DISP_DRIVER_IC         "${escapeCString(display.driverIc)}"`);
  hb.line(`#define NEXORA_DISP_HOR_RES           (${display.width})`);
  hb.line(`#define NEXORA_DISP_VER_RES           (${display.height})`);
  hb.line("");

  for (const pin of project.hardware.pins) {
    const macroBase = `NEXORA_PIN_${sanitizeCIdentifier(pin.id).toUpperCase()}`;
    const stm = formatStm32Pin(pin);
    hb.block({ pinId: pin.id, gpio: pin.gpio, symbol: macroBase }, () => {
      hb.line(`#define ${macroBase}_PORT ${stm.port}`);
      hb.line(`#define ${macroBase}_PIN  (1U << ${stm.pinNum})`);
      hb.line(`#define ${macroBase}_NAME "${stm.name}"`);
    });
  }
  hb.line("");

  for (const periph of peripherals) {
    const primaryPin = findPin(project, periph.pinIds[0]);
    const macroBase = `NEXORA_PERIPH_${sanitizeCIdentifier(periph.id).toUpperCase()}`;
    if (primaryPin) {
      const stm = formatStm32Pin(primaryPin);
      hb.block({ peripheralId: periph.id, pinId: primaryPin.id, gpio: primaryPin.gpio }, () => {
        hb.line(`#define ${macroBase}_PORT ${stm.port}`);
        hb.line(`#define ${macroBase}_PIN  (1U << ${stm.pinNum})`);
      });
    }
  }

  hb.line("");
  hb.line("void nexora_hal_bsp_init(void);");
  hb.line("void nexora_hal_display_init(void);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/stm32_hal_skeleton/src/nexora_hal_bsp.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_hal_bsp.h"');
  sb.line('#include "user_hooks.h"');
  sb.line("");
  sb.line("__attribute__((weak)) void nexora_user_on_boot(void) {");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_hal_display_init(void) {");
  sb.line(`    /* TODO: Bind ${escapeCString(display.driverIc)} (${display.width}x${display.height}) via STM32 HAL SPI/I2C & LVGL */`);
  sb.line("}");
  sb.line("");
  sb.line("void nexora_hal_bsp_init(void) {");
  sb.line("    /* Initialize STM32F4xx HAL clocks, GPIO ports, SPI/I2C buses */");
  sb.line("    nexora_hal_display_init();");
  sb.line("    nexora_user_on_boot();");
  sb.line("}");
  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/stm32_hal_skeleton/README_BACKEND_PLUGIN.md",
      content: readmeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: "firmware/stm32_hal_skeleton/CMakeLists.txt",
      content: cmakeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: headerPath,
      content: builtHeader.content,
      sourceIrIds: [],
      sourceMapEntries: builtHeader.spans,
    },
    {
      relativePath: srcPath,
      content: builtSrc.content,
      sourceIrIds: [],
      sourceMapEntries: builtSrc.spans,
    },
  ];
}

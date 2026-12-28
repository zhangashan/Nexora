import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject, type HardwareModel } from "@nexora/core-model";
import {
  BUILTIN_DISPLAY_DRIVER_PLUGINS,
  BUILTIN_MCU_PLUGINS,
  createHardwareConfigPanelState,
  createHardwareConfigService,
  formatStm32PortPin,
  normalizeChipId,
  parseStm32PortPin,
} from "../src/index.js";

describe("@nexora/hardware-config — 多屏幕驱动与多 MCU 扩展", () => {
  const service = createHardwareConfigService();

  it("应内置 ILI9341 / ST7796 / SSD1306 屏幕预设与驱动插件且不写死 GPIO", () => {
    const profiles = service.listDisplayProfiles();
    expect(profiles.some((p) => p.profileId === "disp_ili9341_240x320_spi_2_4in")).toBe(true);
    expect(profiles.some((p) => p.profileId === "disp_ili9341_240x320_spi_2_8in")).toBe(true);
    expect(profiles.some((p) => p.profileId === "disp_st7796_320x480_spi_3_5in")).toBe(true);
    expect(profiles.some((p) => p.profileId === "disp_ssd1306_128x64_i2c_0_96in")).toBe(true);

    expect(BUILTIN_DISPLAY_DRIVER_PLUGINS.map((p) => p.driverIc)).toEqual([
      "ST7789",
      "ILI9341",
      "ST7796",
      "SSD1306",
    ]);

    // 切换至 ST7796 3.5" 320×480 SPI 时保留用户原有 GPIO 并同步画布尺寸
    const base = createEsp32S3MotorDemoProject();
    base.hardware.pins.find((p) => p.id === "pin_spi2_mosi")!.gpio = 16;
    const st7796Proj = service.applyDisplayProfile(base, "disp_st7796_320x480_spi_3_5in");
    expect(st7796Proj.hardware.display.driverIc).toBe("ST7796");
    expect(st7796Proj.hardware.display.width).toBe(320);
    expect(st7796Proj.hardware.display.height).toBe(480);
    expect(st7796Proj.ui.pages[0].width).toBe(320);
    expect(st7796Proj.ui.pages[0].height).toBe(480);
    expect(service.resolveDisplaySpiGpios(st7796Proj.hardware)?.mosi).toBe(16);

    // 切换至 ILI9341 2.8" 240×320 SPI
    const iliProj = service.applyDisplayProfile(base, "disp_ili9341_240x320_spi_2_8in");
    expect(iliProj.hardware.display.driverIc).toBe("ILI9341");
    expect(iliProj.hardware.display.colorOrder).toBe("BGR");
    expect(service.analyzePinConflicts(iliProj.hardware).valid).toBe(true);
  });

  it("SSD1306 0.96 英寸 128×64 I2C OLED 应支持 SDA/SCL/地址/频率/可选 RST 配置与冲突校验", () => {
    const base = createEsp32S3MotorDemoProject();
    const oledProj = service.applyDisplayProfile(base, "disp_ssd1306_128x64_i2c_0_96in");
    expect(oledProj.hardware.display.driverIc).toBe("SSD1306");
    expect(oledProj.hardware.display.width).toBe(128);
    expect(oledProj.hardware.display.height).toBe(64);
    expect(oledProj.ui.pages[0].width).toBe(128);
    expect(oledProj.ui.pages[0].height).toBe(64);

    const i2cCfg = service.resolveDisplayI2cConfig(oledProj.hardware);
    expect(i2cCfg).not.toBeNull();
    expect(i2cCfg?.address).toBe(0x3c);
    expect(i2cCfg?.freqHz).toBe(400_000);
    expect(i2cCfg?.sda).not.toBeNull();
    expect(i2cCfg?.scl).not.toBeNull();
    expect(i2cCfg?.monochrome).toBe(true);
    expect(service.analyzePinConflicts(oledProj.hardware).valid).toBe(true);

    // 修改 SDA/SCL/RST 与地址，确认零硬编码并检测非法地址
    const updatedHw = service.updateDisplayI2c(oledProj.hardware, {
      address: 0x3d,
      freqHz: 100_000,
      signalGpios: { sda: 6, scl: 7, rst: 8 },
    });
    const resolvedUpdated = service.resolveDisplayI2cConfig(updatedHw);
    expect(resolvedUpdated).toMatchObject({
      address: 0x3d,
      freqHz: 100_000,
      sda: 6,
      scl: 7,
      rst: 8,
    });
    expect(service.analyzePinConflicts(updatedHw).valid).toBe(true);

    const badAddrHw = service.updateDisplayI2c(updatedHw, { address: 0x99 });
    expect(
      service.analyzePinConflicts(badAddrHw).diagnostics.some(
        (d) => d.code === "DISPLAY_I2C_ADDRESS_INVALID"
      )
    ).toBe(true);
  });

  it("ESP32-C3 规则应按 board.chip 自动路由：GPIO0~21、Flash 12~17、绑带 2/8/9、USB 18/19、UART0 20/21", () => {
    expect(normalizeChipId("ESP32-C3")).toBe("esp32c3");
    expect(BUILTIN_MCU_PLUGINS.some((p) => p.chip === "esp32c3")).toBe(true);

    const base = createEsp32S3MotorDemoProject();
    const c3Proj = service.applyBoardTemplate(base, "board_esp32c3_devkitm1_n4");
    expect(c3Proj.hardware.board.chip).toBe("esp32c3");

    const c3Hw: HardwareModel = {
      board: { ...c3Proj.hardware.board, chip: "ESP32-C3" }, // 测试大小写与连字符别名路由
      display: {
        ...c3Proj.hardware.display,
        spi: {
          busId: "bus_spi2_display",
          freqHz: 20_000_000,
          pins: { mosi: "pin_mosi", sclk: "pin_sclk", cs: "pin_cs", dc: "pin_dc" },
        },
      },
      buses: [
        {
          id: "bus_spi2_display",
          name: "SPI2",
          kind: "SPI",
          host: "SPI2_HOST",
          pinIds: ["pin_mosi", "pin_sclk"],
          params: {},
        },
      ],
      pins: [
        { id: "pin_mosi", gpio: 6, label: "MOSI", mode: "spi", pull: "none", ownerId: "bus_spi2_display", ownerKind: "bus" },
        { id: "pin_sclk", gpio: 4, label: "SCLK", mode: "spi", pull: "none", ownerId: "bus_spi2_display", ownerKind: "bus" },
        { id: "pin_cs", gpio: 7, label: "CS", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        { id: "pin_dc", gpio: 10, label: "DC", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        // 触发 C3 专属规则：Flash GPIO14、绑带 GPIO9、USB GPIO18、越界 GPIO22
        { id: "pin_flash", gpio: 14, label: "BAD_FLASH", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_strap", gpio: 9, label: "STRAP_9", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_usb", gpio: 18, label: "USB_DM", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        { id: "pin_oor", gpio: 22, label: "OOR_22", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };

    const report = service.analyzePinConflicts(c3Hw);
    expect(report.resolvedChip).toBe("esp32c3");
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM" && d.gpio === 14)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_STRAPPING_PIN" && d.gpio === 9)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_NATIVE_USB_CONFLICT" && d.gpio === 18)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_OUT_OF_RANGE" && d.gpio === 22)).toBe(true);

    // 推荐空闲引脚应落在 ESP32-C3 安全范围内
    const freeGpio = service.suggestFreeGpio(c3Hw);
    expect(freeGpio).not.toBeNull();
    expect(freeGpio!).toBeLessThanOrEqual(21);
  });

  it("ESP32 Classic 规则应拦截 GPIO34~39 仅输入脚输出冲突、GPIO6~11 Flash 脚与不存在脚 24", () => {
    const base = createEsp32S3MotorDemoProject();
    const esp32Proj = service.applyBoardTemplate(base, "board_esp32_devkitv1_wroom32");
    expect(esp32Proj.hardware.board.chip).toBe("esp32");

    const esp32Hw: HardwareModel = {
      board: esp32Proj.hardware.board,
      display: {
        ...esp32Proj.hardware.display,
        spi: {
          busId: "bus_spi2_display",
          freqHz: 20_000_000,
          pins: { mosi: "pin_mosi", sclk: "pin_sclk", cs: "pin_cs", dc: "pin_dc" },
        },
      },
      buses: [
        {
          id: "bus_spi2_display",
          name: "VSPI",
          kind: "SPI",
          host: "VSPI_HOST",
          pinIds: ["pin_mosi", "pin_sclk"],
          params: {},
        },
      ],
      pins: [
        { id: "pin_mosi", gpio: 23, label: "MOSI", mode: "spi", pull: "none", ownerId: "bus_spi2_display", ownerKind: "bus" },
        { id: "pin_sclk", gpio: 18, label: "SCLK", mode: "spi", pull: "none", ownerId: "bus_spi2_display", ownerKind: "bus" },
        { id: "pin_cs", gpio: 5, label: "CS", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        { id: "pin_dc", gpio: 16, label: "DC", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        // GPIO34 仅输入脚用于 output -> 硬冲突
        { id: "pin_inonly_out", gpio: 34, label: "MOTOR_BAD", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        // GPIO35 仅输入脚用于 input 且带 pull-up -> 仅警告无内部上拉，非硬冲突
        { id: "pin_inonly_in", gpio: 35, label: "BTN_IN", mode: "input", pull: "up", ownerId: "p1", ownerKind: "peripheral" },
        // GPIO7 SPI Flash 保留脚
        { id: "pin_flash7", gpio: 7, label: "FLASH_7", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        // GPIO24 在 ESP32 上不存在
        { id: "pin_unavail24", gpio: 24, label: "NO_24", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };

    const report = service.analyzePinConflicts(esp32Hw);
    expect(report.resolvedChip).toBe("esp32");
    expect(report.valid).toBe(false);
    expect(report.hardConflicts.some((d) => d.code === "GPIO_INPUT_ONLY_CONFLICT" && d.gpio === 34)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_INPUT_ONLY_NO_PULL" && d.gpio === 35)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM" && d.gpio === 7)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_UNAVAILABLE_ON_CHIP" && d.gpio === 24)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_STRAPPING_PIN" && d.gpio === 5)).toBe(true);
  });

  it("STM32F407 应支持 PA0~PE15 端口引脚校验、SWD (PA13/PA14) 冲突与非法端口名报错", () => {
    expect(parseStm32PortPin("PB13")).toEqual({ port: "B", pin: 13, gpio: 29, name: "PB13" });
    expect(formatStm32PortPin(29)).toBe("PB13");
    expect(parseStm32PortPin("PZ0")).toBeNull();
    expect(parseStm32PortPin("PA16")).toBeNull();

    const base = createEsp32S3MotorDemoProject();
    const stmProj = service.applyBoardTemplate(base, "board_stm32f407vg_discovery");
    expect(stmProj.hardware.board.chip).toBe("stm32f407");

    const stmHw: HardwareModel = {
      board: stmProj.hardware.board,
      display: {
        ...stmProj.hardware.display,
        spi: {
          busId: "bus_spi1",
          freqHz: 21_000_000,
          pins: { mosi: "pin_pa7", sclk: "pin_pa5", cs: "pin_pa4", dc: "pin_pb0" },
        },
      },
      buses: [
        {
          id: "bus_spi1",
          name: "SPI1",
          kind: "SPI",
          host: "SPI1",
          pinIds: ["pin_pa7", "pin_pa5"],
          params: {},
        },
      ],
      pins: [
        { id: "pin_pa7", gpio: 7, label: "PA7", mode: "spi", pull: "none", ownerId: "bus_spi1", ownerKind: "bus" },
        { id: "pin_pa5", gpio: 5, label: "PA5", mode: "spi", pull: "none", ownerId: "bus_spi1", ownerKind: "bus" },
        { id: "pin_pa4", gpio: 4, label: "PA4", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        { id: "pin_pb0", gpio: 16, label: "PB0", mode: "output", pull: "none", ownerId: "disp", ownerKind: "display" },
        // PA13 (gpio=13) SWD 调试脚冲突
        { id: "pin_swd", gpio: 13, label: "PA13", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
        // 非法端口引脚名 PZ0
        { id: "pin_bad_port", gpio: 1, label: "PZ0", mode: "output", pull: "none", ownerId: "p1", ownerKind: "peripheral" },
      ],
      peripherals: [],
    };

    const report = service.analyzePinConflicts(stmHw);
    expect(report.resolvedChip).toBe("stm32f407");
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_SWD_DEBUG_CONFLICT" && d.gpio === 13)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "STM32_INVALID_PORT_PIN")).toBe(true);

    // Vue 3 面板状态应完整暴露多 MCU 与多屏幕预设
    const { viewModel } = createHardwareConfigPanelState(stmHw, service);
    expect(viewModel.mcuProfiles.length).toBeGreaterThanOrEqual(4);
    expect(viewModel.activeMcuProfile?.chip).toBe("stm32f407");
    expect(viewModel.boardTemplates.some((t) => t.id === "board_stm32f407vg_discovery")).toBe(true);
    expect(viewModel.displayProfiles.some((d) => d.driverIc === "SSD1306")).toBe(true);
  });
});

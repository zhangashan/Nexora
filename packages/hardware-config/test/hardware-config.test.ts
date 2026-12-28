import { access } from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import {
  createHardwareConfigPanelComponent,
  createHardwareConfigPanelState,
  createHardwareConfigService,
  HardwareConfigPanel,
  type BoardTemplate,
} from "../src/index.js";

describe("@nexora/hardware-config", () => {
  const service = createHardwareConfigService();

  it("基准演示工程硬件配置应无任何引脚冲突错误", () => {
    const project = createEsp32S3MotorDemoProject();
    const report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(true);
    expect(report.errorCount).toBe(0);
    expect(report.hardConflicts).toHaveLength(0);
  });

  it("应检测 GPIO 重复分配冲突且不可通过 riskAcknowledged 放行", () => {
    const project = createEsp32S3MotorDemoProject();
    // 将电机控制引脚改为与 LCD_CS 相同的 GPIO10，即使标记 riskAcknowledged 仍为硬冲突
    const motorPin = project.hardware.pins.find((p) => p.id === "pin_motor_ctrl");
    expect(motorPin).toBeDefined();
    motorPin!.gpio = 10;
    motorPin!.riskAcknowledged = true;

    const report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    const dup = report.diagnostics.find((d) => d.code === "GPIO_DUPLICATE_ASSIGNMENT");
    expect(dup).toBeDefined();
    expect(dup?.severity).toBe("error");
    expect(dup?.acknowledgeable).toBe(false);
    expect(report.hardConflicts.some((d) => d.code === "GPIO_DUPLICATE_ASSIGNMENT")).toBe(true);
  });

  it("应检测越界 GPIO 与 ESP32-S3 封装不存在的 GPIO22~25", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.pins.push(
      {
        id: "pin_bad_23",
        gpio: 23,
        label: "INVALID_23",
        mode: "output",
        pull: "none",
        ownerId: "periph_motor_ctrl",
        ownerKind: "peripheral",
      },
      {
        id: "pin_bad_99",
        gpio: 99,
        label: "INVALID_99",
        mode: "output",
        pull: "none",
        ownerId: "periph_motor_ctrl",
        ownerKind: "peripheral",
      }
    );

    const report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_UNAVAILABLE_ON_CHIP" && d.gpio === 23)).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_OUT_OF_RANGE" && d.gpio === 99)).toBe(true);
  });

  it("应检测 ESP32-S3 启动绑带脚 (GPIO0/3/45/46) 并支持风险例外确认", () => {
    const project = createEsp32S3MotorDemoProject();
    const motorPin = project.hardware.pins.find((p) => p.id === "pin_motor_ctrl")!;

    for (const strapGpio of [0, 3, 45, 46]) {
      motorPin.gpio = strapGpio;
      motorPin.riskAcknowledged = false;
      const report = service.analyzePinConflicts(project.hardware);
      const diag = report.diagnostics.find(
        (d) => d.code === "GPIO_STRAPPING_PIN" && d.gpio === strapGpio
      );
      expect(diag).toBeDefined();
      expect(diag?.severity).toBe("warning");
      expect(diag?.acknowledgeable).toBe(true);
      expect(diag?.acknowledged).toBe(false);
    }

    const acked = service.acknowledgePinRisk(project.hardware, "pin_motor_ctrl", true, "硬件外接上拉确认安全");
    const ackedReport = service.analyzePinConflicts(acked);
    expect(ackedReport.acknowledgedExceptions.some((d) => d.code === "GPIO_STRAPPING_PIN")).toBe(true);
  });

  it("应区分 SPI Flash (GPIO26~32) 与 Octal PSRAM (GPIO33~37) 占用脚并支持风险例外", () => {
    const project = createEsp32S3MotorDemoProject();
    const motorPin = project.hardware.pins.find((p) => p.id === "pin_motor_ctrl")!;

    // GPIO28: SPI Flash 保留脚
    motorPin.gpio = 28;
    let report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.unacknowledgedRisks.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM")).toBe(true);

    // 确认风险例外后降级为 warning，valid 变为 true
    const ackedFlash = service.acknowledgePinRisk(project.hardware, "pin_motor_ctrl", true);
    report = service.analyzePinConflicts(ackedFlash);
    expect(report.valid).toBe(true);
    expect(report.acknowledgedExceptions.some((d) => d.code === "GPIO_RESERVED_FLASH_PSRAM")).toBe(true);

    // GPIO35: Octal PSRAM 模式下报错，切换至 Quad/None PSRAM 板卡后放行
    motorPin.gpio = 35;
    motorPin.riskAcknowledged = false;
    report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_RESERVED_OCTAL_PSRAM")).toBe(true);

    const n8Project = service.applyBoardTemplate(project, "board_esp32s3_devkitc1_n8");
    const n8Report = service.analyzePinConflicts(n8Project.hardware);
    expect(n8Report.diagnostics.some((d) => d.code === "GPIO_RESERVED_OCTAL_PSRAM")).toBe(false);
    expect(n8Report.valid).toBe(true);
  });

  it("应检测原生 USB (GPIO19/20) 冲突并在仅 CH343P 串口板卡下释放", () => {
    const project = createEsp32S3MotorDemoProject();
    const motorPin = project.hardware.pins.find((p) => p.id === "pin_motor_ctrl")!;
    motorPin.gpio = 19;

    let report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_NATIVE_USB_CONFLICT")).toBe(true);

    const ch343Project = service.applyBoardTemplate(project, "board_esp32s3_ch343p_industrial");
    report = service.analyzePinConflicts(ch343Project.hardware);
    expect(report.diagnostics.some((d) => d.code === "GPIO_NATIVE_USB_CONFLICT")).toBe(false);
    expect(report.valid).toBe(true);
  });

  it("应检测外设复用、重复总线主机与 ADC 能力不匹配", () => {
    const project = createEsp32S3MotorDemoProject();
    // 1. 重复总线主机 SPI2_HOST
    project.hardware.buses.push({
      id: "bus_spi2_dup",
      name: "重复 SPI2",
      kind: "SPI",
      host: "SPI2_HOST",
      pinIds: [],
      params: {},
    });
    // 2. ADC 模式分配到不支持 ADC 的 GPIO38
    project.hardware.pins.push({
      id: "pin_bad_adc",
      gpio: 38,
      label: "TEMP_ADC",
      mode: "adc",
      pull: "none",
      ownerId: "periph_motor_ctrl",
      ownerKind: "peripheral",
    });
    // 3. 同一 PinId (pin_disp_cs) 被电机外设复用
    project.hardware.peripherals[0].pinIds.push("pin_disp_cs");

    const report = service.analyzePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "BUS_HOST_DUPLICATE")).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "GPIO_MODE_UNSUPPORTED")).toBe(true);
    expect(report.diagnostics.some((d) => d.code === "PIN_MULTIPLEX_CONFLICT")).toBe(true);
  });

  it("ST7789 SPI 屏幕驱动配置不应写死 GPIO，且支持切换横竖屏预设与触摸配置", () => {
    const project = createEsp32S3MotorDemoProject();
    const initialSpi = service.resolveDisplaySpiGpios(project.hardware);
    expect(initialSpi).toMatchObject({
      mosi: 11,
      sclk: 12,
      cs: 10,
      dc: 9,
      rst: 14,
      bl: 21,
      freqHz: 40_000_000,
      byteOrder: "big_endian",
    });

    // 自定义修改屏幕信号引脚与参数
    const updatedHw = service.updateDisplaySpi(project.hardware, {
      freqHz: 26_000_000,
      rotation: 90,
      colorOrder: "BGR",
      byteOrder: "little_endian",
      signalGpios: { mosi: 15, sclk: 16, bl: null },
    });
    const updatedSpi = service.resolveDisplaySpiGpios(updatedHw);
    expect(updatedSpi?.mosi).toBe(15);
    expect(updatedSpi?.sclk).toBe(16);
    expect(updatedSpi?.bl).toBeNull();
    expect(updatedSpi?.backlightMode).toBe("always_on");
    expect(updatedSpi?.byteOrder).toBe("little_endian");
    expect(updatedHw.display.colorOrder).toBe("BGR");

    // 应用横屏预设时保持自定义引脚，同时更新页面分辨率
    const landscapeProj = service.applyDisplayProfile(
      { ...project, hardware: updatedHw },
      "disp_st7789_320x240_spi_2in_landscape"
    );
    expect(landscapeProj.hardware.display.width).toBe(320);
    expect(landscapeProj.hardware.display.height).toBe(240);
    expect(landscapeProj.ui.pages[0].width).toBe(320);
    expect(landscapeProj.ui.pages[0].height).toBe(240);
    expect(service.resolveDisplaySpiGpios(landscapeProj.hardware)?.mosi).toBe(15);

    // 触摸配置更新与解析
    const withTouch = service.updateTouch(updatedHw, {
      enabled: true,
      controller: "CST816S",
      maxTouchPoints: 1,
      swapXY: true,
    });
    const touchPins = service.resolveTouchPins(withTouch);
    expect(touchPins.enabled).toBe(true);
    expect(touchPins.controller).toBe("CST816S");
    expect(touchPins.swapXY).toBe(true);
    // 未配置触摸总线时应检出 TOUCH_BUS_MISSING
    expect(service.analyzePinConflicts(withTouch).diagnostics.some((d) => d.code === "TOUCH_BUS_MISSING")).toBe(true);
  });

  it("支持推荐空闲 GPIO、自定义板级模板与 Vue 3 面板组件导出", async () => {
    const project = createEsp32S3MotorDemoProject();
    const freeGpio = service.suggestFreeGpio(project.hardware);
    expect(freeGpio).not.toBeNull();
    expect(project.hardware.pins.some((p) => p.gpio === freeGpio)).toBe(false);

    const adcGpio = service.suggestFreeGpio(project.hardware, { mode: "adc" });
    expect(adcGpio).not.toBeNull();
    expect(adcGpio!).toBeGreaterThanOrEqual(1);
    expect(adcGpio!).toBeLessThanOrEqual(10);

    const customTpl: BoardTemplate = {
      id: "board_custom_test",
      name: "Custom Test Board",
      vendor: "Test",
      description: "Custom",
      tags: ["test"],
      board: { ...project.hardware.board, boardName: "Custom Test Board", flashSizeMB: 8 },
    };
    service.registerBoardTemplate(customTpl);
    expect(service.listBoardTemplates().some((t) => t.id === "board_custom_test")).toBe(true);

    // 验证 Vue 3 面板状态与渲染工厂
    const { viewModel, actions } = createHardwareConfigPanelState(project.hardware, service);
    expect(viewModel.conflictReport.valid).toBe(true);
    const nextHw = actions.updateDisplayParams({ rotation: 180 });
    expect(nextHw.display.rotation).toBe(180);

    expect(HardwareConfigPanel.name).toBe("HardwareConfigPanel");
    const renderedComp = createHardwareConfigPanelComponent((type, props, children) => ({
      type,
      props,
      children,
    }));
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const ctx = renderedComp.setup(
      { hardware: project.hardware },
      { emit: (event, payload) => emitted.push({ event, payload }) }
    );
    const vnode = renderedComp.render(ctx) as { type: string; props: Record<string, string> };
    expect(vnode.type).toBe("section");
    expect(vnode.props["data-valid"]).toBe("true");

    // 确认 Vue 3 SFC 文件存在
    const sfcPath = path.resolve(
      process.cwd(),
      "packages/hardware-config/src/components/HardwareConfigPanel.vue"
    );
    await expect(access(sfcPath)).resolves.toBeUndefined();
  });
});

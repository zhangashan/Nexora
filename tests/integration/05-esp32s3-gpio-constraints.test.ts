import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import {
  analyzeHardwarePinConflicts,
  createHardwareConfigService,
  setPinRiskAcknowledged,
} from "../../packages/hardware-config/src/index.js";
import { runPreBuildCheck } from "../../packages/toolchain-service/src/index.js";

describe("⑤ ESP32-S3 GPIO 冲突与硬件约束及例外确认", () => {
  it("基准演示工程默认硬件配置无任何错误，编译预检直接放行", () => {
    const project = createEsp32S3MotorDemoProject();
    const hwReport = analyzeHardwarePinConflicts(project.hardware);
    expect(hwReport.valid).toBe(true);
    expect(hwReport.errorCount).toBe(0);

    const precheck = runPreBuildCheck(project);
    expect(precheck.ok).toBe(true);
    expect(precheck.errorCount).toBe(0);
  });

  it("重复分配 GPIO 必须报错且无法通过例外确认放行，编译预检必须拦截", () => {
    const project = createEsp32S3MotorDemoProject();
    project.hardware.pins.push({
      id: "pin_dup_motor",
      gpio: 10,
      label: "DUP_CS",
      mode: "output",
      pull: "none",
      ownerId: "periph_motor_ctrl",
      ownerKind: "peripheral",
      riskAcknowledged: true,
    });

    const report = analyzeHardwarePinConflicts(project.hardware);
    expect(report.valid).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "GPIO_DUPLICATE_ASSIGNMENT")).toBe(true);

    const precheck = runPreBuildCheck(project);
    expect(precheck.ok).toBe(false);
    expect(precheck.errorCount).toBeGreaterThan(0);
  });

  it("应准确识别启动绑带脚、Flash/PSRAM 占用脚、封装缺失脚与原生 USB 脚，并支持风险例外确认", () => {
    const project = createEsp32S3MotorDemoProject();

    project.hardware.pins.push(
      { id: "pin_strap_45", gpio: 45, label: "STRAP_TEST", mode: "output", pull: "none", ownerId: "periph_motor_ctrl", ownerKind: "peripheral" },
      { id: "pin_flash_26", gpio: 26, label: "FLASH_TEST", mode: "output", pull: "none", ownerId: "periph_motor_ctrl", ownerKind: "peripheral" },
      { id: "pin_psram_33", gpio: 33, label: "PSRAM_TEST", mode: "output", pull: "none", ownerId: "periph_motor_ctrl", ownerKind: "peripheral" },
      { id: "pin_usb_19", gpio: 19, label: "USB_DM_TEST", mode: "output", pull: "none", ownerId: "periph_motor_ctrl", ownerKind: "peripheral" },
      { id: "pin_invalid_22", gpio: 22, label: "UNAVAILABLE_22", mode: "output", pull: "none", ownerId: "periph_motor_ctrl", ownerKind: "peripheral" }
    );

    const initial = analyzeHardwarePinConflicts(project.hardware);
    expect(initial.valid).toBe(false);
    const codes = new Set(initial.diagnostics.map((d) => d.code));
    expect(codes.has("GPIO_STRAPPING_PIN")).toBe(true);
    expect(codes.has("GPIO_RESERVED_FLASH_PSRAM")).toBe(true);
    expect(codes.has("GPIO_USB_SERIAL_JTAG_CONFLICT") || codes.has("GPIO_NATIVE_USB_CONFLICT")).toBe(true);
    expect(codes.has("GPIO_UNAVAILABLE_ON_CHIP")).toBe(true);

    project.hardware.pins = project.hardware.pins.filter((p) => p.id !== "pin_invalid_22");
    project.hardware = setPinRiskAcknowledged(project.hardware, "pin_strap_45", true);
    project.hardware = setPinRiskAcknowledged(project.hardware, "pin_flash_26", true);
    project.hardware = setPinRiskAcknowledged(project.hardware, "pin_psram_33", true);
    project.hardware = setPinRiskAcknowledged(project.hardware, "pin_usb_19", true);

    const afterAck = analyzeHardwarePinConflicts(project.hardware);
    expect(afterAck.errorCount).toBe(0);
    expect(afterAck.warningCount).toBeGreaterThan(0);

    const hwService = createHardwareConfigService();
    const freeGpio = hwService.suggestFreeGpio(project.hardware);
    expect(typeof freeGpio).toBe("number");
    expect([10, 11, 12, 5]).not.toContain(freeGpio);
  });
});

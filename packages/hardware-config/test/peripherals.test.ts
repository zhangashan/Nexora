import { expect, it } from "vitest";
import { createEsp32S3MotorDemoProject } from "@nexora/core-model";
import { analyzeHardwarePinConflicts, checkPeripheralConfig, createRelayPeripheral, getPwmConfig, isRelayPeripheral } from "../src/index.js";

const hw = () => {
  const h: any = createEsp32S3MotorDemoProject().hardware;
  h.pins.push({ id: "pin_r", gpio: 4, label: "r", mode: "output", pull: "none", ownerId: "periph_r", ownerKind: "peripheral" });
  return h;
};

it("继电器外设可加入硬件模型并通过冲突检查", () => {
  const h = hw();
  const r = createRelayPeripheral("periph_r" as any, "继电器", "pin_r" as any, { activeHigh: false });
  h.peripherals.push(r);
  expect(isRelayPeripheral(r)).toBe(true);
  expect(analyzeHardwarePinConflicts(h).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  h.pins.at(-1).mode = "input";
  expect(analyzeHardwarePinConflicts(h).diagnostics.map((d) => d.code)).toContain("RELAY_PIN_MODE");
});

it("PWM 默认 5000 Hz，同一定时器频率不一致报冲突", () => {
  const h = hw();
  expect(getPwmConfig(h, "pin_r" as any)).toEqual({ freqHz: 5000, resolutionBits: 10 });
  h.buses.push({ id: "b1", name: "b1", kind: "PWM", host: "LEDC_LOW_SPEED_MODE", pinIds: ["pin_r"], params: { freqHz: 1000, timer: 0 } });
  expect(getPwmConfig(h, "pin_r" as any).freqHz).toBe(1000);
  h.buses.push({ id: "b2", name: "b2", kind: "PWM", host: "LEDC_LOW_SPEED_MODE", pinIds: [], params: { freqHz: 2000, timer: 0 } });
  expect(checkPeripheralConfig(h).map((d) => d.code)).toEqual(["PWM_TIMER_CONFLICT"]);
});

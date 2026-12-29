import type { HardwareModel, PeripheralConfig, PeripheralId, PeripheralKind, PinId, ProjectDiagnostic } from "@nexora/core-model";

/** core-model 的 PeripheralKind 尚未加入 relay，这里先扩展。 */
export type HardwarePeripheralKind = PeripheralKind | "relay";
export type HardwarePeripheral = Omit<PeripheralConfig, "kind"> & { kind: HardwarePeripheralKind };

export const DEFAULT_PWM_FREQ_HZ = 5000;
export const DEFAULT_PWM_RESOLUTION_BITS = 10;
export const MAX_PWM_FREQ_HZ = 40000;

export function createRelayPeripheral(id: PeripheralId, name: string, pinId: PinId, opts: { activeHigh?: boolean; defaultState?: boolean } = {}): PeripheralConfig {
  const relay: HardwarePeripheral = { id, name, kind: "relay", pinIds: [pinId], config: { activeHigh: opts.activeHigh ?? true, defaultState: opts.defaultState ?? false } };
  return relay as PeripheralConfig;
}

export function isRelayPeripheral(p: { kind: string }): boolean {
  return p.kind === "relay";
}

function rawPwm(hw: HardwareModel, pinId: PinId) {
  const bus = hw.buses.find((b) => b.kind === "PWM" && b.pinIds.includes(pinId));
  const per = hw.peripherals.find((p) => p.pinIds[0] === pinId);
  return {
    freqHz: bus?.params.freqHz ?? per?.config.freqHz ?? DEFAULT_PWM_FREQ_HZ,
    resolutionBits: bus?.params.resolutionBits ?? per?.config.resolutionBits ?? DEFAULT_PWM_RESOLUTION_BITS,
    timer: bus?.params.timer ?? per?.config.timer,
  };
}

/** 引脚的 PWM 频率与分辨率：PWM 总线 params 优先，其次外设 config，默认 5000 Hz / 10 bit。 */
export function getPwmConfig(hw: HardwareModel, pinId: PinId): { freqHz: number; resolutionBits: number } {
  const r = rawPwm(hw, pinId);
  return { freqHz: Number(r.freqHz), resolutionBits: Number(r.resolutionBits) };
}

/** 传感器驱动 ID（peripheral.config.driver）及可测量量，与 block-catalog 一致。 */
export const SENSOR_DRIVER_METRICS: Readonly<Record<string, readonly string[]>> = {
  dht11: ["temperature", "humidity"],
  dht22: ["temperature", "humidity"],
  ds18b20: ["temperature"],
};

/** 校验继电器引脚、传感器驱动与 PWM 定时器配置。 */
export function checkPeripheralConfig(hw: HardwareModel): ProjectDiagnostic[] {
  const out: ProjectDiagnostic[] = [];
  const err = (code: string, message: string, targetId: string, targetKind: string, path: string) =>
    out.push({ code, severity: "error", message, targetId, targetKind, path });
  const pin = (id: unknown) => hw.pins.find((p) => p.id === id);

  for (const p of hw.peripherals) {
    const path = `hardware.peripherals[${p.id}]`;
    if (isRelayPeripheral(p)) {
      const main = pin(p.pinIds[0]);
      if (p.pinIds.length !== 1) err("RELAY_PIN_COUNT", `继电器 "${p.name}" 需要且只能配置 1 个引脚`, p.id, "peripheral", path + ".pinIds");
      else if (main && main.mode !== "output" && main.mode !== "input_output") err("RELAY_PIN_MODE", `继电器 "${p.name}" 的引脚必须是输出模式`, p.id, "peripheral", path + ".pinIds");
    }
    if (p.kind === "sensor" && p.config.driver !== undefined && !Object.prototype.hasOwnProperty.call(SENSOR_DRIVER_METRICS, String(p.config.driver))) {
      out.push({ code: "SENSOR_DRIVER_UNKNOWN", severity: "warning", message: `传感器 "${p.name}" 的驱动 "${p.config.driver}" 不在首批支持列表（${Object.keys(SENSOR_DRIVER_METRICS).join("/")}）`, targetId: p.id, targetKind: "peripheral", path: path + ".config.driver" });
    }
    if (p.kind === "motor" && p.config.directionPinId !== undefined) {
      const d = pin(p.config.directionPinId);
      if (!d || (d.mode !== "output" && d.mode !== "input_output")) err("MOTOR_DIR_PIN_INVALID", `电机 "${p.name}" 的方向引脚不存在或不是输出模式`, p.id, "peripheral", path + ".config.directionPinId");
    }
  }

  const timers = new Map<string, { key: string; owner: string }>();
  const check = (cfg: Record<string, unknown>, id: string, kind: string, path: string, name: string) => {
    const f = Number(cfg.freqHz ?? DEFAULT_PWM_FREQ_HZ);
    const b = Number(cfg.resolutionBits ?? DEFAULT_PWM_RESOLUTION_BITS);
    if (!Number.isFinite(f) || f < 1 || f > MAX_PWM_FREQ_HZ) err("PWM_FREQ_INVALID", `"${name}" 的 PWM 频率 ${cfg.freqHz} Hz 超出范围 (1~40000 Hz)`, id, kind, path + ".freqHz");
    if (!Number.isInteger(b) || b < 1 || b > 14) err("PWM_RESOLUTION_INVALID", `"${name}" 的 PWM 分辨率 ${cfg.resolutionBits} 超出范围 (1~14 bit)`, id, kind, path + ".resolutionBits");
    if (cfg.timer === undefined) return;
    const t = String(cfg.timer);
    const key = f + "/" + b;
    const prev = timers.get(t);
    if (!prev) timers.set(t, { key, owner: name });
    else if (prev.key !== key) err("PWM_TIMER_CONFLICT", `"${name}" 与 "${prev.owner}" 共用 PWM 定时器 ${t}，但频率或分辨率不一致`, id, kind, path + ".timer");
  };
  for (const b of hw.buses) if (b.kind === "PWM") check(b.params, b.id, "bus", `hardware.buses[${b.id}].params`, b.name);
  for (const p of hw.peripherals) {
    if (pin(p.pinIds[0])?.mode === "pwm" && (p.config.freqHz !== undefined || p.config.resolutionBits !== undefined || p.config.timer !== undefined))
      check(p.config, p.id, "peripheral", `hardware.peripherals[${p.id}].config`, p.name);
  }
  return out;
}

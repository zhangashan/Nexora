/** 已确认的生成与运行语义常量（见 questions.ts）。 */
export const IR_SEMANTICS = {
  pwm: { defaultFreqHz: 5000, defaultResolutionBits: 10, configLevel: "ledc_timer" },
  numeric: { defaultType: "float32", divByZero: 0, modSign: "divisor", equality: "==", int32Overflow: "wrap_unsigned" },
  string: { encoding: "utf-8", maxBytes: 128, truncate: "char_boundary", lengthUnit: "char", caseSensitive: true },
  scheduler: { onRetrigger: "ignore", maxConcurrentScripts: 8, minTimerMs: 10, pollMs: 10, stopScopes: ["all", "this script"] },
  sensor: {
    driverKey: "driver",
    drivers: [
      { id: "dht11", metrics: ["temperature", "humidity"] },
      { id: "dht22", metrics: ["temperature", "humidity"] },
      { id: "ds18b20", metrics: ["temperature"] },
    ],
    chipTemp: true,
    onFailure: "keep_last_log_once",
  },
  serial: { logChannel: "stdout", newline: "\r\n", maxLineBytes: 128 },
  cApi: { pattern: "nexora_<domain>_<action>", widgetSymbolExample: "NX_W_btn_start", internalIds: "enum" },
  /** 推迟支持的 op 及目标阶段 */
  deferred: { "event.emit_wait": "P2" },
} as const;

/** 待架构确认的建议字段（Q14），尚不可依赖。 */
export const PROPOSED_FALLBACK_PIN_FIELD = "hardware.input.touch.fallbackPinId";

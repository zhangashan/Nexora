/** codegen 支持的 IR 语句操作。op 名与参数名只取自 packages/block-catalog 的 IR_OPS。 */
export const SUPPORTED_IR_OPS: Readonly<Record<string, string>> = {
  "ctrl.if": "condition, thenChildren, elseChildren?",
  "ctrl.repeat": "times, body?",
  "ctrl.forever": "body?",
  "ctrl.repeat_until": "condition, body?",
  "ctrl.wait_until": "condition",
  "ctrl.delay_ms": "ms",
  "ctrl.break": "",
  "ctrl.stop": "scope",
  "var.set": "varId, value",
  "var.change": "varId, delta",
  "ui.set_text": "widgetId, text",
  "ui.set_value": "widgetId, value",
  "ui.set_visible": "widgetId, visible",
  "ui.set_enabled": "widgetId, enabled",
  "ui.set_style": "widgetId, property, value",
  "ui.navigate": "pageId",
  "config.display_spi": "（配置积木，运行期忽略）",
  "gpio.write": "pinId, level",
  "gpio.toggle": "pinId",
  "pwm.set_duty": "pinId, dutyPercent",
  "device.led": "periphId, on",
  "device.relay": "periphId, closed",
  "device.motor_power": "periphId, on",
  "device.motor": "periphId, speed, direction",
  "device.buzzer": "periphId, freqHz, durationMs",
  "device.servo": "periphId, angle",
  "device.backlight": "brightness",
  "timer.reset": "",
  "log.print": "text",
  "log.print_var": "varId",
  "event.emit": "message",
  "event.emit_wait": "message",
  "raw_c": "rawCode",
};

/** 以 { $expr: irNodeId } 形式嵌入参数的表达式操作。 */
export const SUPPORTED_IR_EXPRS: readonly string[] = [
  "var.get", "expr.add", "expr.sub", "expr.mul", "expr.div", "expr.mod", "expr.random",
  "expr.gt", "expr.lt", "expr.eq", "expr.and", "expr.or", "expr.not",
  "expr.concat", "expr.length", "expr.round", "expr.math",
  "gpio.read", "adc.read", "ui.get_value", "ui.is_page", "timer.millis",
];

export function isSupportedIrOp(op: string): boolean {
  return Object.prototype.hasOwnProperty.call(SUPPORTED_IR_OPS, op);
}

/** 不接受 {$expr} 的编译期常量参数（对应 block-catalog 中 expr: false）。 */
export const CONST_IR_PARAMS: Readonly<Record<string, readonly string[]>> = {
  "event.emit": ["message"],
  "event.emit_wait": ["message"],
  "ui.set_text": ["widgetId"],
  "ui.get_value": ["widgetId"],
  "ui.set_value": ["widgetId"],
  "ui.set_style": ["widgetId","property"],
  "ui.set_visible": ["widgetId"],
  "ui.set_enabled": ["widgetId"],
  "ui.navigate": ["pageId"],
  "ui.is_page": ["pageId"],
  "gpio.write": ["pinId"],
  "gpio.read": ["pinId"],
  "gpio.toggle": ["pinId"],
  "adc.read": ["pinId","unit"],
  "pwm.set_duty": ["pinId"],
  "device.led": ["periphId"],
  "device.buzzer": ["periphId"],
  "device.servo": ["periphId"],
  "device.motor_power": ["periphId"],
  "device.motor": ["periphId","direction"],
  "device.relay": ["periphId"],
  "log.print_var": ["varId"],
  "ctrl.stop": ["scope"],
  "expr.math": ["func"],
  "var.get": ["varId"],
  "var.set": ["varId"],
  "var.change": ["varId"],
  "raw_c": ["rawCode"],
};

/** 首批传感器驱动（peripheral.config.driver）。ID 与 block-catalog 一致，固件驱动尚未实现。 */
export const SENSOR_DRIVERS: Readonly<Record<string, readonly string[]>> = {
  dht11: ["temperature", "humidity"],
  dht22: ["temperature", "humidity"],
  ds18b20: ["temperature"],
};

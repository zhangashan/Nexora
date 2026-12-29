/**
 * Nexora 示例外设插件：DHT22 温湿度传感器 + 单路继电器联动控制
 */

export const pluginId = "nexora.sample.dht-relay";

export const defaultWiring = {
  dhtDataPin: 4,
  relayPin: 5,
  activeHigh: true,
};

export function generateCSetup({ dhtDataPin = 4, relayPin = 5 } = {}) {
  return [
    "// DHT22 & Relay peripheral setup (nexora.sample.dht-relay)",
    `gpio_reset_pin((gpio_num_t)${dhtDataPin});`,
    `gpio_set_direction((gpio_num_t)${dhtDataPin}, GPIO_MODE_INPUT_OUTPUT_OD);`,
    `gpio_reset_pin((gpio_num_t)${relayPin});`,
    `gpio_set_direction((gpio_num_t)${relayPin}, GPIO_MODE_OUTPUT);`,
    `gpio_set_level((gpio_num_t)${relayPin}, 0);`,
  ].join("\n");
}

export function generateCReadTemp(pin = defaultWiring.dhtDataPin) {
  return `nexora_dht22_read_temp(${Number(pin)})`;
}

export function generateCReadHumidity(pin = defaultWiring.dhtDataPin) {
  return `nexora_dht22_read_humidity(${Number(pin)})`;
}

export function generateCSetRelay(pin = defaultWiring.relayPin, on = true) {
  const level = on ? 1 : 0;
  return `gpio_set_level((gpio_num_t)${Number(pin)}, ${level});`;
}

export function generateCAutoControl({
  dhtDataPin = defaultWiring.dhtDataPin,
  relayPin = defaultWiring.relayPin,
  thresholdC = 28,
} = {}) {
  return `gpio_set_level((gpio_num_t)${Number(relayPin)}, nexora_dht22_read_temp(${Number(dhtDataPin)}) > ${Number(thresholdC)} ? 1 : 0);`;
}

export default {
  pluginId,
  defaultWiring,
  generateCSetup,
  generateCReadTemp,
  generateCReadHumidity,
  generateCSetRelay,
  generateCAutoControl,
};

export type {
  BoardConfig,
  BusConfig,
  DisplayConfig,
  HardwareConfigService,
  HardwareModel,
  PeripheralConfig,
  PinAssignment,
  TouchConfig,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/hardware-config" as const;

export * from "./esp32s3.js";
export * from "./display.js";
export * from "./conflictEngine.js";
export * from "./service.js";
export * from "./panel.js";

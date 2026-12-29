export type {
  DeviceDescriptor,
  DeviceService,
  SerialPortLeaseOwner,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/device-service" as const;

export * from "./transport.js";
export * from "./identifier.js";
export * from "./deviceManager.js";
export * from "./serialMonitor.js";
export * from "./serialLock.js";

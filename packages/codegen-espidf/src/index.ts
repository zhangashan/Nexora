export type {
  EspIdfCodeGenerator,
  GeneratedCodeOutput,
  GeneratedManifest,
  NexoraProject,
} from "@nexora/core-model";

export const PACKAGE_NAME = "@nexora/codegen-espidf" as const;

export * from "./utils.js";
export * from "./bspEmitter.js";
export * from "./uiEmitter.js";
export * from "./logicEmitter.js";
export * from "./assetsAndDebugEmitter.js";
export * from "./projectFilesEmitter.js";
export * from "./stm32HalEmitter.js";
export * from "./toolchainLock.js";
export * from "./irOps.js";
export * from "./normalize.js";
export * from "./runtimeSources.js";
export * from "./generator.js";
export * from "./legacyImport.js";
export { emitDriversComponent, NEXORA_DRIVERS_SOURCES } from "./driverSources.js";

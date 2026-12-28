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
export * from "./generator.js";

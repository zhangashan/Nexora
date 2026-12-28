import type { DesignSystemTokens } from "@nexora/core-model";

export type { DesignSystemTokens };

export const PACKAGE_NAME = "@nexora/design-system" as const;

export * from "./tokens.js";
export * from "./cssVars.js";
export * from "./icons.js";
export * from "./components.js";

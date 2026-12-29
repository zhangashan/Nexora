import type { HostRegistrar, ToolchainHostService } from "@nexora/contracts";

/** toolchain 域占位。负责人：Nexora-代码生成与构建烧录工程师。 */
export function register(host: HostRegistrar): void {
  const impl: Partial<ToolchainHostService> = {};
  host.provide("toolchain", impl);
}

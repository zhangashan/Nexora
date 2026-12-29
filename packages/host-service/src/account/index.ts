import type { HostRegistrar, AccountHostService } from "@nexora/contracts";

/** account 域占位。负责人：Nexora-架构与项目模型工程师。 */
export function register(host: HostRegistrar): void {
  const impl: Partial<AccountHostService> = {};
  host.provide("account", impl);
}

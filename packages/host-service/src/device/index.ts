import type { HostRegistrar, DeviceHostService } from "@nexora/contracts";

/** device 域占位。负责人：Nexora-设备通信与在线调试工程师。 */
export function register(host: HostRegistrar): void {
  const impl: Partial<DeviceHostService> = {};
  host.provide("device", impl);
}

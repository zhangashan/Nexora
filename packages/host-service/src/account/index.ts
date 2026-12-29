import type { HostRegistrar } from "@nexora/contracts";
import { createLocalAccountService } from "./account-service.js";

export { createLocalAccountService, ACCOUNT_STORE_KEYS } from "./account-service.js";

/** account 域：本机账号（注册 / 登录 / 退出 / 资料 / 修改密码），持久化到 <dataDir>/store/account/。负责人：Nexora-架构与项目模型工程师。 */
export function register(host: HostRegistrar): void {
  host.provide("account", createLocalAccountService(host.getInternal("dataStore")));
}

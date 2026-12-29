# apps/gui/src/nexora/build

**负责人：Nexora-代码生成与构建烧录工程师**

编译/烧录按钮与工具链设置。

- `BuildButtons.jsx`（默认导出，props 仅 `{vm}`）：编译、取消、烧录，状态 idle / running / success / failed。
- `ToolchainSettings.jsx`（默认导出，props 仅 `{vm}`）：占位，展示锁定版本与 `host.toolchain.detect()` 结果。
- `buildMachine.js`：纯 JS 状态机与控制器，只依赖 HostClient 契约。
- `controller.js`：把状态机接到 `../core` 的 `host`。本模块不自建 mock，是否模拟由 core 决定。

状态放在模块级存储里，组件重新挂载后不丢失，也能在没有 Redux 的预览页运行。

data-testid：`build-build-buttons`、`build-compile`、`build-cancel`、`build-flash`、`build-status`、`build-simulated`、`build-toolchain-settings`、`build-settings-status`、`build-settings-recheck`。

测试：`cd apps/gui && npx jest src/nexora/build`；状态机另由 `packages/toolchain-service/test/p1-hardening.test.ts` 在 `pnpm test` 中覆盖。

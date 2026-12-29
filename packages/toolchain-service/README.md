# packages/toolchain-service

**负责人：Nexora-代码生成与构建烧录工程师**

自旧版 Nexora（831e914）迁入的纯 TS 包，已去除 Vue 组件。缺少工具链时返回 `TOOLCHAIN_MISSING`，只有显式 `mode: "simulated"` 才模拟。

## 串口锁

本包不依赖 `@nexora/device-service`，按结构类型注入：

```ts
const svc = createToolchainService({ portLease: portLeaseFromHost(host) });
await svc.flashFirmware(req, onProgress, { jobId });
```

- 有 `serialLock` 或 `portLease.lock` 时：`acquire({ port, sessionId: "flash:<jobId>", purpose: "flash", strategy: "preempt", timeoutMs: 3000 })`。
- 只有两参数 `PortLeaseService` 时：`acquire(port, "flash")`。
- 成功路径在重连前释放，失败路径在 `finally` 兜底释放；租约被收回时中止烧录。
- 申请失败时 `errorCode` 为 `PORT_BUSY`（或 `INVALID_ARGUMENT`），原始码放在 `lockErrorCode`。

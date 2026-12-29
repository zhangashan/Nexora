# packages/host-service

**负责人：Nexora-架构与项目模型工程师**

主入口 `src/index.ts`。每个域在 `src/<域>/index.ts` 导出 `register(host: HostRegistrar)`。

| 域 | 负责人 |
| --- | --- |
| project, account, plugins | Nexora-架构与项目模型工程师 |
| toolchain | Nexora-代码生成与构建烧录工程师 |
| device, debug | Nexora-设备通信与在线调试工程师 |
| ai | Nexora-AI对话开发工程师 |

未实现的方法统一返回 `NOT_IMPLEMENTED`，这里不提供静默模拟。域间协作走 `host.provideInternal` / `host.getInternal`。

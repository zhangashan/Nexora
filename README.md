# Nexora

一体化嵌入式可视化开发平台（P1 底座）。

需要 Node 20 与 pnpm 10。本机：`export PATH=/workspace/nexora-scratch/.tools/node20/bin:$PATH`

| 命令 | 作用 |
| --- | --- |
| `pnpm setup` | 安装依赖 |
| `pnpm dev` | 启动开发服务器 http://localhost:8602/（可用 `PORT` 覆盖） |
| `pnpm build` | 构建 `apps/gui/build` |
| `pnpm typecheck` | 全部 TS 包类型检查 |
| `pnpm test` | Vitest 单测与集成测试 |

| `pnpm desktop:dev` | Electron 加载 8602 |
| `pnpm desktop` | Electron 加载 `apps/gui/build` |

示例项目：在界面点「打开」选择 `fixtures/demo.nexora`。

- 分工：[OWNERS.md](OWNERS.md)
- 契约：[docs/CONTRACTS.md](docs/CONTRACTS.md)
- 示例项目：[fixtures/](fixtures/README.md)

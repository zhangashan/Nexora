# apps/desktop

**负责人：Nexora-架构与项目模型工程师**

- 开发：先在根目录 `pnpm dev`，再 `pnpm --filter @nexora/desktop dev`（加载 8602）。
- 生产：先 `pnpm build`，再 `pnpm --filter @nexora/desktop start`（通过 `app://nexora/` 加载 `apps/gui/build`）。
- 冒烟：`NEXORA_SMOKE=1 xvfb-run -a pnpm --filter @nexora/desktop start`。
- `legacy/security.ts` 为旧版参考代码，不参与编译。

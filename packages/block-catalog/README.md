# packages/block-catalog

**负责人：Nexora-图形化与代码互通工程师**

积木的唯一清单与 IR 操作表，浏览器安全。契约见 `packages/contracts/src/blocks.ts`。

- 清单文档：[BLOCKS.md](BLOCKS.md)
- 主要导出：`blockCatalog`、`BLOCK_SPECS`、`IR_OPS`、`CATEGORIES`、`getIrOp`、`listByCategory`、`OPEN_QUESTIONS`、`IR_SEMANTICS`、`validateIrExprs`、`LEGACY_OP_ALIASES`、`FIRST_BATCH_IR_OPS`
- 修改 `src/` 后执行 `pnpm --filter @nexora/block-catalog gen`，同步 `BLOCKS.md`。GUI 通过 `@nexora/block-catalog` 直接引用。

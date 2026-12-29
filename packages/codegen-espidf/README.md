# packages/codegen-espidf

**负责人：Nexora-代码生成与构建烧录工程师**

自旧版 Nexora（831e914）迁入的纯 TS 包，已去除 Vue 组件。

缺口与 IR 支持情况见 `docs/codegen-gap.md`。调用方必须检查返回的 `diagnostics`：存在 `severity: "error"` 时不得继续编译。

只接受 `packages/block-catalog` 的 op。旧 op 由 `importLegacyIr()` 映射；在正式导入器落地前，生成入口默认先执行这一步（`legacyImport: false` 关闭）。

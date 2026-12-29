# apps/gui/src/nexora/settings

**负责人：Nexora-架构与项目模型工程师**

设置页，承载 AiSettings、ToolchainSettings。

- `SettingsModal.jsx`（默认导出，props 仅 `{vm}`）

依赖从 `../core` 获取；交互元素加 `data-testid="settings-<名称>"`。详见 `docs/CONTRACTS.md`。

# apps/gui/src/nexora/code-mode

**负责人：Nexora-图形化与代码互通工程师**

C 代码模式。

- `CodeModeButton.jsx`（默认导出，props 仅 `{vm}`）：挂在顶栏右侧账号左边，调用 core 的 `toggleCodeMode`。
- `CodeModeView.jsx`（默认导出，props 仅 `{vm}`）：挂在编辑区 `code` 视图。P1 为只读占位，逻辑代码仅为示意。

交互元素 `data-testid="code-mode-<名称>"`。

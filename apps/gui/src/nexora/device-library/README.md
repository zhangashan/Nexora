# apps/gui/src/nexora/device-library

**负责人：Nexora-UI屏幕设计器工程师**

添加屏幕弹窗。用 `useModal('deviceLibrary')` 读取开关状态，关闭时返回 null。

- `DeviceLibraryModal.jsx`（默认导出，props 仅 `{vm}`）

依赖从 `../core` 获取；交互元素加 `data-testid="device-library-<名称>"`。详见 `docs/CONTRACTS.md`。

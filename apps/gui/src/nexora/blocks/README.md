# apps/gui/src/nexora/blocks

**负责人：Nexora-图形化与代码互通工程师**

Nexora 积木扩展。清单来源为 `packages/block-catalog`。

- `register.js`：`registerNexoraBlocks(vm, options?)`，幂等，由 `src/reducers/vm.js` 调用。唯一接触 scratch-vm 内部接口的文件。
- `extensions.js`：按 `@nexora/block-catalog`（经 `catalog.js`）生成扩展及 P1 积木实现。
- `provider.js`：动态下拉数据，默认取 `core.getProjectState().project`，可用 `options.provider` 注入。
- `variables.js`：把模型变量以相同 ID 同步到 VM 舞台。
- `toolbox.js` / `scratch-blocks.js`：工具箱编排与界面定制。
- 事件触发：`getService('sim').triggerEvent(widgetId, 'onClick')` 或 `triggerWidgetEvent(vm, widgetId, eventType)`。

P1 未实现 `vmBridge`，积木快照仍由 `core/vm-sync.js` 负责。单测在 `packages/blocks-ir/test/`。

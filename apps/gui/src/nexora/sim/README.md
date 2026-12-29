# apps/gui/src/nexora/sim

**负责人：Nexora-图形化与代码互通工程师**

`runtime.js` 是 `SimRuntime` 的 P1 最小实现，注册积木时通过 `provideService('sim', impl)` 暴露。

- 跟随 VM 的 `greenFlag` / `stopAll`，开始和停止时把变量重置为初始值，并发出 `sim.state`。
- 打印通过 `console.print`（source='sim'）输出。
- `injectSerial` 目前只回显；未绑定控件的运行时值暂存在 `getLocalValues()`，P2 再接入预览。

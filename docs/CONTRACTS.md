# Nexora 跨模块契约（初版 v0.1）

类型以 `packages/contracts/src/` 为准。变更先通知项目经理和调用方，由架构负责人修改。

| 文件 | 内容 |
| --- | --- |
| common.ts | 错误码、诊断 |
| model.ts / patch.ts | schema 2.0 草案、.nexora 布局、补丁 |
| gui.ts | 挂载点、core API、bus 事件 |
| blocks.ts | 积木目录、blocks-ir、VmBridge、SimRuntime |
| host.ts | HostClient、传输层、host-service 注册 |
| project / toolchain / device / debug / ai / account / plugins.ts | 各服务域 |
| mock.ts | mock HostClient |
| archive.ts | .nexora 编解码、空白项目、事件派生 |
| patchEngine.ts | 补丁执行、预览、撤销历史、widgetOverrides 工具 |

## 1. 挂载点

| 挂载文件（默认导出） | 挂载位置 | 负责人 |
| --- | --- | --- |
| `src/nexora/ai/AiChatTab.jsx`、`ai/AiSettings.jsx` | AI 标签页；设置页 | AI |
| `src/nexora/designer/ScreenDesigner.jsx` | 屏幕标签页 | UI |
| `src/nexora/stage/NexoraStage.jsx`、`stage/StageControls.jsx` | 舞台 | UI |
| `src/nexora/device-library/DeviceLibraryModal.jsx` | 全局弹窗层 | UI |
| `src/nexora/code-mode/CodeModeButton.jsx`、`CodeModeView.jsx` | 顶栏右侧；编辑区 | 图形化 |
| `src/nexora/blocks/register.js`（导出 `registerNexoraBlocks(vm)`） | `src/reducers/vm.js` | 图形化 |
| `src/nexora/build/BuildButtons.jsx`、`build/ToolchainSettings.jsx` | 顶栏；设置页 | 构建 |
| `src/nexora/console/ConsolePanel.jsx`、`console/DeviceStatus.jsx` | 右下；顶栏 | 设备 |
| `packages/host-service/src/<域>/index.ts`（导出 `register(host)`） | host-service 主入口 | 各域负责人 |

挂载组件统一只接收 `{vm}`，其余依赖从 `src/nexora/core/` 的公共 API 获取：`useProject`、`dispatchPatch`、`host`、`bus`、`openModal`、`navigateTo`、`registerUndo`。


- 组件默认导出，props 只有 `{vm}`。不要改文件名和导出方式。
- 交互元素加 `data-testid="<模块>-<名称>"`。
- 每个模块维护 `messages.js`（`{'zh-cn': {...}, en: {...}}`，键前缀 `nexora.<模块>.`）和 `reducer.js`，由 `core/modules.js` 汇总。
- 遵守上游 ESLint：`cd apps/gui && npx eslint src/nexora/<模块> --ext .js,.jsx`。
- 挂载点已全部接入主布局。各面板常驻挂载，切换标签不卸载；容器是有确定尺寸的纵向 flex，根元素用 `flex: 1; min-height: 0` 或 `height: 100%`，不要写死 min-height。`/nexora-preview.html` 仍可单独预览。
- 舞台由 `shell/StageFrame.jsx` 承载（480×360，可切换大小和全屏），未使用上游 stage-wrapper。
- `AiSettings`、`ToolchainSettings` 在设置弹窗中，可用 `openModal('settings', {section: 'ai' | 'toolchain'})` 打开。
- 模块 reducer 位于 `state.scratchGui.nexora['<模块>']`；文案用 `useT()` 或 react-intl 读取。

## 2. core 公共 API（`import {...} from '../core'`）

| API | 说明 |
| --- | --- |
| `useProject(s => s.project)` | 订阅状态：`project, dirty, revision, canUndo, canRedo, activePageId, selectedWidgetIds`。不要直接修改返回值 |
| `getProjectState()` / `subscribeProject(fn)` | 组件外读取 |
| `dispatchPatch(actions \| patch, options?)` | 原子应用，返回 `{applied, patchId, errors, diagnostics, appliedActionCount}`，见第 8 节 |
| `previewPatch(project, patch, options?)` | 试运行，返回 `{ok, errors, diagnostics, diff, project}` |
| `setActivePage(id)` / `setSelection(ids)` | 设计器与舞台共享的当前页和选区 |
| `host` | HostClient |
| `bus.on(e, fn)` / `bus.emit(e, p)` | 前端事件 |
| `openModal(name, params)` / `closeModal(name)` / `useModal(name)` | 弹窗：deviceLibrary、login、settings、toolchainWizard、newVariable |
| `navigateTo('blocks' \| {view, ...})` | 视图 blocks / screen / ai / code，或 `{view:'console', tab}` |
| `registerUndo(view, handler)`、`undo()`、`redo()` | 按视图路由撤销，未注册时走补丁栈 |
| `undoPatch()` / `redoPatch()` | 绕过视图路由，直接操作补丁栈 |
| `toggleCodeMode()` / `getCurrentView()` | 代码模式往返 |
| `await flushBlocks()` | 编译、AI 请求前同步积木快照 |
| `t(id)` / `useT()` | 文案 |
| `provideService(key, impl)` / `getService(key)` | `vmBridge`、`sim`，未提供时返回 null，调用方需判空 |

内部标签索引：blocks=0、screen=1、ai=2、code=3。

默认由 `core/vm-sync.js` 同步积木（防抖 300ms）。若注册 `vmBridge`，`flush` 与 `load` 由它接管，并需自行把快照写回（`setBlocksSnapshot(vmProject, markDirty)`）。启动时 `ensureBlocksLoaded()` 直接把当前项目载入 VM。VM 只有一个 Stage 目标，它同时是编辑目标，全部积木放在 `targets[0]`。积木页默认撤销：最近一次变更是补丁时走补丁栈，否则走 Blockly 工作区；可用 `registerUndo('blocks', h)` 覆盖。

bus 事件：`project.loaded`、`project.changed`、`nav.changed`、`modal.changed`、`console.print`（模拟打印 source='sim'）、`sim.state`。

`ScreenRenderer` 是共享组件而非挂载点，props 为 `{page, values, widgetOverrides, scale, mode, onWidgetEvent}`，见第 10 节。

## 3. 项目模型

`NexoraProjectV2` 在旧 `NexoraProject` 上增量修改：

- `logic.blocks = {format:'scratch3', vmProject}` 取代 `logic.blockly`；`logic.events` 由帽子积木派生并带 `blockId`；新增 `logic.sync`。
- 绑定增加 `transform`、`fallback`；屏幕接口增加 `I2C`，颜色格式增加 `MONO`。
- 新增动作 `logic.insert_script / replace_script / remove_script`、`ui.set_binding`、`hardware.upsert_bus`；移除手工事件动作和 `logic.set_blockly_state`。
- 变量 ID 即 VM 舞台变量 ID。
- `generated`、`debug.session` 只在内存中，不进 `.nexora`。密钥、Token、账号、聊天记录不进项目。

`packages/core-model` 的旧模型与校验仍是 1.0，旧服务需要适配才能消费 2.0 模型。

`.nexora` 读写：`encodeNexora(project)` / `decodeNexora(bytes)`，校验 manifest 中的 sha256，拒绝非法路径、符号链接和超限归档。未被模型字段承载的文件保存在 `project.extraFiles`（base64），保存时原样写回。页面 ID 须匹配 `page_[A-Za-z0-9_-]+`。

## 4. HostClient

调用形如 `await host.toolchain.build({project})`、`host.ai.profiles.list()`、`host.debug.jtag.start({})`。每个方法最多一个对象参数。失败抛 `HostError {code, message, diagnostics}`。

| 域 | 方法 | 事件 |
| --- | --- | --- |
| project | open, save, saveAs, listRecent, importLegacy, exportFirmwareProject | — |
| toolchain | detect, install, generate, build, cancel, flash | toolchain.log / progress / done |
| device | list, open, close, write, setSignals | device.data / changed |
| debug | connect, disconnect, sync, watch, jtag.* | debug.event |
| ai | profiles.list/save/remove, setKey, hasKey, deleteKey, test, chat, abort | ai.chunk / done |
| account | login, register, logout, current, updateProfile, changePassword | — |
| plugins | list, install, enable, disable, remove | — |

- install/build/flash 立即返回 `{jobId}`，chat 返回 `{requestId}`。**先订阅事件再发起调用。**
- 项目用服务端签发的 `handleId` 引用，渲染进程不传任意路径。
- 串口二进制用 base64。AI 密钥只写不读。AI 只返回 `proposedPatch`。
- `host.simulated === true` 时界面须标明「模拟」。

## 5. mock

`createMockHostClient({stepMs, sampleProject, toolchainAvailable, failJobs, devices, aiConfigured})`，从 `@nexora/contracts` 导入。默认构建（`pnpm dev` / `pnpm build`）使用 mock；`?mock=0` 关闭，`NODE_ENV=production` 构建默认关闭、`?mock=1` 开启。Electron 下项目域走 IPC。mock 只用于开发和测试，产品路径禁止静默回退。

## 6. host-service

`src/<域>/index.ts` 导出 `register(host: HostRegistrar)`，调用 `host.provide(域, impl)` 和 `host.emit(事件, 载荷)`。未实现的方法返回 `NOT_IMPLEMENTED`。域间用 `provideInternal/getInternal`（`fileDialog`、`portLease`、`secretStore`、`dataStore`）。后三者在各域注册前由 `src/internal.ts` 提供默认实现，域可覆盖。

传输：IPC 通道 `nexora:host:invoke` / `nexora:host:event`；HTTP 走 local-agent。两者都只放行 `HOST_METHODS` 白名单。

## 7. 前端引用 TS 包

`import {...} from '@nexora/<包名>'`（或 `@nexora/<包名>/browser`）。可用：contracts、core-model、local-agent、ui-designer、asset-manager、hardware-config、block-catalog、blocks-ir、ir-sync、code-editor、ai-assistant、live-debug。

`scripts/build-contracts.mjs` 优先取 `src/browser.ts`，否则取 `src/index.ts`，输出 `lib/browser.js`。`pnpm dev` 会监听并自动重建。`node:crypto` 仅提供 sha256 替身，`child_process` 调用会抛错；其他 `node:*` 依赖请通过新增 `src/browser.ts` 排除。各包独立打包，跨包不要依赖 `instanceof` 或模块单例。

## 8. 补丁、预览与撤销

实现：`packages/contracts/src/patchEngine.ts`。`SUPPORTED_ACTIONS` 列出全部 `ModelActionV2`，映射表由类型检查保证不遗漏。

```ts
previewPatch(project: NexoraProjectV2, patch: PatchInput, options?: {actionIds?: string[]}):
  {ok, errors: string[], diagnostics: Diagnostic[], diff: PatchDiffItem[], project: NexoraProjectV2 | null}
dispatchPatch(patch: PatchInput, options?: {actionIds?: string[], expectedRevision?: number}): DispatchResult
```

- `previewPatch` 不修改入参，可直接作为 AI 调度器的 `dryRunPatch`。遇到第一个错误即停止；`diagnostics[].path` 为 actionId。
- `PatchDiffItem`：`{actionId, index, type, kind: 'add'|'update'|'remove', targetId, summary, before, after, requiresConfirmation}`。
- 局部应用：actionId 为 `"a<原下标>"`。传 `{actionIds}`，或自行过滤成数组再传。子集仍按原顺序原子执行，依赖缺失则整体失败。
- `expectedRevision` 与当前 revision 不同时拒绝。读取上下文前先 `await flushBlocks()`。
- 一次 `dispatchPatch` 产生一条撤销记录（上限 100）。AI 页的 `undo()`/`redo()` 走补丁栈；在其他视图撤销 AI 补丁请用 `undoPatch()`/`redoPatch()`。
- 脚本动作写入 `targets[0].blocks`，随后由 `vm-sync` 重新载入 VM。

### 用户代码

`ProjectPatchV2` 允许 `user.upsert_custom_code_node {node}` 和 `user.remove_custom_code_node {codeNodeId}`。

`user.customNodes: CustomCodeNode[]`：`{id, name, filePath, language: 'c'|'cpp'|'h', exportedSymbols, content?, preserveOnSync, description?}`。

- `filePath` 相对 `user/`（如 `src/motor.c`）。入参可带 `user/` 前缀，应用时去掉。拒绝绝对路径、`..`、`generated/`、`custom-nodes.json` 和不同 ID 的同路径。
- 入参可省略 `name`（默认文件名）、`exportedSymbols`（默认 `[]`）、`preserveOnSync`（默认 true）。更新时省略 `content` 则保留原内容。
- 落盘：源码在 `user/<filePath>`，元数据在 `user/custom-nodes.json`。
- 覆盖或删除已有代码时 `requiresConfirmation=true`，由界面二次确认。

## 9. 串口独占锁（portLease）

来源：`packages/device-service/SERIAL_LOCK_CONTRACT.md`。类型在 `packages/contracts/src/device.ts`，实现为 `@nexora/device-service` 的 `SerialPortLock`。锁只做协调，不打开串口。

`host.getInternal("portLease")` 返回 `PortLeaseService`。旧的 `acquire(port, owner)` / `ownerOf(port)` 保留；新代码使用 `lock`：

```ts
const {lock} = host.getInternal("portLease");
const lease = await lock!.acquire({port, sessionId: `flash:${jobId}`, purpose: "flash", strategy: "preempt", timeoutMs: 3000});
try { /* esptool */ } finally { await lease.release(); }
```

- purpose：`monitor | flash | debug | build`（`live_debug` 归一为 `debug`）。strategy：`fail`（默认）`| wait | preempt`。`timeoutMs` 默认 5000。
- `SerialLockService`：`acquire, release, forceRelease, ownerOf, isLocked, isHeldBy, snapshot, waitingCount, onPreemptRequested, onChanged`。
- `SerialLockLease`：`release()`（幂等）、`isHeld()`、`onRevoked(fn)`。
- 错误 `code`：`PORT_BUSY | LOCK_TIMEOUT | PREEMPT_DENIED | INVALID_ARGUMENT | ABORTED`，附 `holder`。对外统一映射为 `PORT_BUSY`。
- host-service 外（如 toolchain-service）直接用 `getSharedSerialPortLock()`，与默认 portLease 是同一实例。

规则：

1. 同一 `sessionId` 重复申请同一端口是幂等的，`refCount` 加一；引用计数归零才真正释放。
2. `fail`：被其他会话占用时立即抛 `PORT_BUSY`。
3. `wait`：按 FIFO 排队，前一个释放后交给队首；超时抛 `LOCK_TIMEOUT`。
4. `preempt`：先通过 `onPreemptRequested` 通知当前占用者主动让出（事件含 `deadline`）。占用者应停止使用串口、关闭句柄并 `release()`。
   超时后，若占用者用途在 `preemptiblePurposes`（默认仅 `monitor`）内，则强制收回，占用者收到 `onRevoked({reason: "preempted"})`；否则抛 `PREEMPT_DENIED`。
   烧录、构建、调试进行中不会被强制打断。
5. 只有持有会话可以 `release`；被抢占后旧租约的 `release()` 是空操作，不会误释放新占用者。
6. 推荐用法：
   - 监视器：`acquire({port, sessionId: "monitor:<id>", purpose: "monitor"})`，并订阅 `onPreemptRequested`，收到后关闭串口并释放。
   - 烧录：`acquire({port, sessionId: "flash:<jobId>", purpose: "flash", strategy: "preempt", timeoutMs: 3000})`，结束后 `lease.release()`，监视器据此自动重连。
   - 构建本身不打开串口；仅当构建步骤需要访问串口时用 `purpose: "build"`。

## 10. 模拟运行与舞台

- 绿旗/停止调用 `getService('sim').start()/stop()`。未提供 sim 时 `core/sim.js` 兜底为 `vm.greenFlag()/stopAll()`。
- 运行中点击控件：`onWidgetEvent(widgetId, 'onClick')` → `sim.triggerEvent(widgetId, 'onClick')`。
- `RuntimeValues` 只放变量。未绑定控件属性的运行时结果放 `SimState.widgetOverrides: Record<widgetId, Partial<props>>`，同名传给 `ScreenRenderer`。优先级：绑定变量值 > widgetOverrides > `widget.props`。不写回项目。
- 过渡：`widgetOverrides` 缺省时，底座用 `toWidgetOverrides(sim.getLocalValues())` 转换（键 `"<widgetId>.<prop>"`）。
- 底座向 `NexoraStage` 传 `StageRuntimeProps {values, widgetOverrides, onWidgetEvent}`。NexoraStage 支持后在默认导出上设 `acceptsRuntimeProps = true`；在此之前运行期间由 `shell/SimStage.jsx` 直接渲染 `ScreenRenderer`。

派生事件（`deriveEvents`）：

| 积木 | eventType | 字段 |
| --- | --- | --- |
| `event_whenflagclicked` | onBoot | system |
| `nxevent_whenWidgetEvent` / `whenPageEvent` | EVENT | widget / page，sourceId |
| `nxtimer_every` | onTimer | intervalMs |
| `nxtimer_once` | onTimer | intervalMs（延时）、oneShot=true |
| `nxgpio_whenEdge` | onGpioEdge | pin，sourceId，edge |
| `nxserial_whenLine` | onUartReceive | system，busId |

## 11. AI 接入与存储

- 前端可以 `import ... from '@nexora/ai-assistant'`，用于工具定义、调度、解析和校验。**真实模型调用和密钥一律走 `host.ai`**，渲染进程不直接请求模型服务。
- `secretStore`：Electron 用 safeStorage 加密后存 `<userData>/secrets.enc.json`。系统加密不可用、独立运行 host-service 或 mock 时只存内存（`persistent=false`）。
- 非敏感数据用 `host.getInternal("dataStore")`，位于 `<dataDir>/store/`：
  - AI Profile：`DATA_STORE_KEYS.aiProfiles` → `store/ai/profiles.json`
  - AI 会话：`DATA_STORE_KEYS.aiSessions(projectId)` → `store/ai/sessions/<projectId>.json`
- 浏览器 mock 下 Profile 与会话只存内存。以上内容都不进 `.nexora`。

## 12. P2 待办

- 「建立一个变量」接管进项目模型。
- 空白项目添加 GPIO 引脚的入口。
- 用 `vmBridge` 替代 `core/vm-sync.js`。

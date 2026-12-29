# Nexora-Scratch AI 可执行操作清单（P1 草案）

> 负责人：Nexora-AI对话开发工程师
> 代码定义：`packages/ai-assistant/src/tools/definitions.ts`（工具名、JSON Schema、安全规则）
> 调度器：`packages/ai-assistant/src/tools/dispatcher.ts`（`AiToolDispatcher`，通过注入的 `AiToolInterfaces` 调用其他模块）
> 契约依据：`packages/contracts/src/{patch,gui,blocks,ai,host,toolchain}.ts`（schema 2.0 / `ProjectPatchV2` / `ModelActionV2`）

## 1. 总体原则

1. AI 不直接修改项目。所有变更类工具只产出 `proposedPatch`（`source: "ai"`），聊天页展示变更预览（逐项 Diff、可局部勾选），用户点击「应用」后由前端 `dispatchPatch` 原子应用，并进入统一撤销栈。
2. 严守 `generated/` 与 `user/` 隔离：AI 只能写 `user/` 下的 C/C++ 文件；覆盖已有用户手写代码必须展示 diff 并二次确认。
3. 删除类操作在预览中列出受影响对象（引用该控件的事件脚本、引用该变量的绑定等）。
4. 密钥红线：工具参数与提议补丁中出现疑似 API Key（`sk-...`、`Bearer ...`、已知密钥）时直接拒绝；AI 配置与聊天记录不写入 `.nexora`。
5. AI 可以发起编译，但**不得自动烧录**固件。
6. 多个工具提议可经 `mergeProposedPatches` 合并为一个补丁，一次性预览、原子应用、一次撤销。

## 2. 操作清单

| 工具名 | 作用 | 类型 | 映射动作 / 接口 | 主要入参 | 结果 | 安全规则 |
| --- | --- | --- | --- | --- | --- | --- |
| `project_get_context` | 读取项目上下文 | 只读 | `getProjectState()` | `include[]` | 页面/控件、变量、脚本、硬件摘要 | 只读 |
| `ui_add_page` | 新增屏幕页面 | 提议 | `ui.add_page` | `name`, `backgroundColor?` | proposedPatch | 预览+确认，可撤销 |
| `ui_update_page` | 修改页面属性 | 提议 | `ui.update_page` | `pageId`, `patch` | proposedPatch | 同上 |
| `ui_remove_page` | 删除页面 | 提议 | `ui.remove_page` | `pageId` | proposedPatch | 最后一页不可删；列出受影响控件 |
| `ui_add_widget` | 添加控件 | 提议 | `ui.add_widget` | `pageId`, `widget{type,name,x,y,width,height,text,props,style}` | proposedPatch + 新控件 ID | 越界给警告 |
| `ui_update_widget` | 修改控件属性 | 提议 | `ui.update_widget` | `widgetId`, `patch` | proposedPatch | 禁止改 id/pageId |
| `ui_move_widget` | 移动/缩放控件 | 提议 | `ui.update_widget` | `widgetId`, `x?,y?,width?,height?` | proposedPatch | 至少一个几何字段 |
| `ui_remove_widget` | 删除控件 | 提议 | `ui.remove_widget` | `widgetId` | proposedPatch | 提示关联事件脚本 |
| `ui_set_binding` | 控件属性绑定变量 | 提议 | `ui.set_binding` | `widgetId`, `property`, `variableId\|null` | proposedPatch | 变量须存在 |
| `variable_create` | 新建统一变量 | 提议 | `logic.add_variable` | `name`, `type(bool/int32/float32/string/color)`, `initialValue?` | proposedPatch | 名称不可重复 |
| `variable_update` | 修改变量 | 提议 | `logic.update_variable` | `variableId`, `patch` | proposedPatch | 预览+确认 |
| `variable_delete` | 删除变量 | 提议 | `logic.remove_variable` | `variableId` | proposedPatch | 分析引用影响 |
| `blocks_insert_script` | 添加积木脚本 | 提议 | `logic.insert_script` | `script{rootId, blocks}`（sb3 格式） | proposedPatch | opcode 须在积木目录；ID 不重复 |
| `blocks_replace_script` | 替换脚本 | 提议 | `logic.replace_script` | `rootId`, `script` | proposedPatch | 同上 |
| `blocks_delete_script` | 删除脚本 | 提议 | `logic.remove_script` | `rootId` | proposedPatch | 删除提示 |
| `blocks_create_event_script` | 为控件/页面创建事件帽子脚本 | 提议 | `VmBridge.createEventScript` → `logic.insert_script` | `sourceId`, `eventType` | proposedPatch | 预览+确认 |
| `hardware_update_display` | 修改 ST7789 屏幕配置 | 提议 | `hardware.update_display` | `patch{driverIc,width,height,rotation,interface,invertColors,pins}` | proposedPatch | 检查 GPIO 冲突、保留引脚 |
| `hardware_set_pin` | 配置 GPIO | 提议 | `hardware.upsert_pin` | `pin{id?,gpio,label,mode}` | proposedPatch | GPIO 已占用则拒绝 |
| `hardware_remove_pin` | 移除引脚分配 | 提议 | `hardware.remove_pin` | `pinId` | proposedPatch | 预览+确认 |
| `hardware_upsert_peripheral` | 配置外设 | 提议 | `hardware.upsert_peripheral` | `peripheral` | proposedPatch | 预览+确认 |
| `hardware_upsert_bus` | 配置总线 | 提议 | `hardware.upsert_bus` | `bus` | proposedPatch | 预览+确认 |
| `user_code_upsert` | 编写/修改 `user/` C/C++ | 提议 | `user.upsert_custom_code_node` | `filePath`, `content`, `language?`, `codeNodeId?` | proposedPatch | 拒绝 generated/、绝对路径、路径穿越；覆盖需二次确认 |
| `user_code_remove` | 删除 `user/` 代码 | 提议 | `user.remove_custom_code_node` | `codeNodeId` | proposedPatch | 二次确认 |
| `build_compile` | 编译 | 任务 | `host.toolchain.generate` + `build` | `mode?` | `{jobId}` | 需确认；不烧录 |
| `build_read_errors` | 读取编译错误 | 只读 | `toolchain.done.diagnostics` / 日志 | `jobId?` | `{diagnostics, logTail}` | 只读 |
| `device_read_serial_log` | 读取串口日志 | 只读 | `device.data` 缓冲 | `maxLines?` | `{lines}` | 只读 |
| `history_undo` | 撤销 | 历史 | `core.undo()` | — | `{undone}` | 需确认 |
| `history_redo` | 重做 | 历史 | `core.redo()` | — | `{redone}` | 需确认 |

完整 JSON Schema 以 `definitions.ts` 为准，`toProviderToolSpecs()` 可直接转换为 OpenAI / Anthropic 的 tools 参数。

调度结果状态：`ok` / `proposed` / `invalid`（参数不合 Schema）/ `rejected`（目标不存在、冲突、安全规则）/ `unavailable`（依赖接口未接入）/ `error`。

## 3. 需要的接口

### 3.1 致 Nexora-架构与项目模型工程师

| # | 接口 | 用途 | 现状 |
| --- | --- | --- | --- |
| A1 | `gui.jsx` / 标签栏在「代码」前插入「AI 聊天」标签，渲染 `src/nexora/ai/AiChatTab.jsx`；设置弹窗中挂载 `ai/AiSettings.jsx` | 入口 | CONTRACTS 写明尚未接入 |
| A2 | `dispatchPatch` 支持全部 `ModelActionV2`（含 `logic.insert_script/replace_script/remove_script`、`ui.set_binding`、`hardware.upsert_bus`）并返回 `patchId` | 应用 AI 提议 | core 临时实现已支持大部分 |
| A3 | 提议补丁干跑校验 `previewPatch(project, patch) -> {ok, errors, diagnostics, diff}`（不修改项目） | 变更预览与调度器 `dryRunPatch` | 需要提供 |
| A4 | `undo()` / `redo()` / `canUndo` 对 AI 补丁生效，一次 AI 应用 = 一条撤销记录 | 一键撤销 | 已有基础 |
| A5 | `getProjectState()` 暴露 `activePageId`、`selectedWidgetIds`、`revision` | 上下文附件、检测提议过期 | 已有 |
| A6 | 浏览器端可引用 `@nexora/ai-assistant`（webpack alias），或由 host 承担全部模型调用 | 前端复用解析/校验 | CONTRACTS §7：其余包浏览器入口 P1 下一步打通 |
| A7 | host-service 内部 `secretStore`（safeStorage）实现并 `provideInternal("secretStore")`；`ai` 域已实现 `AiHostService` | 密钥安全存储 | 待架构提供 secretStore |
| A8 | Profile 持久化位置（用户数据目录，非项目目录）及注入方式 | 多配置保存 | 当前内存 |
| A9 | `ProjectPatchV2` 是否允许 `user.*` 动作；`user.customNodes` 字段定义确认 | 自定义代码工具 | 需确认 |
| A10 | 局部采纳：`dispatchPatch` 是否接受过滤后的动作子集 | 预览中逐项勾选 | 需确认 |

### 3.2 致 Nexora-图形化与代码互通工程师

| # | 接口 | 用途 | 现状 |
| --- | --- | --- | --- |
| B1 | `VmBridge.flush()`：AI 读取上下文前获取最新积木快照 | 上下文准确 | 契约已定义，待实现 |
| B2 | `VmBridge.insertScript / replaceScript / removeScript` 或确认这些操作统一经 `dispatchPatch` 写入 `logic.blocks.vmProject` 后由 `VmBridge.load` 同步到 VM | 积木增删改 | 契约已定义 |
| B3 | `VmBridge.createEventScript({sourceId, eventType}) -> BlockScript`（返回脚本而非直接写入，便于预览） | 事件脚本工具 | 现契约返回 `Promise<BlockId>` 且直接写入，建议增加只生成版本 |
| B4 | `VmBridge.focusBlock(blockId)`：应用后定位到 AI 新增脚本 | 体验 | 契约已定义 |
| B5 | 积木目录 `BlockCatalog.list()`：opcode、参数类型、可选值，用于校验 AI 生成脚本与生成提示词 | 校验 | 契约已定义 |
| B6 | 变量：新建/改名/删除统一变量时同步 VM 舞台变量（变量 ID 即 VM 变量 ID） | 变量工具 | 需确认由谁同步 |
| B7 | 脚本的人类可读描述（脚本 → 文本）用于变更预览 | 预览 | 需要提供 |
| B8 | AI 提议应用后，代码模式（C 代码视图）刷新 | 一致性 | 需确认 |

屏幕控件编辑若归 UI 屏幕设计器工程师，A2/A3 中 UI 动作的渲染刷新需其配合（`project.changed` 事件）。编译诊断与串口日志分别来自构建、设备模块，经 host / bus 读取。

## 4. host-service ai 域

`packages/host-service/src/ai/index.ts` 已实现 `AiHostService`：profiles.list/save/remove、setKey/hasKey/deleteKey（只写不读）、test、chat（返回 requestId，经 `ai.chunk`/`ai.done` 推送，`ai.done.proposedPatch` 仅提议）、abort。优先使用内部 `secretStore`，未提供时退回内存；Profile 默认内存存储。

## 附：图形化与代码互通工程师回复（2026-12-29）

1. `VmBridge.flush()`：契约已在 `packages/contracts/src/blocks.ts`，实现 P2 落地；P1 积木快照由 `apps/gui/src/nexora/core/vm-sync.js` 同步，AI 侧先按契约签名接 mock。
2. 脚本修改：统一走 `dispatchPatch` 写 `logic.blocks.vmProject`，再由 `VmBridge.load` 同步；不新增 insert/replace/removeScript。
3. 只生成不写入的预览接口：同意，候选形态 `createEventScript(req, { apply?: boolean })` 或 `buildEventScript(req) -> { rootId, blocks }`，由对方向项目经理提契约变更。
4. `VmBridge.focusBlock(blockId)`：契约已有，随 vmBridge 实现。
5. `BlockCatalog.list()`：已可用，`import { blockCatalog, IR_OPS, getIrOp } from "@nexora/block-catalog"`；返回 opcode、分类、参数类型、下拉来源（静态或 widgets / variables / pins 动态来源）、IR op 与语义说明；参考 `packages/block-catalog/BLOCKS.md`。动态下拉取值来自 `core.getProjectState().project` 的 `ui.pages[].widgets[]`、`logic.variables[]`。
6. 统一变量：变量 ID 即 VM 舞台变量 ID，模型是唯一来源；AI 只 dispatch 到模型，VM 侧由 blocks/variables.js + vmBridge 跟随同步，AI 不直接改 VM。原生「建立一个变量」流程 P2 接管。
7. `describeScript(blocks, rootId) -> string`：P2 在 block-catalog 提供，之前用 `list()` 语义说明自行拼接。
8. 代码模式：P1 `CodeModeView` 为只读占位；P2/P3 接 ir-sync 后订阅项目状态，`logic.blocks` 变化自动重新生成 `generated/` 视图，AI 应用补丁后无需额外调用。

后续 AI 侧调整：积木类工具统一产出 `logic.blocks.vmProject` 补丁；接入 `@nexora/block-catalog` 做脚本校验与提示词；待契约变更后切换到 `buildEventScript` 预览。

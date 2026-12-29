# 文件归属

### 8.1 协作规则

1. 每个文件只有一个负责人。需要改别人的文件时，向负责人提需求，由负责人修改。
2. 跨模块接口写在 `packages/contracts/`，按域拆成单独文件。接口变更先通知项目经理和调用方。
3. 根 `package.json`、锁文件、`apps/gui/package.json`、`apps/gui/webpack.config.js` 只由架构负责人修改。
4. 各模块自带文案文件 `src/nexora/<模块>/messages.js` 和 reducer，由底座汇总，避免共改一个大文件。
5. 可交互元素加 `data-testid="<模块>-<名称>"`，供 E2E 使用。

### 8.2 共享文件与挂载点

`src/components/gui/gui.jsx`、`src/containers/gui.jsx`、`src/components/menu-bar/menu-bar.jsx`、`src/reducers/gui.js`、`src/reducers/vm.js`、`src/reducers/editor-tab.js`、`src/reducers/modals.js` **唯一负责人是架构工程师**。架构在 P1 开工时一次性接好下表挂载点并放占位组件，随后把占位文件的所有权移交对应负责人。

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

## 各负责人范围

### 8.3 Nexora-架构与项目模型工程师

- **负责范围**：仓库根配置与 `scripts/`；`apps/desktop/`、`apps/agent/`；`packages/{contracts,core-model,host-service,local-agent}/`（`host-service/src/{toolchain,device,debug,ai}` 除外）；`apps/gui/src/nexora/{core,shell,account,settings,plugins,brand}/`；`apps/gui/` 中除下文明确划给他人以外的全部上游文件。

### 8.4 Nexora-UI屏幕设计器工程师

- **负责范围**：`apps/gui/src/nexora/{designer,screen-render,stage,device-library,assets}/`；`src/components/stage-wrapper/`、`src/components/stage-header/`、`src/containers/stage-wrapper.jsx`、`stage-header.jsx`、`controls.jsx`；`packages/ui-designer/`、`packages/asset-manager/`。

### 8.5 Nexora-图形化与代码互通工程师

- **负责范围**：`apps/gui/src/nexora/{blocks,sim,code-mode}/`；`src/lib/make-toolbox-xml.js`、`src/lib/blocks.js`、`src/lib/define-dynamic-block.js`、`src/containers/blocks.jsx`、`src/containers/custom-procedures.jsx`、`src/components/custom-procedures/`、`src/components/blocks/`；`packages/{block-catalog,blocks-ir,ir-sync,code-editor}/`。

### 8.6 Nexora-代码生成与构建烧录工程师

- **负责范围**：`packages/{codegen-espidf,toolchain-service,hardware-config}/`；`packages/host-service/src/toolchain/`；`apps/gui/src/nexora/build/`；`firmware/`（`nexora_debug_agent` 及其适配层除外）；`toolchain.lock.json`。

### 8.7 Nexora-设备通信与在线调试工程师

- **负责范围**：`packages/{device-service,live-debug}/`；`packages/host-service/src/{device,debug}/`；`apps/gui/src/nexora/{console,debug}/`；`firmware/components/nexora_debug_agent/`、`firmware/components/nexora_debug_port/`。

### 8.8 Nexora-AI对话开发工程师

- **负责范围**：`packages/ai-assistant/`；`packages/host-service/src/ai/`；`apps/gui/src/nexora/ai/`。

### 8.9 Nexora-测试与集成验收工程师

- **负责范围**：`tests/`、`docs/acceptance/`、`apps/gui/test/`。不直接改业务代码，缺陷退回负责人。各模块单测由模块负责人自己写。

- `fixtures/`、`templates/`、`docs/`（`docs/acceptance/`、`docs/codegen-gap.md` 除外）归 Nexora-架构与项目模型工程师。
- `docs/codegen-gap.md` 归 Nexora-代码生成与构建烧录工程师。

各 bot 不执行 `git commit / checkout / reset / stash / clean`，由项目经理统一提交。新增依赖找架构负责人安装。

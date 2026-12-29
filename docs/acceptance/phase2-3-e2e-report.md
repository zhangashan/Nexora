# Nexora 第二、三阶段 E2E 质量验收报告

## 1. 验收概况与测试环境

| 项目 | 详情 |
| --- | --- |
| 验收时间 | 2026-12-29 23:27 (UTC+8) |
| 工作目录 / 分支 | `/workspace/nexora-p4-e2e` / `feat/p4-e2e-regression` |
| 基线 Commit | `07d4400` (`feat(v2): integrate phase 2/3 branches, route desktop and local-agent host services, compile blocks via blocks-ir, update docs`) |
| 被测对象 | 生产构建 `apps/gui/build`（通过 `pnpm build` 新鲜构建，`127.0.0.1:18602` 静态托管） |
| 运行环境 | Linux (Node v24.24.0 / pnpm 10.34.10 / Playwright 1.66.1 / 无头 `/usr/bin/google-chrome`) |
| 覆盖分辨率 | `1440×900` 与 `1280×720` |
| 回归耗时 | 297.9s（4 workers 并发） |

### 1.1 总计统计（精确实跑数据）

| 指标 | 1440×900 | 1280×720 | 合计 |
| --- | ---: | ---: | ---: |
| 总用例数 | 80 | 80 | **160** |
| 通过（Passed） | **57** | **56** | **113** |
| 失败（Failed） | **0** | **1** | **1** |
| 跳过（Skipped，原 P1 遗留 `test.fixme`） | 23 | 23 | **46** |
| 波动（Flaky） | 0 | 0 | **0** |

> 基线核验说明：本次未修改任何业务源码，仅更新/新增 `tests/e2e/` 与本报告。`1440×900` 下全部 57 条活动用例 100% 通过；`1280×720` 下捕获 1 个真实布局缺陷（见第 4 节 BUG-01）。

---

## 2. 按文件与分辨率的逐项通过统计

| 测试文件 | 1440×900 (通过/失败/跳过) | 1280×720 (通过/失败/跳过) | 说明 |
| --- | :---: | :---: | --- |
| `tests/e2e/specs/00-smoke.spec.ts` | 5 / 0 / 0 | 5 / 0 / 0 | 首屏加载、顶栏、舞台、控制台、品牌基础冒烟 |
| `tests/e2e/specs/01-topbar-codemode-account.spec.ts` | 12 / 0 / 6 | 12 / 0 / 6 | 顶栏、文件菜单、代码模式入口、账号下拉、设置弹窗 |
| `tests/e2e/specs/02-screen-device-stage-ai.spec.ts` | 15 / 0 / 9 | 15 / 0 / 9 | 屏幕页、设备添加页、舞台预览、AI 对话基础（已同步适配 P3 AI `data-role` 与 `?mock=1`） |
| `tests/e2e/specs/03-blocks-console-build.spec.ts` | 11 / 0 / 8 | 11 / 0 / 8 | 积木工具箱、串口/编译/下载/调试面板、编译按钮（已同步适配 P3 显式 `simulation` 模式切换） |
| `tests/e2e/specs/05-brand-network-scan.spec.ts` | 3 / 0 / 0 | 3 / 0 / 0 | 品牌扫描、无 Scratch 小猫资源、0 非 localhost 外部请求 |
| `tests/e2e/specs/06-phase2-ui-widgets-bindings-blocks.spec.ts`（新增） | **4 / 0 / 0** | **3 / 1 / 0** | 第二阶段：10 类控件、变量绑定、页面管理与按钮切页联动、14 分类与 81 MCU 积木 |
| `tests/e2e/specs/07-phase3-account-codemode-serial-ai-health.spec.ts`（新增） | **7 / 0 / 0** | **7 / 0 / 0** | 第三阶段：本机账号全流程、C 代码模式、串口/WebSerial/模拟、AI 闭环、P4 占位摸底、0 报错 |
| **合计** | **57 / 0 / 23** | **56 / 1 / 23** | **113 通过 / 1 失败 / 46 跳过（总计 160）** |

---

## 3. 第二、三阶段核心功能验收矩阵

| # | 功能模块 | 对应 E2E 用例 | 验收结论 | 验证要点 |
| --- | --- | --- | --- | --- |
| 1 | **10 类控件添加与属性编辑** | `P2-01` | ✅ 全链路通过（双分辨率） | `label / button / rect / bar / led / slider / switch / gauge / image / chart` 全部 10 类均可添加、选中，属性面板类型与文本/开关/适应模式/图表类型编辑即时生效，右侧 `stage-nexora-stage` 控件数与文本实时同步 |
| 2 | **变量与控件绑定** | `P2-02` | ✅ 全链路通过（双分辨率） | 积木页「建立一个变量」创建「温度」-> 自动同步到项目模型 -> 屏幕设计器文本控件绑定 `text` 到「温度」（`read` + `{value}°C`）-> `designer-binding-item-text` 展示正确 -> 移除绑定后恢复空状态 |
| 3 | **按钮切页与舞台预览联动** | `P2-03` | ✅ 全链路通过（双分辨率） | 页面新建/复制/删除正常；为第 1 页按钮配置 `navigatePageId` 指向第 2 页 -> 启动模拟（`shell-sim-start`）-> 点击舞台按钮后 `stage-nexora-stage[data-page-id]` 立即切换到第 2 页 -> 停止模拟（`shell-sim-stop`）恢复第 1 页 |
| 4 | **全部 MCU 积木分类与 81 个积木** | `P2-04` | ⚠️ 1440×900 通过 / 1280×720 失败（见 BUG-01） | 14 个分类顺序（事件/屏幕/屏幕配置/引脚/传感器/模块控制/定时/串口/总线/网络/控制/运算/变量/自制积木）完整且无运动/外观/声音/侦测；`1440×900` 下逐分类飞出区真实 MCU 积木渲染及全部扩展积木核验通过 |
| 5 | **右上角本机账号系统** | `P3-01` | ✅ 全链路通过（双分辨率） | 未登录态 -> 注册 -> 顶栏显示昵称 -> 资料修改并刷新页面持久化 -> 安全页锁屏（`account-unlock-dialog`）与密码解锁 -> 退出登录 -> 重新登录全链路通过 |
| 6 | **C 代码模式与生成源码** | `P3-02` | ✅ 全链路通过（双分辨率） | `generated/` 分组展示生成的 `main/app_main.c` 且严格只读（无 textarea）、重新生成按钮正常；`user/` 自定义 C 文件可编辑、保存并退出重进后持久化 |
| 7 | **串口 / WebSerial 与显式模拟** | `P3-03`, `R7-03` | ✅ 全链路通过（双分辨率） | 支持 `host / webserial / simulation` 三模式显式切换；`webserial` 显示「授权串口」入口且无模拟徽章；`simulation` 显式标注「模拟模式」徽章并支持连接、文本/HEX 发送、清空、断开 |
| 8 | **AI 对话面板交互** | `P3-04a`, `P3-04b`, `R9-03` | ✅ 全链路通过（双分辨率） | 生产无模型配置时发送明确弹出 `ai-chat-error` 引导，不伪造回复，上下文 chip 与新建对话正常；`?mock=1` 下完整走通流式回复 -> `ai-proposal-card` -> `ai-apply-patch`（舞台控件 +1）-> `ai-undo-patch`（控件还原）闭环 |
| 9 | **0 console.error / pageerror** | `P3-06` | ✅ 全链路通过（双分辨率） | 在 `/?agent=0` 下遍历代码/屏幕/AI 页签、设备库、代码模式、设置全部 5 个分组、控制台全部 4 个页签，`console.error` 为 0、`pageerror` 为 0 |

### 3.1 第四阶段模块现状摸底

| 第四阶段模块 | 当前前端实现状态 | 后端包现状 | E2E 结论 |
| --- | --- | --- | --- |
| 资源抽屉（`AssetsDrawer.jsx`） | **占位组件**，仅在 `core/Preview.jsx` 中引用，尚未挂载到主壳层 | `packages/asset-manager` 已有预算/色深/字体子集化实现 | 待第四阶段补齐主界面入口与交互 |
| 插件管理（`PluginsPanel.jsx`） | **占位组件**，已挂载于「设置 -> 插件」（`settings-nav-plugins`），展示空态文案 | `packages/host-service/src/plugins` 当前为空注册占位 | `P3-05` 冒烟渲染通过，待第四阶段补齐安装/启停 |
| 在线调试（`DebugPanel.jsx`） | **占位组件**，已挂载于「控制台 -> 调试」（`console-tab-debug`），下方附带调试事件日志区 | `packages/live-debug` 已有协议/JTAG/GDB-MI 实现，`host-service/src/debug` 为占位 | `P3-05` 冒烟渲染通过，待第四阶段补齐变量监视与联调 |

---

## 4. 发现的真实问题与回归适配说明

### BUG-01（中危 / 真实产品布局缺陷）：1280×720 分辨率下「添加屏幕」按钮遮挡第 14 个工具箱分类「自制积木」

- **复现用例**：`[1280x720] tests/e2e/specs/06-phase2-ui-widgets-bindings-blocks.spec.ts › P2-04`
- **复现步骤**：
  1. 在 `1280×720` 视口打开 Nexora 生产构建并停留在「代码」页；
  2. 尝试点击左侧积木工具箱最底部的第 14 个分类「自制积木」（即使先将分类菜单滚到底部）。
- **实际现象**：左下角固定定位的「添加屏幕」容器 `<div class="gui_extension-button-container_ec8ny box_box_bP3Aq">` 覆盖在「自制积木」分类标签之上，拦截全部鼠标点击事件，导致用户无法在 720p 笔记本屏幕上点击「自制积木」分类。
- **影响面**：所有高度 ≤ 720px 的窗口/笔记本屏幕在 14 个 MCU 分类场景下均受影响。
- **修复建议**：为 `.blocklyToolboxDiv` / `.scratchCategoryMenu` 增加大于 `.gui_extension-button-container` 高度的 `padding-bottom`（约 `56px–64px`），确保滚动到底部时第 14 个分类完全露出在按钮上方。

### 观察项 OBS-01（生产构建浏览器直开默认行为）
- 在 `07d4400` 中 `apps/gui/src/nexora/core/host.js` 增加了启动时自动探测 `http://127.0.0.1:47821/health` 的逻辑。若用户在本机未启动 `apps/agent`（或本机端口被其他源策略限制），浏览器控制台会记录一次网络级探测失败日志；传入 `?agent=0` 可关闭探测并保持严格 0 `console.error`。

### 已有 E2E 用例适配记录（非产品缺陷，属 P3 预期契约升级）
1. `02-screen-device-stage-ai.spec.ts`（`R9-03`）：第三阶段将 AI 聊天切换为真实模型配置驱动且消息节点使用 `data-role="user|assistant"`，原用例在生产构建默认无配置时会按预期被拦截，已更新为通过 `/?mock=1` 并按 `[data-testid="ai-message-list"] [data-role="user|assistant"]` 验证。
2. `03-blocks-console-build.spec.ts`（`R7-03`）：第三阶段将串口模式改为显式选择（`host / webserial / simulation`），原用例在生产构建默认 `host` 模式下无硬件端口导致连接按钮禁用超时，已更新为显式切换 `console-serial-mode` 至 `simulation` 后再连接发送。

---

## 5. 后续建议

1. **优先修复 BUG-01**：调整积木工具箱底部留白，使 `1280×720` 下「自制积木」分类可正常点击，随后重跑 `P2-04` 即可达成双分辨率 0 失败。
2. **联调本地代理（`apps/agent`）E2E**：在 CI 或桌面打包阶段增加启动 `apps/agent` 真实 HTTP 代理的 E2E 场景，验证 `CodeModeView` 通过真实 `@nexora/codegen-espidf` 渲染完整多文件（`nexora_ui.c / nexora_logic.c / CMakeLists.txt`）。
3. **第四阶段验收衔接**：待 `feat/p4-assets-ui`、`feat/p4-plugins`、`feat/p4-webflash-debug`、`feat/p4-code-blocks-sync` 合并 `main` 后，将 `01/02/03` 中剩余 23 组 `test.fixme` 逐项转正并纳入回归。

---

## 6. 补充：第四阶段合并后 BUG-01 修复与复测

- **修复提交**：第四阶段七个分支合并（`d7d45ff`）之后的集成修正提交。
- **修复方式**：在 `apps/gui/src/components/blocks/blocks.css` 中，将 `.blocks :global(.blocklyToolboxDiv)` 的 `box-sizing` 由 `content-box` 改为 `border-box`，并增加 `padding-bottom: 64px`，使分类菜单滚动到底部时，第 14 个分类「自制积木」完整显示在左下角「添加屏幕」按钮上方。
- **复测环境**：合并后重新执行 `npm --prefix apps/gui run build`，生产构建 `apps/gui/build` 静态托管于 `127.0.0.1:18602`，Linux 无头 `/usr/bin/google-chrome`，Playwright 1.66.1。
- **复测结果**：全量 E2E 共 160 条，114 条通过、46 条跳过（原 P1 遗留 `test.fixme`）、**0 条失败**。`1440×900`：57 通过 / 0 失败 / 23 跳过；`1280×720`：57 通过 / 0 失败 / 23 跳过。BUG-01 对应的 `P2-04`（14 个工具箱分类与 81 个 MCU 积木）在两种分辨率下均通过。**BUG-01 已修复并复测通过。**

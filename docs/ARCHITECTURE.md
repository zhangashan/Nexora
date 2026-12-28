# Nexora 一体化嵌入式可视化开发平台 — 总体架构文档 (ARCHITECTURE)

> 文档版本：v1.0.0（Phase 1 基线）  
> 技术栈：Electron + Vue 3 + TypeScript + Vite + Pinia + Vitest + pnpm Workspace  
> 首期硬件基准：ESP32-S3 + 2.0 英寸 ST7789 240×320 SPI 屏幕 + LVGL + ESP-IDF  
> 跨平台部署兼容：Linux / macOS / Windows（完整兼容含中文字符的部署路径，如 `F:\嵌入式`）

---

## 1. 系统总体架构

Nexora 的核心理念是「像做 PPT 一样设计屏幕，像搭积木一样编写程序，也可以直接切换到代码模式进行专业开发」，并内置 AI 大模型对话式开发助手。  
三种编辑模式（设计模式 / 图形化编程 / 代码模式）以及 AI 对话式变更，均读写**同一套版本化统一项目模型（`@nexora/core-model`）与统一中间表示层（Unified IR）**，不存在多份割裂的工程副本。

```text
+----------------------------------------------------------------------------------+
|                       apps/desktop (Electron + Vue 3 + Pinia)                    |
|  [设计模式 UI 画布]   [Blockly 图形化编程]   [C/C++ 代码编辑器]   [AI 对话助手]  |
+-------------------+-------------------+-------------------+----------------------+
                    |                   |                   | (ProjectPatch / ModelAction)
                    v                   v                   v
+----------------------------------------------------------------------------------+
|                   packages/core-model (统一项目模型 + Unified IR)                |
|  稳定对象 ID | 统一变量系统 | 事件语义 | 引用完整性与删除分析 | 原子补丁与回滚   |
+-------------------+-------------------+-------------------+----------------------+
                    |                                       |
                    v                                       v
+------------------------------------------+  +------------------------------------+
|  packages/hardware-config                |  |  packages/device-service           |
|  packages/codegen-espidf (generated/user)|  |  packages/live-debug (0xAA 0x55)   |
|  packages/toolchain-service (ESP-IDF)    |  |  firmware/nexora_debug_agent       |
+------------------------------------------+  +------------------------------------+
```

---

## 2. Monorepo 子包拓扑与团队职责边界

| 目录 / 包名 | 负责角色 | 核心职责 |
| :--- | :--- | :--- |
| `apps/desktop` (`@nexora/desktop`) | 架构师搭建壳，各模块接入视图 | Electron 主进程/Preload（含 `safeStorage` 安全凭据存储）、Vue 3 + Pinia 主界面壳 |
| `packages/core-model` (`@nexora/core-model`) | 架构与项目模型工程师 | 版本化 JSON 项目模型、稳定 ID、统一变量与事件、Unified IR、校验/引用完整性/迁移、`ProjectPatch` 原子应用与回滚、插件注册表、二进制调试协议编解码、基准模板 |
| `packages/design-system` | UI 与资源工程师 | 颜色/字体/间距/圆角/图标 Token 与浅色/深色主题 |
| `packages/ui-designer` | UI 与资源工程师 | 240×320 逻辑像素画布、缩放对齐吸附、控件库、属性检查器、页面与图层树 |
| `packages/asset-manager` | UI 与资源工程师 | 图片/字体/图标/音频导入转换、未用资源清理、Flash/RAM/PSRAM 估算 |
| `packages/blockly-editor` | 图形化与代码互通工程师 | Scratch 风格 Blockly 工作区、UI/硬件/变量积木与事件入口自动映射 |
| `packages/code-editor` | 图形化与代码互通工程师 | C/C++ 代码编辑器、生成区/用户区/框架区标识、诊断定位 |
| `packages/ir-sync` | 图形化与代码互通工程师 | Blockly <-> IR <-> C/C++ 双向转换、源码映射与冲突合并 |
| `packages/ai-assistant` | AI 能力模块（接入 `@nexora/core-model`） | OpenAI 兼容 / Anthropic / 本地 Ollama 适配器、流式对话、上下文构造、`ProjectPatch` 预览与确认 |
| `packages/hardware-config` | 代码生成与构建烧录工程师 | ESP32-S3 / ST7789 / 触摸 / 外设总线配置与引脚冲突检查 |
| `packages/codegen-espidf` | 代码生成与构建烧录工程师 | 分层生成 LVGL UI、逻辑、BSP 驱动与资源代码，严守 `generated/` 与 `user/` 隔离 |
| `packages/toolchain-service` | 代码生成与构建烧录工程师 | ESP-IDF / CMake / Ninja 编译调用、错误对象映射、esptool 烧录 |
| `packages/device-service` | 设备通信与在线调试工程师 | 跨平台串口枚举、ESP32-S3 原生 USB 与 CH343P 识别、串口互斥租约管理 |
| `packages/live-debug` | 设备通信与在线调试工程师 | 二进制帧收发、属性/结构/资源在线同步、变量监视、真实触摸回传 |
| `firmware/components/nexora_debug_agent` | 设备通信与在线调试工程师 | ESP32-S3 端调试代理组件（共享 `include/nexora_debug_protocol.h`） |
| `templates/esp32s3-st7789-motor-demo` | 架构与项目模型工程师 | 首期基准演示工程（全链路联调与验收共同基线） |
| `tests/` | 测试与验收工程师 | 跨模块集成测试与第 18 章端到端验收测试 |

---

## 3. 统一项目目录结构（对齐需求第 14.2 节）

每个 Nexora 工程落盘为如下版本化目录结构（所有路径读写统一使用 Node `path.join` / `path.resolve` 与 UTF-8 编码，兼容 Windows 中文路径 `F:\嵌入式`）：

```text
<ProjectRoot>/
├── project.json                  # 项目元数据、schemaVersion ("1.0.0")、工具链兼容版本
├── hardware/
│   ├── board.json                # MCU、Flash/PSRAM、USB 连接模式、sdkconfig 覆盖
│   ├── display.json              # 屏幕型号、240×320 分辨率、ST7789 SPI 配置、触摸配置
│   ├── pins.json                 # 全部 GPIO 分配清单（带 ownerId 与风险确认标记）
│   ├── buses.json                # SPI / I2C / UART / PWM / ADC 总线配置
│   └── peripherals.json          # 电机、LED、传感器等逻辑外设定义
├── ui/
│   ├── pages.json                # 页面索引（顺序与入口页标记）
│   ├── pages/<pageId>.json       # 各页面独立控件树与布局数据
│   ├── styles.json               # 可复用样式 Token
│   └── theme.json                # 项目主题色板
├── logic/
│   ├── variables.json            # 统一变量定义（UI/Blockly/C/调试共享）
│   ├── functions.json            # 自定义函数签名与实现映射
│   ├── events.json               # 控件/页面/系统事件绑定
│   ├── blockly.json              # Blockly 官方 JSON 序列化工作区
│   └── ir.json                   # Unified IR 节点、边、SourceMap 与同步冲突状态
├── assets/
│   ├── manifest.json             # 资源元数据清单
│   ├── images/                   # 图片资源
│   ├── fonts/                    # 字体资源
│   ├── icons/                    # 图标资源
│   └── audio/                    # 音频资源
├── user/                         # 【用户独占区】生成器与模型保存永不覆盖用户手写文件
│   ├── custom-nodes.json         # 用户代码节点索引
│   ├── include/user_hooks.h      # 用户扩展钩子头文件
│   └── src/                      # 用户手写 C/C++ 驱动与函数源码
├── generated/                    # 【生成器独占区】可重复全量覆盖生成 ESP-IDF 固件工程
│   └── manifest.json             # 生成文件 SHA-256 清单与固件模型哈希
└── debug/
    ├── watch.json                # 在线调试监视的变量/控件/外设列表
    └── session.json              # 最近连接串口、波特率、同步模式
```

---

## 4. 三模式数据流与 AI 声明式补丁架构

1. **三模式共享模型**：
   - UI 设计器修改页面/控件 -> 更新 `ui/pages` 并同步 `logic/ir` 中对应对象引用。
   - Blockly 编辑器以 `EventBinding.sourceId`（稳定 ID）绑定控件事件入口；修改积木 -> 经 `@nexora/ir-sync` 更新 `logic/ir`。
   - 代码编辑器区分 `generated`（只读/受控同步）与 `user`（完全可写）；不可转回积木的 C/C++ 语法保留为 `kind: "custom_code"` IR 节点，永不静默丢弃。
2. **AI 对话式开发（`ProjectPatch` / `ModelAction`）**：
   - AI 助手不直接篡改内存或绕过校验写盘，而是产出声明式 `ProjectPatch`。
   - UI 层先调用 `previewProjectPatch(project, patch)` 展示变更 Diff、受影响对象与引脚/引用诊断；用户确认后调用 `applyProjectPatch`（或经 `PatchHistoryStack` 接入全局 Undo/Redo 栈）原子提交；任一动作或校验失败则整批回滚。
   - AI 模型 API Key 严格通过 Electron 主进程 `safeStorage` 加密保存在本机 `userData` 目录，**严禁写入 `project.json` 或工程目录内任何文件**。

---

## 5. 插件与扩展架构（对齐需求第 16.3 节）

`@nexora/core-model` 提供 `PluginRegistry` 与 6 类插件标准接口：
1. `McuPlugin`（芯片规格、保留/绑带引脚、支持总线）
2. `DisplayDriverPlugin`（驱动 IC、接口、色深、信号脚定义）
3. `UiWidgetPlugin`（控件属性、LVGL 构造映射、支持事件）
4. `BlocklyBlockPlugin`（积木 JSON 定义、依赖驱动与兼容芯片）
5. `PeripheralDriverPlugin`（传感器/电机/执行器驱动抽象）
6. `ProjectTemplatePlugin`（行业模板与套件工程）

---

## 6. 首期硬件基准（ESP32-S3 + ST7789 240×320 SPI）

基准模板位于 `templates/esp32s3-st7789-motor-demo`：
- **MCU**：ESP32-S3（ESP32-S3-DevKitC-1 N16R8，16MB Flash + Octal PSRAM，240MHz）
- **屏幕**：2.0 英寸 TFT，240×320，ST7789，SPI2（40MHz，RGB565，双缓冲 40 行）
- **默认无冲突引脚分配**（用户可在硬件配置中按实际原理图修改）：
  - `LCD_SCLK`: GPIO12｜`LCD_MOSI`: GPIO11｜`LCD_CS`: GPIO10｜`LCD_DC`: GPIO9｜`LCD_RST`: GPIO14｜`LCD_BL`: GPIO21
  - `MOTOR_CTRL`: GPIO5（直流电机启停控制）
  - 严格避开 ESP32-S3 Flash/PSRAM 保留引脚（GPIO26~32）、启动绑带脚（GPIO0/3/45/46）与原生 USB 引脚（GPIO19/20）。

# Nexora 嵌入式平台 — AI 大模型对话开发与自定义 API 配置规格

## 1. 功能目标
在 Nexora 一体化嵌入式可视化开发平台中内置 AI 编程助手，用户可通过自然语言对话完成嵌入式项目的界面设计、图形化逻辑搭建、硬件引脚配置、自定义 C/C++ 代码编写及错误诊断修复，并支持用户自由配置任意兼容的 AI 模型 API。

## 2. AI 模型自定义 API 配置
- 支持多配置方案（Profiles）管理：新增、编辑、删除、复制、设为默认模型。
- 支持的主流协议与提供商：
  1. **OpenAI 兼容协议**（覆盖 OpenAI、DeepSeek、Qwen、智谱、Moonshot、OpenRouter、自建网关等）：`baseUrl`、`apiKey`、`model`、`organization`（可选）、自定义请求头。
  2. **Anthropic 协议**：`baseUrl`、`apiKey`、`model`、`anthropicVersion`。
  3. **本地 Ollama**：`baseUrl`（默认 `http://localhost:11434`）、自动拉取/手动输入本地模型列表（如用户本地已部署的 `mimo-v2.6` 等）。
- 推理参数：temperature、maxTokens、topP、timeoutMs、自定义系统提示词（System Prompt）。
- 连通性测试：一键发送最小探测请求，返回延迟与可用状态或明确报错。
- 密钥安全存储：API Key 仅保存在本机用户安全配置/Electron `safeStorage`（或独立本地凭证文件），**严禁写入 `project.json` 或任何项目代码目录**，避免随工程泄露。

## 3. 对话式开发能力（基于统一项目模型与 IR）
- **IDE 内嵌对话面板**：可停靠在右侧/底部面板，支持流式输出（SSE/Stream）、Markdown 与代码高亮、多会话管理（按项目持久化历史）。
- **自动上下文感知**：可一键附带或自动注入当前项目的精简上下文：
  - 当前屏幕规格（如 240×320 ST7789 SPI）与页面/控件树
  - 当前硬件配置与 GPIO 占用表
  - 当前统一变量与 Blockly 事件列表
  - 最近的编译错误、引脚冲突警告或串口运行日志
- **结构化项目变更（Model Patch / Tool Actions）**：
  AI 通过声明式动作/补丁操作统一项目模型（`packages/core-model`），支持：
  1. 新增/修改/删除 UI 页面与控件（位置、尺寸、样式、文本、绑定事件）
  2. 新增/修改/删除统一变量与 Blockly 逻辑积木
  3. 修改 ESP32-S3 硬件/屏幕/外设引脚配置（自动触发引脚冲突检查）
  4. 生成或修改 `user/` 目录下的自定义 C/C++ 代码与驱动模块
  5. 针对编译报错或引脚冲突给出可一键应用的修复补丁
- **安全与可控机制**：
  - 所有 AI 生成的变更默认先展示**变更预览（Diff / 影响对象清单）**，支持「一键应用」「局部拒绝」「全部撤销（接入全局 Undo/Redo 栈）」。
  - 严守 `generated/` 与 `user/` 代码隔离原则，不静默覆盖用户手写代码。

## 4. 模块与契约预留
- 新增子包：`packages/ai-assistant`（包含 Provider 适配器、流式客户端、提示词与上下文构造器、Model Patch 校验与应用器、Vue 3 对话与 API 设置面板组件）。
- `packages/core-model` 需预留：`ProjectPatch` / `ModelAction` 类型与原子应用/回滚接口，以及 `AiProviderProfile`（不含明文密钥的元数据）类型定义。
- `apps/desktop` 需预留：AI API Key 安全存储 IPC 通道、对话面板入口与设置页「AI 模型配置」入口。

# Nexora 跨模块接口契约文档 (CONTRACTS)

> 文档版本：v1.0.0（Phase 1 冻结基线）  
> 所有 Phase 2 模块工程师必须严格依赖并实现 `@nexora/core-model` 导出的 TypeScript 类型与本文档约定的协议。

---

## 1. 稳定对象 ID 规范

所有领域对象必须使用 `@nexora/core-model` 中的 `createObjectId(prefix, slug?)` 生成稳定 ID，格式为 `<prefix>_<body: [a-z0-9][a-z0-9_-]{0,63}>`：

| 对象类型 | 前缀 | 示例 |
| :--- | :--- | :--- |
| 页面 | `page_` | `page_main` |
| UI 控件 | `widget_` | `widget_btn_start` |
| 样式 Token | `style_` | `style_primary_btn` |
| 事件绑定 | `event_` | `event_btn_start_click` |
| 统一变量 | `var_` | `var_motor_running` |
| 函数 | `fn_` | `fn_calc_speed` |
| GPIO 引脚 | `pin_` | `pin_motor_ctrl` |
| 外设 | `periph_` | `periph_motor_ctrl` |
| 总线 | `bus_` | `bus_spi2_display` |
| 资源 | `asset_` | `asset_logo_png` |
| 用户代码节点 | `code_` | `code_rpm_filter` |
| 统一 IR 节点 | `ir_` | `ir_evt_btn_start_click` |
| 插件 / 模板 | `plugin_` / `template_` | `plugin_disp_st7789` |
| AI 模型配置 / 补丁 | `ai_profile_` / `patch_` | `ai_profile_local_ollama` |

---

## 2. 各模块必须实现的 TypeScript 接口

所有接口均已定义并导出于 `packages/core-model/src/contracts.ts`（通过 `@nexora/core-model` 统一导入）：

### 2.1 UI 与资源轨道
- `@nexora/design-system`：导出 `DesignSystemTokens` 主题与 CSS 变量方案。
- `@nexora/ui-designer`：实现 `UiDesignerController`（画布缩放、选中、增删改控件必须写入统一 `NexoraProject` 或派发 `ProjectPatch`）。
- `@nexora/asset-manager`：实现 `AssetManagerService`（资源导入、未用资源扫描、`estimateResourceBudget` 必须标记 `isEstimate: true`）。

### 2.2 图形化编程与代码互通轨道
- `@nexora/blockly-editor`：实现 `BlocklyEditorController`（事件入口积木必须绑定 `EventBinding.sourceId` 而非易变的显示名称）。
- `@nexora/code-editor`：实现 `CodeEditorController`（按 `zone: "generated" | "user" | "framework"` 区分只读与可编辑区）。
- `@nexora/ir-sync`：实现 `IrSyncEngine`（`syncGraphicalToIr`、`syncCodeToIr`、`resolveConflict`；不可解析的 C/C++ 代码必须保留为 `IrNode(kind="custom_code", rawCode=...)`）。

### 2.3 AI 对话式开发与自定义 API 配置轨道
- `@nexora/ai-assistant`：
  - 实现 `AiProviderConfigService`（支持 `openai_compatible`、`anthropic`、`ollama` 三类协议及连通性测试）。
  - 实现 `AiAssistantService`（项目上下文精简构造 + 基于 `previewProjectPatch` / `applyProjectPatch` 的声明式模型变更）。
  - **安全红线**：`AiProviderProfile` 严禁携带明文 `apiKey`；前端仅通过 IPC `ai:setApiKey` / `ai:hasApiKey` / `ai:deleteApiKey` 操作密钥，且严禁将任何密钥写入 `project.json` 或工程目录。

### 2.4 硬件配置、代码生成与构建烧录轨道
- `@nexora/hardware-config`：实现 `HardwareConfigService`（复用 `validateProjectModel` 的 ESP32-S3 引脚规则，提供空闲引脚推荐与屏幕预设切换）。
- `@nexora/codegen-espidf`：实现 `EspIdfCodeGenerator`（严格遵守第 5 节目录隔离规范）。
- `@nexora/toolchain-service`：实现 `ToolchainService`（探测 ESP-IDF、调用 CMake/Ninja 编译并映射错误到对象 ID、调用 esptool 烧录）。

### 2.5 设备通信与在线调试轨道
- `@nexora/device-service`：实现 `DeviceService`（统一串口租约互斥 `SerialPortLeaseOwner = "monitor" | "flash" | "live_debug"`，严禁多模块并发打开同一串口）。
- `@nexora/live-debug`：实现 `LiveDebugService`（复用 `@nexora/core-model` 的 `encodeDebugFrame` / `decodeDebugFrame`）。

---

## 3. Electron IPC 通道表 (`NexoraIpcChannelMap`)

渲染进程仅允许通过 `window.nexora.invoke(channel, payload)` 调用下列白名单通道（定义于 `apps/desktop/electron/preload.ts`）：

| IPC 通道名 | 方向 | 请求载荷 (`req`) | 响应载荷 (`res`) | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `project:open` | Renderer -> Main | `{ dirPath: string }` | `{ project: NexoraProject; migrated: boolean }` | 打开并按需迁移 14.2 项目目录 |
| `project:save` | Renderer -> Main | `{ dirPath: string; project: NexoraProject }` | `{ ok: true }` | 保存项目（保留 `user/src`） |
| `project:createFromTemplate` | Renderer -> Main | `{ templateId, targetDir, projectName }` | `{ project: NexoraProject }` | 从模板创建新工程 |
| `project:setMode` | Renderer -> Main | `{ mode: EditorMode }` | `{ ok: true }` | 通知主进程模式切换 |
| `toolchain:detect` | Renderer -> Main | `void` | `{ espIdfAvailable, espIdfVersion?, idfPath?, esptoolAvailable }` | 探测 ESP-IDF 与 esptool 环境 |
| `toolchain:build` | Renderer -> Main | `{ projectDir: string }` | `BuildResult` | 构建 ESP-IDF 固件 |
| `toolchain:flash` | Renderer -> Main | `FlashRequest` | `FlashResult` | 烧录固件至设备 |
| `device:list` | Renderer -> Main | `void` | `DeviceDescriptor[]` | 枚举串口与 ESP32-S3 设备 |
| `debug:connect` | Renderer -> Main | `{ port: string; projectDir: string }` | `DebugSessionState` | 建立在线调试会话并核对版本 |
| `debug:disconnect` | Renderer -> Main | `void` | `{ ok: true }` | 断开调试会话并释放串口租约 |
| `ai:getProfiles` | Renderer -> Main | `void` | `AiProviderProfile[]` | 读取本机 AI 配置列表（不含明文 Key） |
| `ai:saveProfile` | Renderer -> Main | `{ profile: AiProviderProfile }` | `AiProviderProfile` | 校验并保存 AI 配置元数据 |
| `ai:deleteProfile` | Renderer -> Main | `{ profileId: AiProfileId }` | `{ ok: true }` | 删除配置及其安全存储密钥 |
| `ai:setApiKey` | Renderer -> Main | `{ profileId: AiProfileId; apiKey: string }` | `{ ok: true }` | 主进程使用 Electron `safeStorage` 加密保存密钥 |
| `ai:hasApiKey` | Renderer -> Main | `{ profileId: AiProfileId }` | `{ hasKey: boolean }` | 查询是否已配置密钥（永不返回明文） |
| `ai:deleteApiKey` | Renderer -> Main | `{ profileId: AiProfileId }` | `{ ok: true }` | 清除已存储的密钥 |
| `ai:testConnection` | Renderer -> Main | `{ profileId: AiProfileId }` | `AiConnectivityTestResult` | 主进程读取加密 Key 发起连通性探测 |
| `ai:chatRequest` | Renderer -> Main | `{ profileId, messages, context? }` | `{ streamId: string }` | 主进程代发流式对话请求，事件推回渲染进程 |

---

## 4. 二进制在线调试协议帧规范

PC 端（`packages/core-model/src/protocol.ts`）与 ESP32-S3 端（`firmware/components/nexora_debug_agent/include/nexora_debug_protocol.h`）必须保持**字节级一致**（Little-Endian）：

```text
Offset   Size   Field        Description
------   ----   ----------   ----------------------------------------------------
0        2      SOF          固定帧头: 0xAA 0x55
2        1      version      协议版本号: 0x01
3        1      flags        bit0=ACK_REQ(0x01), bit1=IS_ACK(0x02),
                             bit2=FRAGMENTED(0x04), bit3=ERROR(0x08)
4        2      msgType      uint16 LE 消息类型（见下表）
6        2      seq          uint16 LE 递增序列号（用于 ACK/重传匹配）
8        2      payloadLen   uint16 LE 载荷长度（0 .. 4096 字节）
10       N      payload      uint8[payloadLen]
10+N     2      crc16        uint16 LE，CRC-16/CCITT-FALSE (poly=0x1021, init=0xFFFF)
                             计算范围：从 byte[2] (version) 到 byte[10+N-1] (payload 末尾)
```

### 消息类型段划分
- `0x0001 - 0x00FF`：心跳（`0x0001`）、握手（`0x0002/0x0003`）、设计态/运行态切换（`0x0004`）、设备信息（`0x0005/0x0006`）
- `0x0100 - 0x01FF`：UI 实时同步 — 属性更新（`0x0101`）、新增控件（`0x0102`）、删除控件（`0x0103`）、页面切换（`0x0104`）、全量同步起止（`0x0105/0x0106`）
- `0x0200 - 0x02FF`：大资源分块传输 — BEGIN（`0x0201`）、CHUNK（`0x0202`）、COMMIT（`0x0203`）、ABORT（`0x0204`）
- `0x0300 - 0x03FF`：统一变量监视 — 订阅（`0x0301`）、实时上报（`0x0302`）、远程写值（`0x0303`）
- `0x0400 - 0x04FF`：硬件遥测与触摸回传 — 触摸事件（`0x0401`）、GPIO 状态（`0x0402`）、内存统计（`0x0403`）
- `0x0500 - 0x05FF`：日志记录（`0x0501`）、崩溃报告（`0x0502`）
- `0xFF00 - 0xFFFF`：通用应答 ACK（`0xFF00`）与错误 NACK（`0xFF01`）

---

## 5. ESP-IDF 代码生成与 `generated/` vs `user/` 隔离约定

1. **目录所有权**：
   - `generated/`：由 `@nexora/codegen-espidf` 全权管理，每次重新生成允许清空并重建其内部文件，并更新 `generated/manifest.json`（记录每个生成文件的 `sha256` 与 `sourceIrIds`）。
   - `user/`：由用户（及用户确认后的 AI Patch）管理。**代码生成器与模型保存器严禁删除、清空或覆写 `user/src/` 与 `user/include/` 中已有文件**。
2. **CMake 挂载点约定**：
   - 生成的 ESP-IDF 顶层 `generated/firmware/CMakeLists.txt` 应将 `../../user/include` 加入 `INCLUDE_DIRS`，并自动收集 `../../user/src/*.c`、`../../user/src/*.cpp` 参与编译。
   - 生成的 `app_main()` 在完成 MCU、ST7789 SPI 屏幕、LVGL 及 `nexora_debug_agent` 初始化后，调用 `user/include/user_hooks.h` 中声明的弱符号/钩子函数 `nexora_user_on_boot()`。
3. **跨平台路径约定（兼容 `F:\嵌入式`）**：
   - 所有 TypeScript/Node 路径拼接必须使用 `path.join` / `path.resolve`，禁止硬编码 `/` 或依赖 POSIX shell 特有命令。
   - 写入 JSON 的相对路径（如 `assets/manifest.json` 中的 `relativePath`、`user/custom-nodes.json` 中的 `filePath`）统一采用正斜杠 `/` 规范化存储，读写磁盘时由 `storage.ts` 转换为当前系统路径。

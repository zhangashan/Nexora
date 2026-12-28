# nexora_debug_agent (ESP-IDF Component)

本组件运行于 ESP32-S3 设备端，负责与 PC 端 `@nexora/live-debug` 通过二进制帧协议通信，实现：
- 协议版本与工程模型哈希握手
- LVGL 控件属性动态同步、增删控件与页面切换
- 图片/字体分块传输、CRC 校验与安全缓存切换
- 统一变量实时监视与触摸事件回传

协议帧头定义位于 `include/nexora_debug_protocol.h`，与 `packages/core-model/src/protocol.ts` 及 `docs/CONTRACTS.md` 保持严格一致。

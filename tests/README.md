# Nexora 集成与验收测试目录

本目录由测试与验收工程师维护，覆盖需求第 17.1 节自动化测试与第 18 章完整闭环验收：
- `integration/`：跨模块联调测试（UI -> Blockly -> IR -> ESP-IDF 代码生成 -> 设备协议）
- 基准工程模板：`templates/esp32s3-st7789-motor-demo`

运行命令：在仓库根目录执行 `pnpm test`。

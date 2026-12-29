# fixtures

**负责人：Nexora-架构与项目模型工程师**（共享只读样例，修改请找架构负责人）

ESP32-S3 + 2.0 寸 ST7789 240×320 电机控制演示（schema 2.0 草案）。

| 路径 | 用途 |
| --- | --- |
| `demo-project/` | `.nexora` 解压后的目录布局 |
| `demo.nexora` | 上述目录的 zip 包 |
| `demo-project.json` | 组装好的内存模型 `NexoraProjectV2`，前端和单测直接 import |

注意：
- 其中的 `nxevent_whenWidgetEvent`、`nxui_setText`、`nxdev_setMotor`、`nxserial_print` 是占位 opcode，以 `packages/block-catalog` 定稿为准，定稿后由架构同步。
- bool 变量在 VM 侧用 0/1 表示（草案）。
- `logic/ir.json` 是沿用旧 IR 的示意缓存，正式内容由 blocks-ir 生成。
- 该屏幕未配置触摸，按钮事件仅在模拟预览中直接可用。
- 修改 `demo-project/` 后需重算 `manifest.json` 并重新打包。

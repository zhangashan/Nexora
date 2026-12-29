# 代码生成缺口清单

日期：2026-12-29。工具链：ESP-IDF 5.5.7、LVGL 9.6.1，详见 `toolchain.lock.json`。

## 1. 实编结果

输入 `fixtures/demo-project`，在仓库外生成并执行 `idf.py set-target esp32s3 && idf.py build`（ccache 关闭）。

| 项目 | 结果 |
| --- | --- |
| 旧生成器 | 失败（3.2 s，找不到 lvgl 组件） |
| 旧生成器 + 手工补 LVGL 依赖 | 通过，0x897a0 字节，1 条告警 |
| 修复后 | 通过，0 告警 |
| 应用固件 | 627232 字节（0x99220），3 MB 分区剩余 80% |
| bootloader / 分区表 | 20560 / 3072 字节 |
| 首次构建 | 64.5 s |
| 空跑 | 1.0 s |
| 增量（改一个控件坐标后重新生成） | 8.4 s |
| 覆盖工程（全部已支持 op 与控件） | 通过，0xa7330 字节 |
| SSD1306 / ILI9341 / ST7796 / RGB888 变体 | 通过（在 IR 对齐前的版本上验证） |

耗时受同机负载影响。未上真机验证。

`idf.py size`：

```text
Running ninja in directory /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build
Executing "ninja all"...
[1/13] Performing build step for 'bootloader'
[1/1] cd /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/bootloader/esp-idf/esptool_py && /home/box/.espressif/python_env/idf5.5_py3.13_env/bin/python /workspace/esp/esp-idf/components/partition_table/check_sizes.py --offset 0x8000 bootloader 0x0 /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/bootloader/bootloader.bin
Bootloader binary size 0x5050 bytes. 0x2fb0 bytes (37%) free.
[2/13] No install step for 'bootloader'
[3/13] Completed 'bootloader'
[4/13] Building C object esp-idf/nexora_debug_agent/CMakeFiles/__idf_nexora_debug_agent.dir/nexora_debug_agent.c.obj
[5/13] Building C object esp-idf/nexora_ui/CMakeFiles/__idf_nexora_ui.dir/nexora_ui.c.obj
[6/13] Building C object esp-idf/main/CMakeFiles/__idf_main.dir/app_main.c.obj
[7/13] Linking C static library esp-idf/nexora_ui/libnexora_ui.a
[8/13] Linking C static library esp-idf/nexora_debug_agent/libnexora_debug_agent.a
[9/13] Linking C static library esp-idf/main/libmain.a
[10/13] Generating esp-idf/esp_system/ld/sections.ld
[11/13] Linking CXX executable proj_esp32s3_st7789_motor_demo.elf
[12/13] Generating binary image from built executable
esptool.py v4.14.0
Creating esp32s3 image...
Merged 2 ELF sections
Successfully created esp32s3 image.
Generated /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/proj_esp32s3_st7789_motor_demo.bin
[13/13] cd /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/esp-idf/esptool_py && /home/box/.espressif/python_env/idf5.5_py3.13_env/bin/python /workspace/esp/esp-idf/components/partition_table/check_sizes.py --offset 0x8000 partition --type app /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/partition_table/partition-table.bin /workspace/nexora-scratch/tmp-build/fixed2/generated/firmware/build/proj_esp32s3_st7789_motor_demo.bin
proj_esp32s3_st7789_motor_demo.bin binary size 0x99220 bytes. Smallest app partition is 0x300000 bytes. 0x266de0 bytes (80%) free.
```

## 2. 缺口

| 编号 | 现象 | 根因 | 处理 / 结论 | 状态 |
| --- | --- | --- | --- | --- |
| F1 | 配置阶段失败：`Failed to resolve component 'lvgl' required by component 'main'` | 没有 `idf_component.yml`，`REQUIRES lvgl` 无来源 | 为 main 和各组件生成 `idf_component.yml`（`lvgl/lvgl ==9.6.1`，`public: true`），去掉 `REQUIRES lvgl` | 已修复 |
| F2 | ILI9341 / ST7796 头文件无来源 | 同上 | 声明 `espressif/esp_lcd_ili9341 2.1.0`、`esp_lcd_st7796 1.5.0` | 已修复 |
| F3 | LVGL 时间不前进 | 未提供 tick | `lv_tick_set_cb` 接 esp_timer | 已修复 |
| F4 | `NEXORA_DISP_SWAP_BYTES` 定义了但未使用 | flush 回调未处理字节序 | flush 时调用 `lv_draw_rgb565_swap` | 已修复 |
| F5 | DMA 未完成就 `lv_display_flush_ready` | 在 `draw_bitmap` 返回后立即通知 | 改到 `on_color_trans_done` 回调 | 已修复 |
| F6 | 绘制缓冲用 `calloc` | 不保证 DMA 可用 | 改用 `spi_bus_dma_memory_alloc` | 已修复 |
| F7 | RGB888 被 ST7789 驱动拒绝 | 传了 24 bpp | 面板用 18 bpp，并交换 B/R | 已修复 |
| F8 | 遗留 `CONFIG_LV_COLOR_DEPTH_*` 覆盖项与色深冲突 | `sdkconfigOverrides` 原样追加 | 忽略该类覆盖项，以 `colorFormat` 为准 | 已修复 |
| F9 | SSD1306 输出错误 | 未跳过调色板、未做纵向打包、缺 vendor_config | 补齐转换与配置 | 已修复 |
| F10 | 未接引脚（-1）产生负移位 | 无条件 `(1ULL << pin)` | 跳过未配置引脚 | 已修复 |
| F11 | 外设 `activeHigh` / `defaultState` 不生效 | 初始化时忽略 | 初始化电平和写入都考虑极性 | 已修复 |
| F12 | PWM 是假实现，ADC 是桩 | 未接驱动 | 接 LEDC 与 adc_oneshot，含校准毫伏 | 已修复 |
| F13 | 按下/松开/值改变事件不触发 | 匹配 `onPress` 等旧名 | 按 core-model 的 `onPressed`、`onReleased`、`onValueChanged` 匹配 | 已修复 |
| F14 | 启动、定时、页面事件不触发 | 只挂了控件事件 | 启动时调用、`lv_timer` 周期调用、页面加载事件 | 已修复 |
| F15 | 变量绑定无效 | 未生成绑定代码 | 生成读取刷新与写回回调 | 已修复 |
| F16 | 控件属性、`styleId`、`fontSize`、对齐、LED `props.on` 被忽略 | 生成器只处理少量字段 | 补齐并按需启用 Montserrat 字号 | 已修复 |
| F17 | 对按钮执行 set_text 不安全 | 直接调用 `lv_label_set_text` | 按控件类型分派 | 已修复 |
| F18 | LVGL 9.6 弃用 API | `lv_obj_add_flag`、`lv_list_create` | 改用 `lv_obj_set_hidden/checked/disabled` 等 | 已修复 |
| F19 | 只支持 8 种 IR 操作，其余静默输出 `/* Unhandled IR op */` | 实现不全且命名与 ir-sync 不一致 | 以 block-catalog 为唯一命名；未知 op 报 `CODEGEN_UNSUPPORTED_IR_OP` 并带 blockId | 已修复 |
| F20 | 字符串形式的数值/布尔被误读 | 只接受原生类型 | 统一转换 | 已修复 |
| F21 | 多个中文变量名都变成 `nx_var_0` | `toSafeCSymbol` 冲突 | 无效或重复符号按变量 id 重命名并告警 | 已修复 |
| F22 | v2 事件丢失 blockId | 只读 `blocklyEntryBlockId` | 优先读 `blockId` | 已修复 |
| F23 | 项目名含 `%` 时格式串出错；注释可被 `*/` 截断 | 直接拼进格式串和注释 | 转义 `%`，清理注释 | 已修复 |
| F24 | `nexora_assets.c:14: comparison of unsigned expression in '< 0' is always false` | 多余的比较 | 删除 | 已修复 |
| F25 | 主任务栈 3584 对 LVGL 偏小 | 沿用默认值 | 设为 8192 | 已修复 |
| F26 | 没有 LVGL 互斥锁 | 未实现 | `nexora_rt` 提供递归锁 | 已修复 |
| F27 | 重复生成导致全量重编；改配置后旧 sdkconfig 仍生效 | 总是重写文件 | 内容不变不重写；defaults 变化时删除旧 sdkconfig | 已修复 |
| F28 | 体积报告 RAM 为 0 | 不识别 IDF 5 的表格输出 | 解析新表格 | 已修复 |
| F29 | 缺工具链时静默模拟成功 | auto 模式回退 | 返回 `TOOLCHAIN_MISSING` | 已修复 |
| F30 | 每次构建都 `set-target` | 无条件执行 | 已配置则跳过；解析 Ninja 进度；从 `project_description.json` 取固件名 | 已修复 |
| F31 | 取消后残留子进程 | 只杀父进程 | 结束整个进程组 | 已修复 |
| F32 | 烧录未接入统一串口锁 | 只有旧 `acquirePort` | 支持注入 `serialLock` / `portLease` | 已修复 |
| O1 | 中文不显示 | 未嵌入中文字体；LVGL 内置思源字体缺「板」「启」「运」等字 | 告警 `CODEGEN_CJK_FONT_MISSING`，需生成字体子集 | 未解决 |
| O2 | 无触摸输入 | 未生成触摸驱动和 LVGL indev | 告警 `CODEGEN_TOUCH_DRIVER_MISSING` / `CODEGEN_NO_TOUCH_INPUT` | 未解决 |
| O3 | `fallbackPinId` 无处持久化 | Q14 待架构确认 | 生成器暂读事件上的该字段 | 未解决 |
| O4 | 资源未嵌入 | 只生成描述表 | 告警 `CODEGEN_ASSETS_NOT_EMBEDDED` | 未解决 |
| O5 | 调试代理是占位 | 真实 `nexora_debug_agent` 归设备组，且其 CMake 仍 `REQUIRES lvgl` | 待设备组提供传输层后接入 | 未解决 |
| O6 | 延时和循环阻塞界面 | 没有脚本调度器和事件队列 | P2 实现调度（并发 8、重复触发忽略） | 未解决 |
| O7 | 持久变量不保存 | 未接 NVS | 后续实现 | 未解决 |
| O8 | `SCHEMA_VERSION_MISMATCH` 告警 | core-model 校验仍按 1.x | 由 core-model 负责人处理 | 未解决 |
| O9 | 示例项目 `lvglVersion` 为 9.2.0 | fixture 未更新 | 生成时一律用锁定的 9.6.1 | 未解决 |
| O10 | 对 v2 目录做预检抛 `ENOENT logic/events.json` | `runPreBuildCheckForDir` 读旧布局 | 接线时改传内存项目（`options.project`） | 未解决 |
| O11 | C 接口命名与 Q6 不一致 | 现用 `nexora_bsp_*`、`ui_*` | 随调度器改造统一为 `nexora_<域>_<动作>` | 未解决 |
| O12 | core-model 的 `PeripheralKind` 没有 `relay` | schema 不归本侧 | hardware-config 先扩展，需架构合入 | 未解决 |
| O13 | Windows 环境加载、真机烧录 | 本阶段未做 | P3 | 未解决 |

## 3. IR 覆盖

对照 `packages/block-catalog` 0.2.0（14 类、81 积木、79 个 op）。★ 为首批范围（`FIRST_BATCH_IR_OPS`）。

- 可生成 62 个：支持 54，部分支持 8；缺失 17 个。
- 首批 41 个中缺 `fn.define`、`fn.call`、`fn.arg`。
- 缺失的 op 一律报 `CODEGEN_UNSUPPORTED_IR_OP` 错误并带 blockId。调用方见到 error 级诊断必须停止构建。

### 3.1 已落实的约定

| 项 | 实现 |
| --- | --- |
| 表达式 | `{$expr: irNodeId}`，只能指向表达式类 op；常量参数传表达式报错。下拉类布尔/数值参数（如 `gpio.write.level`）接受表达式 |
| 读取 | `gpio.read`、`adc.read`、`sensor.read` 只作表达式 |
| ADC / PWM | 只接受 pinId；PWM 默认 5000 Hz / 10 bit；同一 `timer` 配置不一致报 `PWM_TIMER_CONFLICT` |
| 数值 | 除零得 0；取余符号随除数；int32 用无符号运算回绕 |
| 字符串 | UTF-8，内容上限 128 字节（缓冲 129），按字符边界截断 |
| 电机 / 继电器 | 启停与调速拆分；新增 `relay` |
| 传感器 | `config.driver`：`dht11`、`dht22`、`ds18b20`，与目录一致，驱动未实现 |

与目录的一处差异：`expr.add/sub/mul` 在两侧都是整数且至少一侧是整数表达式时按 int32 回绕计算，其余按 float32。模拟端需对齐，或由双方改回统一规则。

### 3.2 旧 op

生成器本体不认旧名。`importLegacyIr()` 按 `LEGACY_OP_ALIASES` 改名，并展开 `LEGACY_OP_REWRITES` 中的旧 op，同时补 `argument` 边。正式导入器落地前，生成入口默认先调用它并给出 `CODEGEN_LEGACY_IR_IMPORTED`；`legacyImport: false` 可关闭。

### 事件（events）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `event.on_boot` ★ | statement | 支持 |  |
| `event.on_message` ★ | statement | 支持 |  |
| `event.emit` ★ | statement | 支持 | 经 lv_async_call 投递 |
| `event.emit_wait` ★ | statement | 部分支持 | 目录列为推迟到 P2；当前同步调用接收脚本 |
| `event.on_widget` ★ | statement | 部分支持 | 无触摸驱动；可用 fallbackPinId 映射实体按键，否则告警 CODEGEN_NO_TOUCH_INPUT |
| `event.on_page` | statement | 支持 | 首页启动时补发一次进入事件 |

### 屏幕（screen）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `ui.set_text` ★ | statement | 支持 |  |
| `ui.get_value` ★ | expression | 支持 |  |
| `ui.set_value` | statement | 支持 |  |
| `ui.set_style` | statement | 支持 |  |
| `ui.set_image` | statement | 缺失 | 资源尚未嵌入 |
| `ui.set_visible` | statement | 支持 |  |
| `ui.set_enabled` | statement | 支持 |  |
| `ui.navigate` | statement | 支持 |  |
| `ui.is_page` | expression | 支持 |  |
| `device.backlight` | statement | 支持 |  |

### 屏幕配置（display）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `config.display_spi` | statement | 支持 | 运行期忽略，以 hardware.display 为准 |

### 引脚（pins）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `gpio.write` ★ | statement | 支持 |  |
| `gpio.read` ★ | expression | 支持 |  |
| `gpio.toggle` | statement | 支持 |  |
| `adc.read` | expression | 支持 | raw 与校准后的 mv |
| `pwm.set_duty` | statement | 支持 | 频率/分辨率取 PWM 总线 params 或外设 config 的 freqHz、resolutionBits |
| `event.on_gpio_edge` | statement | 部分支持 | 在主循环轮询，不是中断投递，可能漏掉短脉冲 |

### 传感器（sensors）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `sensor.read` | expression | 缺失 | 已校验 config.driver 与 metric，dht11/dht22/ds18b20 驱动未实现 |
| `sensor.chip_temp` | expression | 缺失 | 未接入片内温度驱动 |

### 模块控制（devices）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `device.led` | statement | 支持 |  |
| `device.buzzer` | statement | 支持 | config.active=true 时按有源蜂鸣器处理 |
| `device.servo` | statement | 支持 |  |
| `device.motor_power` ★ | statement | 支持 | pwm 电机按上次速度启动（初始 config.defaultSpeed，默认 100）；GPIO 电机直接开关 |
| `device.motor` | statement | 支持 | 只改速度和方向，不负责启动；主引脚非 pwm 或无方向脚却要求反转时报错。方向脚取 config.directionPinId 或第二个输出引脚 |
| `device.relay` | statement | 支持 | 接受 relay，过渡期也接受 gpio_output |

### 定时（timer）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `event.on_timer` | statement | 支持 |  |
| `event.after_boot` | statement | 支持 |  |
| `timer.millis` | expression | 支持 |  |
| `timer.reset` | statement | 支持 |  |

### 串口（serial）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `log.print` ★ | statement | 支持 |  |
| `log.print_var` ★ | statement | 支持 |  |
| `uart.send` | statement | 缺失 | UART 运行库未实现 |
| `event.on_uart_line` | statement | 缺失 | UART 运行库未实现 |
| `uart.received_line` | expression | 缺失 | UART 运行库未实现 |

### 总线（bus）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `i2c.write_reg` | statement | 缺失 | 目录阶段 P3，未实现 |
| `i2c.read_reg` | expression | 缺失 | 目录阶段 P3，未实现 |
| `spi.transfer_byte` | expression | 缺失 | 目录阶段 P3，未实现 |

### 网络（network）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `net.wifi_connect` | statement | 缺失 | 目录阶段 P4，未实现 |
| `net.wifi_connected` | expression | 缺失 | 目录阶段 P4，未实现 |
| `net.mqtt_publish` | statement | 缺失 | 目录阶段 P4，未实现 |

### 控制（control）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `ctrl.delay_ms` ★ | statement | 部分支持 | 等待时释放 LVGL 锁，但仍阻塞所在的 LVGL 主循环 |
| `ctrl.repeat` ★ | statement | 支持 |  |
| `ctrl.forever` ★ | statement | 部分支持 | 每轮让出，但会占住 LVGL 主循环，界面停止刷新 |
| `ctrl.if` ★ | statement | 支持 |  |
| `ctrl.wait_until` ★ | statement | 部分支持 | 10 ms 轮询；同 ctrl.forever |
| `ctrl.repeat_until` ★ | statement | 部分支持 | 同 ctrl.forever |
| `ctrl.stop` ★ | statement | 部分支持 | all 置全局停止标志：后续事件不再执行，正在执行的脚本在等待点、循环和调用返回处退出 |
| `ctrl.break` | statement | 支持 |  |

### 运算（operators）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `expr.add` ★ | expression | 支持 | 两侧均为整数且至少一侧是整数表达式时走 int32 回绕，否则 float32 |
| `expr.sub` ★ | expression | 支持 | 同 expr.add |
| `expr.mul` ★ | expression | 支持 | 同 expr.add |
| `expr.div` ★ | expression | 支持 |  |
| `expr.mod` ★ | expression | 支持 |  |
| `expr.random` ★ | expression | 支持 |  |
| `expr.gt` ★ | expression | 支持 | 数值比较 |
| `expr.lt` ★ | expression | 支持 | 数值比较 |
| `expr.eq` ★ | expression | 支持 |  |
| `expr.and` ★ | expression | 支持 |  |
| `expr.or` ★ | expression | 支持 |  |
| `expr.not` ★ | expression | 支持 |  |
| `expr.concat` ★ | expression | 支持 |  |
| `expr.length` ★ | expression | 支持 |  |
| `expr.round` ★ | expression | 支持 |  |
| `expr.math` ★ | expression | 支持 |  |

### 变量（variables）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `var.get` ★ | expression | 支持 |  |
| `var.set` ★ | statement | 支持 | 绑定在主循环下一轮刷新 |
| `var.change` ★ | statement | 支持 |  |

### 自制积木（functions）

| op | 类别 | 状态 | 说明 |
| --- | --- | --- | --- |
| `fn.define` ★ | statement | 缺失 | 形参列表的结构未定，未实现 |
| `fn.call` ★ | statement | 缺失 | 同 fn.define |
| `fn.arg` ★ | expression | 缺失 | 同 fn.define |
| `fn.return` | statement | 缺失 | 目录阶段 P3，未实现 |
| `fn.call_c` | statement | 缺失 | 目录阶段 P3，未实现 |
| `raw_c` | statement | 支持 |  |

## 4. 接线点

1. `packages/host-service/src/toolchain` 仍是占位：需实现生成、检查 error 诊断、构建、取消、烧录和事件推送。
2. 烧录传 `portLease: portLeaseFromHost(host)` 和 `jobId`。
3. 请架构为 toolchain-service 增加 `@nexora/contracts` 或 `@nexora/device-service` 依赖，并把串口锁约定合入 `docs/CONTRACTS.md`。
4. codegen 中镜像的别名表和常量需改为依赖 block-catalog，或由导入器接管。
5. core-model 增加 `relay`，并确定 `fallbackPinId` 与 PWM 定时器字段。

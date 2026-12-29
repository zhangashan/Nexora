# Nexora 首批积木清单与 IR 操作表

> 版本 0.2.0（已经代码生成与构建烧录工程师确认，遗留项见第 5 节）。本文由 `pnpm --filter @nexora/block-catalog gen` 从 `src/` 生成，请勿手改。

共 81 个积木（Nexora 扩展 46 个，原生 35 个），79 个 IR 操作。

## 1. 约定

- 类型对齐 `packages/contracts/src/blocks.ts` 的 `BlockSpec` / `BlockArgSpec` / `BlockCatalog`，本包只做扩展。契约的 `phase` 从 P2 起，P1 上线情况另记在 `p1` 字段。
- 扩展 opcode 为 `<扩展ID>_<名称>`，扩展 ID 取自 `NX_EXTENSION_IDS`。
- 动态下拉的值是对象稳定 ID，显示为名称。下拉在 sb3 中保存为影子积木 `<扩展ID>_menu_<参数名>`，与 `fixtures/demo-project` 一致（因此使用 `acceptReporters: true`，偏离方案 5.1）。转换器遇到被替换成表达式的引用参数时报错。
- 变量 ID 唯一：`ProjectVariable.id` = VM 舞台变量 ID = `VariableBinding.variableId` = IR 参数 `varId`。
- 读写控件时，若对应属性已绑定变量，则读写该变量；对带 `transform` 或 `format` 的绑定执行写入时预检报错。主属性按控件类型取 `value` / `checked` / `on` / `text`。
- IR 节点沿用 `IrNode`：`kind`、`op`、`params`；表中「目标」参数同时写入 `targetObjectId`。菜单值 "1"/"0" 按参数类型转为布尔或数字。
- IR 参数记法：`?` 可选，`*` 可接受表达式，其余为编译期常量。
- 表达式编码：字面量直接存值；表达式存 `{ $expr: irNodeId }`，并在两节点间加一条 `argument` 边。子语句块存 `IrNodeId[]`，事件体用 `children`。`{$expr}` 只能指向 `expression` 类 op，可用 `validateIrExprs()` 校验。
- C 接口命名 `nexora_<域>_<动作>`；对外宏/符号用可读 ID（如 `NX_W_btn_start`），固件内部用枚举。
- 数值：默认 float32；除零得 0；取余符号随除数；比较直接用 `==`；int32 溢出按无符号运算回绕。
- 字符串：UTF-8，上限 128 字节，按字符边界截断；长度按字符；比较区分大小写。
- 调度：忽略重复触发；并发脚本上限 8；定时最小 10 ms；轮询 10 ms。
- 传感器驱动键 `config.driver`：`dht11`（temperature/humidity）、`dht22`（temperature/humidity）、`ds18b20`（temperature）；芯片内部温度用 `sensor.chip_temp`。
- 原生积木文案为示意，界面以编辑器本地化为准。

## 2. 分类

| 分类 ID | 名称 | 扩展 ID | 原生分类 | 积木数 |
| --- | --- | --- | --- | --- |
| events | 事件 | nxevent | events | 6 |
| screen | 屏幕 | nxui | — | 10 |
| display | 屏幕配置 | nxdisp | — | 1 |
| pins | 引脚 | nxgpio | — | 6 |
| sensors | 传感器 | nxsensor | — | 2 |
| devices | 模块控制 | nxdev | — | 6 |
| timer | 定时 | nxtimer | — | 4 |
| serial | 串口 | nxserial | — | 5 |
| bus | 总线 | nxbus | — | 3 |
| network | 网络 | nxnet | — | 3 |
| control | 控制 | nxctrl | control | 9 |
| operators | 运算 | — | operators | 16 |
| variables | 变量 | — | variables | 3 |
| functions | 自制积木 | nxfunc | myBlocks | 7 |

## 3. 积木清单

### 事件（events）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `event_whenflagclicked` | events | hat | 当设备启动时 | — | `event.on_boot` | P2 | 已上线 | 设备启动（模拟开始）后执行一次。复用绿旗积木并改文案。 |
| `event_whenbroadcastreceived` | events | hat | 当收到 [BROADCAST_OPTION] | BROADCAST_OPTION: string = message1 → message | `event.on_message` | P2 | 已上线 | 收到指定广播时执行脚本。 |
| `event_broadcast` | events | command | 广播 [BROADCAST_INPUT] | BROADCAST_INPUT: string = message1 → message | `event.emit` | P2 | 已上线 | 投递广播，不等待处理完成。 |
| `event_broadcastandwait` | events | command | 广播 [BROADCAST_INPUT] 并等待 | BROADCAST_INPUT: string = message1 → message | `event.emit_wait` | P2 | 已上线 | 投递广播并等待所有接收脚本结束。生成支持推迟到 P2。 |
| `nxevent_whenWidgetEvent` | events | hat | 当 [WIDGET] [EVENT] 时 | WIDGET: widget ← ui.pages[].widgets[] → widgetId<br>EVENT: menu {onClick, onPressed, onReleased, onLongPress, onValueChanged} → eventType | `event.on_widget` | P2 | 已上线 | 用户操作控件产生对应事件时执行脚本；同一脚本未结束时再次触发则忽略。onValueChanged 同时覆盖 onCheckedChanged。 |
| `nxevent_whenPageEvent` | events | hat | 当 [EVENT] 页面 [PAGE] 时 | PAGE: page ← ui.pages[] → pageId<br>EVENT: menu {onPageEnter, onPageExit} → eventType | `event.on_page` | P2 | 已上线 | 进入或离开指定页面时执行脚本。启动时首页也会产生一次进入事件。 |

### 屏幕（screen）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxui_setText` | screen | command | 将 [WIDGET] 的文本设为 [TEXT] | WIDGET: widget ← ui.pages[].widgets[][label/button/checkbox/radio/textarea] → widgetId<br>TEXT: string = 你好 → text | `ui.set_text` | P2 | 已上线 | 设置控件文本，数值自动转字符串。若该属性已绑定变量（含只读绑定），则写入同一 varId 的变量，由绑定刷新控件；绑定带 transform 或 format 时预检报错。未绑定时只改控件运行时属性。程序写入不触发「值改变」事件。 |
| `nxui_getValue` | screen | reporter | [WIDGET] 的值 | WIDGET: widget ← ui.pages[].widgets[] → widgetId | `ui.get_value` | P2 | 已上线 | 读取控件主属性（value / checked / on / text）。主属性已绑定变量时直接读取同一 varId 的变量。 |
| `nxui_setValue` | screen | command | 将 [WIDGET] 的值设为 [VALUE] | WIDGET: widget ← ui.pages[].widgets[][slider/bar/arc/gauge/spinbox/dropdown/led/switch/checkbox/radio] → widgetId<br>VALUE: number = 0 → value | `ui.set_value` | P2 | 已上线 | 设置控件主属性值，超出控件范围时截断。若该属性已绑定变量（含只读绑定），则写入同一 varId 的变量，由绑定刷新控件；绑定带 transform 或 format 时预检报错。未绑定时只改控件运行时属性。程序写入不触发「值改变」事件。 |
| `nxui_setColor` | screen | command | 将 [WIDGET] 的 [PART] 设为 [COLOR] | WIDGET: widget ← ui.pages[].widgets[] → widgetId<br>PART: menu {backgroundColor, textColor} → property<br>COLOR: color = #4C97FF → value | `ui.set_style` | P2 | 已上线 | 修改控件样式颜色。 |
| `nxui_setImage` | screen | command | 将 [WIDGET] 的图片设为 [ASSET] | WIDGET: widget ← ui.pages[].widgets[][image/image_button/icon] → widgetId<br>ASSET: asset ← assets.entries[] → assetId | `ui.set_image` | P2 | 已上线 | 切换图片控件显示的资源。 |
| `nxui_setVisible` | screen | command | [VISIBLE] [WIDGET] | WIDGET: widget ← ui.pages[].widgets[] → widgetId<br>VISIBLE: menu {1, 0} → visible | `ui.set_visible` | P2 | 已上线 | 显示或隐藏控件。 |
| `nxui_setEnabled` | screen | command | [ENABLED] [WIDGET] | WIDGET: widget ← ui.pages[].widgets[] → widgetId<br>ENABLED: menu {1, 0} → enabled | `ui.set_enabled` | P2 | 已上线 | 启用或禁用控件交互。 |
| `nxui_navigate` | screen | command | 切换到页面 [PAGE] | PAGE: page ← ui.pages[] → pageId | `ui.navigate` | P2 | 已上线 | 切换当前页面，依次产生旧页离开和新页进入事件。 |
| `nxui_isPage` | screen | boolean | 当前页面是 [PAGE]？ | PAGE: page ← ui.pages[] → pageId | `ui.is_page` | P2 | 已上线 | 判断当前显示的页面。用稳定 ID 比较，避免依赖页面名称。 |
| `nxui_setBacklight` | screen | command | 将屏幕背光设为 [BRIGHTNESS]% | BRIGHTNESS: number = 80 → brightness | `device.backlight` | P2 | 已上线 | 设置背光亮度；背光脚不支持 PWM 时按 0 / 非 0 开关。 |

### 屏幕配置（display）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxdisp_configureSpi` | display | hat | 屏幕 [MODEL] SCLK [SCLK] MOSI [MOSI] CS [CS] DC [DC] RST [RST] BL [BL] | MODEL: menu {ST7789, ILI9341, ST7796} → driverIc<br>SCLK: number = -1 → sclk<br>MOSI: number = -1 → mosi<br>CS: number = -1 → cs<br>DC: number = -1 → dc<br>RST: number = -1 → rst<br>BL: number = -1 → bl | `config.display_spi` | P2 | 已上线 | 配置积木，不参与运行。与 hardware.display 双向同步，全工程仅一块；生成器以 hardware.display 为准。 |

### 引脚（pins）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxgpio_digitalWrite` | pins | command | 将引脚 [PIN] 设为 [LEVEL] | PIN: pin ← hardware.pins[][output/input_output] → pinId<br>LEVEL: menu {1, 0} → level | `gpio.write` | P2 | 已上线 | 输出数字电平。菜单只列未被屏幕和总线占用的输出引脚。 |
| `nxgpio_digitalRead` | pins | boolean | 引脚 [PIN] 为高电平？ | PIN: pin ← hardware.pins[][input/input_output] → pinId | `gpio.read` | P2 | 已上线 | 读取引脚电平，高电平为真。 |
| `nxgpio_toggle` | pins | command | 翻转引脚 [PIN] | PIN: pin ← hardware.pins[][output/input_output] → pinId | `gpio.toggle` | P2 | 已上线 | 翻转输出引脚的当前电平。 |
| `nxgpio_analogRead` | pins | reporter | 读取引脚 [PIN] 的模拟值（[UNIT]） | PIN: pin ← hardware.pins[][adc] → pinId<br>UNIT: menu {raw, mv} → unit | `adc.read` | P2 | 已上线 | ADC 单次采样。raw 为 12 位原始值 0–4095，mv 为校准后的毫伏。 |
| `nxgpio_pwmWrite` | pins | command | 将引脚 [PIN] 的 PWM 占空比设为 [DUTY]% | PIN: pin ← hardware.pins[][pwm] → pinId<br>DUTY: number = 50 → dutyPercent | `pwm.set_duty` | P2 | 已上线 | 设置 PWM 占空比，越界截断。频率与分辨率在硬件配置的 LEDC 定时器级设置，默认 5000 Hz / 10 bit；同一定时器频率不一致由硬件预检报冲突。 |
| `nxgpio_whenEdge` | pins | hat | 当引脚 [PIN] 出现 [EDGE] 时 | PIN: pin ← hardware.pins[][input/input_output] → pinId<br>EDGE: menu {rising, falling, both} → edge<br>固定 eventType=onGpioEdge | `event.on_gpio_edge` | P2 | 已上线 | 引脚出现指定边沿时执行脚本。中断只投递事件，脚本在任务中运行。 |

### 传感器（sensors）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxsensor_read` | sensors | reporter | 读取 [SENSOR] 的 [METRIC] | SENSOR: peripheral ← hardware.peripherals[][sensor] → periphId<br>METRIC: menu {temperature, humidity} → metric | `sensor.read` | P2 | 已上线 | 读取传感器测量值。驱动由 peripheral.config.driver 指定，首批为 DHT11/DHT22、DS18B20（仅温度）。读取失败保留上次值并打一次日志。 |
| `nxsensor_chipTemp` | sensors | reporter | 芯片内部温度(℃) | — | `sensor.chip_temp` | P2 | 已上线 | 读取芯片内置温度传感器，反映芯片温度而非环境温度。 |

### 模块控制（devices）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxdev_setLed` | devices | command | 将 LED [DEVICE] [ON] | DEVICE: peripheral ← hardware.peripherals[][led] → periphId<br>ON: menu {1, 0} → on | `device.led` | P2 | 已上线 | 开关 LED，有效电平取外设配置。 |
| `nxdev_beep` | devices | command | 蜂鸣器 [DEVICE] 以 [FREQ] Hz 响 [MS] 毫秒 | DEVICE: peripheral ← hardware.peripherals[][buzzer] → periphId<br>FREQ: number = 2000 → freqHz<br>MS: number = 200 → durationMs | `device.buzzer` | P2 | 已上线 | 蜂鸣指定时长，期间当前脚本等待。有源蜂鸣器忽略频率。 |
| `nxdev_setServo` | devices | command | 将舵机 [DEVICE] 转到 [ANGLE] 度 | DEVICE: peripheral ← hardware.peripherals[][servo] → periphId<br>ANGLE: number = 90 → angle | `device.servo` | P2 | 已上线 | 设置舵机角度，越界截断。 |
| `nxdev_setMotor` | devices | command | 将电机 [DEVICE] 的状态设为 [STATE] | DEVICE: peripheral ← hardware.peripherals[][motor] → periphId<br>STATE: string = 1 → on | `device.motor_power` | P2 | 已上线 | 启动或停止电机。可调速电机启动时使用上次设定的速度。 |
| `nxdev_setMotorSpeed` | devices | command | 将电机 [DEVICE] 以 [SPEED]% [DIR] | DEVICE: peripheral ← hardware.peripherals[][motor] → periphId<br>SPEED: number = 50 → speed<br>DIR: menu {forward, reverse} → direction | `device.motor` | P2 | 已上线 | 设置电机速度和方向；不支持调速或反转的电机在预检时报错。 |
| `nxdev_setRelay` | devices | command | 将继电器 [DEVICE] [CLOSED] | DEVICE: peripheral ← hardware.peripherals[][relay] → periphId<br>CLOSED: menu {1, 0} → closed | `device.relay` | P2 | 已上线 | 控制继电器，有效电平取外设配置。relay 外设类型由 hardware-config 补充。 |

### 定时（timer）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxtimer_every` | timer | hat | 每隔 [MS] 毫秒 | MS: number = 1000 → intervalMs<br>固定 eventType=onTimer | `event.on_timer` | P2 | 已上线 | 周期执行脚本。上一次未结束则跳过本次。 |
| `nxtimer_once` | timer | hat | 启动 [MS] 毫秒后执行一次 | MS: number = 1000 → delayMs | `event.after_boot` | P2 | 已上线 | 设备启动后延时执行一次。 |
| `nxtimer_millis` | timer | reporter | 运行时长(毫秒) | — | `timer.millis` | P2 | 已上线 | 自启动或上次重置以来的毫秒数。 |
| `nxtimer_reset` | timer | command | 重置计时器 | — | `timer.reset` | P2 | 已上线 | 将运行时长读数归零，不影响周期事件。 |

### 串口（serial）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxserial_print` | serial | command | 串口打印 [TEXT] | TEXT: string = Hello Nexora → text | `log.print` | P2 | 已上线 | 向 stdout 输出一行（与调试代理帧通道分开，自动补 CRLF）。模拟时输出到串口面板。 |
| `nxserial_printVariable` | serial | command | 串口打印变量 [VARIABLE] | VARIABLE: variable ← logic.variables[] → varId | `log.print_var` | P2 | 已上线 | 以「变量名=值」格式向 stdout 输出一行（自动补 CRLF）。 |
| `nxserial_send` | serial | command | 向串口 [BUS] 发送 [TEXT] | BUS: bus ← hardware.buses[][UART] → busId<br>TEXT: string = OK → payload | `uart.send` | P2 | 已上线 | 向指定 UART 发送一行文本（追加 \r\n）。 |
| `nxserial_whenLine` | serial | hat | 当串口 [BUS] 收到一行时 | BUS: bus ← hardware.buses[][UART] → busId<br>固定 eventType=onUartReceive | `event.on_uart_line` | P2 | 已上线 | 指定 UART 收到以换行结尾的一行时执行脚本。接收行上限 128 字节，超出截断。 |
| `nxserial_received` | serial | reporter | 串口收到的内容 | — | `uart.received_line` | P2 | 已上线 | 触发当前脚本的那一行内容（不含换行）；在其他脚本中为空串。 |

### 总线（bus）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxbus_i2cWrite` | bus | command | I2C [BUS] 地址 [ADDR] 寄存器 [REG] 写入 [VALUE] | BUS: bus ← hardware.buses[][I2C] → busId<br>ADDR: number = 60 → address<br>REG: number = 0 → reg<br>VALUE: number = 0 → value | `i2c.write_reg` | P3 | 已上线 | 向 I2C 设备寄存器写一个字节。 |
| `nxbus_i2cRead` | bus | reporter | I2C [BUS] 地址 [ADDR] 寄存器 [REG] 的值 | BUS: bus ← hardware.buses[][I2C] → busId<br>ADDR: number = 60 → address<br>REG: number = 0 → reg | `i2c.read_reg` | P3 | 已上线 | 从 I2C 设备寄存器读一个字节，失败返回 -1。 |
| `nxbus_spiTransfer` | bus | reporter | SPI [BUS] 片选 [PIN] 传输 [VALUE] | BUS: bus ← hardware.buses[][SPI] → busId<br>PIN: pin ← hardware.pins[][output/input_output] → pinId<br>VALUE: number = 0 → value | `spi.transfer_byte` | P3 | 已上线 | 全双工传输一个字节并返回收到的字节。 |

### 网络（network）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `nxnet_wifiConnect` | network | command | 连接 Wi-Fi [SSID]（凭据 [CRED]） | SSID: string → ssid<br>CRED: string → credentialRef | `net.wifi_connect` | P4 | 已上线 | 连接 Wi-Fi。积木中不保存明文密码。 |
| `nxnet_isConnected` | network | boolean | Wi-Fi 已连接？ | — | `net.wifi_connected` | P4 | 已上线 | Wi-Fi 是否已连接并取得 IP。 |
| `nxnet_mqttPublish` | network | command | MQTT 向 [TOPIC] 发布 [PAYLOAD] | TOPIC: string = nexora/data → topic<br>PAYLOAD: string → payload<br>固定 qos=0 | `net.mqtt_publish` | P4 | 已上线 | 发布 MQTT 消息。其余网络积木在 P4 补全。 |

### 控制（control）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `control_wait` | control | command | 等待 [DURATION] 秒 | DURATION: number = 1 → ms<br>ms = round(DURATION × 1000) | `ctrl.delay_ms` | P2 | 已上线 | 当前脚本等待并让出逻辑锁。 |
| `control_repeat` | control | loop | 重复执行 [TIMES] 次 | TIMES: number = 10 → times<br>SUBSTACK → body | `ctrl.repeat` | P2 | 已上线 | 重复执行固定次数，次数只求值一次。 |
| `control_forever` | control | loop | 重复执行 | SUBSTACK → body | `ctrl.forever` | P2 | 已上线 | 无限循环，每轮让出一次。 |
| `control_if` | control | conditional | 如果 [CONDITION] 那么 | CONDITION: boolean → condition<br>SUBSTACK → thenChildren | `ctrl.if` | P2 | 已上线 | 条件分支。 |
| `control_if_else` | control | conditional | 如果 [CONDITION] 那么 … 否则 | CONDITION: boolean → condition<br>SUBSTACK → thenChildren<br>SUBSTACK2 → elseChildren | `ctrl.if` | P2 | 已上线 | 带否则分支的条件分支。 |
| `control_wait_until` | control | command | 等待 [CONDITION] | CONDITION: boolean → condition | `ctrl.wait_until` | P2 | 已上线 | 轮询等待直到条件成立，轮询间隔 10 ms。 |
| `control_repeat_until` | control | loop | 重复执行直到 [CONDITION] | CONDITION: boolean → condition<br>SUBSTACK → body | `ctrl.repeat_until` | P2 | 已上线 | 条件不成立时重复执行。 |
| `control_stop` | control | command | 停止 [STOP_OPTION] | STOP_OPTION: menu {all, this script} → scope | `ctrl.stop` | P2 | 已上线 | 停止本脚本或全部脚本。 |
| `nxctrl_break` | control | command | 跳出循环 | — | `ctrl.break` | P2 | 已上线 | 跳出最内层循环；不在循环内时预检报错。 |

### 运算（operators）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `operator_add` | operators | reporter | [NUM1] + [NUM2] | NUM1: number = 0 → left<br>NUM2: number = 0 → right | `expr.add` | P2 | 已上线 | 二元运算 +，按 float32 计算。 |
| `operator_subtract` | operators | reporter | [NUM1] - [NUM2] | NUM1: number = 0 → left<br>NUM2: number = 0 → right | `expr.sub` | P2 | 已上线 | 二元运算 -，按 float32 计算。 |
| `operator_multiply` | operators | reporter | [NUM1] * [NUM2] | NUM1: number = 0 → left<br>NUM2: number = 0 → right | `expr.mul` | P2 | 已上线 | 二元运算 *，按 float32 计算。 |
| `operator_divide` | operators | reporter | [NUM1] / [NUM2] | NUM1: number = 0 → left<br>NUM2: number = 0 → right | `expr.div` | P2 | 已上线 | 除法，按 float32 计算；除零得 0。 |
| `operator_mod` | operators | reporter | [NUM1] 除以 [NUM2] 的余数 | NUM1: number = 0 → left<br>NUM2: number = 0 → right | `expr.mod` | P2 | 已上线 | 取余，结果符号与除数相同；除零得 0。 |
| `operator_random` | operators | reporter | 在 [FROM] 和 [TO] 之间取随机数 | FROM: number = 0 → left<br>TO: number = 0 → right | `expr.random` | P2 | 已上线 | 闭区间随机数；两端均为整数时返回整数。 |
| `operator_gt` | operators | boolean | [OPERAND1] > [OPERAND2] | OPERAND1: string → left<br>OPERAND2: string = 50 → right | `expr.gt` | P2 | 已上线 | 数值大于比较。 |
| `operator_lt` | operators | boolean | [OPERAND1] < [OPERAND2] | OPERAND1: string → left<br>OPERAND2: string = 50 → right | `expr.lt` | P2 | 已上线 | 数值小于比较。 |
| `operator_equals` | operators | boolean | [OPERAND1] = [OPERAND2] | OPERAND1: string → left<br>OPERAND2: string = 50 → right | `expr.eq` | P2 | 已上线 | 相等比较：数值直接用 ==，字符串区分大小写。 |
| `operator_and` | operators | boolean | [OPERAND1] 与 [OPERAND2] | OPERAND1: boolean → left<br>OPERAND2: boolean → right | `expr.and` | P2 | 已上线 | 逻辑与。 |
| `operator_or` | operators | boolean | [OPERAND1] 或 [OPERAND2] | OPERAND1: boolean → left<br>OPERAND2: boolean → right | `expr.or` | P2 | 已上线 | 逻辑或。 |
| `operator_not` | operators | boolean | [OPERAND] 不成立 | OPERAND: boolean → operand | `expr.not` | P2 | 已上线 | 逻辑非。 |
| `operator_join` | operators | reporter | 连接 [STRING1] 和 [STRING2] | STRING1: string = a → left<br>STRING2: string = b → right | `expr.concat` | P2 | 已上线 | UTF-8 字符串拼接，上限 128 字节，超长按字符边界截断。 |
| `operator_length` | operators | reporter | [STRING] 的字符数 | STRING: string = a → value | `expr.length` | P2 | 已上线 | UTF-8 字符串的字符数。 |
| `operator_round` | operators | reporter | 四舍五入 [NUM] | NUM: number = 0 → value | `expr.round` | P2 | 已上线 | 四舍五入取整。 |
| `operator_mathop` | operators | reporter | [OPERATOR] [NUM] | OPERATOR: menu {abs, floor, ceiling, sqrt, sin, cos, tan, asin, acos, atan, ln, log, e ^, 10 ^} → func<br>NUM: number = 0 → value | `expr.math` | P2 | 已上线 | 数学函数，三角函数使用角度。 |

### 变量（variables）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `data_variable` | variables | reporter | [VARIABLE] | VARIABLE: variable ← logic.variables[] → varId | `var.get` | P2 | 已上线 | 读取变量。varId 与控件绑定使用的 variableId 相同。 |
| `data_setvariableto` | variables | command | 将 [VARIABLE] 设为 [VALUE] | VARIABLE: variable ← logic.variables[] → varId<br>VALUE: string = 0 → value | `var.set` | P2 | 已上线 | 写入变量并刷新所有绑定该变量的控件。 |
| `data_changevariableby` | variables | command | 将 [VARIABLE] 增加 [VALUE] | VARIABLE: variable ← logic.variables[] → varId<br>VALUE: number = 1 → delta | `var.change` | P2 | 已上线 | 数值变量累加。int32 溢出按无符号运算回绕。 |

### 自制积木（functions）

| opcode | 分类 | 形状 | 文案 | 参数 / 下拉来源 → IR 参数 | IR op | 阶段 | P1 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `procedures_definition` | functions | hat | 定义函数 | — | `fn.define` | P2 | 已上线 | 定义带参数的函数。 |
| `procedures_call` | functions | command | 调用函数 | — | `fn.call` | P2 | 已上线 | 调用自制函数。 |
| `argument_reporter_string_number` | functions | reporter | [VALUE] | VALUE: string = x → name | `fn.arg` | P2 | 已上线 | 读取函数形参。 |
| `argument_reporter_boolean` | functions | boolean | [VALUE] | VALUE: string = x → name | `fn.arg` | P2 | 已上线 | 读取布尔形参。 |
| `nxfunc_return` | functions | command | 返回 [VALUE] | VALUE: string = 0 → value | `fn.return` | P3 | 已上线 | 从带返回值的函数返回。 |
| `nxfunc_callC` | functions | command | 调用 C 函数 [NAME] | NAME: string = user_fn → name | `fn.call_c` | P3 | 已上线 | 调用 user/ 下导出的无参 C 函数。 |
| `nxfunc_rawC` | functions | command | 自定义 C 代码 [CODE] | CODE: string → rawCode | `raw_c` | P3 | 已上线 | 保存无法转成积木的 C 语句，原文不丢失。 |

## 4. IR 操作表

| op | 类别 | kind | 目标 | 参数 | 返回 | C 接口 | 旧版对应 | 语义 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `event.on_boot` | statement | event_handler | — | — | — | — | 同名 | 设备启动（模拟开始）后执行一次。复用绿旗积木并改文案。 |
| `event.on_message` | statement | event_handler | — | message: string | — | — | 新增 | 收到指定广播时执行脚本。 |
| `event.emit` | statement | logic_statement | — | message: string | — | — | 新增 | 投递广播，不等待处理完成。 |
| `event.emit_wait` | statement | logic_statement | — | message: string | — | — | 新增 | 投递广播并等待所有接收脚本结束。生成支持推迟到 P2。 |
| `event.on_widget` | statement | event_handler | widgetId | widgetId: ref, eventType: enum | — | `nexora_ui_bind_event(widgetId, eventType, handler)` | 旧 event.on_click 等，参数 widgetId/eventType 不变 | 用户操作控件产生对应事件时执行脚本；同一脚本未结束时再次触发则忽略。onValueChanged 同时覆盖 onCheckedChanged。 |
| `event.on_page` | statement | event_handler | pageId | pageId: ref, eventType: enum | — | `nexora_ui_bind_page_event(pageId, eventType, handler)` | 新增 | 进入或离开指定页面时执行脚本。启动时首页也会产生一次进入事件。 |
| `ui.set_text` | statement | ui_op | widgetId | widgetId: ref, text: any* | — | `nexora_ui_set_text(widgetId, text)` | 同名 | 设置控件文本，数值自动转字符串。若该属性已绑定变量（含只读绑定），则写入同一 varId 的变量，由绑定刷新控件；绑定带 transform 或 format 时预检报错。未绑定时只改控件运行时属性。程序写入不触发「值改变」事件。 |
| `ui.get_value` | expression | logic_expression | widgetId | widgetId: ref | any | `nexora_ui_get_value(widgetId)` | 新增 | 读取控件主属性（value / checked / on / text）。主属性已绑定变量时直接读取同一 varId 的变量。 |
| `ui.set_value` | statement | ui_op | widgetId | widgetId: ref, value: number* | — | `nexora_ui_set_value(widgetId, value)` | 同名，并合并旧 ui.set_led_state | 设置控件主属性值，超出控件范围时截断。若该属性已绑定变量（含只读绑定），则写入同一 varId 的变量，由绑定刷新控件；绑定带 transform 或 format 时预检报错。未绑定时只改控件运行时属性。程序写入不触发「值改变」事件。 |
| `ui.set_style` | statement | ui_op | widgetId | widgetId: ref, property: enum, value: color* | — | `nexora_ui_set_style(widgetId, property, value)` | 同名 | 修改控件样式颜色。 |
| `ui.set_image` | statement | ui_op | widgetId | widgetId: ref, assetId: ref | — | `nexora_ui_set_image(widgetId, assetId)` | 新增 | 切换图片控件显示的资源。 |
| `ui.set_visible` | statement | ui_op | widgetId | widgetId: ref, visible: bool* | — | `nexora_ui_set_visible(widgetId, visible)` | 同名 | 显示或隐藏控件。 |
| `ui.set_enabled` | statement | ui_op | widgetId | widgetId: ref, enabled: bool* | — | `nexora_ui_set_enabled(widgetId, enabled)` | 新增 | 启用或禁用控件交互。 |
| `ui.navigate` | statement | ui_op | pageId | pageId: ref | — | `nexora_ui_navigate(pageId)` | ir-sync 同名；旧 codegen 为 ui.switch_page | 切换当前页面，依次产生旧页离开和新页进入事件。 |
| `ui.is_page` | expression | logic_expression | pageId | pageId: ref | bool | `nexora_ui_is_page(pageId)` | 新增 | 判断当前显示的页面。用稳定 ID 比较，避免依赖页面名称。 |
| `device.backlight` | statement | hardware_op | — | brightness: number* | — | `nexora_bsp_set_backlight(brightness)` | 同名 | 设置背光亮度；背光脚不支持 PWM 时按 0 / 非 0 开关。 |
| `config.display_spi` | statement | hardware_op | — | driverIc: enum, sclk: number, mosi: number, cs: number, dc: number, rst: number, bl: number | — | — | 新增 | 配置积木，不参与运行。与 hardware.display 双向同步，全工程仅一块；生成器以 hardware.display 为准。 |
| `gpio.write` | statement | hardware_op | pinId | pinId: ref, level: number* | — | `nexora_gpio_write(pinId, level)` | 同名 | 输出数字电平。菜单只列未被屏幕和总线占用的输出引脚。 |
| `gpio.read` | expression | logic_expression | pinId | pinId: ref | bool | `nexora_gpio_read(pinId)` | 同名；旧版是写入 targetVarId 的语句，现改为表达式 | 读取引脚电平，高电平为真。 |
| `gpio.toggle` | statement | hardware_op | pinId | pinId: ref | — | `nexora_gpio_toggle(pinId)` | 新增 | 翻转输出引脚的当前电平。 |
| `adc.read` | expression | logic_expression | pinId | pinId: ref, unit: enum | int32 | `nexora_adc_read(pinId, unit)` | 同名；旧版用 periphId + targetVarId | ADC 单次采样。raw 为 12 位原始值 0–4095，mv 为校准后的毫伏。 |
| `pwm.set_duty` | statement | hardware_op | pinId | pinId: ref, dutyPercent: number* | — | `nexora_pwm_set(pinId, dutyPercent)` | 同名；旧版用 periphId + freqHz | 设置 PWM 占空比，越界截断。频率与分辨率在硬件配置的 LEDC 定时器级设置，默认 5000 Hz / 10 bit；同一定时器频率不一致由硬件预检报冲突。 |
| `event.on_gpio_edge` | statement | event_handler | pinId | pinId: ref, edge: enum, eventType: enum | — | `nexora_gpio_bind_edge(pinId, edge, handler)` | 新增 | 引脚出现指定边沿时执行脚本。中断只投递事件，脚本在任务中运行。 |
| `sensor.read` | expression | logic_expression | periphId | periphId: ref, metric: enum | float32 | `nexora_sensor_read(periphId, metric)` | 同名；旧版是写入 targetVarId 的语句 | 读取传感器测量值。驱动由 peripheral.config.driver 指定，首批为 DHT11/DHT22、DS18B20（仅温度）。读取失败保留上次值并打一次日志。 |
| `sensor.chip_temp` | expression | logic_expression | — | — | float32 | `nexora_sensor_read_chip_temp()` | 新增 | 读取芯片内置温度传感器，反映芯片温度而非环境温度。 |
| `device.led` | statement | hardware_op | periphId | periphId: ref, on: bool* | — | `nexora_dev_set_led(periphId, on)` | 同名 | 开关 LED，有效电平取外设配置。 |
| `device.buzzer` | statement | hardware_op | periphId | periphId: ref, freqHz: number*, durationMs: number* | — | `nexora_dev_beep(periphId, freqHz, durationMs)` | 同名 | 蜂鸣指定时长，期间当前脚本等待。有源蜂鸣器忽略频率。 |
| `device.servo` | statement | hardware_op | periphId | periphId: ref, angle: number* | — | `nexora_dev_set_servo(periphId, angle)` | 同名 | 设置舵机角度，越界截断。 |
| `device.motor_power` | statement | hardware_op | periphId | periphId: ref, on: bool* | — | `nexora_dev_set_motor_power(periphId, on)` | 对应示例项目旧 peripheral.gpio_write | 启动或停止电机。可调速电机启动时使用上次设定的速度。 |
| `device.motor` | statement | hardware_op | periphId | periphId: ref, speed: number*, direction: enum | — | `nexora_dev_set_motor(periphId, speed, direction)` | 同名 | 设置电机速度和方向；不支持调速或反转的电机在预检时报错。 |
| `device.relay` | statement | hardware_op | periphId | periphId: ref, closed: bool* | — | `nexora_dev_set_relay(periphId, closed)` | 同名 | 控制继电器，有效电平取外设配置。relay 外设类型由 hardware-config 补充。 |
| `event.on_timer` | statement | event_handler | — | intervalMs: number, eventType: enum | — | `nexora_timer_start_every(intervalMs, handler)` | 新增 | 周期执行脚本。上一次未结束则跳过本次。 |
| `event.after_boot` | statement | event_handler | — | delayMs: number | — | `nexora_timer_start_once(delayMs, handler)` | 新增 | 设备启动后延时执行一次。 |
| `timer.millis` | expression | logic_expression | — | — | int32 | `nexora_timer_get_millis()` | 新增 | 自启动或上次重置以来的毫秒数。 |
| `timer.reset` | statement | logic_statement | — | — | — | `nexora_timer_reset()` | 新增 | 将运行时长读数归零，不影响周期事件。 |
| `log.print` | statement | hardware_op | — | text: any* | — | `nexora_log_print(text)` | 新增 | 向 stdout 输出一行（与调试代理帧通道分开，自动补 CRLF）。模拟时输出到串口面板。 |
| `log.print_var` | statement | hardware_op | varId | varId: ref | — | `nexora_log_print_var(varId)` | 新增 | 以「变量名=值」格式向 stdout 输出一行（自动补 CRLF）。 |
| `uart.send` | statement | hardware_op | busId | busId: ref, payload: any* | — | `nexora_uart_send(busId, payload)` | 同名 | 向指定 UART 发送一行文本（追加 \r\n）。 |
| `event.on_uart_line` | statement | event_handler | busId | busId: ref, eventType: enum | — | `nexora_uart_bind_line(busId, handler)` | 新增 | 指定 UART 收到以换行结尾的一行时执行脚本。接收行上限 128 字节，超出截断。 |
| `uart.received_line` | expression | logic_expression | — | — | string | `nexora_uart_get_line()` | 新增 | 触发当前脚本的那一行内容（不含换行）；在其他脚本中为空串。 |
| `i2c.write_reg` | statement | hardware_op | busId | busId: ref, address: number*, reg: number*, value: number* | — | `nexora_i2c_write_reg(busId, address, reg, value)` | 旧 i2c.write(data) | 向 I2C 设备寄存器写一个字节。 |
| `i2c.read_reg` | expression | logic_expression | busId | busId: ref, address: number*, reg: number* | int32 | `nexora_i2c_read_reg(busId, address, reg)` | 新增 | 从 I2C 设备寄存器读一个字节，失败返回 -1。 |
| `spi.transfer_byte` | expression | logic_expression | busId | busId: ref, pinId: ref, value: number* | int32 | `nexora_spi_transfer_byte(busId, pinId, value)` | 旧 spi.transfer(txHex) | 全双工传输一个字节并返回收到的字节。 |
| `net.wifi_connect` | statement | hardware_op | — | ssid: string*, credentialRef: string* | — | `nexora_net_connect_wifi(ssid, credentialRef)` | 同名；password 改为 credentialRef | 连接 Wi-Fi。积木中不保存明文密码。 |
| `net.wifi_connected` | expression | logic_expression | — | — | bool | `nexora_net_is_wifi_connected()` | 新增 | Wi-Fi 是否已连接并取得 IP。 |
| `net.mqtt_publish` | statement | hardware_op | — | topic: string*, payload: any*, qos: number | — | `nexora_net_publish_mqtt(topic, payload, qos)` | 同名 | 发布 MQTT 消息。其余网络积木在 P4 补全。 |
| `ctrl.delay_ms` | statement | logic_statement | — | ms: number* | — | `nexora_rt_delay_ms(ms)` | 同名 | 当前脚本等待并让出逻辑锁。 |
| `ctrl.repeat` | statement | logic_statement | — | times: number*, body?: block | — | — | 同名 | 重复执行固定次数，次数只求值一次。 |
| `ctrl.forever` | statement | logic_statement | — | body?: block | — | — | 新增 | 无限循环，每轮让出一次。 |
| `ctrl.if` | statement | logic_statement | — | condition: bool*, thenChildren: block, elseChildren?: block | — | — | ir-sync 同名；旧 codegen 为 if | 条件分支。 |
| `ctrl.wait_until` | statement | logic_statement | — | condition: bool* | — | — | 新增 | 轮询等待直到条件成立，轮询间隔 10 ms。 |
| `ctrl.repeat_until` | statement | logic_statement | — | condition: bool*, body?: block | — | — | 新增 | 条件不成立时重复执行。 |
| `ctrl.stop` | statement | logic_statement | — | scope: enum | — | `nexora_rt_stop(scope)` | 新增 | 停止本脚本或全部脚本。 |
| `ctrl.break` | statement | logic_statement | — | — | — | — | 同名 | 跳出最内层循环；不在循环内时预检报错。 |
| `expr.add` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 二元运算 +，按 float32 计算。 |
| `expr.sub` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 二元运算 -，按 float32 计算。 |
| `expr.mul` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 二元运算 *，按 float32 计算。 |
| `expr.div` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 除法，按 float32 计算；除零得 0。 |
| `expr.mod` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 取余，结果符号与除数相同；除零得 0。 |
| `expr.random` | expression | logic_expression | — | left: number*, right: number* | float32 | — | 新增 | 闭区间随机数；两端均为整数时返回整数。 |
| `expr.gt` | expression | logic_expression | — | left: any*, right: any* | bool | — | 新增 | 数值大于比较。 |
| `expr.lt` | expression | logic_expression | — | left: any*, right: any* | bool | — | 新增 | 数值小于比较。 |
| `expr.eq` | expression | logic_expression | — | left: any*, right: any* | bool | — | 新增 | 相等比较：数值直接用 ==，字符串区分大小写。 |
| `expr.and` | expression | logic_expression | — | left: bool*, right: bool* | bool | — | 新增 | 逻辑与。 |
| `expr.or` | expression | logic_expression | — | left: bool*, right: bool* | bool | — | 新增 | 逻辑或。 |
| `expr.not` | expression | logic_expression | — | operand: bool* | bool | — | 新增 | 逻辑非。 |
| `expr.concat` | expression | logic_expression | — | left: any*, right: any* | string | — | 新增 | UTF-8 字符串拼接，上限 128 字节，超长按字符边界截断。 |
| `expr.length` | expression | logic_expression | — | value: any* | int32 | — | 新增 | UTF-8 字符串的字符数。 |
| `expr.round` | expression | logic_expression | — | value: number* | int32 | — | 新增 | 四舍五入取整。 |
| `expr.math` | expression | logic_expression | — | func: enum, value: number* | float32 | — | 新增 | 数学函数，三角函数使用角度。 |
| `var.get` | expression | variable_ref | varId | varId: ref | any | `nexora_var_get_<cSymbol>()` | 新增 | 读取变量。varId 与控件绑定使用的 variableId 相同。 |
| `var.set` | statement | logic_statement | varId | varId: ref, value: any* | — | `nexora_var_set_<cSymbol>(value)` | 同名 | 写入变量并刷新所有绑定该变量的控件。 |
| `var.change` | statement | logic_statement | varId | varId: ref, delta: number* | — | `nexora_var_add_<cSymbol>(delta)` | 同名 | 数值变量累加。int32 溢出按无符号运算回绕。 |
| `fn.define` | statement | logic_statement | — | name: string, params?: list | — | — | 新增 | 定义带参数的函数。 |
| `fn.call` | statement | function_call | — | name: string, args?: list* | — | — | 同名 | 调用自制函数。 |
| `fn.arg` | expression | logic_expression | — | name: string | any | — | 新增 | 读取函数形参。 |
| `fn.return` | statement | logic_statement | — | value: any* | — | — | 同名 | 从带返回值的函数返回。 |
| `fn.call_c` | statement | function_call | — | name: string | — | — | 新增 | 调用 user/ 下导出的无参 C 函数。 |
| `raw_c` | statement | custom_code | — | rawCode: string | — | — | 新增 | 保存无法转成积木的 C 语句，原文不丢失。 |

旧 op 别名（仅导入时使用）：`if` → `ctrl.if`，`ui.switch_page` → `ui.navigate`，`ui.set_led_state` → `ui.set_value`，`event.on_click` → `event.on_widget`。

导入时需展开改写的旧 op：

| 旧 op | 改写为 |
| --- | --- |
| `var.toggle` | `var.set` + `expr.not` + `var.get` |
| `var.string_concat` | `var.set` + `expr.concat` |
| `peripheral.gpio_write` | `device.motor_power` + `device.relay` + `device.led` + `gpio.write` |
| `ui.set_text_conditional` | `ctrl.if` + `ui.set_text` + `var.get` |
| `ctrl.while` | `ctrl.repeat_until` + `expr.not` |
| `event.on_pressed` | `event.on_widget` |
| `event.on_released` | `event.on_widget` |
| `event.on_long_press` | `event.on_widget` |
| `event.on_value_changed` | `event.on_widget` |
| `event.on_checked_changed` | `event.on_widget` |
| `event.on_page_load` | `event.on_page` |
| `event.on_page_enter` | `event.on_page` |
| `event.on_page_exit` | `event.on_page` |

P3 首批生成范围：`event.on_boot`、`event.on_message`、`event.emit`、`event.emit_wait`、`event.on_widget`、`event.on_page`、`ui.set_text`、`ui.get_value`、`ui.set_value`、`ui.set_style`、`ui.set_image`、`ui.set_visible`、`ui.set_enabled`、`ui.navigate`、`ui.is_page`、`device.backlight`、`config.display_spi`、`gpio.write`、`gpio.read`、`gpio.toggle`、`adc.read`、`pwm.set_duty`、`event.on_gpio_edge`、`sensor.read`、`sensor.chip_temp`、`device.led`、`device.buzzer`、`device.servo`、`device.motor_power`、`device.motor`、`device.relay`、`event.on_timer`、`event.after_boot`、`timer.millis`、`timer.reset`、`log.print`、`log.print_var`、`uart.send`、`event.on_uart_line`、`uart.received_line`、`i2c.write_reg`、`i2c.read_reg`、`spi.transfer_byte`、`net.wifi_connect`、`net.wifi_connected`、`net.mqtt_publish`、`ctrl.delay_ms`、`ctrl.repeat`、`ctrl.forever`、`ctrl.if`、`ctrl.wait_until`、`ctrl.repeat_until`、`ctrl.stop`、`ctrl.break`、`expr.add`、`expr.sub`、`expr.mul`、`expr.div`、`expr.mod`、`expr.random`、`expr.gt`、`expr.lt`、`expr.eq`、`expr.and`、`expr.or`、`expr.not`、`expr.concat`、`expr.length`、`expr.round`、`expr.math`、`var.get`、`var.set`、`var.change`、`fn.define`、`fn.call`、`fn.arg`、`fn.return`、`fn.call_c`、`raw_c`。

## 5. 与代码生成与构建烧录工程师的确认结果

| 编号 | 主题 | 状态 | 结论 | 原问题 | 原建议 |
| --- | --- | --- | --- | --- | --- |
| Q1 | 操作命名 | 已确认 | 同意。本表为唯一 op 命名，旧名只在导入时经 LEGACY_OP_ALIASES 映射。 | 是否同意以本表 op 为唯一命名，并统一旧版分歧（ui.navigate / ui.switch_page、ctrl.if / if、event.on_widget / event.on_click）？ | 新生成器只认本表；旧名仅在旧项目导入时映射。 |
| Q2 | 表达式编码 | 已确认 | 同意。生成器按 argument 边拓扑展开；{$expr} 指向的节点必须是表达式类 op，否则预检报错。 | 可接受表达式的参数如何嵌入 IrNode.params？ | 字面量直接存值；表达式存 { $expr: irNodeId }，并加一条 argument 边。子语句块存 IrNodeId[]，事件体仍用 children。 |
| Q3 | 读取类操作 | 已确认 | 同意。gpio.read、adc.read、sensor.read 改为表达式。 | gpio.read、adc.read、sensor.read 从「写入 targetVarId 的语句」改为表达式，是否接受？ | 改为表达式，赋值由 var.set 承担。 |
| Q4 | ADC / PWM 引用对象 | 已确认 | 使用 pinId。PWM 频率与分辨率放硬件配置（LEDC 定时器级，默认 5000 Hz / 10 bit）；同一定时器频率不一致由硬件预检报冲突。 | adc.read、pwm.set_duty 引用 pinId 还是沿用 periphId？PWM 频率放在哪里配置？ | 引用 pinId；频率放硬件配置（PWM 总线 params.freqHz），默认 5000 Hz。 |
| Q5 | 绑定控件的写入 | 已确认 | 同意。写回变量；绑定带 transform 或 format 时预检报错。 | 对已绑定变量的控件执行 ui.set_value / ui.set_text 时，写回变量还是报错？只读绑定（direction=read）是否同样处理？ | 一律写回同一 varId；若绑定带 transform 或 format，预检报错，要求直接改变量。 |
| Q6 | C 接口与对象标识 | 已确认 | C 接口统一为 nexora_<域>_<动作>；对外宏/符号用可读 ID（如 NX_W_btn_start），固件内部用枚举。 | cApi 列的 nexora_* 命名是否可用？固件里对象用字符串 ID 还是生成的枚举/指针？ | 代码模式的规范化 C 保留可读符号；固件内部可用枚举索引，由生成器映射。 |
| Q7 | 数值语义 | 已确认 | 修正。int32 溢出按无符号运算回绕实现，避免有符号溢出的未定义行为；除零得 0；取余符号随除数；比较直接用 ==。 | 除零、负数取余、float32 相等比较、int32 溢出的行为？ | 除零得 0 并记一次警告日志；取余符号随除数；比较直接用 ==；int32 溢出截断到边界。模拟端与固件端共用对照用例。 |
| Q8 | 字符串 | 已确认 | 同意。字符串全部为 UTF-8，上限 128 字节，按字符边界截断；长度按字符；比较区分大小写。 | 定长缓冲上限、超长处理、expr.length 按字节还是字符、比较是否区分大小写？ | 上限 128 字节，超长按 UTF-8 字符边界截断；长度按字符；比较区分大小写。 |
| Q9 | 事件与调度 | 已确认 | 忽略重复触发；并发上限 8；定时最小 10 ms；轮询 10 ms。首版支持 stop（停止本脚本或全部脚本）；event.emit_wait 推迟到 P2。 | 确认重复触发忽略、并发脚本上限 8、nxtimer_every 最小 10 ms、ctrl.wait_until 轮询间隔，以及 event.emit_wait 和 ctrl.stop 是否首版支持。 | 轮询间隔 10 ms；event.emit_wait 与 ctrl.stop(all) 若成本高，可推迟到 P3 之后。 |
| Q10 | 传感器与驱动 | 已确认 | 用 config.driver 标识驱动。首批驱动：DHT11/DHT22、DS18B20、芯片内部温度。读取失败保留上次值并打一次日志。 | 首批驱动（ADC 模拟量、AHT20、SHT30、BMP280）及 peripheral.config 中标识驱动的键名？读取失败返回什么？ | config.driver 标识驱动；失败时保留上次有效值并记日志。 |
| Q11 | 电机与继电器 | 已确认 | 电机启停与调速拆为两个 op；新增 relay 外设类型，由代码生成负责人在 hardware-config 补充。 | device.motor_power 与 device.motor 分开是否合适？继电器是否需要在 PeripheralKind 中新增 relay？ | 保留两个 op；建议新增 relay 类型，过渡期用 gpio_output。 |
| Q12 | 串口 | 已确认 | log 走 stdout，与调试代理帧通道分开；自动补 CRLF；接收行上限 128 字节，超出截断。 | log.print 走 ESP_LOG 还是原始 stdout？uart.send 是否自动追加换行？接收行最大长度？ | 原始 stdout 输出，便于上位机解析；自动追加 CRLF；接收行上限 128 字节。 |
| Q13 | 示例项目 | 已确认 | P2 重新生成 IR 缓存；旧 op 在导入时映射。 | fixtures 中的 logic.ir 仍是旧 op（event.on_click、var.toggle、peripheral.gpio_write、ui.set_text_conditional），是否需要生成器兼容？ | logic.ir 是可重建缓存，P2 由 blocks-ir 重新生成；在此之前如需实编，请告知是否保留兼容。 |
| Q14 | 无触摸屏 | 待架构确认 | 建议使用持久字段 hardware.input.touch.fallbackPinId，待架构确认。 | 控件事件映射到实体按键（DerivedEvent.fallbackPinId）时，该映射存在哪里？logic.events 是派生数据。 | 建议由架构在控件或硬件配置中增加持久字段。 |
| Q15 | 首批生成范围 | 已确认 | 同意。P3 先做已上线积木和示例项目用到的 op。 | P3 首批必须可生成的 op 清单和优先顺序？ | 先覆盖 P1 已上线积木与示例项目用到的 op，再覆盖其余 P2 op。 |

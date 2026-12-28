export const BLOCK_CATEGORIES = [
  { id: "events", name: "事件", color: "#F59E0B", icon: "bolt" },
  { id: "control", name: "流程控制", color: "#EA580C", icon: "branch" },
  { id: "variables", name: "变量数据", color: "#EF4444", icon: "database" },
  { id: "ui", name: "UI 操作", color: "#8B5CF6", icon: "layout" },
  { id: "hardware", name: "GPIO 与外设", color: "#10B981", icon: "cpu" },
  { id: "device", name: "设备控制", color: "#06B6D4", icon: "sliders" },
  { id: "network", name: "网络通信", color: "#3B82F6", icon: "wifi" },
  { id: "functions", name: "函数模块", color: "#EC4899", icon: "code" },
] as const;

export type BlockCategoryId = (typeof BLOCK_CATEGORIES)[number]["id"];

export type BlockFieldKind =
  | "text"
  | "number"
  | "boolean"
  | "select"
  | "widget_ref"
  | "page_ref"
  | "variable_ref"
  | "pin_ref"
  | "peripheral_ref"
  | "bus_ref"
  | "function_ref"
  | "multiline_code";

export interface BlockFieldSchema {
  name: string;
  label: string;
  kind: BlockFieldKind;
  defaultValue: string | number | boolean;
  options?: Array<{ label: string; value: string }>;
}

export interface BlockDefinition {
  type: string;
  category: BlockCategoryId;
  label: string;
  description: string;
  isHat?: boolean;
  hasInputs?: string[];
  fields: BlockFieldSchema[];
}

export const NEXORA_BLOCK_DEFINITIONS: readonly BlockDefinition[] = [
  // === 1. 事件 ===
  {
    type: "nexora_on_boot",
    category: "events",
    label: "开机启动时",
    description: "设备完成初始化后执行一次",
    isHat: true,
    fields: [],
  },
  {
    type: "nexora_on_loop",
    category: "events",
    label: "主循环执行",
    description: "在主循环中周期执行",
    isHat: true,
    fields: [],
  },
  {
    type: "nexora_on_timer",
    category: "events",
    label: "定时器触发",
    description: "按指定毫秒周期定时触发",
    isHat: true,
    fields: [
      { name: "TIMER_NAME", label: "定时器名称", kind: "text", defaultValue: "timer_1" },
      { name: "INTERVAL_MS", label: "周期 (ms)", kind: "number", defaultValue: 1000 },
    ],
  },
  {
    type: "nexora_on_widget_event",
    category: "events",
    label: "当 UI 控件触发事件",
    description: "基于控件稳定对象 ID 绑定交互事件",
    isHat: true,
    fields: [
      { name: "WIDGET_ID", label: "UI 控件", kind: "widget_ref", defaultValue: "" },
      {
        name: "EVENT_TYPE",
        label: "事件类型",
        kind: "select",
        defaultValue: "onClick",
        options: [
          { label: "点击 (onClick)", value: "onClick" },
          { label: "按下 (onPressed)", value: "onPressed" },
          { label: "松开 (onReleased)", value: "onReleased" },
          { label: "长按 (onLongPress)", value: "onLongPress" },
          { label: "数值变化 (onValueChanged)", value: "onValueChanged" },
          { label: "选中变化 (onCheckedChanged)", value: "onCheckedChanged" },
        ],
      },
    ],
  },
  {
    type: "nexora_on_gpio_edge",
    category: "events",
    label: "当引脚发生边沿中断",
    description: "GPIO 上升沿/下降沿触发中断回调",
    isHat: true,
    fields: [
      { name: "PIN_ID", label: "GPIO 引脚", kind: "pin_ref", defaultValue: "" },
      {
        name: "EDGE",
        label: "触发边沿",
        kind: "select",
        defaultValue: "rising",
        options: [
          { label: "上升沿", value: "rising" },
          { label: "下降沿", value: "falling" },
          { label: "双边沿", value: "both" },
        ],
      },
    ],
  },
  {
    type: "nexora_on_uart_receive",
    category: "events",
    label: "当串口收到数据",
    description: "UART 总线接收到帧数据时触发",
    isHat: true,
    fields: [{ name: "BUS_ID", label: "串口总线", kind: "bus_ref", defaultValue: "" }],
  },

  // === 2. 流程控制 ===
  {
    type: "nexora_ctrl_if",
    category: "control",
    label: "如果 / 否则",
    description: "条件分支判断",
    hasInputs: ["THEN", "ELSE"],
    fields: [{ name: "CONDITION", label: "条件表达式", kind: "text", defaultValue: "true" }],
  },
  {
    type: "nexora_ctrl_for",
    category: "control",
    label: "计数循环 (for)",
    description: "按起止范围与步长循环",
    hasInputs: ["DO"],
    fields: [
      { name: "ITERATOR", label: "迭代变量", kind: "text", defaultValue: "i" },
      { name: "FROM", label: "起始", kind: "number", defaultValue: 0 },
      { name: "TO", label: "结束", kind: "number", defaultValue: 10 },
      { name: "STEP", label: "步长", kind: "number", defaultValue: 1 },
    ],
  },
  {
    type: "nexora_ctrl_while",
    category: "control",
    label: "条件循环 (while)",
    description: "当条件为真时重复执行",
    hasInputs: ["DO"],
    fields: [{ name: "CONDITION", label: "条件表达式", kind: "text", defaultValue: "true" }],
  },
  {
    type: "nexora_ctrl_repeat",
    category: "control",
    label: "重复执行 N 次",
    description: "固定次数重复执行积木块",
    hasInputs: ["DO"],
    fields: [{ name: "TIMES", label: "次数", kind: "number", defaultValue: 3 }],
  },
  {
    type: "nexora_ctrl_delay",
    category: "control",
    label: "延时 (ms)",
    description: "挂起当前任务指定毫秒",
    fields: [{ name: "MS", label: "毫秒", kind: "number", defaultValue: 100 }],
  },
  {
    type: "nexora_ctrl_break",
    category: "control",
    label: "跳出循环 (break)",
    description: "立即终止当前循环",
    fields: [],
  },
  {
    type: "nexora_ctrl_continue",
    category: "control",
    label: "继续下一次循环 (continue)",
    description: "跳过本次循环剩余语句",
    fields: [],
  },

  // === 3. 变量数据 ===
  {
    type: "nexora_var_set",
    category: "variables",
    label: "设置变量值",
    description: "为统一项目变量赋值",
    fields: [
      { name: "VAR_ID", label: "变量", kind: "variable_ref", defaultValue: "" },
      { name: "VALUE", label: "目标值", kind: "text", defaultValue: "0" },
    ],
  },
  {
    type: "nexora_var_change",
    category: "variables",
    label: "变量增减",
    description: "使数值变量增加或减少指定步长",
    fields: [
      { name: "VAR_ID", label: "变量", kind: "variable_ref", defaultValue: "" },
      { name: "DELTA", label: "变化量", kind: "number", defaultValue: 1 },
    ],
  },
  {
    type: "nexora_var_toggle",
    category: "variables",
    label: "翻转布尔变量",
    description: "对 bool 类型项目变量取反",
    fields: [{ name: "VAR_ID", label: "布尔变量", kind: "variable_ref", defaultValue: "" }],
  },
  {
    type: "nexora_var_math",
    category: "variables",
    label: "算术运算",
    description: "计算两个操作数的四则运算并写入变量",
    fields: [
      { name: "VAR_ID", label: "结果变量", kind: "variable_ref", defaultValue: "" },
      { name: "LEFT", label: "左操作数", kind: "text", defaultValue: "0" },
      {
        name: "OP",
        label: "运算符",
        kind: "select",
        defaultValue: "+",
        options: [
          { label: "+", value: "+" },
          { label: "-", value: "-" },
          { label: "*", value: "*" },
          { label: "/", value: "/" },
          { label: "%", value: "%" },
        ],
      },
      { name: "RIGHT", label: "右操作数", kind: "text", defaultValue: "1" },
    ],
  },
  {
    type: "nexora_var_string_concat",
    category: "variables",
    label: "拼接字符串",
    description: "拼接两段文本并写入字符串变量",
    fields: [
      { name: "VAR_ID", label: "目标变量", kind: "variable_ref", defaultValue: "" },
      { name: "LEFT", label: "前段", kind: "text", defaultValue: "" },
      { name: "RIGHT", label: "后段", kind: "text", defaultValue: "" },
    ],
  },

  // === 4. UI 操作 ===
  {
    type: "nexora_ui_set_text",
    category: "ui",
    label: "设置控件文本",
    description: "按稳定 widgetId 更新标签/按钮文本",
    fields: [
      { name: "WIDGET_ID", label: "目标控件", kind: "widget_ref", defaultValue: "" },
      { name: "TEXT", label: "文本内容", kind: "text", defaultValue: "" },
    ],
  },
  {
    type: "nexora_ui_set_value",
    category: "ui",
    label: "设置控件数值/进度",
    description: "更新进度条、滑块或仪表盘数值",
    fields: [
      { name: "WIDGET_ID", label: "目标控件", kind: "widget_ref", defaultValue: "" },
      { name: "VALUE", label: "数值", kind: "number", defaultValue: 0 },
    ],
  },
  {
    type: "nexora_ui_set_visible",
    category: "ui",
    label: "设置控件可见性",
    description: "显示或隐藏指定 UI 控件",
    fields: [
      { name: "WIDGET_ID", label: "目标控件", kind: "widget_ref", defaultValue: "" },
      { name: "VISIBLE", label: "是否显示", kind: "boolean", defaultValue: true },
    ],
  },
  {
    type: "nexora_ui_set_style",
    category: "ui",
    label: "设置控件样式",
    description: "动态修改控件颜色/字号等样式属性",
    fields: [
      { name: "WIDGET_ID", label: "目标控件", kind: "widget_ref", defaultValue: "" },
      { name: "PROPERTY", label: "样式属性", kind: "text", defaultValue: "backgroundColor" },
      { name: "VALUE", label: "样式值", kind: "text", defaultValue: "#3B82F6" },
    ],
  },
  {
    type: "nexora_ui_navigate",
    category: "ui",
    label: "切换屏幕页面",
    description: "跳转到指定稳定 pageId 页面",
    fields: [{ name: "PAGE_ID", label: "目标页面", kind: "page_ref", defaultValue: "" }],
  },
  {
    type: "nexora_ui_show_toast",
    category: "ui",
    label: "弹窗提示 (Toast)",
    description: "在屏幕上显示短暂提示信息",
    fields: [
      { name: "MESSAGE", label: "提示内容", kind: "text", defaultValue: "操作成功" },
      { name: "DURATION_MS", label: "持续时间 (ms)", kind: "number", defaultValue: 2000 },
    ],
  },
  {
    type: "nexora_ui_set_status_by_bool",
    category: "ui",
    label: "按布尔变量联动状态文字与指示灯",
    description: "根据布尔变量同步更新状态标签与 LED 指示灯",
    fields: [
      { name: "VAR_ID", label: "状态变量", kind: "variable_ref", defaultValue: "" },
      { name: "LABEL_ID", label: "状态标签", kind: "widget_ref", defaultValue: "" },
      { name: "LED_ID", label: "指示灯", kind: "widget_ref", defaultValue: "" },
      { name: "TRUE_TEXT", label: "为真文本", kind: "text", defaultValue: "运行中" },
      { name: "FALSE_TEXT", label: "为假文本", kind: "text", defaultValue: "已停止" },
    ],
  },

  // === 5. GPIO 与外设 ===
  {
    type: "nexora_peripheral_gpio_write",
    category: "hardware",
    label: "外设 GPIO 数字输出",
    description: "按外设配置对象输出高低电平",
    fields: [
      { name: "PERIPH_ID", label: "外设对象", kind: "peripheral_ref", defaultValue: "" },
      { name: "VAR_ID", label: "输出变量", kind: "variable_ref", defaultValue: "" },
    ],
  },
  {
    type: "nexora_gpio_write",
    category: "hardware",
    label: "引脚数字写",
    description: "向硬件配置中的 GPIO 引脚写入电平",
    fields: [
      { name: "PIN_ID", label: "GPIO 引脚", kind: "pin_ref", defaultValue: "" },
      { name: "LEVEL", label: "电平 (0/1)", kind: "number", defaultValue: 1 },
    ],
  },
  {
    type: "nexora_gpio_read",
    category: "hardware",
    label: "引脚数字读",
    description: "读取 GPIO 引脚电平并存入变量",
    fields: [
      { name: "PIN_ID", label: "GPIO 引脚", kind: "pin_ref", defaultValue: "" },
      { name: "VAR_ID", label: "存入变量", kind: "variable_ref", defaultValue: "" },
    ],
  },
  {
    type: "nexora_pwm_set",
    category: "hardware",
    label: "设置 PWM 输出",
    description: "配置指定外设的 PWM 占空比与频率",
    fields: [
      { name: "PERIPH_ID", label: "PWM 外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "DUTY", label: "占空比 (%)", kind: "number", defaultValue: 50 },
      { name: "FREQ_HZ", label: "频率 (Hz)", kind: "number", defaultValue: 5000 },
    ],
  },
  {
    type: "nexora_adc_read",
    category: "hardware",
    label: "读取 ADC 采样值",
    description: "读取 ADC 外设采样值并存入变量",
    fields: [
      { name: "PERIPH_ID", label: "ADC 外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "VAR_ID", label: "存入变量", kind: "variable_ref", defaultValue: "" },
    ],
  },
  {
    type: "nexora_i2c_write",
    category: "hardware",
    label: "I2C 写入字节",
    description: "向指定 I2C 总线设备地址写入数据",
    fields: [
      { name: "BUS_ID", label: "I2C 总线", kind: "bus_ref", defaultValue: "" },
      { name: "ADDRESS", label: "设备地址", kind: "text", defaultValue: "0x3C" },
      { name: "DATA", label: "数据 (Hex)", kind: "text", defaultValue: "0x00" },
    ],
  },
  {
    type: "nexora_spi_transfer",
    category: "hardware",
    label: "SPI 收发传输",
    description: "通过指定 SPI 总线发送十六进制数据",
    fields: [
      { name: "BUS_ID", label: "SPI 总线", kind: "bus_ref", defaultValue: "" },
      { name: "TX_HEX", label: "发送数据", kind: "text", defaultValue: "0xAA" },
    ],
  },
  {
    type: "nexora_uart_send",
    category: "hardware",
    label: "UART 串口发送",
    description: "向指定串口发送文本或指令",
    fields: [
      { name: "BUS_ID", label: "UART 总线", kind: "bus_ref", defaultValue: "" },
      { name: "PAYLOAD", label: "发送内容", kind: "text", defaultValue: "OK\r\n" },
    ],
  },
  {
    type: "nexora_sensor_read",
    category: "hardware",
    label: "读取传感器数值",
    description: "读取外设传感器指标并存入变量",
    fields: [
      { name: "PERIPH_ID", label: "传感器外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "METRIC", label: "指标", kind: "text", defaultValue: "temperature" },
      { name: "VAR_ID", label: "存入变量", kind: "variable_ref", defaultValue: "" },
    ],
  },

  // === 6. 设备控制 ===
  {
    type: "nexora_dev_led",
    category: "device",
    label: "控制 LED 灯",
    description: "开启或关闭 LED 外设",
    fields: [
      { name: "PERIPH_ID", label: "LED 外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "ON", label: "开启", kind: "boolean", defaultValue: true },
    ],
  },
  {
    type: "nexora_dev_buzzer",
    category: "device",
    label: "蜂鸣器发声",
    description: "以指定频率和时长驱动蜂鸣器",
    fields: [
      { name: "PERIPH_ID", label: "蜂鸣器", kind: "peripheral_ref", defaultValue: "" },
      { name: "FREQ_HZ", label: "频率 (Hz)", kind: "number", defaultValue: 2000 },
      { name: "DURATION_MS", label: "时长 (ms)", kind: "number", defaultValue: 200 },
    ],
  },
  {
    type: "nexora_dev_relay",
    category: "device",
    label: "控制继电器",
    description: "控制继电器吸合或断开",
    fields: [
      { name: "PERIPH_ID", label: "继电器", kind: "peripheral_ref", defaultValue: "" },
      { name: "CLOSED", label: "吸合", kind: "boolean", defaultValue: true },
    ],
  },
  {
    type: "nexora_dev_motor",
    category: "device",
    label: "控制直流电机",
    description: "设置电机速度百分比与转向",
    fields: [
      { name: "PERIPH_ID", label: "电机外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "SPEED", label: "速度 (%)", kind: "number", defaultValue: 80 },
      {
        name: "DIRECTION",
        label: "方向",
        kind: "select",
        defaultValue: "forward",
        options: [
          { label: "正转", value: "forward" },
          { label: "反转", value: "reverse" },
          { label: "停止", value: "stop" },
        ],
      },
    ],
  },
  {
    type: "nexora_dev_servo",
    category: "device",
    label: "控制舵机角度",
    description: "将舵机旋转至指定角度 (0~180°)",
    fields: [
      { name: "PERIPH_ID", label: "舵机外设", kind: "peripheral_ref", defaultValue: "" },
      { name: "ANGLE", label: "角度 (°)", kind: "number", defaultValue: 90 },
    ],
  },
  {
    type: "nexora_dev_backlight",
    category: "device",
    label: "调节屏幕背光",
    description: "设置 ST7789 屏幕背光亮度百分比",
    fields: [{ name: "BRIGHTNESS", label: "亮度 (%)", kind: "number", defaultValue: 80 }],
  },
  {
    type: "nexora_dev_sleep",
    category: "device",
    label: "低功耗休眠",
    description: "让 MCU 进入浅睡或深睡模式",
    fields: [
      {
        name: "MODE",
        label: "模式",
        kind: "select",
        defaultValue: "light",
        options: [
          { label: "浅休眠 (light)", value: "light" },
          { label: "深休眠 (deep)", value: "deep" },
        ],
      },
      { name: "WAKEUP_MS", label: "定时唤醒 (ms)", kind: "number", defaultValue: 5000 },
    ],
  },
  {
    type: "nexora_dev_reboot",
    category: "device",
    label: "重启设备",
    description: "调用系统软件复位重启 MCU",
    fields: [],
  },

  // === 7. 网络通信 ===
  {
    type: "nexora_net_wifi_connect",
    category: "network",
    label: "连接 Wi-Fi",
    description: "以 STA 模式连接指定无线网络",
    fields: [
      { name: "SSID", label: "Wi-Fi 名称", kind: "text", defaultValue: "" },
      { name: "PASSWORD", label: "密码", kind: "text", defaultValue: "" },
    ],
  },
  {
    type: "nexora_net_mqtt_publish",
    category: "network",
    label: "MQTT 发布消息",
    description: "向指定 MQTT Topic 发布载荷",
    fields: [
      { name: "TOPIC", label: "主题", kind: "text", defaultValue: "nexora/telemetry" },
      { name: "PAYLOAD", label: "消息内容", kind: "text", defaultValue: "{}" },
      { name: "QOS", label: "QoS", kind: "number", defaultValue: 0 },
    ],
  },
  {
    type: "nexora_net_mqtt_subscribe",
    category: "network",
    label: "MQTT 订阅主题",
    description: "订阅远程控制 MQTT Topic",
    fields: [
      { name: "TOPIC", label: "主题", kind: "text", defaultValue: "nexora/cmd" },
      { name: "QOS", label: "QoS", kind: "number", defaultValue: 0 },
    ],
  },
  {
    type: "nexora_net_http_request",
    category: "network",
    label: "发送 HTTP 请求",
    description: "发起 HTTP GET/POST 请求",
    fields: [
      {
        name: "METHOD",
        label: "方法",
        kind: "select",
        defaultValue: "GET",
        options: [
          { label: "GET", value: "GET" },
          { label: "POST", value: "POST" },
          { label: "PUT", value: "PUT" },
        ],
      },
      { name: "URL", label: "URL", kind: "text", defaultValue: "http://example.local/api" },
      { name: "BODY", label: "请求体", kind: "text", defaultValue: "" },
    ],
  },
  {
    type: "nexora_net_ws_send",
    category: "network",
    label: "WebSocket 发送",
    description: "通过 WebSocket 连接发送消息",
    fields: [
      { name: "URL", label: "WS 地址", kind: "text", defaultValue: "ws://example.local/ws" },
      { name: "MESSAGE", label: "消息", kind: "text", defaultValue: "" },
    ],
  },

  // === 8. 函数模块 ===
  {
    type: "nexora_fn_define",
    category: "functions",
    label: "定义自定义积木/函数",
    description: "封装可复用逻辑为自定义积木函数",
    isHat: true,
    hasInputs: ["DO"],
    fields: [
      { name: "FN_ID", label: "函数对象 ID", kind: "function_ref", defaultValue: "" },
      { name: "NAME", label: "函数名", kind: "text", defaultValue: "my_func" },
      { name: "PARAMS", label: "参数列表", kind: "text", defaultValue: "" },
      { name: "RETURN_TYPE", label: "返回类型", kind: "text", defaultValue: "void" },
    ],
  },
  {
    type: "nexora_fn_call",
    category: "functions",
    label: "调用自定义函数",
    description: "调用工程内定义的图形化或 C 函数",
    fields: [
      { name: "FN_ID", label: "函数", kind: "function_ref", defaultValue: "" },
      { name: "NAME", label: "函数名", kind: "text", defaultValue: "my_func" },
      { name: "ARGS", label: "实参", kind: "text", defaultValue: "" },
    ],
  },
  {
    type: "nexora_fn_return",
    category: "functions",
    label: "函数返回",
    description: "从当前自定义函数返回值",
    fields: [{ name: "VALUE", label: "返回值", kind: "text", defaultValue: "" }],
  },
  {
    type: "nexora_custom_code",
    category: "functions",
    label: "原生 C/C++ 代码块",
    description: "保留无法转为积木的原生 C/C++ 代码片段",
    fields: [{ name: "RAW_CODE", label: "C/C++ 源码", kind: "multiline_code", defaultValue: "" }],
  },
];

export function getBlockDefinition(type: string): BlockDefinition | undefined {
  return NEXORA_BLOCK_DEFINITIONS.find((b) => b.type === type);
}

export function getBlocksByCategory(category: BlockCategoryId): BlockDefinition[] {
  return NEXORA_BLOCK_DEFINITIONS.filter((b) => b.category === category);
}

export function searchToolboxBlocks(
  query: string,
  category?: BlockCategoryId
): BlockDefinition[] {
  const q = query.trim().toLowerCase();
  return NEXORA_BLOCK_DEFINITIONS.filter((b) => {
    if (category && b.category !== category) return false;
    if (!q) return true;
    return (
      b.label.toLowerCase().includes(q) ||
      b.type.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q)
    );
  });
}

export function createDefaultFieldsForBlock(type: string): Record<string, string | number | boolean> {
  const def = getBlockDefinition(type);
  const fields: Record<string, string | number | boolean> = {};
  for (const f of def?.fields ?? []) {
    fields[f.name] = f.defaultValue;
  }
  return fields;
}

import type {
  EventId,
  FunctionId,
  IrNodeId,
  PageId,
  PeripheralId,
  PinId,
  WidgetId,
} from "./ids.js";
import type { VariableType } from "./variables.js";

/**
 * Nexora 统一事件语义定义
 * 明确事件触发时机、线程上下文与阻塞策略（参考需求第 5.6 节）。
 */

export const UI_EVENT_TYPES = [
  "onClick",
  "onPressed",
  "onReleased",
  "onLongPress",
  "onValueChanged",
  "onCheckedChanged",
  "onPageLoad",
  "onPageEnter",
  "onPageExit",
] as const;

export type UiEventType = (typeof UI_EVENT_TYPES)[number];

export const SYSTEM_EVENT_TYPES = [
  "onBoot",
  "onTimer",
  "onGpioEdge",
  "onUartReceive",
] as const;

export type SystemEventType = (typeof SYSTEM_EVENT_TYPES)[number];

export type EventType = UiEventType | SystemEventType;

export type EventExecutionContext =
  | "lvgl_callback"
  | "background_task"
  | "isr_deferred";

export type EventSourceKind = "widget" | "page" | "peripheral" | "pin" | "system";

export type EventHandlerKind = "blockly" | "custom_c_function" | "ir_graph";

export interface EventPayloadField {
  name: string;
  type: VariableType;
  description: string;
}

export interface EventSemanticsDescriptor {
  type: EventType;
  category: "ui" | "system";
  executionContext: EventExecutionContext;
  allowBlocking: boolean;
  description: string;
  payload: EventPayloadField[];
}

export interface EventBinding {
  id: EventId;
  name: string;
  eventType: EventType;
  sourceKind: EventSourceKind;
  /** 触发源稳定对象 ID；system 事件（如 onBoot/onTimer）可省略 */
  sourceId?: WidgetId | PageId | PeripheralId | PinId;
  /** onTimer 事件周期（毫秒） */
  intervalMs?: number;
  handlerKind: EventHandlerKind;
  /** handlerKind === "blockly" 时对应的入口积木 ID */
  blocklyEntryBlockId?: string;
  /** handlerKind === "custom_c_function" 时对应的函数 ID 或 C 符号名 */
  functionId?: FunctionId;
  customCSymbol?: string;
  /** 对应的统一 IR 事件处理节点 ID */
  irHandlerNodeId?: IrNodeId;
  enabled: boolean;
  description?: string;
}

export const EVENT_SEMANTICS_CATALOG: Record<EventType, EventSemanticsDescriptor> = {
  onClick: {
    type: "onClick",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "控件被点击并释放时触发（LVGL LV_EVENT_CLICKED）",
    payload: [],
  },
  onPressed: {
    type: "onPressed",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "控件被按下瞬间触发（LVGL LV_EVENT_PRESSED）",
    payload: [],
  },
  onReleased: {
    type: "onReleased",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "控件被松开时触发（LVGL LV_EVENT_RELEASED）",
    payload: [],
  },
  onLongPress: {
    type: "onLongPress",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "控件长按达到阈值时触发（LVGL LV_EVENT_LONG_PRESSED）",
    payload: [],
  },
  onValueChanged: {
    type: "onValueChanged",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "滑块/下拉框/调节器等数值改变时触发（LVGL LV_EVENT_VALUE_CHANGED）",
    payload: [{ name: "value", type: "int32", description: "控件当前数值" }],
  },
  onCheckedChanged: {
    type: "onCheckedChanged",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "开关或复选框选中状态变化时触发",
    payload: [{ name: "checked", type: "bool", description: "是否处于选中状态" }],
  },
  onPageLoad: {
    type: "onPageLoad",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "页面首次创建并初始化时触发",
    payload: [],
  },
  onPageEnter: {
    type: "onPageEnter",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "页面切换为当前活动显示页面时触发",
    payload: [],
  },
  onPageExit: {
    type: "onPageExit",
    category: "ui",
    executionContext: "lvgl_callback",
    allowBlocking: false,
    description: "离开当前活动页面前触发",
    payload: [],
  },
  onBoot: {
    type: "onBoot",
    category: "system",
    executionContext: "background_task",
    allowBlocking: true,
    description: "MCU 与 LVGL 初始化完成后触发一次",
    payload: [],
  },
  onTimer: {
    type: "onTimer",
    category: "system",
    executionContext: "background_task",
    allowBlocking: false,
    description: "按 intervalMs 周期性触发的定时事件",
    payload: [{ name: "tickMs", type: "int32", description: "系统运行毫秒数" }],
  },
  onGpioEdge: {
    type: "onGpioEdge",
    category: "system",
    executionContext: "isr_deferred",
    allowBlocking: false,
    description: "GPIO 边沿中断经 FreeRTOS 队列延后到任务上下文触发",
    payload: [{ name: "level", type: "bool", description: "当前电平状态" }],
  },
  onUartReceive: {
    type: "onUartReceive",
    category: "system",
    executionContext: "background_task",
    allowBlocking: false,
    description: "UART 接收到新数据帧时触发",
    payload: [{ name: "data", type: "string", description: "接收到的文本或编码数据" }],
  },
};

export function getEventSemantics(eventType: EventType): EventSemanticsDescriptor {
  return EVENT_SEMANTICS_CATALOG[eventType];
}

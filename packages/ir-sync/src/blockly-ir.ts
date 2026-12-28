import {
  createEmptyIrGraph,
  createObjectId,
  isValidObjectId,
  type BlocklyWorkspaceState,
  type EventId,
  type FunctionId,
  type IrNode,
  type IrNodeId,
  type IrSourceMapEntry,
  type NexoraObjectId,
  type NexoraProject,
  type PageId,
  type PeripheralId,
  type PinId,
  type UnifiedIrGraph,
  type VariableId,
  type WidgetId,
} from "@nexora/core-model";

export interface BlocklyBlockJson {
  type: string;
  id: string;
  x?: number;
  y?: number;
  fields?: Record<string, string | number | boolean>;
  inputs?: Record<string, { block?: BlocklyBlockJson }>;
  next?: { block?: BlocklyBlockJson };
}

export interface BlocklyWorkspaceJson {
  blocks?: {
    languageVersion?: number;
    blocks?: BlocklyBlockJson[];
  };
}

function makeStableIrId(seed: string, used: Set<string>): IrNodeId {
  const sanitized = seed
    .toLowerCase()
    .replace(/^blk_/, "")
    .replace(/^ir_/, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 56) || "node";
  let candidate = `ir_${sanitized}` as IrNodeId;
  let seq = 1;
  while (used.has(candidate) || !isValidObjectId(candidate, "ir")) {
    candidate = createObjectId("ir", `${sanitized.slice(0, 48)}_${seq}`);
    seq += 1;
  }
  used.add(candidate);
  return candidate;
}

function asTargetId(val: unknown): IrNode["targetObjectId"] {
  if (typeof val !== "string" || val.length === 0) return undefined;
  return isValidObjectId(val) ? (val as IrNode["targetObjectId"]) : undefined;
}

function strField(block: BlocklyBlockJson, key: string, fallback = ""): string {
  const v = block.fields?.[key];
  return v === undefined || v === null ? fallback : String(v);
}

function numField(block: BlocklyBlockJson, key: string, fallback = 0): number {
  const v = block.fields?.[key];
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function boolField(block: BlocklyBlockJson, key: string, fallback = false): boolean {
  const v = block.fields?.[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.toLowerCase() === "true" || v === "1";
  if (typeof v === "number") return v !== 0;
  return fallback;
}

function eventTypeToOp(eventType: string): string {
  const map: Record<string, string> = {
    onClick: "event.on_click",
    onPressed: "event.on_pressed",
    onReleased: "event.on_released",
    onLongPress: "event.on_long_press",
    onValueChanged: "event.on_value_changed",
    onCheckedChanged: "event.on_checked_changed",
    onPageLoad: "event.on_page_load",
    onPageEnter: "event.on_page_enter",
    onPageExit: "event.on_page_exit",
    onBoot: "event.on_boot",
    onTimer: "event.on_timer",
    onGpioEdge: "event.on_gpio_edge",
    onUartReceive: "event.on_uart_receive",
  };
  return map[eventType] ?? "event.on_click";
}

function opToEventType(op: string): string {
  const map: Record<string, string> = {
    "event.on_click": "onClick",
    "event.on_pressed": "onPressed",
    "event.on_released": "onReleased",
    "event.on_long_press": "onLongPress",
    "event.on_value_changed": "onValueChanged",
    "event.on_checked_changed": "onCheckedChanged",
    "event.on_page_load": "onPageLoad",
    "event.on_page_enter": "onPageEnter",
    "event.on_page_exit": "onPageExit",
    "event.on_boot": "onBoot",
    "event.on_timer": "onTimer",
    "event.on_gpio_edge": "onGpioEdge",
    "event.on_uart_receive": "onUartReceive",
  };
  return map[op] ?? "onClick";
}

/**
 * 将 Blockly 工作区 JSON 转换为统一 IR 图，完整支持 8 大积木类别与自定义原生代码节点。
 */
export function blocklyWorkspaceToIr(project: NexoraProject, nowIso = new Date().toISOString()): UnifiedIrGraph {
  const ir = createEmptyIrGraph(nowIso);
  const usedIds = new Set<string>();
  const ws = project.logic.blockly.workspace as BlocklyWorkspaceJson;
  const topBlocks = ws?.blocks?.blocks ?? [];

  const convertStatementChain = (startBlock?: BlocklyBlockJson): IrNodeId[] => {
    const chainIds: IrNodeId[] = [];
    let current: BlocklyBlockJson | undefined = startBlock;
    let prevNodeId: IrNodeId | undefined;

    while (current) {
      const produced = convertSingleBlock(current);
      for (const nodeId of produced) {
        chainIds.push(nodeId);
        if (prevNodeId) {
          ir.edges.push({ from: prevNodeId, to: nodeId, relation: "next" });
        }
        prevNodeId = nodeId;
      }
      current = current.next?.block;
    }
    return chainIds;
  };

  const addNode = (node: IrNode, blockId: string, uiObjectId?: NexoraObjectId): IrNodeId => {
    ir.nodes.push(node);
    const mapEntry: IrSourceMapEntry = {
      irNodeId: node.id,
      blockId,
    };
    if (uiObjectId) {
      mapEntry.uiObjectId = uiObjectId;
    }
    ir.sourceMap.push(mapEntry);
    return node.id;
  };

  const convertSingleBlock = (block: BlocklyBlockJson): IrNodeId[] => {
    const id = makeStableIrId(block.id || block.type, usedIds);

    switch (block.type) {
      // === 1. 事件 ===
      case "nexora_on_widget_event": {
        const widgetId = strField(block, "WIDGET_ID");
        const eventType = strField(block, "EVENT_TYPE", "onClick");
        const matchedEvent = project.logic.events.find(
          (e) =>
            e.blocklyEntryBlockId === block.id ||
            (e.sourceId === widgetId && e.eventType === eventType)
        );
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: eventTypeToOp(eventType),
          label: `当 [${widgetId}] 触发 ${eventType}`,
          targetObjectId: matchedEvent?.id ?? (asTargetId(widgetId) as WidgetId | EventId | undefined),
          params: { widgetId, eventType },
          children: bodyIds,
        };
        addNode(node, block.id, asTargetId(widgetId) as NexoraObjectId | undefined);
        if (bodyIds[0]) {
          ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        }
        return [id];
      }
      case "nexora_on_boot": {
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: "event.on_boot",
          label: "开机启动时",
          params: {},
          children: bodyIds,
        };
        addNode(node, block.id);
        if (bodyIds[0]) ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        return [id];
      }
      case "nexora_on_loop": {
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: "event.on_loop",
          label: "主循环执行",
          params: {},
          children: bodyIds,
        };
        addNode(node, block.id);
        if (bodyIds[0]) ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        return [id];
      }
      case "nexora_on_timer": {
        const intervalMs = numField(block, "INTERVAL_MS", 1000);
        const timerName = strField(block, "TIMER_NAME", "timer_1");
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: "event.on_timer",
          label: `定时器 [${timerName}] 每 ${intervalMs}ms`,
          params: { timerName, intervalMs },
          children: bodyIds,
        };
        addNode(node, block.id);
        if (bodyIds[0]) ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        return [id];
      }
      case "nexora_on_gpio_edge": {
        const pinId = strField(block, "PIN_ID");
        const edge = strField(block, "EDGE", "rising");
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: "event.on_gpio_edge",
          label: `引脚 [${pinId}] ${edge} 边沿中断`,
          targetObjectId: asTargetId(pinId) as PinId | undefined,
          params: { pinId, edge },
          children: bodyIds,
        };
        addNode(node, block.id, asTargetId(pinId) as NexoraObjectId | undefined);
        if (bodyIds[0]) ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        return [id];
      }
      case "nexora_on_uart_receive": {
        const busId = strField(block, "BUS_ID");
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        const node: IrNode = {
          id,
          kind: "event_handler",
          op: "event.on_uart_receive",
          label: `串口 [${busId}] 收到数据时`,
          params: { busId },
          children: bodyIds,
        };
        addNode(node, block.id);
        if (bodyIds[0]) ir.edges.push({ from: id, to: bodyIds[0], relation: "handles" });
        return [id];
      }

      // === 2. 流程控制 ===
      case "nexora_ctrl_if": {
        const condition = strField(block, "CONDITION", "true");
        const thenIds = convertStatementChain(block.inputs?.THEN?.block);
        const elseIds = convertStatementChain(block.inputs?.ELSE?.block);
        const node: IrNode = {
          id,
          kind: "logic_statement",
          op: "ctrl.if",
          label: `如果 (${condition})`,
          params: { condition, thenChildren: thenIds, elseChildren: elseIds },
          children: [...thenIds, ...elseIds],
        };
        addNode(node, block.id);
        if (thenIds[0]) ir.edges.push({ from: id, to: thenIds[0], relation: "branch_true" });
        if (elseIds[0]) ir.edges.push({ from: id, to: elseIds[0], relation: "branch_false" });
        return [id];
      }
      case "nexora_ctrl_for": {
        const iterator = strField(block, "ITERATOR", "i");
        const from = numField(block, "FROM", 0);
        const to = numField(block, "TO", 10);
        const step = numField(block, "STEP", 1);
        const bodyIds = convertStatementChain(block.inputs?.DO?.block);
        const node: IrNode = {
          id,
          kind: "logic_statement",
          op: "ctrl.for",
          label: `循环 ${iterator} 从 ${from} 到 ${to}`,
          params: { iterator, from, to, step },
          children: bodyIds,
        };
        addNode(node, block.id);
        return [id];
      }
      case "nexora_ctrl_while": {
        const condition = strField(block, "CONDITION", "true");
        const bodyIds = convertStatementChain(block.inputs?.DO?.block);
        const node: IrNode = {
          id,
          kind: "logic_statement",
          op: "ctrl.while",
          label: `当 (${condition}) 重复执行`,
          params: { condition },
          children: bodyIds,
        };
        addNode(node, block.id);
        return [id];
      }
      case "nexora_ctrl_repeat": {
        const times = numField(block, "TIMES", 3);
        const bodyIds = convertStatementChain(block.inputs?.DO?.block);
        const node: IrNode = {
          id,
          kind: "logic_statement",
          op: "ctrl.repeat",
          label: `重复执行 ${times} 次`,
          params: { times },
          children: bodyIds,
        };
        addNode(node, block.id);
        return [id];
      }
      case "nexora_ctrl_delay": {
        const ms = numField(block, "MS", 100);
        addNode(
          {
            id,
            kind: "logic_statement",
            op: "ctrl.delay_ms",
            label: `延时 ${ms} ms`,
            params: { ms },
          },
          block.id
        );
        return [id];
      }
      case "nexora_ctrl_break": {
        addNode({ id, kind: "logic_statement", op: "ctrl.break", label: "跳出循环", params: {} }, block.id);
        return [id];
      }
      case "nexora_ctrl_continue": {
        addNode({ id, kind: "logic_statement", op: "ctrl.continue", label: "继续下一次循环", params: {} }, block.id);
        return [id];
      }

      // === 3. 变量数据 ===
      case "nexora_var_set": {
        const varId = strField(block, "VAR_ID");
        const value = block.fields?.VALUE ?? 0;
        addNode(
          {
            id,
            kind: "logic_statement",
            op: "var.set",
            label: `设置变量 [${varId}] = ${String(value)}`,
            targetObjectId: asTargetId(varId) as VariableId | undefined,
            params: { varId, value },
          },
          block.id,
          asTargetId(varId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_var_change": {
        const varId = strField(block, "VAR_ID");
        const delta = numField(block, "DELTA", 1);
        addNode(
          {
            id,
            kind: "logic_statement",
            op: "var.change",
            label: `变量 [${varId}] 增加 ${delta}`,
            targetObjectId: asTargetId(varId) as VariableId | undefined,
            params: { varId, delta },
          },
          block.id,
          asTargetId(varId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_var_toggle": {
        const varId = strField(block, "VAR_ID");
        addNode(
          {
            id,
            kind: "logic_statement",
            op: "var.toggle",
            label: `翻转变量 [${varId}]`,
            targetObjectId: asTargetId(varId) as VariableId | undefined,
            params: {},
          },
          block.id,
          asTargetId(varId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_var_math": {
        const varId = strField(block, "VAR_ID");
        const operator = strField(block, "OP", "+");
        const left = strField(block, "LEFT", "0");
        const right = strField(block, "RIGHT", "0");
        addNode(
          {
            id,
            kind: "logic_expression",
            op: "var.math",
            label: `[${varId}] = ${left} ${operator} ${right}`,
            targetObjectId: asTargetId(varId) as VariableId | undefined,
            params: { varId, operator, left, right },
          },
          block.id,
          asTargetId(varId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_var_string_concat": {
        const varId = strField(block, "VAR_ID");
        const left = strField(block, "LEFT", "");
        const right = strField(block, "RIGHT", "");
        addNode(
          {
            id,
            kind: "logic_statement",
            op: "var.string_concat",
            label: `拼接字符串写入 [${varId}]`,
            targetObjectId: asTargetId(varId) as VariableId | undefined,
            params: { varId, left, right },
          },
          block.id,
          asTargetId(varId) as NexoraObjectId | undefined
        );
        return [id];
      }

      // === 4. UI 操作 ===
      case "nexora_ui_set_text": {
        const widgetId = strField(block, "WIDGET_ID");
        const text = strField(block, "TEXT", "");
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.set_text",
            label: `设置 [${widgetId}] 文本`,
            targetObjectId: asTargetId(widgetId) as WidgetId | undefined,
            params: { widgetId, text },
          },
          block.id,
          asTargetId(widgetId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_ui_set_value": {
        const widgetId = strField(block, "WIDGET_ID");
        const value = block.fields?.VALUE ?? 0;
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.set_value",
            label: `设置 [${widgetId}] 数值`,
            targetObjectId: asTargetId(widgetId) as WidgetId | undefined,
            params: { widgetId, value },
          },
          block.id,
          asTargetId(widgetId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_ui_set_visible": {
        const widgetId = strField(block, "WIDGET_ID");
        const visible = boolField(block, "VISIBLE", true);
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.set_visible",
            label: `设置 [${widgetId}] 可见性=${visible}`,
            targetObjectId: asTargetId(widgetId) as WidgetId | undefined,
            params: { widgetId, visible },
          },
          block.id,
          asTargetId(widgetId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_ui_set_style": {
        const widgetId = strField(block, "WIDGET_ID");
        const property = strField(block, "PROPERTY", "backgroundColor");
        const value = strField(block, "VALUE", "#3B82F6");
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.set_style",
            label: `设置 [${widgetId}] 样式 ${property}`,
            targetObjectId: asTargetId(widgetId) as WidgetId | undefined,
            params: { widgetId, property, value },
          },
          block.id,
          asTargetId(widgetId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_ui_navigate": {
        const pageId = strField(block, "PAGE_ID");
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.navigate",
            label: `切换到页面 [${pageId}]`,
            targetObjectId: asTargetId(pageId) as PageId | undefined,
            params: { pageId },
          },
          block.id,
          asTargetId(pageId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_ui_show_toast": {
        const message = strField(block, "MESSAGE", "");
        const durationMs = numField(block, "DURATION_MS", 2000);
        addNode(
          {
            id,
            kind: "ui_op",
            op: "ui.show_toast",
            label: `弹窗提示 "${message}"`,
            params: { message, durationMs },
          },
          block.id
        );
        return [id];
      }
      case "nexora_ui_set_status_by_bool": {
        const varId = strField(block, "VAR_ID");
        const labelId = strField(block, "LABEL_ID");
        const ledId = strField(block, "LED_ID");
        const trueText = strField(block, "TRUE_TEXT", "运行中");
        const falseText = strField(block, "FALSE_TEXT", "已停止");
        const lblIrId = makeStableIrId(`${block.id}_lbl`, usedIds);
        const ledIrId = makeStableIrId(`${block.id}_led`, usedIds);
        addNode(
          {
            id: lblIrId,
            kind: "ui_op",
            op: "ui.set_text_conditional",
            label: `根据 [${varId}] 更新 [${labelId}]`,
            targetObjectId: asTargetId(labelId) as WidgetId | undefined,
            params: { conditionVarId: varId, trueText, falseText },
          },
          block.id,
          asTargetId(labelId) as NexoraObjectId | undefined
        );
        addNode(
          {
            id: ledIrId,
            kind: "ui_op",
            op: "ui.set_led_state",
            label: `根据 [${varId}] 更新 [${ledId}]`,
            targetObjectId: asTargetId(ledId) as WidgetId | undefined,
            params: { stateVarId: varId },
          },
          block.id,
          asTargetId(ledId) as NexoraObjectId | undefined
        );
        return [lblIrId, ledIrId];
      }

      // === 5. GPIO 与外设 ===
      case "nexora_peripheral_gpio_write": {
        const periphId = strField(block, "PERIPH_ID");
        const valueVarId = strField(block, "VAR_ID");
        const level = block.fields?.LEVEL;
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "peripheral.gpio_write",
            label: `输出到外设 [${periphId}]`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: valueVarId ? { valueVarId } : { level: Number(level ?? 0) },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_gpio_write": {
        const pinId = strField(block, "PIN_ID");
        const level = numField(block, "LEVEL", 1);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "gpio.write",
            label: `设置引脚 [${pinId}] = ${level}`,
            targetObjectId: asTargetId(pinId) as PinId | undefined,
            params: { pinId, level },
          },
          block.id,
          asTargetId(pinId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_gpio_read": {
        const pinId = strField(block, "PIN_ID");
        const targetVarId = strField(block, "VAR_ID");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "gpio.read",
            label: `读取引脚 [${pinId}] 到 [${targetVarId}]`,
            targetObjectId: asTargetId(pinId) as PinId | undefined,
            params: { pinId, targetVarId },
          },
          block.id,
          asTargetId(pinId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_pwm_set": {
        const periphId = strField(block, "PERIPH_ID");
        const dutyPercent = numField(block, "DUTY", 50);
        const freqHz = numField(block, "FREQ_HZ", 5000);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "pwm.set_duty",
            label: `PWM [${periphId}] 占空比 ${dutyPercent}%`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, dutyPercent, freqHz },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_adc_read": {
        const periphId = strField(block, "PERIPH_ID");
        const targetVarId = strField(block, "VAR_ID");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "adc.read",
            label: `读取 ADC [${periphId}] 到 [${targetVarId}]`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, targetVarId },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_i2c_write": {
        const busId = strField(block, "BUS_ID");
        const address = strField(block, "ADDRESS", "0x3C");
        const data = strField(block, "DATA", "0x00");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "i2c.write",
            label: `I2C [${busId}] 写入 ${address}`,
            params: { busId, address, data },
          },
          block.id
        );
        return [id];
      }
      case "nexora_spi_transfer": {
        const busId = strField(block, "BUS_ID");
        const txHex = strField(block, "TX_HEX", "0x00");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "spi.transfer",
            label: `SPI [${busId}] 传输`,
            params: { busId, txHex },
          },
          block.id
        );
        return [id];
      }
      case "nexora_uart_send": {
        const busId = strField(block, "BUS_ID");
        const payload = strField(block, "PAYLOAD", "");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "uart.send",
            label: `UART [${busId}] 发送数据`,
            params: { busId, payload },
          },
          block.id
        );
        return [id];
      }
      case "nexora_sensor_read": {
        const periphId = strField(block, "PERIPH_ID");
        const metric = strField(block, "METRIC", "temperature");
        const targetVarId = strField(block, "VAR_ID");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "sensor.read",
            label: `读取传感器 [${periphId}].${metric}`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, metric, targetVarId },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }

      // === 6. 设备控制 ===
      case "nexora_dev_led": {
        const periphId = strField(block, "PERIPH_ID");
        const on = boolField(block, "ON", true);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.led",
            label: `LED [${periphId}] ${on ? "开启" : "关闭"}`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, on },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_dev_buzzer": {
        const periphId = strField(block, "PERIPH_ID");
        const freqHz = numField(block, "FREQ_HZ", 2000);
        const durationMs = numField(block, "DURATION_MS", 200);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.buzzer",
            label: `蜂鸣器 [${periphId}] ${freqHz}Hz`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, freqHz, durationMs },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_dev_relay": {
        const periphId = strField(block, "PERIPH_ID");
        const closed = boolField(block, "CLOSED", true);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.relay",
            label: `继电器 [${periphId}] ${closed ? "吸合" : "断开"}`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, closed },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_dev_motor": {
        const periphId = strField(block, "PERIPH_ID");
        const speed = numField(block, "SPEED", 100);
        const direction = strField(block, "DIRECTION", "forward");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.motor",
            label: `电机 [${periphId}] ${direction} ${speed}%`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, speed, direction },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_dev_servo": {
        const periphId = strField(block, "PERIPH_ID");
        const angle = numField(block, "ANGLE", 90);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.servo",
            label: `舵机 [${periphId}] 旋转至 ${angle}°`,
            targetObjectId: asTargetId(periphId) as PeripheralId | undefined,
            params: { periphId, angle },
          },
          block.id,
          asTargetId(periphId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_dev_backlight": {
        const brightness = numField(block, "BRIGHTNESS", 80);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.backlight",
            label: `设置屏幕背光 ${brightness}%`,
            params: { brightness },
          },
          block.id
        );
        return [id];
      }
      case "nexora_dev_sleep": {
        const mode = strField(block, "MODE", "light");
        const wakeupMs = numField(block, "WAKEUP_MS", 5000);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.sleep",
            label: `进入 ${mode} 休眠 ${wakeupMs}ms`,
            params: { mode, wakeupMs },
          },
          block.id
        );
        return [id];
      }
      case "nexora_dev_reboot": {
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "device.reboot",
            label: "重启设备",
            params: {},
          },
          block.id
        );
        return [id];
      }

      // === 7. 网络通信 ===
      case "nexora_net_wifi_connect": {
        const ssid = strField(block, "SSID", "");
        const password = strField(block, "PASSWORD", "");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "net.wifi_connect",
            label: `连接 Wi-Fi "${ssid}"`,
            params: { ssid, password },
          },
          block.id
        );
        return [id];
      }
      case "nexora_net_mqtt_publish": {
        const topic = strField(block, "TOPIC", "nexora/telemetry");
        const payload = strField(block, "PAYLOAD", "");
        const qos = numField(block, "QOS", 0);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "net.mqtt_publish",
            label: `MQTT 发布 [${topic}]`,
            params: { topic, payload, qos },
          },
          block.id
        );
        return [id];
      }
      case "nexora_net_mqtt_subscribe": {
        const topic = strField(block, "TOPIC", "nexora/cmd");
        const qos = numField(block, "QOS", 0);
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "net.mqtt_subscribe",
            label: `MQTT 订阅 [${topic}]`,
            params: { topic, qos },
          },
          block.id
        );
        return [id];
      }
      case "nexora_net_http_request": {
        const method = strField(block, "METHOD", "GET");
        const url = strField(block, "URL", "http://example.local/api");
        const body = strField(block, "BODY", "");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "net.http_request",
            label: `HTTP ${method} ${url}`,
            params: { method, url, body },
          },
          block.id
        );
        return [id];
      }
      case "nexora_net_ws_send": {
        const url = strField(block, "URL", "ws://example.local/ws");
        const message = strField(block, "MESSAGE", "");
        addNode(
          {
            id,
            kind: "hardware_op",
            op: "net.ws_send",
            label: `WebSocket 发送到 ${url}`,
            params: { url, message },
          },
          block.id
        );
        return [id];
      }

      // === 8. 函数模块 ===
      case "nexora_fn_define": {
        const fnId = strField(block, "FN_ID");
        const name = strField(block, "NAME", "custom_fn");
        const paramsSpec = strField(block, "PARAMS", "");
        const returnType = strField(block, "RETURN_TYPE", "void");
        const bodyIds = convertStatementChain(block.inputs?.DO?.block ?? block.next?.block);
        addNode(
          {
            id,
            kind: "function_call",
            op: "fn.define",
            label: `定义函数 ${name}`,
            targetObjectId: asTargetId(fnId) as FunctionId | undefined,
            params: { fnId, name, paramsSpec, returnType },
            children: bodyIds,
          },
          block.id,
          asTargetId(fnId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_fn_call": {
        const fnId = strField(block, "FN_ID");
        const name = strField(block, "NAME", "custom_fn");
        const args = strField(block, "ARGS", "");
        addNode(
          {
            id,
            kind: "function_call",
            op: "fn.call",
            label: `调用函数 ${name}(${args})`,
            targetObjectId: asTargetId(fnId) as FunctionId | undefined,
            params: { fnId, name, args },
          },
          block.id,
          asTargetId(fnId) as NexoraObjectId | undefined
        );
        return [id];
      }
      case "nexora_fn_return": {
        const value = strField(block, "VALUE", "");
        addNode(
          {
            id,
            kind: "function_call",
            op: "fn.return",
            label: `返回 ${value}`,
            params: { value },
          },
          block.id
        );
        return [id];
      }

      // === 不可转换原生代码节点 ===
      case "nexora_custom_code": {
        const rawCode = strField(block, "RAW_CODE", "");
        addNode(
          {
            id,
            kind: "custom_code",
            op: "raw_c",
            label: "自定义 C/C++ 代码",
            params: {},
            rawCode,
          },
          block.id
        );
        return [id];
      }

      default: {
        // 未知积木降级保留为 custom_code，防止数据静默丢失
        addNode(
          {
            id,
            kind: "custom_code",
            op: "raw_c",
            label: `未知积木 ${block.type}`,
            params: { originalBlockType: block.type, fields: block.fields ?? {} },
            rawCode: `/* unmapped block: ${block.type} */`,
          },
          block.id
        );
        return [id];
      }
    }
  };

  for (const top of topBlocks) {
    convertSingleBlock(top);
  }

  return ir;
}

/**
 * 将统一 IR 图还原为 Blockly Workspace JSON，用于代码模式回写图形化工作区。
 */
export function irToBlocklyWorkspace(ir: UnifiedIrGraph, _project?: NexoraProject): BlocklyWorkspaceState {
  const nodeMap = new Map<IrNodeId, IrNode>();
  for (const n of ir.nodes) {
    nodeMap.set(n.id, n);
  }

  const childSet = new Set<IrNodeId>();
  for (const n of ir.nodes) {
    for (const c of n.children ?? []) {
      childSet.add(c);
    }
  }

  const convertNode = (node: IrNode): BlocklyBlockJson => {
    const bid = `blk_${node.id.replace(/^ir_/, "")}`;

    const buildChain = (ids: IrNodeId[] | undefined): BlocklyBlockJson | undefined => {
      if (!ids || ids.length === 0) return undefined;
      let head: BlocklyBlockJson | undefined;
      let prev: BlocklyBlockJson | undefined;
      for (let i = 0; i < ids.length; i++) {
        const currNode = nodeMap.get(ids[i]!);
        if (!currNode) continue;

        // 合并 Demo 模板中的 conditional text + led_state 为 nexora_ui_set_status_by_bool
        const nextNode = ids[i + 1] ? nodeMap.get(ids[i + 1]!) : undefined;
        let blk: BlocklyBlockJson;
        if (
          currNode.op === "ui.set_text_conditional" &&
          nextNode?.op === "ui.set_led_state" &&
          currNode.params.conditionVarId === nextNode.params.stateVarId
        ) {
          blk = {
            type: "nexora_ui_set_status_by_bool",
            id: `blk_${currNode.id.replace(/^ir_/, "")}`,
            fields: {
              VAR_ID: String(currNode.params.conditionVarId ?? ""),
              LABEL_ID: String(currNode.targetObjectId ?? ""),
              LED_ID: String(nextNode.targetObjectId ?? ""),
              TRUE_TEXT: String(currNode.params.trueText ?? ""),
              FALSE_TEXT: String(currNode.params.falseText ?? ""),
            },
          };
          i += 1;
        } else {
          blk = convertNode(currNode);
        }

        if (!head) head = blk;
        if (prev) prev.next = { block: blk };
        prev = blk;
      }
      return head;
    };

    if (node.kind === "custom_code") {
      return {
        type: "nexora_custom_code",
        id: bid,
        fields: { RAW_CODE: node.rawCode ?? "" },
      };
    }

    if (node.kind === "event_handler") {
      const bodyHead = buildChain(node.children);
      if (node.op === "event.on_boot") {
        return {
          type: "nexora_on_boot",
          id: bid,
          ...(bodyHead ? { next: { block: bodyHead } } : {}),
        };
      }
      if (node.op === "event.on_loop") {
        return {
          type: "nexora_on_loop",
          id: bid,
          ...(bodyHead ? { next: { block: bodyHead } } : {}),
        };
      }
      if (node.op === "event.on_timer") {
        return {
          type: "nexora_on_timer",
          id: bid,
          fields: {
            TIMER_NAME: String(node.params.timerName ?? "timer_1"),
            INTERVAL_MS: Number(node.params.intervalMs ?? 1000),
          },
          ...(bodyHead ? { next: { block: bodyHead } } : {}),
        };
      }
      if (node.op === "event.on_gpio_edge") {
        return {
          type: "nexora_on_gpio_edge",
          id: bid,
          fields: {
            PIN_ID: String(node.params.pinId ?? node.targetObjectId ?? ""),
            EDGE: String(node.params.edge ?? "rising"),
          },
          ...(bodyHead ? { next: { block: bodyHead } } : {}),
        };
      }
      if (node.op === "event.on_uart_receive") {
        return {
          type: "nexora_on_uart_receive",
          id: bid,
          fields: { BUS_ID: String(node.params.busId ?? "") },
          ...(bodyHead ? { next: { block: bodyHead } } : {}),
        };
      }
      return {
        type: "nexora_on_widget_event",
        id: bid,
        fields: {
          WIDGET_ID: String(node.params.widgetId ?? node.targetObjectId ?? ""),
          EVENT_TYPE: String(node.params.eventType ?? opToEventType(node.op)),
        },
        ...(bodyHead ? { next: { block: bodyHead } } : {}),
      };
    }

    switch (node.op) {
      case "ctrl.if": {
        const thenHead = buildChain(node.params.thenChildren as IrNodeId[] | undefined);
        const elseHead = buildChain(node.params.elseChildren as IrNodeId[] | undefined);
        return {
          type: "nexora_ctrl_if",
          id: bid,
          fields: { CONDITION: String(node.params.condition ?? "true") },
          inputs: {
            ...(thenHead ? { THEN: { block: thenHead } } : {}),
            ...(elseHead ? { ELSE: { block: elseHead } } : {}),
          },
        };
      }
      case "ctrl.for": {
        const bodyHead = buildChain(node.children);
        return {
          type: "nexora_ctrl_for",
          id: bid,
          fields: {
            ITERATOR: String(node.params.iterator ?? "i"),
            FROM: Number(node.params.from ?? 0),
            TO: Number(node.params.to ?? 10),
            STEP: Number(node.params.step ?? 1),
          },
          ...(bodyHead ? { inputs: { DO: { block: bodyHead } } } : {}),
        };
      }
      case "ctrl.while": {
        const bodyHead = buildChain(node.children);
        return {
          type: "nexora_ctrl_while",
          id: bid,
          fields: { CONDITION: String(node.params.condition ?? "true") },
          ...(bodyHead ? { inputs: { DO: { block: bodyHead } } } : {}),
        };
      }
      case "ctrl.repeat": {
        const bodyHead = buildChain(node.children);
        return {
          type: "nexora_ctrl_repeat",
          id: bid,
          fields: { TIMES: Number(node.params.times ?? 1) },
          ...(bodyHead ? { inputs: { DO: { block: bodyHead } } } : {}),
        };
      }
      case "ctrl.delay_ms":
        return { type: "nexora_ctrl_delay", id: bid, fields: { MS: Number(node.params.ms ?? 100) } };
      case "ctrl.break":
        return { type: "nexora_ctrl_break", id: bid };
      case "ctrl.continue":
        return { type: "nexora_ctrl_continue", id: bid };
      case "var.set":
        return {
          type: "nexora_var_set",
          id: bid,
          fields: {
            VAR_ID: String(node.targetObjectId ?? node.params.varId ?? ""),
            VALUE: (node.params.value as string | number | boolean) ?? 0,
          },
        };
      case "var.change":
        return {
          type: "nexora_var_change",
          id: bid,
          fields: {
            VAR_ID: String(node.targetObjectId ?? node.params.varId ?? ""),
            DELTA: Number(node.params.delta ?? 1),
          },
        };
      case "var.toggle":
        return {
          type: "nexora_var_toggle",
          id: bid,
          fields: { VAR_ID: String(node.targetObjectId ?? node.params.varId ?? "") },
        };
      case "var.math":
        return {
          type: "nexora_var_math",
          id: bid,
          fields: {
            VAR_ID: String(node.targetObjectId ?? node.params.varId ?? ""),
            OP: String(node.params.operator ?? "+"),
            LEFT: String(node.params.left ?? "0"),
            RIGHT: String(node.params.right ?? "0"),
          },
        };
      case "var.string_concat":
        return {
          type: "nexora_var_string_concat",
          id: bid,
          fields: {
            VAR_ID: String(node.targetObjectId ?? node.params.varId ?? ""),
            LEFT: String(node.params.left ?? ""),
            RIGHT: String(node.params.right ?? ""),
          },
        };
      case "ui.set_text":
        return {
          type: "nexora_ui_set_text",
          id: bid,
          fields: {
            WIDGET_ID: String(node.targetObjectId ?? node.params.widgetId ?? ""),
            TEXT: String(node.params.text ?? ""),
          },
        };
      case "ui.set_value":
        return {
          type: "nexora_ui_set_value",
          id: bid,
          fields: {
            WIDGET_ID: String(node.targetObjectId ?? node.params.widgetId ?? ""),
            VALUE: (node.params.value as string | number | boolean) ?? 0,
          },
        };
      case "ui.set_visible":
        return {
          type: "nexora_ui_set_visible",
          id: bid,
          fields: {
            WIDGET_ID: String(node.targetObjectId ?? node.params.widgetId ?? ""),
            VISIBLE: Boolean(node.params.visible ?? true),
          },
        };
      case "ui.set_style":
        return {
          type: "nexora_ui_set_style",
          id: bid,
          fields: {
            WIDGET_ID: String(node.targetObjectId ?? node.params.widgetId ?? ""),
            PROPERTY: String(node.params.property ?? "backgroundColor"),
            VALUE: String(node.params.value ?? ""),
          },
        };
      case "ui.navigate":
        return {
          type: "nexora_ui_navigate",
          id: bid,
          fields: { PAGE_ID: String(node.targetObjectId ?? node.params.pageId ?? "") },
        };
      case "ui.show_toast":
        return {
          type: "nexora_ui_show_toast",
          id: bid,
          fields: {
            MESSAGE: String(node.params.message ?? ""),
            DURATION_MS: Number(node.params.durationMs ?? 2000),
          },
        };
      case "peripheral.gpio_write":
        return {
          type: "nexora_peripheral_gpio_write",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            ...(node.params.valueVarId
              ? { VAR_ID: String(node.params.valueVarId) }
              : { LEVEL: Number(node.params.level ?? 0) }),
          },
        };
      case "gpio.write":
        return {
          type: "nexora_gpio_write",
          id: bid,
          fields: {
            PIN_ID: String(node.targetObjectId ?? node.params.pinId ?? ""),
            LEVEL: Number(node.params.level ?? 1),
          },
        };
      case "gpio.read":
        return {
          type: "nexora_gpio_read",
          id: bid,
          fields: {
            PIN_ID: String(node.targetObjectId ?? node.params.pinId ?? ""),
            VAR_ID: String(node.params.targetVarId ?? ""),
          },
        };
      case "pwm.set_duty":
        return {
          type: "nexora_pwm_set",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            DUTY: Number(node.params.dutyPercent ?? 50),
            FREQ_HZ: Number(node.params.freqHz ?? 5000),
          },
        };
      case "adc.read":
        return {
          type: "nexora_adc_read",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            VAR_ID: String(node.params.targetVarId ?? ""),
          },
        };
      case "i2c.write":
        return {
          type: "nexora_i2c_write",
          id: bid,
          fields: {
            BUS_ID: String(node.params.busId ?? ""),
            ADDRESS: String(node.params.address ?? "0x3C"),
            DATA: String(node.params.data ?? "0x00"),
          },
        };
      case "spi.transfer":
        return {
          type: "nexora_spi_transfer",
          id: bid,
          fields: {
            BUS_ID: String(node.params.busId ?? ""),
            TX_HEX: String(node.params.txHex ?? "0x00"),
          },
        };
      case "uart.send":
        return {
          type: "nexora_uart_send",
          id: bid,
          fields: {
            BUS_ID: String(node.params.busId ?? ""),
            PAYLOAD: String(node.params.payload ?? ""),
          },
        };
      case "sensor.read":
        return {
          type: "nexora_sensor_read",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            METRIC: String(node.params.metric ?? "temperature"),
            VAR_ID: String(node.params.targetVarId ?? ""),
          },
        };
      case "device.led":
        return {
          type: "nexora_dev_led",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            ON: Boolean(node.params.on ?? true),
          },
        };
      case "device.buzzer":
        return {
          type: "nexora_dev_buzzer",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            FREQ_HZ: Number(node.params.freqHz ?? 2000),
            DURATION_MS: Number(node.params.durationMs ?? 200),
          },
        };
      case "device.relay":
        return {
          type: "nexora_dev_relay",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            CLOSED: Boolean(node.params.closed ?? true),
          },
        };
      case "device.motor":
        return {
          type: "nexora_dev_motor",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            SPEED: Number(node.params.speed ?? 100),
            DIRECTION: String(node.params.direction ?? "forward"),
          },
        };
      case "device.servo":
        return {
          type: "nexora_dev_servo",
          id: bid,
          fields: {
            PERIPH_ID: String(node.targetObjectId ?? node.params.periphId ?? ""),
            ANGLE: Number(node.params.angle ?? 90),
          },
        };
      case "device.backlight":
        return {
          type: "nexora_dev_backlight",
          id: bid,
          fields: { BRIGHTNESS: Number(node.params.brightness ?? 80) },
        };
      case "device.sleep":
        return {
          type: "nexora_dev_sleep",
          id: bid,
          fields: {
            MODE: String(node.params.mode ?? "light"),
            WAKEUP_MS: Number(node.params.wakeupMs ?? 5000),
          },
        };
      case "device.reboot":
        return { type: "nexora_dev_reboot", id: bid };
      case "net.wifi_connect":
        return {
          type: "nexora_net_wifi_connect",
          id: bid,
          fields: {
            SSID: String(node.params.ssid ?? ""),
            PASSWORD: String(node.params.password ?? ""),
          },
        };
      case "net.mqtt_publish":
        return {
          type: "nexora_net_mqtt_publish",
          id: bid,
          fields: {
            TOPIC: String(node.params.topic ?? ""),
            PAYLOAD: String(node.params.payload ?? ""),
            QOS: Number(node.params.qos ?? 0),
          },
        };
      case "net.mqtt_subscribe":
        return {
          type: "nexora_net_mqtt_subscribe",
          id: bid,
          fields: {
            TOPIC: String(node.params.topic ?? ""),
            QOS: Number(node.params.qos ?? 0),
          },
        };
      case "net.http_request":
        return {
          type: "nexora_net_http_request",
          id: bid,
          fields: {
            METHOD: String(node.params.method ?? "GET"),
            URL: String(node.params.url ?? ""),
            BODY: String(node.params.body ?? ""),
          },
        };
      case "net.ws_send":
        return {
          type: "nexora_net_ws_send",
          id: bid,
          fields: {
            URL: String(node.params.url ?? ""),
            MESSAGE: String(node.params.message ?? ""),
          },
        };
      case "fn.define": {
        const bodyHead = buildChain(node.children);
        return {
          type: "nexora_fn_define",
          id: bid,
          fields: {
            FN_ID: String(node.targetObjectId ?? node.params.fnId ?? ""),
            NAME: String(node.params.name ?? "custom_fn"),
            PARAMS: String(node.params.paramsSpec ?? ""),
            RETURN_TYPE: String(node.params.returnType ?? "void"),
          },
          ...(bodyHead ? { inputs: { DO: { block: bodyHead } } } : {}),
        };
      }
      case "fn.call":
        return {
          type: "nexora_fn_call",
          id: bid,
          fields: {
            FN_ID: String(node.targetObjectId ?? node.params.fnId ?? ""),
            NAME: String(node.params.name ?? "custom_fn"),
            ARGS: String(node.params.args ?? ""),
          },
        };
      case "fn.return":
        return {
          type: "nexora_fn_return",
          id: bid,
          fields: { VALUE: String(node.params.value ?? "") },
        };
      default:
        return {
          type: "nexora_custom_code",
          id: bid,
          fields: { RAW_CODE: node.rawCode ?? `/* op: ${node.op} */` },
        };
    }
  };

  const roots = ir.nodes.filter((n) => !childSet.has(n.id));
  const blocks: BlocklyBlockJson[] = roots.map((r, idx) => {
    const b = convertNode(r);
    b.x = 40;
    b.y = 40 + idx * 180;
    return b;
  });

  return {
    version: "1.0.0",
    workspace: {
      blocks: {
        languageVersion: 0,
        blocks,
      },
    },
  };
}

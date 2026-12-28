import {
  type CodeSpan,
  type IrNode,
  type IrNodeId,
  type NexoraProject,
  type ProjectVariable,
  type UnifiedIrGraph,
  type VariableType,
} from "@nexora/core-model";
import { computeContentHash } from "./zones.js";

export const GENERATED_LOGIC_HEADER_PATH = "generated/logic/nexora_logic.h" as const;
export const GENERATED_LOGIC_SOURCE_PATH = "generated/logic/nexora_logic.c" as const;

export interface GeneratedLogicOutput {
  files: Record<string, string>;
  hashes: Record<string, string>;
  nodeSpans: Map<IrNodeId, { filePath: string; span: CodeSpan }>;
}

function cTypeForVar(type: VariableType): string {
  switch (type) {
    case "bool":
      return "bool";
    case "int32":
      return "int32_t";
    case "float32":
      return "float";
    case "string":
      return "char";
    case "color":
      return "uint32_t";
    case "enum":
      return "const char*";
  }
}

function cLiteral(val: unknown, varType?: VariableType): string {
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") return varType === "float32" ? `${val}f` : String(val);
  if (typeof val === "string") {
    if (varType === "bool") return val === "true" || val === "1" ? "true" : "false";
    if (varType === "int32" || varType === "float32") {
      if (/^-?\d+(\.\d+)?$/.test(val.trim())) {
        return varType === "float32" ? `${val.trim()}f` : val.trim();
      }
      // 允许变量或表达式
      return val;
    }
    return JSON.stringify(val);
  }
  return "0";
}

function escapeCStr(s: string): string {
  return JSON.stringify(s);
}

function findVarSymbol(project: NexoraProject, varId?: string): string {
  if (!varId) return "g_unknown_var";
  const v = project.logic.variables.find((x) => x.id === varId || x.cSymbol === varId);
  return v ? v.cSymbol : varId;
}

function findPinGpio(project: NexoraProject, pinId?: string): number | null {
  if (!pinId) return null;
  const p = project.hardware.pins.find((x) => x.id === pinId);
  return p ? p.gpio : null;
}

function safeCIdent(raw: string): string {
  const s = raw.replace(/[^a-zA-Z0-9_]/g, "_");
  return /^[a-zA-Z_]/.test(s) ? s : `_${s}`;
}

function renderVarDeclaration(v: ProjectVariable): string {
  if (v.type === "string") {
    return `char ${v.cSymbol}[128] = ${escapeCStr(String(v.initialValue ?? ""))}; /* @nexora:var ${v.id} */`;
  }
  return `${cTypeForVar(v.type)} ${v.cSymbol} = ${cLiteral(v.initialValue, v.type)}; /* @nexora:var ${v.id} */`;
}

/**
 * 将统一 IR 生成可读的结构化 C/C++ 代码（generated/logic/nexora_logic.h & .c），
 * 同时产出精确的 IR → CodeSpan 映射，并无损还原 custom_code 节点原文。
 */
export function generateLogicCCode(
  project: NexoraProject,
  irInput?: UnifiedIrGraph,
  nowIso = new Date().toISOString()
): GeneratedLogicOutput {
  const ir = irInput ?? project.logic.ir;
  const nodeMap = new Map<IrNodeId, IrNode>();
  for (const n of ir.nodes) nodeMap.set(n.id, n);

  const childSet = new Set<IrNodeId>();
  for (const n of ir.nodes) {
    for (const c of n.children ?? []) childSet.add(c);
  }
  const roots = ir.nodes.filter((n) => !childSet.has(n.id));

  const lines: string[] = [];
  const nodeSpans = new Map<IrNodeId, { filePath: string; span: CodeSpan }>();

  const emitLine = (line: string): number => {
    lines.push(line);
    return lines.length; // 1-based
  };

  const emitNode = (node: IrNode, indent: string): void => {
    const startLine = lines.length + 1;

    if (node.kind === "custom_code") {
      emitLine(`${indent}/* @nexora:custom_code ${node.id} */`);
      const rawLines = (node.rawCode ?? "").split("\n");
      for (const rl of rawLines) {
        emitLine(rl.length > 0 ? `${indent}${rl}` : "");
      }
      const endLine = emitLine(`${indent}/* @nexora:end_custom_code */`);
      nodeSpans.set(node.id, {
        filePath: GENERATED_LOGIC_SOURCE_PATH,
        span: { startLine, startColumn: 1, endLine, endColumn: 1 },
      });
      return;
    }

    const emitChildren = (ids: IrNodeId[] | undefined, childIndent: string) => {
      for (const cid of ids ?? []) {
        const cn = nodeMap.get(cid);
        if (cn) emitNode(cn, childIndent);
      }
    };

    switch (node.op) {
      // 流程控制
      case "ctrl.if": {
        const cond = String(node.params.condition ?? "true");
        const thenIds = (node.params.thenChildren as IrNodeId[] | undefined) ?? [];
        const elseIds = (node.params.elseChildren as IrNodeId[] | undefined) ?? [];
        emitLine(`${indent}if (${cond}) { /* @nexora:node ${node.id} */`);
        emitChildren(thenIds, indent + "  ");
        if (elseIds.length > 0) {
          emitLine(`${indent}} else {`);
          emitChildren(elseIds, indent + "  ");
        }
        const endLine = emitLine(`${indent}}`);
        nodeSpans.set(node.id, {
          filePath: GENERATED_LOGIC_SOURCE_PATH,
          span: { startLine, startColumn: 1, endLine, endColumn: 1 },
        });
        return;
      }
      case "ctrl.for": {
        const iter = safeCIdent(String(node.params.iterator ?? "i"));
        const from = Number(node.params.from ?? 0);
        const to = Number(node.params.to ?? 10);
        const step = Number(node.params.step ?? 1);
        emitLine(`${indent}for (int ${iter} = ${from}; ${iter} < ${to}; ${iter} += ${step}) { /* @nexora:node ${node.id} */`);
        emitChildren(node.children, indent + "  ");
        const endLine = emitLine(`${indent}}`);
        nodeSpans.set(node.id, {
          filePath: GENERATED_LOGIC_SOURCE_PATH,
          span: { startLine, startColumn: 1, endLine, endColumn: 1 },
        });
        return;
      }
      case "ctrl.while": {
        const cond = String(node.params.condition ?? "true");
        emitLine(`${indent}while (${cond}) { /* @nexora:node ${node.id} */`);
        emitChildren(node.children, indent + "  ");
        const endLine = emitLine(`${indent}}`);
        nodeSpans.set(node.id, {
          filePath: GENERATED_LOGIC_SOURCE_PATH,
          span: { startLine, startColumn: 1, endLine, endColumn: 1 },
        });
        return;
      }
      case "ctrl.repeat": {
        const times = Number(node.params.times ?? 1);
        emitLine(`${indent}for (int _rep = 0; _rep < ${times}; _rep++) { /* @nexora:node ${node.id} */`);
        emitChildren(node.children, indent + "  ");
        const endLine = emitLine(`${indent}}`);
        nodeSpans.set(node.id, {
          filePath: GENERATED_LOGIC_SOURCE_PATH,
          span: { startLine, startColumn: 1, endLine, endColumn: 1 },
        });
        return;
      }
      case "ctrl.delay_ms":
        emitLine(`${indent}vTaskDelay(pdMS_TO_TICKS(${Number(node.params.ms ?? 100)})); /* @nexora:node ${node.id} */`);
        break;
      case "ctrl.break":
        emitLine(`${indent}break; /* @nexora:node ${node.id} */`);
        break;
      case "ctrl.continue":
        emitLine(`${indent}continue; /* @nexora:node ${node.id} */`);
        break;

      // 变量数据
      case "var.set": {
        const varId = String(node.targetObjectId ?? node.params.varId ?? "");
        const sym = findVarSymbol(project, varId);
        const vDef = project.logic.variables.find((v) => v.id === varId);
        emitLine(`${indent}${sym} = ${cLiteral(node.params.value, vDef?.type)}; /* @nexora:node ${node.id} */`);
        break;
      }
      case "var.change": {
        const varId = String(node.targetObjectId ?? node.params.varId ?? "");
        const sym = findVarSymbol(project, varId);
        const delta = Number(node.params.delta ?? 1);
        emitLine(`${indent}${sym} += ${delta}; /* @nexora:node ${node.id} */`);
        break;
      }
      case "var.toggle": {
        const varId = String(node.targetObjectId ?? node.params.varId ?? "");
        const sym = findVarSymbol(project, varId);
        emitLine(`${indent}${sym} = !${sym}; /* @nexora:node ${node.id} */`);
        break;
      }
      case "var.math": {
        const varId = String(node.targetObjectId ?? node.params.varId ?? "");
        const sym = findVarSymbol(project, varId);
        const op = String(node.params.operator ?? "+");
        const left = String(node.params.left ?? "0");
        const right = String(node.params.right ?? "0");
        emitLine(`${indent}${sym} = (${left}) ${op} (${right}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "var.string_concat": {
        const varId = String(node.targetObjectId ?? node.params.varId ?? "");
        const sym = findVarSymbol(project, varId);
        emitLine(
          `${indent}snprintf(${sym}, sizeof(${sym}), "%s%s", ${escapeCStr(String(node.params.left ?? ""))}, ${escapeCStr(String(node.params.right ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      }

      // UI 操作
      case "ui.set_text": {
        const wid = String(node.targetObjectId ?? node.params.widgetId ?? "");
        emitLine(`${indent}nexora_ui_set_text(${escapeCStr(wid)}, ${escapeCStr(String(node.params.text ?? ""))}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "ui.set_text_conditional": {
        const wid = String(node.targetObjectId ?? "");
        const sym = findVarSymbol(project, String(node.params.conditionVarId ?? ""));
        emitLine(
          `${indent}nexora_ui_set_text(${escapeCStr(wid)}, ${sym} ? ${escapeCStr(String(node.params.trueText ?? ""))} : ${escapeCStr(String(node.params.falseText ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      }
      case "ui.set_led_state": {
        const wid = String(node.targetObjectId ?? "");
        const sym = findVarSymbol(project, String(node.params.stateVarId ?? ""));
        emitLine(`${indent}nexora_ui_set_led_state(${escapeCStr(wid)}, ${sym}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "ui.set_value": {
        const wid = String(node.targetObjectId ?? node.params.widgetId ?? "");
        emitLine(`${indent}nexora_ui_set_value(${escapeCStr(wid)}, ${cLiteral(node.params.value, "int32")}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "ui.set_visible": {
        const wid = String(node.targetObjectId ?? node.params.widgetId ?? "");
        emitLine(`${indent}nexora_ui_set_visible(${escapeCStr(wid)}, ${Boolean(node.params.visible ?? true)}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "ui.set_style": {
        const wid = String(node.targetObjectId ?? node.params.widgetId ?? "");
        emitLine(
          `${indent}nexora_ui_set_style(${escapeCStr(wid)}, ${escapeCStr(String(node.params.property ?? ""))}, ${escapeCStr(String(node.params.value ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      }
      case "ui.navigate": {
        const pid = String(node.targetObjectId ?? node.params.pageId ?? "");
        emitLine(`${indent}nexora_ui_navigate(${escapeCStr(pid)}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "ui.show_toast": {
        emitLine(
          `${indent}nexora_ui_show_toast(${escapeCStr(String(node.params.message ?? ""))}, ${Number(node.params.durationMs ?? 2000)}); /* @nexora:node ${node.id} */`
        );
        break;
      }

      // GPIO 与外设
      case "peripheral.gpio_write": {
        const periphId = String(node.targetObjectId ?? node.params.periphId ?? "");
        const expr = node.params.valueVarId
          ? `${findVarSymbol(project, String(node.params.valueVarId))} ? 1 : 0`
          : String(Number(node.params.level ?? 0));
        emitLine(`${indent}nexora_periph_gpio_write(${escapeCStr(periphId)}, ${expr}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "gpio.write": {
        const pinId = String(node.targetObjectId ?? node.params.pinId ?? "");
        const gpio = findPinGpio(project, pinId);
        const level = Number(node.params.level ?? 1);
        emitLine(
          `${indent}gpio_set_level(${gpio !== null ? `GPIO_NUM_${gpio}` : escapeCStr(pinId)}, ${level}); /* @nexora:node ${node.id} pin:${pinId} */`
        );
        break;
      }
      case "gpio.read": {
        const pinId = String(node.targetObjectId ?? node.params.pinId ?? "");
        const sym = findVarSymbol(project, String(node.params.targetVarId ?? ""));
        const gpio = findPinGpio(project, pinId);
        emitLine(
          `${indent}${sym} = gpio_get_level(${gpio !== null ? `GPIO_NUM_${gpio}` : escapeCStr(pinId)}); /* @nexora:node ${node.id} pin:${pinId} */`
        );
        break;
      }
      case "pwm.set_duty": {
        const periphId = String(node.targetObjectId ?? node.params.periphId ?? "");
        emitLine(
          `${indent}nexora_pwm_set(${escapeCStr(periphId)}, ${Number(node.params.dutyPercent ?? 50)}, ${Number(node.params.freqHz ?? 5000)}); /* @nexora:node ${node.id} */`
        );
        break;
      }
      case "adc.read": {
        const periphId = String(node.targetObjectId ?? node.params.periphId ?? "");
        const sym = findVarSymbol(project, String(node.params.targetVarId ?? ""));
        emitLine(`${indent}${sym} = nexora_adc_read(${escapeCStr(periphId)}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "i2c.write":
        emitLine(
          `${indent}nexora_i2c_write(${escapeCStr(String(node.params.busId ?? ""))}, ${escapeCStr(String(node.params.address ?? "0x3C"))}, ${escapeCStr(String(node.params.data ?? "0x00"))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "spi.transfer":
        emitLine(
          `${indent}nexora_spi_transfer(${escapeCStr(String(node.params.busId ?? ""))}, ${escapeCStr(String(node.params.txHex ?? "0x00"))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "uart.send":
        emitLine(
          `${indent}nexora_uart_send(${escapeCStr(String(node.params.busId ?? ""))}, ${escapeCStr(String(node.params.payload ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "sensor.read": {
        const periphId = String(node.targetObjectId ?? node.params.periphId ?? "");
        const sym = findVarSymbol(project, String(node.params.targetVarId ?? ""));
        emitLine(
          `${indent}${sym} = nexora_sensor_read(${escapeCStr(periphId)}, ${escapeCStr(String(node.params.metric ?? "temperature"))}); /* @nexora:node ${node.id} */`
        );
        break;
      }

      // 设备控制
      case "device.led":
        emitLine(
          `${indent}nexora_dev_led(${escapeCStr(String(node.targetObjectId ?? node.params.periphId ?? ""))}, ${Boolean(node.params.on ?? true)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.buzzer":
        emitLine(
          `${indent}nexora_dev_buzzer(${escapeCStr(String(node.targetObjectId ?? node.params.periphId ?? ""))}, ${Number(node.params.freqHz ?? 2000)}, ${Number(node.params.durationMs ?? 200)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.relay":
        emitLine(
          `${indent}nexora_dev_relay(${escapeCStr(String(node.targetObjectId ?? node.params.periphId ?? ""))}, ${Boolean(node.params.closed ?? true)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.motor":
        emitLine(
          `${indent}nexora_dev_motor(${escapeCStr(String(node.targetObjectId ?? node.params.periphId ?? ""))}, ${Number(node.params.speed ?? 100)}, ${escapeCStr(String(node.params.direction ?? "forward"))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.servo":
        emitLine(
          `${indent}nexora_dev_servo(${escapeCStr(String(node.targetObjectId ?? node.params.periphId ?? ""))}, ${Number(node.params.angle ?? 90)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.backlight":
        emitLine(`${indent}nexora_dev_backlight(${Number(node.params.brightness ?? 80)}); /* @nexora:node ${node.id} */`);
        break;
      case "device.sleep":
        emitLine(
          `${indent}nexora_dev_sleep(${escapeCStr(String(node.params.mode ?? "light"))}, ${Number(node.params.wakeupMs ?? 5000)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "device.reboot":
        emitLine(`${indent}nexora_dev_reboot(); /* @nexora:node ${node.id} */`);
        break;

      // 网络通信
      case "net.wifi_connect":
        emitLine(
          `${indent}nexora_net_wifi_connect(${escapeCStr(String(node.params.ssid ?? ""))}, ${escapeCStr(String(node.params.password ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "net.mqtt_publish":
        emitLine(
          `${indent}nexora_net_mqtt_publish(${escapeCStr(String(node.params.topic ?? ""))}, ${escapeCStr(String(node.params.payload ?? ""))}, ${Number(node.params.qos ?? 0)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "net.mqtt_subscribe":
        emitLine(
          `${indent}nexora_net_mqtt_subscribe(${escapeCStr(String(node.params.topic ?? ""))}, ${Number(node.params.qos ?? 0)}); /* @nexora:node ${node.id} */`
        );
        break;
      case "net.http_request":
        emitLine(
          `${indent}nexora_net_http_request(${escapeCStr(String(node.params.method ?? "GET"))}, ${escapeCStr(String(node.params.url ?? ""))}, ${escapeCStr(String(node.params.body ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;
      case "net.ws_send":
        emitLine(
          `${indent}nexora_net_ws_send(${escapeCStr(String(node.params.url ?? ""))}, ${escapeCStr(String(node.params.message ?? ""))}); /* @nexora:node ${node.id} */`
        );
        break;

      // 函数模块
      case "fn.call": {
        const fnName = safeCIdent(String(node.params.name ?? "custom_fn"));
        const args = String(node.params.args ?? "");
        emitLine(`${indent}${fnName}(${args}); /* @nexora:node ${node.id} */`);
        break;
      }
      case "fn.return": {
        const val = String(node.params.value ?? "").trim();
        emitLine(`${indent}return${val ? ` ${val}` : ""}; /* @nexora:node ${node.id} */`);
        break;
      }

      default:
        emitLine(`${indent}/* @nexora:unhandled ${node.id} op=${node.op} */`);
        break;
    }

    const endLine = lines.length;
    nodeSpans.set(node.id, {
      filePath: GENERATED_LOGIC_SOURCE_PATH,
      span: { startLine, startColumn: 1, endLine, endColumn: lines[endLine - 1]?.length ?? 1 },
    });
  };

  // === 头部 ===
  emitLine("/**");
  emitLine(` * @nexora-generated DO NOT REMOVE MARKERS — Project: ${project.meta.name}`);
  emitLine(` * Generated At: ${nowIso}`);
  emitLine(" * Zone: generated/ (受控双向同步区，用户自定义代码请放置于 user/ 目录)");
  emitLine(" */");
  emitLine('#include "nexora_logic.h"');
  emitLine("#include <stdio.h>");
  emitLine("#include <string.h>");
  emitLine('#include "freertos/FreeRTOS.h"');
  emitLine('#include "freertos/task.h"');
  emitLine('#include "driver/gpio.h"');
  emitLine('#include "lvgl.h"');
  emitLine('#include "user_hooks.h"');
  emitLine("");

  // === 全局变量 ===
  emitLine("/* === Unified Project Variables === */");
  for (const v of project.logic.variables) {
    emitLine(renderVarDeclaration(v));
  }
  emitLine("");

  // === 自定义函数 ===
  const fnRoots = roots.filter((r) => r.op === "fn.define");
  const fnPrototypes: string[] = [];
  if (fnRoots.length > 0) {
    emitLine("/* === Custom Functions === */");
    for (const fnNode of fnRoots) {
      const fnName = safeCIdent(String(fnNode.params.name ?? "custom_fn"));
      const retType = String(fnNode.params.returnType ?? "void");
      const cRet = retType === "void" ? "void" : cTypeForVar(retType as VariableType);
      const paramsSpec = String(fnNode.params.paramsSpec ?? "").trim() || "void";
      const sig = `${cRet} ${fnName}(${paramsSpec})`;
      fnPrototypes.push(`${sig};`);
      const startLine = emitLine(`/* @nexora:fn ${fnNode.id} ${fnName} */`);
      emitLine(`${sig} {`);
      for (const cid of fnNode.children ?? []) {
        const cn = nodeMap.get(cid);
        if (cn) emitNode(cn, "  ");
      }
      const endLine = emitLine("}");
      emitLine("");
      nodeSpans.set(fnNode.id, {
        filePath: GENERATED_LOGIC_SOURCE_PATH,
        span: { startLine, startColumn: 1, endLine, endColumn: 1 },
      });
    }
  }

  // === 事件处理函数 ===
  const eventRoots = roots.filter((r) => r.kind === "event_handler");
  const bootHandlers: string[] = [];
  const loopHandlers: string[] = [];
  const uiBindings: Array<{ widgetId: string; eventType: string; handlerName: string }> = [];

  emitLine("/* === Event Handlers === */");
  for (const evt of eventRoots) {
    const handlerName = `nexora_handle_${safeCIdent(evt.id.replace(/^ir_/, ""))}`;
    const startLine = emitLine(
      `/* @nexora:event ${evt.id} op=${evt.op} target=${String(evt.params.widgetId ?? evt.params.pinId ?? evt.params.timerName ?? evt.targetObjectId ?? "system")} */`
    );
    emitLine(`static void ${handlerName}(void) {`);
    for (const cid of evt.children ?? []) {
      const cn = nodeMap.get(cid);
      if (cn) emitNode(cn, "  ");
    }
    const endLine = emitLine("}");
    emitLine("");
    nodeSpans.set(evt.id, {
      filePath: GENERATED_LOGIC_SOURCE_PATH,
      span: { startLine, startColumn: 1, endLine, endColumn: 1 },
    });

    if (evt.op === "event.on_boot") {
      bootHandlers.push(handlerName);
    } else if (evt.op === "event.on_loop") {
      loopHandlers.push(handlerName);
    } else if (evt.params.widgetId) {
      uiBindings.push({
        widgetId: String(evt.params.widgetId),
        eventType: String(evt.params.eventType ?? "onClick"),
        handlerName,
      });
    }
  }

  // === setup() & loop() ===
  emitLine("void nexora_logic_setup(void) {");
  emitLine("  /* Hardware & UI event bindings */");
  for (const b of uiBindings) {
    emitLine(`  nexora_ui_bind_event(${escapeCStr(b.widgetId)}, ${escapeCStr(b.eventType)}, ${b.handlerName});`);
  }
  for (const h of bootHandlers) {
    emitLine(`  ${h}();`);
  }
  emitLine("  nexora_user_on_boot();");
  emitLine("}");
  emitLine("");
  emitLine("void nexora_logic_loop(void) {");
  for (const h of loopHandlers) {
    emitLine(`  ${h}();`);
  }
  emitLine("}");

  const sourceCode = lines.join("\n") + "\n";

  // 生成头文件
  const headerLines = [
    "/**",
    ` * @nexora-generated Header for ${project.meta.name}`,
    ` * Generated At: ${nowIso}`,
    " */",
    "#ifndef NEXORA_LOGIC_H",
    "#define NEXORA_LOGIC_H",
    "",
    "#include <stdbool.h>",
    "#include <stdint.h>",
    "",
    ...project.logic.variables.map((v) =>
      v.type === "string"
        ? `extern char ${v.cSymbol}[128];`
        : `extern ${cTypeForVar(v.type)} ${v.cSymbol};`
    ),
    "",
    ...fnPrototypes,
    "void nexora_logic_setup(void);",
    "void nexora_logic_loop(void);",
    "",
    "#endif /* NEXORA_LOGIC_H */",
    "",
  ];
  const headerCode = headerLines.join("\n");

  const files: Record<string, string> = {
    [GENERATED_LOGIC_HEADER_PATH]: headerCode,
    [GENERATED_LOGIC_SOURCE_PATH]: sourceCode,
  };
  const hashes: Record<string, string> = {
    [GENERATED_LOGIC_HEADER_PATH]: computeContentHash(headerCode),
    [GENERATED_LOGIC_SOURCE_PATH]: computeContentHash(sourceCode),
  };

  return { files, hashes, nodeSpans };
}

import type {
  IrNode,
  IrNodeId,
  NexoraProject,
  ProjectVariable,
} from "@nexora/core-model";
import {
  escapeCString,
  formatCInitialValue,
  MappedCodeBuilder,
  sanitizeCIdentifier,
  variableTypeToCType,
  type EmittedFile,
} from "./utils.js";

function emitIrStatement(
  sb: MappedCodeBuilder,
  project: NexoraProject,
  node: IrNode,
  nodeMap: Map<IrNodeId, IrNode>,
  blockIdByIr: Map<IrNodeId, string>,
  varById: Map<string, ProjectVariable>,
  indent: string
): void {
  const blockId = blockIdByIr.get(node.id);
  const meta = {
    irNodeId: node.id,
    blockId,
    widgetId: node.targetObjectId?.startsWith("widget_") ? node.targetObjectId : undefined,
    peripheralId: node.targetObjectId?.startsWith("periph_") ? node.targetObjectId : undefined,
  };

  sb.block(meta, () => {
    if (node.kind === "custom_code" && node.rawCode) {
      for (const rawLine of node.rawCode.split("\n")) {
        sb.line(`${indent}${rawLine}`);
      }
      return;
    }

    switch (node.op) {
      case "var.toggle": {
        const v = node.targetObjectId ? varById.get(node.targetObjectId) : undefined;
        if (v) {
          sb.line(`${indent}${v.cSymbol} = !${v.cSymbol};`);
        }
        break;
      }
      case "var.set": {
        const v = node.targetObjectId ? varById.get(node.targetObjectId) : undefined;
        if (v) {
          const val = formatCInitialValue(v.type, node.params.value);
          if (v.type === "string") {
            sb.line(`${indent}snprintf(${v.cSymbol}, sizeof(${v.cSymbol}), "%s", ${val});`);
          } else {
            sb.line(`${indent}${v.cSymbol} = ${val};`);
          }
        }
        break;
      }
      case "peripheral.gpio_write": {
        const periphId = node.targetObjectId ?? String(node.params.peripheralId ?? "");
        const baseMacro = `NEXORA_PERIPH_${sanitizeCIdentifier(periphId).toUpperCase()}`;
        const valVarId = typeof node.params.valueVarId === "string" ? node.params.valueVarId : undefined;
        const v = valVarId ? varById.get(valVarId) : undefined;
        const valExpr = v ? v.cSymbol : node.params.level ? "true" : "false";
        sb.line(`${indent}nexora_bsp_gpio_write(${baseMacro}_GPIO, ${valExpr});`);
        break;
      }
      case "ui.set_text": {
        const wId = node.targetObjectId ?? String(node.params.widgetId ?? "");
        const text = typeof node.params.text === "string" ? node.params.text : "";
        sb.line(`${indent}nexora_ui_set_text(ui_${sanitizeCIdentifier(wId)}, "${escapeCString(text)}");`);
        break;
      }
      case "ui.set_text_conditional": {
        const wId = node.targetObjectId ?? String(node.params.widgetId ?? "");
        const condVarId =
          typeof node.params.conditionVarId === "string" ? node.params.conditionVarId : "";
        const v = varById.get(condVarId);
        const trueText = typeof node.params.trueText === "string" ? node.params.trueText : "ON";
        const falseText = typeof node.params.falseText === "string" ? node.params.falseText : "OFF";
        const condExpr = v ? v.cSymbol : "false";
        sb.line(
          `${indent}nexora_ui_set_text(ui_${sanitizeCIdentifier(wId)}, ${condExpr} ? "${escapeCString(trueText)}" : "${escapeCString(falseText)}");`
        );
        break;
      }
      case "ui.set_led_state": {
        const wId = node.targetObjectId ?? String(node.params.widgetId ?? "");
        const stateVarId =
          typeof node.params.stateVarId === "string" ? node.params.stateVarId : "";
        const v = varById.get(stateVarId);
        const stateExpr = v ? v.cSymbol : Boolean(node.params.on) ? "true" : "false";
        sb.line(`${indent}nexora_ui_set_led_state(ui_${sanitizeCIdentifier(wId)}, ${stateExpr});`);
        break;
      }
      case "ui.switch_page": {
        const pageId = node.targetObjectId ?? String(node.params.pageId ?? "");
        sb.line(`${indent}nexora_ui_switch_page(ui_${sanitizeCIdentifier(pageId)});`);
        break;
      }
      case "if": {
        const condVarId =
          typeof node.params.conditionVarId === "string" ? node.params.conditionVarId : "";
        const v = varById.get(condVarId);
        sb.line(`${indent}if (${v ? v.cSymbol : "true"}) {`);
        for (const childId of node.children ?? []) {
          const child = nodeMap.get(childId);
          if (child) {
            emitIrStatement(sb, project, child, nodeMap, blockIdByIr, varById, indent + "    ");
          }
        }
        sb.line(`${indent}}`);
        break;
      }
      default: {
        sb.line(`${indent}/* Unhandled IR op: ${node.op} (${node.id}) */`);
        break;
      }
    }
  });
}

export function emitLogicComponent(project: NexoraProject): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_logic.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES lvgl nexora_bsp nexora_ui",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_logic/include/nexora_logic.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line("#include <stdint.h>");
  hb.line('#include "lvgl.h"');
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");

  for (const v of project.logic.variables) {
    if (v.type === "string") {
      hb.line(`extern char ${v.cSymbol}[128];`);
    } else {
      hb.line(`extern ${variableTypeToCType(v.type)} ${v.cSymbol};`);
    }
  }
  hb.line("");
  hb.line("void nexora_logic_init(void);");
  for (const ev of project.logic.events) {
    if (!ev.enabled) continue;
    hb.line(`void nexora_on_${sanitizeCIdentifier(ev.id)}(lv_event_t *e);`);
  }
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_logic/nexora_logic.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_logic.h"');
  sb.line('#include "nexora_bsp.h"');
  sb.line('#include "nexora_ui.h"');
  sb.line("#include <stdio.h>");
  sb.line("");

  const varById = new Map<string, ProjectVariable>();
  for (const v of project.logic.variables) {
    varById.set(v.id, v);
    const initExpr = formatCInitialValue(v.type, v.initialValue);
    if (v.type === "string") {
      sb.line(`char ${v.cSymbol}[128] = ${initExpr};`);
    } else {
      sb.line(`${variableTypeToCType(v.type)} ${v.cSymbol} = ${initExpr};`);
    }
  }
  sb.line("");

  const nodeMap = new Map<IrNodeId, IrNode>();
  for (const n of project.logic.ir.nodes) {
    nodeMap.set(n.id, n);
  }
  const blockIdByIr = new Map<IrNodeId, string>();
  for (const sm of project.logic.ir.sourceMap) {
    if (sm.blockId) {
      blockIdByIr.set(sm.irNodeId, sm.blockId);
    }
  }

  const emittedIrIds: IrNodeId[] = [];

  for (const ev of project.logic.events) {
    if (!ev.enabled) continue;
    const handlerSym = `nexora_on_${sanitizeCIdentifier(ev.id)}`;
    const irHandler = ev.irHandlerNodeId ? nodeMap.get(ev.irHandlerNodeId) : undefined;
    const entryBlockId =
      (irHandler ? blockIdByIr.get(irHandler.id) : undefined) ?? ev.blocklyEntryBlockId;

    if (irHandler) {
      emittedIrIds.push(irHandler.id);
    }

    sb.block(
      {
        irNodeId: irHandler?.id,
        blockId: entryBlockId,
        widgetId: ev.sourceKind === "widget" ? ev.sourceId : undefined,
        symbol: handlerSym,
      },
      () => {
        sb.line(`void ${handlerSym}(lv_event_t *e) {`);
        sb.line("    (void)e;");
        if (irHandler?.children) {
          for (const childId of irHandler.children) {
            const child = nodeMap.get(childId);
            if (child) {
              emittedIrIds.push(child.id);
              emitIrStatement(sb, project, child, nodeMap, blockIdByIr, varById, "    ");
            }
          }
        }
        sb.line("}");
      }
    );
    sb.line("");
  }

  sb.line("void nexora_logic_init(void) {");
  sb.line("    /* Variables initialized statically; runtime timers/hooks ready */");
  sb.line("}");

  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/components/nexora_logic/CMakeLists.txt",
      content: cmakeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: headerPath,
      content: builtHeader.content,
      sourceIrIds: [],
      sourceMapEntries: builtHeader.spans,
    },
    {
      relativePath: srcPath,
      content: builtSrc.content,
      sourceIrIds: emittedIrIds,
      sourceMapEntries: builtSrc.spans,
    },
  ];
}

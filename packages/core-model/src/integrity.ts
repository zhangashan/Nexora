import type { NexoraProject } from "./schema.js";

/**
 * 引用完整性检查与删除影响分析
 * 对应需求第 5.5 节：删除正在被逻辑/UI/硬件引用的对象时列出所有引用位置并给出安全评估。
 */

export type ReferencedKind =
  | "page"
  | "widget"
  | "style"
  | "event"
  | "variable"
  | "function"
  | "pin"
  | "bus"
  | "peripheral"
  | "asset"
  | "code_node"
  | "ir_node";

export interface ReferenceEdge {
  fromId: string;
  fromKind: ReferencedKind | "display" | "debug_watch";
  fromName: string;
  toId: string;
  toKind: ReferencedKind;
  relation: string;
  location: string;
}

export interface IntegrityReport {
  valid: boolean;
  danglingReferences: ReferenceEdge[];
  allReferences: ReferenceEdge[];
}

export interface DeletionImpactItem {
  dependentId: string;
  dependentKind: ReferencedKind | "display" | "debug_watch";
  dependentName: string;
  relation: string;
  location: string;
  severity: "breaks" | "cascades" | "unbinds";
}

export interface DeletionImpactReport {
  targetId: string;
  targetExists: boolean;
  targetKind?: ReferencedKind;
  canDeleteSafely: boolean;
  impacts: DeletionImpactItem[];
  summary: string;
}

function buildObjectCatalog(project: NexoraProject): Map<string, { kind: ReferencedKind; name: string }> {
  const catalog = new Map<string, { kind: ReferencedKind; name: string }>();

  for (const page of project.ui.pages) {
    catalog.set(page.id, { kind: "page", name: page.name });
    for (const widget of page.widgets) {
      catalog.set(widget.id, { kind: "widget", name: widget.name });
    }
  }
  for (const style of project.ui.styles) {
    catalog.set(style.id, { kind: "style", name: style.name });
  }
  for (const v of project.logic.variables) {
    catalog.set(v.id, { kind: "variable", name: v.name });
  }
  for (const fn of project.logic.functions) {
    catalog.set(fn.id, { kind: "function", name: fn.name });
  }
  for (const ev of project.logic.events) {
    catalog.set(ev.id, { kind: "event", name: ev.name });
  }
  for (const pin of project.hardware.pins) {
    catalog.set(pin.id, { kind: "pin", name: pin.label });
  }
  for (const bus of project.hardware.buses) {
    catalog.set(bus.id, { kind: "bus", name: bus.name });
  }
  for (const periph of project.hardware.peripherals) {
    catalog.set(periph.id, { kind: "peripheral", name: periph.name });
  }
  for (const asset of project.assets.entries) {
    catalog.set(asset.id, { kind: "asset", name: asset.name });
  }
  for (const node of project.user.customNodes) {
    catalog.set(node.id, { kind: "code_node", name: node.name });
  }
  for (const irNode of project.logic.ir.nodes) {
    catalog.set(irNode.id, { kind: "ir_node", name: irNode.label ?? irNode.op });
  }

  return catalog;
}

function collectAllReferences(project: NexoraProject): ReferenceEdge[] {
  const refs: ReferenceEdge[] = [];

  // Display -> Bus & Pins
  const disp = project.hardware.display;
  if (disp.spi) {
    refs.push({
      fromId: disp.profileId,
      fromKind: "display",
      fromName: disp.model,
      toId: disp.spi.busId,
      toKind: "bus",
      relation: "display_uses_spi_bus",
      location: "hardware.display.spi.busId",
    });
    const pinMap = disp.spi.pins;
    for (const [signal, pinId] of Object.entries(pinMap)) {
      if (pinId) {
        refs.push({
          fromId: disp.profileId,
          fromKind: "display",
          fromName: disp.model,
          toId: pinId,
          toKind: "pin",
          relation: `display_spi_${signal}`,
          location: `hardware.display.spi.pins.${signal}`,
        });
      }
    }
  }
  if (disp.touch?.enabled) {
    if (disp.touch.busId) {
      refs.push({
        fromId: disp.profileId,
        fromKind: "display",
        fromName: disp.model,
        toId: disp.touch.busId,
        toKind: "bus",
        relation: "touch_uses_bus",
        location: "hardware.display.touch.busId",
      });
    }
    if (disp.touch.intPinId) {
      refs.push({
        fromId: disp.profileId,
        fromKind: "display",
        fromName: disp.model,
        toId: disp.touch.intPinId,
        toKind: "pin",
        relation: "touch_int_pin",
        location: "hardware.display.touch.intPinId",
      });
    }
    if (disp.touch.rstPinId) {
      refs.push({
        fromId: disp.profileId,
        fromKind: "display",
        fromName: disp.model,
        toId: disp.touch.rstPinId,
        toKind: "pin",
        relation: "touch_rst_pin",
        location: "hardware.display.touch.rstPinId",
      });
    }
  }

  // Bus -> Pins
  for (const bus of project.hardware.buses) {
    for (const pinId of bus.pinIds) {
      refs.push({
        fromId: bus.id,
        fromKind: "bus",
        fromName: bus.name,
        toId: pinId,
        toKind: "pin",
        relation: "bus_uses_pin",
        location: `hardware.buses[${bus.id}].pinIds`,
      });
    }
  }

  // Peripheral -> Bus & Pins
  for (const periph of project.hardware.peripherals) {
    if (periph.busId) {
      refs.push({
        fromId: periph.id,
        fromKind: "peripheral",
        fromName: periph.name,
        toId: periph.busId,
        toKind: "bus",
        relation: "peripheral_uses_bus",
        location: `hardware.peripherals[${periph.id}].busId`,
      });
    }
    for (const pinId of periph.pinIds) {
      refs.push({
        fromId: periph.id,
        fromKind: "peripheral",
        fromName: periph.name,
        toId: pinId,
        toKind: "pin",
        relation: "peripheral_uses_pin",
        location: `hardware.peripherals[${periph.id}].pinIds`,
      });
    }
  }

  // UI Pages & Widgets
  for (const page of project.ui.pages) {
    if (page.styleId) {
      refs.push({
        fromId: page.id,
        fromKind: "page",
        fromName: page.name,
        toId: page.styleId,
        toKind: "style",
        relation: "page_uses_style",
        location: `ui.pages[${page.id}].styleId`,
      });
    }
    for (const widget of page.widgets) {
      refs.push({
        fromId: widget.id,
        fromKind: "widget",
        fromName: widget.name,
        toId: widget.pageId,
        toKind: "page",
        relation: "widget_belongs_to_page",
        location: `ui.pages[${page.id}].widgets[${widget.id}].pageId`,
      });
      if (widget.parentId) {
        refs.push({
          fromId: widget.id,
          fromKind: "widget",
          fromName: widget.name,
          toId: widget.parentId,
          toKind: "widget",
          relation: "widget_parent",
          location: `ui.pages[${page.id}].widgets[${widget.id}].parentId`,
        });
      }
      if (widget.styleId) {
        refs.push({
          fromId: widget.id,
          fromKind: "widget",
          fromName: widget.name,
          toId: widget.styleId,
          toKind: "style",
          relation: "widget_uses_style",
          location: `ui.pages[${page.id}].widgets[${widget.id}].styleId`,
        });
      }
      if (widget.style.fontAssetId) {
        refs.push({
          fromId: widget.id,
          fromKind: "widget",
          fromName: widget.name,
          toId: widget.style.fontAssetId,
          toKind: "asset",
          relation: "widget_font_asset",
          location: `ui.pages[${page.id}].widgets[${widget.id}].style.fontAssetId`,
        });
      }
      for (const assetId of widget.assetRefs) {
        refs.push({
          fromId: widget.id,
          fromKind: "widget",
          fromName: widget.name,
          toId: assetId,
          toKind: "asset",
          relation: "widget_uses_asset",
          location: `ui.pages[${page.id}].widgets[${widget.id}].assetRefs`,
        });
      }
      for (const binding of widget.bindings) {
        refs.push({
          fromId: widget.id,
          fromKind: "widget",
          fromName: widget.name,
          toId: binding.variableId,
          toKind: "variable",
          relation: `widget_binds_${binding.property}`,
          location: `ui.pages[${page.id}].widgets[${widget.id}].bindings`,
        });
      }
    }
  }

  // Variables -> Page (for page-scoped variables)
  for (const variable of project.logic.variables) {
    if (variable.scope === "page" && variable.pageId) {
      refs.push({
        fromId: variable.id,
        fromKind: "variable",
        fromName: variable.name,
        toId: variable.pageId,
        toKind: "page",
        relation: "variable_scoped_to_page",
        location: `logic.variables[${variable.id}].pageId`,
      });
    }
  }

  // Functions -> CodeNode / IR
  for (const fn of project.logic.functions) {
    if (fn.codeNodeId) {
      refs.push({
        fromId: fn.id,
        fromKind: "function",
        fromName: fn.name,
        toId: fn.codeNodeId,
        toKind: "code_node",
        relation: "function_implemented_by_code",
        location: `logic.functions[${fn.id}].codeNodeId`,
      });
    }
    if (fn.irRootNodeId) {
      refs.push({
        fromId: fn.id,
        fromKind: "function",
        fromName: fn.name,
        toId: fn.irRootNodeId,
        toKind: "ir_node",
        relation: "function_ir_root",
        location: `logic.functions[${fn.id}].irRootNodeId`,
      });
    }
  }

  // Events -> Source & Handler
  for (const ev of project.logic.events) {
    if (ev.sourceId && ev.sourceKind !== "system") {
      refs.push({
        fromId: ev.id,
        fromKind: "event",
        fromName: ev.name,
        toId: ev.sourceId,
        toKind: ev.sourceKind,
        relation: `event_triggered_by_${ev.eventType}`,
        location: `logic.events[${ev.id}].sourceId`,
      });
    }
    if (ev.functionId) {
      refs.push({
        fromId: ev.id,
        fromKind: "event",
        fromName: ev.name,
        toId: ev.functionId,
        toKind: "function",
        relation: "event_calls_function",
        location: `logic.events[${ev.id}].functionId`,
      });
    }
    if (ev.irHandlerNodeId) {
      refs.push({
        fromId: ev.id,
        fromKind: "event",
        fromName: ev.name,
        toId: ev.irHandlerNodeId,
        toKind: "ir_node",
        relation: "event_ir_handler",
        location: `logic.events[${ev.id}].irHandlerNodeId`,
      });
    }
  }

  // IR Nodes & Edges -> Target Objects
  for (const irNode of project.logic.ir.nodes) {
    if (irNode.targetObjectId) {
      refs.push({
        fromId: irNode.id,
        fromKind: "ir_node",
        fromName: irNode.label ?? irNode.op,
        toId: irNode.targetObjectId,
        toKind: inferKindFromId(irNode.targetObjectId),
        relation: `ir_${irNode.op}`,
        location: `logic.ir.nodes[${irNode.id}].targetObjectId`,
      });
    }
    if (irNode.children) {
      for (const childId of irNode.children) {
        refs.push({
          fromId: irNode.id,
          fromKind: "ir_node",
          fromName: irNode.label ?? irNode.op,
          toId: childId,
          toKind: "ir_node",
          relation: "ir_child",
          location: `logic.ir.nodes[${irNode.id}].children`,
        });
      }
    }
  }

  for (const edge of project.logic.ir.edges) {
    refs.push({
      fromId: edge.from,
      fromKind: "ir_node",
      fromName: edge.from,
      toId: edge.to,
      toKind: "ir_node",
      relation: `ir_edge_${edge.relation}`,
      location: "logic.ir.edges",
    });
  }

  // Debug Watch -> Variables / Widgets / Peripherals
  for (const varId of project.debug.watch.variableIds) {
    refs.push({
      fromId: "debug_watch",
      fromKind: "debug_watch",
      fromName: "调试监视列表",
      toId: varId,
      toKind: "variable",
      relation: "debug_watches_variable",
      location: "debug.watch.variableIds",
    });
  }
  for (const widgetId of project.debug.watch.widgetIds) {
    refs.push({
      fromId: "debug_watch",
      fromKind: "debug_watch",
      fromName: "调试监视列表",
      toId: widgetId,
      toKind: "widget",
      relation: "debug_watches_widget",
      location: "debug.watch.widgetIds",
    });
  }
  for (const periphId of project.debug.watch.peripheralIds) {
    refs.push({
      fromId: "debug_watch",
      fromKind: "debug_watch",
      fromName: "调试监视列表",
      toId: periphId,
      toKind: "peripheral",
      relation: "debug_watches_peripheral",
      location: "debug.watch.peripheralIds",
    });
  }

  return refs;
}

function inferKindFromId(id: string): ReferencedKind {
  if (id.startsWith("page_")) return "page";
  if (id.startsWith("widget_")) return "widget";
  if (id.startsWith("style_")) return "style";
  if (id.startsWith("event_")) return "event";
  if (id.startsWith("var_")) return "variable";
  if (id.startsWith("fn_")) return "function";
  if (id.startsWith("pin_")) return "pin";
  if (id.startsWith("bus_")) return "bus";
  if (id.startsWith("periph_")) return "peripheral";
  if (id.startsWith("asset_")) return "asset";
  if (id.startsWith("code_")) return "code_node";
  return "ir_node";
}

/**
 * 检查全项目引用完整性，返回所有悬空引用。
 */
export function checkReferentialIntegrity(project: NexoraProject): IntegrityReport {
  const catalog = buildObjectCatalog(project);
  const allReferences = collectAllReferences(project);
  const danglingReferences = allReferences.filter((ref) => !catalog.has(ref.toId));

  return {
    valid: danglingReferences.length === 0,
    danglingReferences,
    allReferences,
  };
}

/**
 * 分析删除指定对象 ID 对全项目造成的影响。
 */
export function analyzeDeletionImpact(
  project: NexoraProject,
  targetId: string
): DeletionImpactReport {
  const catalog = buildObjectCatalog(project);
  const entry = catalog.get(targetId);
  if (!entry) {
    return {
      targetId,
      targetExists: false,
      canDeleteSafely: true,
      impacts: [],
      summary: `对象 "${targetId}" 不存在，无需删除。`,
    };
  }

  const allReferences = collectAllReferences(project);
  const directRefs = allReferences.filter(
    (ref) => ref.toId === targetId && ref.fromId !== targetId
  );

  const impacts: DeletionImpactItem[] = directRefs.map((ref) => {
    let severity: DeletionImpactItem["severity"] = "breaks";
    if (ref.fromKind === "debug_watch") {
      severity = "unbinds";
    } else if (
      ref.relation === "widget_belongs_to_page" ||
      ref.relation === "widget_parent"
    ) {
      severity = "cascades";
    } else if (ref.relation === "widget_uses_style" || ref.relation === "page_uses_style") {
      severity = "unbinds";
    }
    return {
      dependentId: ref.fromId,
      dependentKind: ref.fromKind,
      dependentName: ref.fromName,
      relation: ref.relation,
      location: ref.location,
      severity,
    };
  });

  const breakingCount = impacts.filter((i) => i.severity === "breaks").length;
  const cascadeCount = impacts.filter((i) => i.severity === "cascades").length;
  const canDeleteSafely = breakingCount === 0 && cascadeCount === 0;

  const summary = canDeleteSafely
    ? `对象 "${entry.name}" (${targetId}) 无破坏性依赖，可安全删除。`
    : `删除 "${entry.name}" (${targetId}) 将影响 ${impacts.length} 处引用（${breakingCount} 处破坏引用，${cascadeCount} 处级联对象），建议先解绑或确认级联删除。`;

  return {
    targetId,
    targetExists: true,
    targetKind: entry.kind,
    canDeleteSafely,
    impacts,
    summary,
  };
}

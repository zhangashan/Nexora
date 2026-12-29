import {
  isValidCIdentifier,
  type EventBinding,
  type EventType,
  type IrNode,
  type IrNodeId,
  type NexoraProject,
  type ProjectDiagnostic,
  type ProjectVariable,
} from "@nexora/core-model";
import { sanitizeCIdentifier, sha256Hex } from "./utils.js";

/** schema 2.0 增量字段（codegen 不依赖 @nexora/contracts，按结构读取）。 */
export interface CodegenEvent extends EventBinding {
  blockId?: string;
  fallbackPinId?: string;
  /** onGpioEdge 边沿 */
  nxEdge?: string;
  nxOnce?: boolean;
  nxMessage?: string;
}

export interface CodegenBinding {
  widgetId: string;
  property: string;
  variableId: string;
  direction: "read" | "write" | "two_way";
  format?: string;
  transform?: { scale?: number; offset?: number; invert?: boolean };
  fallback?: boolean | number | string;
}

const EVENT_OP_TO_TYPE: Record<string, EventType> = {
  "event.on_boot": "onBoot",
  "event.on_timer": "onTimer",
  "event.on_gpio_edge": "onGpioEdge",
  "event.on_uart_line": "onUartReceive",
  // 以下两项借用 onTimer 承载，由 nxOnce / nxMessage 区分
  "event.after_boot": "onTimer",
  "event.on_message": "onTimer",
};
const WIDGET_EVENTS: readonly EventType[] = ["onClick", "onPressed", "onReleased", "onLongPress", "onValueChanged", "onCheckedChanged"];
const PAGE_EVENTS: readonly EventType[] = ["onPageEnter", "onPageExit"];

/** 生成器能实际触发的事件 op。 */
export const SUPPORTED_EVENT_OPS: readonly string[] = [...Object.keys(EVENT_OP_TO_TYPE), "event.on_widget", "event.on_page"];

function eventTypeOf(n: IrNode): EventType | undefined {
  if (n.op === "event.on_widget" || n.op === "event.on_page") {
    const list = n.op === "event.on_page" ? PAGE_EVENTS : WIDGET_EVENTS;
    const t = (n.params?.eventType ?? list[0]) as EventType;
    return list.includes(t) ? t : undefined;
  }
  return Object.prototype.hasOwnProperty.call(EVENT_OP_TO_TYPE, n.op) ? EVENT_OP_TO_TYPE[n.op] : undefined;
}

const LEGACY_EVENT_ALIASES: Record<string, EventType> = {
  onPress: "onPressed",
  onRelease: "onReleased",
  onValueChange: "onValueChanged",
};

export function eventBlockId(ev: EventBinding): string | undefined {
  return (ev as CodegenEvent).blockId ?? ev.blocklyEntryBlockId;
}

export function handlerSymbol(eventId: string): string {
  return "nexora_on_" + sanitizeCIdentifier(eventId);
}

export function uiSymbol(id: string): string {
  return "ui_" + sanitizeCIdentifier(id);
}

/** 事件体：优先 children，缺失时沿 handles/next 边遍历。 */
export function childIds(project: NexoraProject, node: IrNode): IrNodeId[] {
  if (node.children) return node.children;
  const edges = project.logic.ir.edges ?? [];
  const first = edges.find((e) => e.from === node.id && e.relation === "handles");
  return first ? followNext(project, first.to) : [];
}

export function followNext(project: NexoraProject, start: IrNodeId): IrNodeId[] {
  const out: IrNodeId[] = [];
  const seen = new Set<string>();
  let cur: IrNodeId | undefined = start;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    const from: IrNodeId = cur;
    cur = (project.logic.ir.edges ?? []).find((e) => e.from === from && e.relation === "next")?.to;
  }
  return out;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

/**
 * 生成前规范化：补齐内存字段、消除 C 符号冲突、把未被事件引用的 IR 事件根节点挂到事件上。
 * 不修改入参。
 */
export function normalizeProjectForCodegen(input: NexoraProject): {
  project: NexoraProject;
  diagnostics: ProjectDiagnostic[];
} {
  const project = structuredClone(input) as NexoraProject;
  const diagnostics: ProjectDiagnostic[] = [];
  project.generated ??= { schemaVersion: "1.0.0", generatedAt: null, projectModelHash: null, firmwareVersion: "0.1.0", files: [] };
  project.debug ??= { watch: { variableIds: [], widgetIds: [], peripheralIds: [] }, session: { lastPort: null, baudRate: 115200, protocolVersion: 1, syncMode: "design_sync" } };
  project.debug.session ??= { lastPort: null, baudRate: 115200, protocolVersion: 1, syncMode: "design_sync" };
  project.hardware.board.sdkconfigOverrides ??= {};
  project.logic.functions ??= [];
  project.logic.events ??= [];

  const used = new Set<string>();
  project.logic.variables = project.logic.variables.map((v): ProjectVariable => {
    let sym = v.cSymbol;
    if (!sym || !isValidCIdentifier(sym) || used.has(sym)) {
      const base = "g_" + sanitizeCIdentifier(v.id);
      sym = used.has(base) || !/^[A-Za-z0-9_]+$/.test(v.id) ? base + "_" + sha256Hex(v.id).slice(0, 6) : base;
      while (used.has(sym)) sym += "_";
      diagnostics.push({
        code: "CODEGEN_VAR_SYMBOL_RENAMED",
        severity: "warning",
        message: "变量「" + v.name + "」的 C 符号 \"" + v.cSymbol + "\" 无效或重复，已改用 " + sym,
        targetId: v.id,
        targetKind: "variable",
      });
    }
    used.add(sym);
    return { ...v, cSymbol: sym };
  });

  const nodes = project.logic.ir.nodes;
  const nodeMap = new Map(nodes.map((n) => [n.id as string, n]));
  const blockOf = new Map((project.logic.ir.sourceMap ?? []).map((s) => [s.irNodeId as string, s.blockId]));
  const events = project.logic.events as CodegenEvent[];
  for (const ev of events) ev.eventType = LEGACY_EVENT_ALIASES[ev.eventType] ?? ev.eventType;
  const claimed = new Set(events.map((e) => e.irHandlerNodeId as string | undefined).filter(Boolean));

  const widgets = new Set<string>(project.ui.pages.flatMap((p) => p.widgets.map((w) => w.id)));
  const pages = new Set<string>(project.ui.pages.map((p) => p.id));

  for (const n of nodes) {
    if (n.kind !== "event_handler" || claimed.has(n.id)) continue;
    const type = eventTypeOf(n);
    const synthetic = ["event.after_boot", "event.on_message"].includes(n.op);
    if (!type) {
      diagnostics.push({
        code: "CODEGEN_UNSUPPORTED_IR_OP",
        severity: "error",
        message: "代码生成器不支持事件操作 " + n.op + "（" + n.id + "）",
        targetId: blockOf.get(n.id) ?? n.id,
        targetKind: blockOf.get(n.id) ? "block" : "ir",
        path: "logic.ir.nodes." + n.id,
      });
      continue;
    }
    const p = n.params ?? {};
    const target = n.targetObjectId as string | undefined;
    const source = str(p.widgetId) ?? str(p.pageId) ?? str(p.pinId) ?? str(p.busId) ?? (target && !events.some((e) => e.id === target) ? target : undefined);
    const blk = blockOf.get(n.id);
    const match =
      events.find((e) => !e.irHandlerNodeId && e.id === target) ??
      events.find((e) => !e.irHandlerNodeId && blk !== undefined && eventBlockId(e) === blk) ??
      (synthetic ? undefined : events.find((e) => !e.irHandlerNodeId && e.eventType === type && (e.sourceId ?? undefined) === source));
    let ev = match;
    if (ev) {
      ev.irHandlerNodeId = n.id;
    } else {
      ev = {
        id: n.id as unknown as EventBinding["id"],
        name: n.label ?? n.id,
        eventType: type,
        sourceKind: source && widgets.has(source) ? "widget" : source && pages.has(source) ? "page" : type === "onGpioEdge" ? "pin" : "system",
        sourceId: source as EventBinding["sourceId"],
        handlerKind: "ir_graph",
        irHandlerNodeId: n.id,
        blockId: blk,
        enabled: true,
      };
      events.push(ev);
    }
    claimed.add(n.id);
  }
  for (const ev of events) {
    const n = ev.irHandlerNodeId ? nodeMap.get(ev.irHandlerNodeId) : undefined;
    if (!n) continue;
    if (n.op === "event.on_message") ev.nxMessage = String(n.params?.message ?? "");
    if (n.op === "event.after_boot") {
      ev.nxOnce = true;
      ev.intervalMs = Number(n.params?.delayMs ?? 1000);
    }
    if (ev.intervalMs === undefined && n.params?.intervalMs !== undefined) ev.intervalMs = Number(n.params.intervalMs);
    if (ev.eventType === "onGpioEdge") {
      ev.nxEdge = str(n.params?.edge) ?? "rising";
      ev.sourceId ??= str(n.params?.pinId) as EventBinding["sourceId"];
    }
  }
  return { project, diagnostics };
}

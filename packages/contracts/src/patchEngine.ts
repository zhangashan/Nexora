import { deriveEvents } from "./archive.js";
import type { Diagnostic } from "./common.js";
import type { BlockScript, NexoraProjectV2, UiPageV2, UiWidgetV2 } from "./model.js";
import type { ModelActionV2, PatchDiffItem, PatchInput, PatchPreview, PatchSelectOptions, WidgetOverrides } from "./patch.js";
import type { VariableValue } from "@nexora/core-model";

/** schema 2.0 补丁引擎：在副本上执行，任一失败整体放弃。 */

type Any = any;
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
function need<T>(v: T, msg: string): NonNullable<T> { if (!v) throw new Error(msg); return v as NonNullable<T>; }
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export const actionIdOf = (index: number) => "a" + index;

export function selectActions(input: PatchInput, opts?: PatchSelectOptions): Array<{ action: ModelActionV2; index: number }> {
  const actions = Array.isArray(input) ? input : input?.actions;
  if (!Array.isArray(actions)) throw new Error("补丁缺少 actions");
  const all = actions.map((action, index) => ({ action, index }));
  if (!opts?.actionIds) return all;
  const ids = new Set(opts.actionIds.map(String));
  for (const id of ids) need(all.some((x) => actionIdOf(x.index) === id), "未知动作 ID " + id);
  need(ids.size > 0, "未选择任何动作");
  return all.filter((x) => ids.has(actionIdOf(x.index)));
}

/** 规范化为相对 user/ 的路径。 */
export function normalizeUserPath(filePath: string): string {
  need(typeof filePath === "string" && filePath, "用户代码路径为空");
  const rel = filePath.startsWith("user/") ? filePath.slice(5) : filePath;
  need(rel && !/[\\:\u0000-\u001f]/.test(rel) && rel.split("/").every((s) => s && s !== "." && s !== ".."), "非法用户代码路径 " + filePath);
  need(!rel.startsWith("generated/") && rel !== "custom-nodes.json", "只能修改 user/ 下的文件");
  return rel;
}

const byId = <T extends { id: string }>(list: T[], id: string, what: string): T => need(list.find((x) => x.id === id), "找不到" + what + " " + id);
const removeById = <T extends { id: string }>(list: T[], id: string, what: string): T => { const x = byId(list, id, what); list.splice(list.indexOf(x), 1); return x; };
const upsert = <T extends { id: string }>(list: T[], item: T): T | null => {
  need(item && typeof item.id === "string" && item.id, "对象缺少 ID");
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) { list.push(item); return null; }
  const old = list[i]; list[i] = item; return old;
};
const merge = (target: Any, patch: Any, locked: string[]) => {
  need(patch && typeof patch === "object", "缺少 patch");
  for (const k of Object.keys(patch)) if (!locked.includes(k) && k !== "__proto__") target[k] = patch[k];
};
const findWidget = (p: NexoraProjectV2, id: string) => {
  for (const page of p.ui.pages) { const widget = page.widgets.find((w) => w.id === id); if (widget) return { page, widget }; }
  throw new Error("找不到控件 " + id);
};
const checkWidget = (w: UiWidgetV2) => {
  need(w && typeof w.id === "string" && w.id, "控件缺少 ID");
  for (const k of ["x", "y", "width", "height"] as const) if (w[k] !== undefined) need(typeof w[k] === "number" && isFinite(w[k]), "控件 " + k + " 必须是数字");
};
const stageBlocks = (p: NexoraProjectV2) => (p.logic.blocks.vmProject.targets[0].blocks ??= {});
function insertScript(p: NexoraProjectV2, s: BlockScript) {
  const blocks = stageBlocks(p);
  need(s && s.blocks && own(s.blocks, s.rootId), "脚本缺少根积木 " + s?.rootId);
  for (const id of Object.keys(s.blocks)) {
    need(id !== "__proto__" && !own(blocks, id), "积木 ID 重复 " + id);
    need(typeof s.blocks[id]?.opcode === "string", "积木缺少 opcode " + id);
  }
  Object.assign(blocks, s.blocks);
}
function removeScript(p: NexoraProjectV2, rootId: string): BlockScript {
  const blocks = stageBlocks(p);
  need(own(blocks, rootId), "找不到脚本 " + rootId);
  const out: BlockScript = { rootId, blocks: {} };
  const stack = [rootId];
  while (stack.length) {
    const cur = stack.pop()!;
    if (!own(blocks, cur)) continue;
    out.blocks[cur] = blocks[cur];
    delete blocks[cur];
    for (const id of Object.keys(blocks)) if (blocks[id]?.parent === cur) stack.push(id);
  }
  return out;
}

type R = { targetId: string; before?: unknown; after?: unknown; summary: string; confirm?: boolean };
const label = (x: Any) => x.name ?? x.label ?? x.id;
const upd = (target: Any, patch: Any, locked: string[], summary: string): R => { const before = clone(target); merge(target, patch, locked); return { targetId: target.id ?? "", before, after: target, summary }; };
const ups = (list: Any[], item: Any, what: string): R => { const before = upsert(list, item); return { targetId: item.id, before, after: item, summary: (before ? "修改" : "新增") + what + " " + label(item) }; };
const del = (list: Any[], id: string, what: string): R => { const before = removeById(list, id, what); return { targetId: id, before, summary: "删除" + what + " " + label(before) }; };

type Handlers = { [K in ModelActionV2["type"]]: (p: NexoraProjectV2, a: Extract<ModelActionV2, { type: K }>, warn: (m: string) => void) => R };

const handlers: Handlers = {
  "ui.add_page": (p, a) => {
    need(/^page_[A-Za-z0-9_-]{1,80}$/.test(a.page?.id), "非法页面 ID " + a.page?.id);
    need(!p.ui.pages.some((x) => x.id === a.page.id), "页面 ID 重复 " + a.page.id);
    need(Array.isArray(a.page.widgets), "页面缺少 widgets");
    a.page.widgets.forEach(checkWidget);
    p.ui.pages.push(a.page);
    return { targetId: a.page.id, after: a.page, summary: "新增页面 " + a.page.name };
  },
  "ui.update_page": (p, a) => { const pg = byId(p.ui.pages, a.pageId, "页面"); return upd(pg, a.patch, ["id", "widgets"], "修改页面 " + pg.name); },
  "ui.remove_page": (p, a, warn) => {
    need(p.ui.pages.length > 1, "最后一页不可删除");
    const r = del(p.ui.pages, a.pageId, "页面");
    const n = (r.before as Any).widgets.length;
    if (n) warn("将同时删除 " + n + " 个控件");
    if (!p.ui.pages.some((x) => x.isEntryPage)) p.ui.pages[0].isEntryPage = true;
    return r;
  },
  "ui.add_widget": (p, a, warn) => {
    checkWidget(a.widget);
    need(!p.ui.pages.some((pg) => pg.widgets.some((w) => w.id === a.widget.id)), "控件 ID 重复 " + a.widget.id);
    const pg = byId(p.ui.pages, a.pageId, "页面");
    const w = a.widget;
    if (w.x < 0 || w.y < 0 || w.x + w.width > pg.width || w.y + w.height > pg.height) warn("控件超出页面范围");
    pg.widgets.push(w);
    return { targetId: w.id, after: w, summary: "新增控件 " + w.name };
  },
  "ui.update_widget": (p, a) => { const { widget } = findWidget(p, a.widgetId); const r = upd(widget, a.patch, ["id", "pageId"], "修改控件 " + widget.name); checkWidget(widget); return r; },
  "ui.remove_widget": (p, a, warn) => {
    if (p.logic.events?.some((e) => e.sourceId === a.widgetId)) warn("有事件脚本引用该控件");
    return del(findWidget(p, a.widgetId).page.widgets, a.widgetId, "控件");
  },
  "ui.set_binding": (p, a) => {
    const { widget } = findWidget(p, a.widgetId);
    const list = widget.bindings || [];
    const before = list.find((b) => b.property === a.property) ?? null;
    if (a.binding) byId(p.logic.variables, a.binding.variableId, "变量");
    widget.bindings = list.filter((b) => b.property !== a.property);
    if (a.binding) widget.bindings.push(a.binding);
    return { targetId: a.widgetId, before, after: a.binding, summary: (a.binding ? "绑定 " : "解除绑定 ") + widget.name + "." + a.property };
  },
  "logic.add_variable": (p, a) => {
    need(a.variable?.id && !p.logic.variables.some((v) => v.id === a.variable.id), "变量 ID 缺失或重复 " + a.variable?.id);
    return ups(p.logic.variables, a.variable, "变量");
  },
  "logic.update_variable": (p, a) => { const v = byId(p.logic.variables, a.variableId, "变量"); return upd(v, a.patch, ["id"], "修改变量 " + v.name); },
  "logic.remove_variable": (p, a, warn) => {
    if (p.ui.pages.some((pg) => pg.widgets.some((w) => w.bindings?.some((b) => b.variableId === a.variableId)))) warn("有控件绑定引用该变量");
    return del(p.logic.variables, a.variableId, "变量");
  },
  "logic.upsert_ir_node": (p, a) => ups(p.logic.ir.nodes, a.node, "IR 节点"),
  "logic.remove_ir_node": (p, a) => del(p.logic.ir.nodes, a.nodeId, "IR 节点"),
  "logic.insert_script": (p, a) => { insertScript(p, a.script); return { targetId: a.script.rootId, after: a.script, summary: "新增脚本 " + a.script.blocks[a.script.rootId].opcode }; },
  "logic.remove_script": (p, a) => ({ targetId: a.rootId, before: removeScript(p, a.rootId), summary: "删除脚本 " + a.rootId }),
  "logic.replace_script": (p, a) => { const before = removeScript(p, a.rootId); insertScript(p, a.script); return { targetId: a.rootId, before, after: a.script, summary: "替换脚本 " + a.rootId }; },
  "hardware.update_display": (p, a) => ({ ...upd(p.hardware.display, a.patch, [], "修改屏幕配置"), targetId: p.hardware.display.profileId }),
  "hardware.upsert_pin": (p, a, warn) => {
    const clash = p.hardware.pins.find((x) => x.gpio === a.pin?.gpio && x.id !== a.pin.id);
    if (clash) warn("GPIO" + a.pin.gpio + " 已被 " + clash.label + " 占用");
    return ups(p.hardware.pins, a.pin, "引脚");
  },
  "hardware.remove_pin": (p, a) => del(p.hardware.pins, a.pinId, "引脚"),
  "hardware.upsert_peripheral": (p, a) => ups(p.hardware.peripherals, a.peripheral, "外设"),
  "hardware.remove_peripheral": (p, a) => del(p.hardware.peripherals, a.peripheralId, "外设"),
  "hardware.upsert_bus": (p, a) => ups(p.hardware.buses, a.bus, "总线"),
  "user.upsert_custom_code_node": (p, a, warn) => {
    need(a.node, "缺少用户代码节点");
    const filePath = normalizeUserPath(a.node.filePath);
    const list = p.user.customNodes;
    need(!list.some((n) => n.id !== a.node.id && normalizeUserPath(n.filePath) === filePath), "文件已存在 user/" + filePath);
    const old = list.find((n) => n.id === a.node.id);
    const key = "user/" + filePath;
    const orphan = !old && !!p.extraFiles && own(p.extraFiles, key);
    const node = { name: filePath.split("/").pop()!, exportedSymbols: [], preserveOnSync: true, ...(old?.content !== undefined ? { content: old.content } : {}), ...a.node, filePath };
    if (orphan) { need(typeof node.content === "string", "覆盖已有文件需提供 content"); delete p.extraFiles![key]; }
    const r = ups(list, node, "用户代码");
    if (old || orphan) { warn("将覆盖已有用户代码 " + key); r.confirm = true; }
    return r;
  },
  "user.remove_custom_code_node": (p, a) => ({ ...del(p.user.customNodes, a.codeNodeId, "用户代码"), confirm: true }),
};

export const SUPPORTED_ACTIONS = Object.keys(handlers) as ModelActionV2["type"][];
export const touchesBlocks = (actions: ModelActionV2[]) => actions.some((a) => /^logic\.(insert|replace|remove)_script$/.test(a?.type));

/** 试运行补丁，不修改传入的 project。 */
export function previewPatch(project: NexoraProjectV2, input: PatchInput, opts?: PatchSelectOptions): PatchPreview {
  const errors: string[] = [], diagnostics: Diagnostic[] = [], diff: PatchDiffItem[] = [];
  let selected: ReturnType<typeof selectActions>;
  try { selected = selectActions(input, opts); } catch (e) { return { ok: false, errors: [(e as Error).message], diagnostics, diff, project: null }; }
  const draft = clone(project);
  for (const { action, index } of selected) {
    const actionId = actionIdOf(index);
    try {
      need(action && own(handlers, action.type), "未知动作 " + action?.type);
      const h = handlers[action.type] as (p: NexoraProjectV2, a: ModelActionV2, w: (m: string) => void) => R;
      const warns: string[] = [];
      const r = h(draft, clone(action), (m) => warns.push(m));
      for (const message of warns) diagnostics.push({ code: "PATCH_WARNING", severity: "warning", message, targetId: r.targetId, path: actionId });
      const before = r.before ?? null, after = r.after ?? null;
      diff.push({ actionId, index, type: action.type, kind: before === null ? "add" : after === null ? "remove" : "update", targetId: r.targetId, summary: r.summary, before: clone(before), after: clone(after), requiresConfirmation: !!r.confirm });
    } catch (e) {
      const message = (e as Error).message;
      errors.push(message);
      diagnostics.push({ code: "PATCH_ERROR", severity: "error", message, path: actionId });
      break;
    }
  }
  if (errors.length) return { ok: false, errors, diagnostics, diff, project: null };
  if (touchesBlocks(selected.map((s) => s.action))) draft.logic.events = deriveEvents(draft.logic.blocks.vmProject, draft.logic.ir);
  return { ok: true, errors, diagnostics, diff, project: draft };
}

export function applyPatch(project: NexoraProjectV2, input: PatchInput, opts?: PatchSelectOptions): NexoraProjectV2 {
  const r = previewPatch(project, input, opts);
  if (!r.ok) throw new Error(r.errors[0]);
  return r.project!;
}

export interface HistoryEntry { project: NexoraProjectV2; patchId: string; syncVm: boolean }

/** 一次补丁 = 一条记录。 */
export class PatchHistory {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  constructor(private limit = 100) {}
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  peekUndo(): HistoryEntry | undefined { return this.past[this.past.length - 1]; }
  peekRedo(): HistoryEntry | undefined { return this.future[this.future.length - 1]; }
  push(e: HistoryEntry) { this.past.push(e); if (this.past.length > this.limit) this.past.shift(); this.future = []; }
  undo(current: NexoraProjectV2) { return this.step(this.past, this.future, current); }
  redo(current: NexoraProjectV2) { return this.step(this.future, this.past, current); }
  clear() { this.past = []; this.future = []; }
  private step(from: HistoryEntry[], to: HistoryEntry[], current: NexoraProjectV2): HistoryEntry | null {
    const e = from.pop();
    if (!e) return null;
    to.push({ ...e, project: current });
    return e;
  }
}

/** 把 sim.getLocalValues() 的 "<widgetId>.<prop>" 映射转成 WidgetOverrides。 */
export function toWidgetOverrides(local: Record<string, VariableValue>): WidgetOverrides {
  const out: WidgetOverrides = {};
  for (const k of Object.keys(local || {})) {
    const i = k.lastIndexOf(".");
    if (i <= 0) continue;
    (out[k.slice(0, i)] ??= {})[k.slice(i + 1)] = local[k];
  }
  return out;
}

/** 返回合并了覆盖值的页面副本，不修改原页面。 */
export function applyWidgetOverrides(page: UiPageV2, overrides?: WidgetOverrides): UiPageV2 {
  if (!overrides || !Object.keys(overrides).length) return page;
  return { ...page, widgets: page.widgets.map((w) => (own(overrides, w.id) ? { ...w, props: { ...w.props, ...overrides[w.id] } } : w)) };
}

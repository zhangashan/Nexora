import type { ProjectPatchV2, ModelActionV2 } from "../../../contracts/src/index.js";
import { AI_TOOL_DEFINITIONS, getAiToolDefinition, type AiToolDefinition } from "./definitions.js";
import { validateJsonSchema } from "./schema.js";

/**
 * AI 工具调度器。
 * 安全原则：
 *  - 变更类工具只产出 proposedPatch（source: "ai"），绝不直接写入项目；由前端预览、用户确认后 dispatchPatch。
 *  - user/ 与 generated/ 隔离：拒绝 generated/、绝对路径与路径穿越。
 *  - 提议中不得包含明文 API Key。
 *  - 所有外部能力通过注入的 AiToolInterfaces 调用，AI 模块不直接依赖其他团队实现。
 */

export interface AiProjectSnapshot {
  project: any;
  activePageId?: string | null;
  selectedWidgetIds?: string[];
}

export interface AiToolInterfaces {
  /** 架构：读取项目快照 */
  readProject(): AiProjectSnapshot | Promise<AiProjectSnapshot>;
  /** 架构：对提议补丁做干跑校验（不修改项目），返回错误与诊断 */
  dryRunPatch?(patch: ProjectPatchV2): { ok: boolean; errors: string[]; diagnostics?: unknown[] } | Promise<{ ok: boolean; errors: string[]; diagnostics?: unknown[] }>;
  /** 架构：统一撤销栈 */
  undo?(): unknown;
  redo?(): unknown;
  /** 构建：编译与诊断 */
  compile?(req: { mode?: "debug" | "release" }): Promise<{ jobId: string }>;
  readBuildDiagnostics?(req: { jobId?: string }): Promise<{ diagnostics: unknown[]; logTail?: string[] }>;
  /** 设备：串口日志 */
  readSerialLog?(req: { maxLines?: number }): Promise<{ lines: string[] }>;
  /** 图形化：为控件/页面事件创建帽子脚本 */
  createEventScript?(req: { sourceId: string; eventType: string }): Promise<{ rootId: string; blocks: Record<string, unknown> }>;
}

export type AiToolStatus = "ok" | "proposed" | "needs_confirmation" | "invalid" | "rejected" | "unavailable" | "error";

export interface AiToolCall {
  name: string;
  arguments: unknown;
}

export interface AiToolResult {
  tool: string;
  status: AiToolStatus;
  message: string;
  data?: unknown;
  proposedPatch?: ProjectPatchV2;
  warnings?: string[];
  errors?: string[];
  requiresConfirmation?: boolean;
}

export interface AiToolDispatcherOptions {
  interfaces: AiToolInterfaces;
  knownSecrets?: readonly string[];
  now?: () => Date;
  idFactory?: () => string;
}

const SECRET_PATTERNS = [/sk-[A-Za-z0-9_-]{16,}/, /Bearer\s+[A-Za-z0-9._-]{16,}/i];

function containsSecret(value: unknown, known: readonly string[]): boolean {
  const text = JSON.stringify(value ?? null);
  if (known.some((s) => s && s.length >= 6 && text.includes(s))) return true;
  return SECRET_PATTERNS.some((re) => re.test(text));
}

function stageBlocks(project: any): Record<string, any> {
  const targets = project?.logic?.blocks?.vmProject?.targets;
  if (!Array.isArray(targets) || !targets.length) return {};
  const stage = targets.find((t: any) => t.isStage) ?? targets[0];
  return stage.blocks ?? {};
}

function findPage(project: any, pageId: string): any | undefined {
  return (project?.ui?.pages ?? []).find((p: any) => p.id === pageId);
}

function findWidget(project: any, widgetId: string): { page: any; widget: any } | undefined {
  for (const page of project?.ui?.pages ?? []) {
    const widget = (page.widgets ?? []).find((w: any) => w.id === widgetId);
    if (widget) return { page, widget };
  }
  return undefined;
}

function checkUserPath(raw: string): string | null {
  const p = raw.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return "不允许绝对路径";
  if (p.split("/").includes("..")) return "不允许路径穿越 (..)";
  if (/^generated(\/|$)/.test(p)) return "generated/ 由代码生成器维护，AI 不得写入";
  const rel = p.startsWith("user/") ? p.slice(5) : p;
  if (!rel || rel.endsWith("/")) return "缺少文件名";
  if (!/\.(c|cpp|cc|cxx|h|hpp|hh)$/i.test(rel)) return "user/ 自定义代码仅允许 C/C++ 源文件或头文件";
  return null;
}

export class AiToolDispatcher {
  private seq = 0;
  constructor(private readonly options: AiToolDispatcherOptions) {}

  listTools(): readonly AiToolDefinition[] {
    return AI_TOOL_DEFINITIONS;
  }

  private nextId(prefix: string): string {
    if (this.options.idFactory) return `${prefix}_${this.options.idFactory()}`;
    this.seq += 1;
    return `${prefix}_ai_${Date.now().toString(36)}_${this.seq}`;
  }

  async dispatch(call: AiToolCall): Promise<AiToolResult> {
    const def = getAiToolDefinition(call.name);
    if (!def) return { tool: call.name, status: "invalid", message: `未知工具：${call.name}`, errors: ["UNKNOWN_TOOL"] };
    let args: any = call.arguments ?? {};
    if (typeof args === "string") {
      try {
        args = args.trim() ? JSON.parse(args) : {};
      } catch {
        return { tool: def.name, status: "invalid", message: "工具参数不是合法 JSON", errors: ["INVALID_JSON"] };
      }
    }
    const errors = validateJsonSchema(def.inputSchema, args);
    if (errors.length) return { tool: def.name, status: "invalid", message: "工具参数校验失败", errors };
    if (containsSecret(args, this.options.knownSecrets ?? [])) {
      return { tool: def.name, status: "rejected", message: "工具参数中包含疑似 API Key，已拒绝", errors: ["SECRET_DETECTED"] };
    }
    try {
      return await this.run(def, args);
    } catch (e) {
      return { tool: def.name, status: "error", message: e instanceof Error ? e.message : String(e) };
    }
  }

  private async propose(def: AiToolDefinition, title: string, actions: ModelActionV2[], warnings: string[] = []): Promise<AiToolResult> {
    const now = (this.options.now ?? (() => new Date()))().toISOString();
    const patch = {
      id: this.nextId("patch"),
      title: `[AI] ${title}`,
      source: "ai",
      createdAt: now,
      actions,
    } as unknown as ProjectPatchV2;
    if (containsSecret(patch, this.options.knownSecrets ?? [])) {
      return { tool: def.name, status: "rejected", message: "提议补丁中包含疑似 API Key，已拒绝", errors: ["SECRET_DETECTED"] };
    }
    if (this.options.interfaces.dryRunPatch) {
      const dry = await this.options.interfaces.dryRunPatch(patch);
      if (!dry.ok) return { tool: def.name, status: "rejected", message: "提议补丁未通过项目校验", errors: dry.errors, proposedPatch: patch };
    }
    return {
      tool: def.name,
      status: "proposed",
      message: `已生成变更提议「${title}」，等待用户预览确认`,
      proposedPatch: patch,
      warnings,
      requiresConfirmation: true,
    };
  }

  private reject(def: AiToolDefinition, message: string): AiToolResult {
    return { tool: def.name, status: "rejected", message, errors: [message] };
  }

  private async run(def: AiToolDefinition, a: any): Promise<AiToolResult> {
    const io = this.options.interfaces;
    const snap = def.kind === "read" && def.name !== "project_get_context" ? null : await io.readProject();
    const project = snap?.project;

    switch (def.name) {
      case "project_get_context": {
        const include: string[] = a.include ?? ["ui", "blocks", "variables", "hardware", "userCode"];
        const data: Record<string, unknown> = {
          projectName: project?.meta?.name,
          activePageId: snap?.activePageId ?? null,
          selectedWidgetIds: snap?.selectedWidgetIds ?? [],
        };
        if (include.includes("ui")) {
          data.pages = (project?.ui?.pages ?? []).map((p: any) => ({
            id: p.id, name: p.name, width: p.width, height: p.height,
            widgets: (p.widgets ?? []).map((w: any) => ({ id: w.id, name: w.name, type: w.type, x: w.x, y: w.y, width: w.width, height: w.height, text: w.props?.text })),
          }));
        }
        if (include.includes("variables")) data.variables = (project?.logic?.variables ?? []).map((v: any) => ({ id: v.id, name: v.name, type: v.type }));
        if (include.includes("blocks")) {
          const blocks = stageBlocks(project);
          data.scripts = Object.entries(blocks).filter(([, b]) => b && b.topLevel).map(([bid, b]) => ({ rootId: bid, opcode: b.opcode }));
        }
        if (include.includes("hardware")) {
          data.hardware = { board: project?.hardware?.board, display: project?.hardware?.display, pins: project?.hardware?.pins };
        }
        if (include.includes("userCode")) {
          data.userCode = (project?.user?.customNodes ?? []).map((n: any) => ({ id: n.id, filePath: n.filePath }));
        }
        return { tool: def.name, status: "ok", message: "已读取项目上下文", data };
      }
      case "ui_add_page": {
        const display = project?.hardware?.display ?? {};
        const page = {
          id: this.nextId("page"), name: a.name, width: display.width ?? 320, height: display.height ?? 240,
          backgroundColor: a.backgroundColor ?? "#000000", layoutMode: "absolute", isEntryPage: false,
          order: (project?.ui?.pages ?? []).length, widgets: [],
        };
        return this.propose(def, `新增页面「${a.name}」`, [{ type: "ui.add_page", page } as unknown as ModelActionV2]);
      }
      case "ui_update_page": {
        if (!findPage(project, a.pageId)) return this.reject(def, `找不到页面 ${a.pageId}`);
        return this.propose(def, "修改页面", [{ type: "ui.update_page", pageId: a.pageId, patch: a.patch } as ModelActionV2]);
      }
      case "ui_remove_page": {
        if (!findPage(project, a.pageId)) return this.reject(def, `找不到页面 ${a.pageId}`);
        if ((project?.ui?.pages ?? []).length <= 1) return this.reject(def, "最后一页不可删除");
        return this.propose(def, "删除页面", [{ type: "ui.remove_page", pageId: a.pageId } as ModelActionV2]);
      }
      case "ui_add_widget": {
        const page = findPage(project, a.pageId);
        if (!page) return this.reject(def, `找不到页面 ${a.pageId}`);
        const w = a.widget;
        const id = this.nextId("widget");
        const props = { ...(w.props ?? {}) };
        if (typeof w.text === "string") props.text = w.text;
        const widget = {
          id, pageId: page.id, name: w.name ?? `${w.type}_${id.slice(-4)}`, type: w.type,
          x: w.x ?? 10, y: w.y ?? 10, width: w.width ?? (w.type === "label" ? 120 : 100), height: w.height ?? (w.type === "label" ? 24 : 40),
          zIndex: (page.widgets ?? []).length + 1, visible: true, locked: false, disabled: false,
          style: w.style ?? {}, props, bindings: [], assetRefs: [],
        };
        const warnings: string[] = [];
        if (widget.x < 0 || widget.y < 0 || widget.x + widget.width > page.width || widget.y + widget.height > page.height) {
          warnings.push("控件超出页面范围");
        }
        return this.propose(def, `添加控件「${widget.name}」`, [{ type: "ui.add_widget", pageId: page.id, widget } as unknown as ModelActionV2], warnings);
      }
      case "ui_update_widget": {
        if (!findWidget(project, a.widgetId)) return this.reject(def, `找不到控件 ${a.widgetId}`);
        const patch = { ...a.patch };
        if ("id" in patch || "pageId" in patch) return this.reject(def, "不允许修改控件的 id 或 pageId");
        return this.propose(def, "修改控件", [{ type: "ui.update_widget", widgetId: a.widgetId, patch } as ModelActionV2]);
      }
      case "ui_move_widget": {
        if (!findWidget(project, a.widgetId)) return this.reject(def, `找不到控件 ${a.widgetId}`);
        const patch: Record<string, number> = {};
        for (const k of ["x", "y", "width", "height"]) if (typeof a[k] === "number") patch[k] = a[k];
        if (!Object.keys(patch).length) return this.reject(def, "至少提供 x/y/width/height 之一");
        return this.propose(def, "移动控件", [{ type: "ui.update_widget", widgetId: a.widgetId, patch } as ModelActionV2]);
      }
      case "ui_remove_widget": {
        if (!findWidget(project, a.widgetId)) return this.reject(def, `找不到控件 ${a.widgetId}`);
        return this.propose(def, "删除控件", [{ type: "ui.remove_widget", widgetId: a.widgetId } as ModelActionV2]);
      }
      case "ui_set_binding": {
        if (!findWidget(project, a.widgetId)) return this.reject(def, `找不到控件 ${a.widgetId}`);
        let binding: unknown = null;
        if (a.variableId !== null && a.variableId !== undefined) {
          if (!(project?.logic?.variables ?? []).some((v: any) => v.id === a.variableId)) return this.reject(def, `找不到变量 ${a.variableId}`);
          binding = { property: a.property, variableId: a.variableId };
        }
        return this.propose(def, "设置控件绑定", [{ type: "ui.set_binding", widgetId: a.widgetId, property: a.property, binding } as unknown as ModelActionV2]);
      }
      case "variable_create": {
        const vars = project?.logic?.variables ?? [];
        if (vars.some((v: any) => v.name === a.name)) return this.reject(def, `变量名已存在：${a.name}`);
        const fallback = a.type === "bool" ? false : (a.type === "int32" || a.type === "float32") ? 0 : a.type === "color" ? "#000000" : "";
        const variable = { id: this.nextId("var"), name: a.name, type: a.type, initialValue: a.initialValue ?? fallback, scope: "global" };
        return this.propose(def, `新建变量「${a.name}」`, [{ type: "logic.add_variable", variable } as unknown as ModelActionV2]);
      }
      case "variable_update": {
        if (!(project?.logic?.variables ?? []).some((v: any) => v.id === a.variableId)) return this.reject(def, `找不到变量 ${a.variableId}`);
        return this.propose(def, "修改变量", [{ type: "logic.update_variable", variableId: a.variableId, patch: a.patch } as ModelActionV2]);
      }
      case "variable_delete": {
        if (!(project?.logic?.variables ?? []).some((v: any) => v.id === a.variableId)) return this.reject(def, `找不到变量 ${a.variableId}`);
        return this.propose(def, "删除变量", [{ type: "logic.remove_variable", variableId: a.variableId } as ModelActionV2]);
      }
      case "blocks_insert_script": {
        const err = this.checkScript(project, a.script);
        if (err) return this.reject(def, err);
        return this.propose(def, "添加积木脚本", [{ type: "logic.insert_script", script: a.script } as ModelActionV2]);
      }
      case "blocks_replace_script": {
        if (!stageBlocks(project)[a.rootId]) return this.reject(def, `找不到脚本 ${a.rootId}`);
        if (!a.script.blocks?.[a.script.rootId]) return this.reject(def, `脚本缺少根积木 ${a.script.rootId}`);
        return this.propose(def, "替换积木脚本", [{ type: "logic.replace_script", rootId: a.rootId, script: a.script } as ModelActionV2]);
      }
      case "blocks_delete_script": {
        if (!stageBlocks(project)[a.rootId]) return this.reject(def, `找不到脚本 ${a.rootId}`);
        return this.propose(def, "删除积木脚本", [{ type: "logic.remove_script", rootId: a.rootId } as ModelActionV2]);
      }
      case "blocks_create_event_script": {
        if (!io.createEventScript) return { tool: def.name, status: "unavailable", message: "VmBridge 尚未接入" };
        const script = await io.createEventScript({ sourceId: a.sourceId, eventType: a.eventType });
        return this.propose(def, "创建事件脚本", [{ type: "logic.insert_script", script } as unknown as ModelActionV2]);
      }
      case "hardware_update_display":
        return this.propose(def, "修改屏幕配置", [{ type: "hardware.update_display", patch: a.patch } as ModelActionV2]);
      case "hardware_set_pin": {
        const pin = { ...a.pin, id: a.pin.id ?? this.nextId("pin") };
        const conflict = (project?.hardware?.pins ?? []).find((p: any) => p.gpio === pin.gpio && p.id !== pin.id);
        if (conflict) return this.reject(def, `GPIO${pin.gpio} 已被 ${conflict.label ?? conflict.id} 占用`);
        return this.propose(def, `配置 GPIO${pin.gpio}`, [{ type: "hardware.upsert_pin", pin } as unknown as ModelActionV2]);
      }
      case "hardware_remove_pin": {
        if (!(project?.hardware?.pins ?? []).some((p: any) => p.id === a.pinId)) return this.reject(def, `找不到引脚分配 ${a.pinId}`);
        return this.propose(def, "移除引脚分配", [{ type: "hardware.remove_pin", pinId: a.pinId } as ModelActionV2]);
      }
      case "hardware_upsert_peripheral":
        return this.propose(def, "配置外设", [{ type: "hardware.upsert_peripheral", peripheral: a.peripheral } as ModelActionV2]);
      case "hardware_upsert_bus":
        return this.propose(def, "配置总线", [{ type: "hardware.upsert_bus", bus: a.bus } as ModelActionV2]);
      case "user_code_upsert": {
        const pathError = checkUserPath(a.filePath);
        if (pathError) return this.reject(def, pathError);
        const rel = a.filePath.startsWith("user/") ? a.filePath.slice(5) : a.filePath;
        const nodes: any[] = project?.user?.customNodes ?? [];
        const existing = a.codeNodeId ? nodes.find((n) => n.id === a.codeNodeId) : nodes.find((n) => n.filePath === rel || n.filePath === `user/${rel}`);
        const language = a.language ?? (/\.(cpp|cc|hpp|hh|cxx)$/i.test(rel) ? "cpp" : "c");
        const node = { ...(existing ?? {}), id: existing?.id ?? a.codeNodeId ?? this.nextId("code"), filePath: rel, language, content: a.content };
        const warnings = existing ? ["将覆盖已有的用户手写代码，请在预览中核对 diff 并二次确认"] : [];
        const res = await this.propose(def, `${existing ? "修改" : "新建"} user/${rel}`, [{ type: "user.upsert_custom_code_node", node } as unknown as ModelActionV2], warnings);
        return existing ? { ...res, requiresConfirmation: true } : res;
      }
      case "user_code_remove":
        return this.propose(def, "删除自定义代码", [{ type: "user.remove_custom_code_node", codeNodeId: a.codeNodeId } as ModelActionV2]);
      case "build_compile": {
        if (!io.compile) return { tool: def.name, status: "unavailable", message: "编译服务尚未接入" };
        const job = await io.compile({ mode: a.mode });
        return { tool: def.name, status: "ok", message: "编译任务已启动", data: job };
      }
      case "build_read_errors": {
        if (!io.readBuildDiagnostics) return { tool: def.name, status: "unavailable", message: "编译诊断尚未接入" };
        return { tool: def.name, status: "ok", message: "已读取编译诊断", data: await io.readBuildDiagnostics({ jobId: a.jobId }) };
      }
      case "device_read_serial_log": {
        if (!io.readSerialLog) return { tool: def.name, status: "unavailable", message: "串口日志尚未接入" };
        return { tool: def.name, status: "ok", message: "已读取串口日志", data: await io.readSerialLog({ maxLines: a.maxLines }) };
      }
      case "history_undo": {
        if (!io.undo) return { tool: def.name, status: "unavailable", message: "撤销栈尚未接入" };
        return { tool: def.name, status: "ok", message: "已撤销", data: { undone: true, result: io.undo() } };
      }
      case "history_redo": {
        if (!io.redo) return { tool: def.name, status: "unavailable", message: "撤销栈尚未接入" };
        return { tool: def.name, status: "ok", message: "已重做", data: { redone: true, result: io.redo() } };
      }
      default:
        return { tool: def.name, status: "invalid", message: "工具尚未实现" };
    }
  }

  private checkScript(project: any, script: any): string | null {
    if (!script.blocks || !script.blocks[script.rootId]) return `脚本缺少根积木 ${script.rootId}`;
    const existing = stageBlocks(project);
    const dup = Object.keys(script.blocks).find((bid) => existing[bid]);
    return dup ? `积木 ID 重复 ${dup}` : null;
  }
}

/** 把多个工具提议合并为一个补丁，便于一次性预览与原子应用。 */
export function mergeProposedPatches(results: AiToolResult[], title = "AI 变更"): ProjectPatchV2 | undefined {
  const patches = results.map((r) => r.proposedPatch).filter((p): p is ProjectPatchV2 => Boolean(p) && results.find((r) => r.proposedPatch === p)?.status === "proposed");
  if (!patches.length) return undefined;
  return { ...patches[0], title: `[AI] ${title}`, actions: patches.flatMap((p) => p.actions) } as ProjectPatchV2;
}

import {
  BLOCK_SPECS,
  getIrOp,
  isExpressionOp,
  validateIrExprs,
  type CatalogArgSpec,
  type CatalogBlockSpec,
  type IrParamSpec,
} from "@nexora/block-catalog";
import type { BlocksToIrResult, Diagnostic, NexoraProjectV2, VmBlock } from "@nexora/contracts";
import type { IrEdge, IrNode, IrNodeId, IrSourceMapEntry, NexoraObjectId, UnifiedIrGraph } from "@nexora/core-model";

const EMPTY_REF = "__none__";
const CATALOG_BY_OPCODE = new Map<string, CatalogBlockSpec>(BLOCK_SPECS.map((b) => [b.opcode, b]));
const REF_KINDS = new Set(["widget", "page", "pin", "peripheral", "bus", "variable", "asset"]);

const sanitizeId = (raw: string): string =>
  raw.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "") || "node";

const toBool = (v: unknown): boolean => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0" || s === "") return false;
  const n = Number(s);
  return Number.isFinite(n) ? n !== 0 : Boolean(s);
};

const toNum = (v: unknown, fallback = 0): number => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const coerceLiteral = (val: unknown, irParam?: IrParamSpec, arg?: CatalogArgSpec): unknown => {
  if (!irParam) return val;
  switch (irParam.type) {
    case "bool":
      return toBool(val);
    case "number":
      return toNum(val, typeof arg?.default === "number" ? arg.default : 0);
    case "string":
    case "color":
    case "enum":
    case "ref":
      return String(val ?? "");
    case "any": {
      if (typeof val === "boolean" || typeof val === "number") return val;
      return String(val ?? "");
    }
    default:
      return val;
  }
};

const isUiObjectId = (id: unknown): id is NexoraObjectId =>
  typeof id === "string" &&
  /^(page|widget|event|var|fn|pin|periph|bus|asset|code)_/.test(id);

export function blocksToIr(project: NexoraProjectV2): BlocksToIrResult {
  const diagnostics: Diagnostic[] = [];
  const nodes: IrNode[] = [];
  const edges: IrEdge[] = [];
  const sourceMap: IrSourceMapEntry[] = [];
  const usedIds = new Set<string>();
  const blockToIrId = new Map<string, IrNodeId>();
  const visiting = new Set<string>();

  const stage = project.logic?.blocks?.vmProject?.targets?.[0];
  const blocks: Record<string, VmBlock> = stage?.blocks ?? {};

  const allocId = (hint: string): IrNodeId => {
    const base = `ir_${sanitizeId(hint)}`;
    let candidate = base;
    let i = 1;
    while (usedIds.has(candidate)) {
      candidate = `${base}_${i++}`;
    }
    usedIds.add(candidate);
    return candidate as IrNodeId;
  };

  const addDiag = (
    code: string,
    severity: Diagnostic["severity"],
    message: string,
    extra: Partial<Diagnostic> = {}
  ) => {
    diagnostics.push({ code, severity, message, ...extra });
  };

  const extractShadowValue = (shadowBlock: VmBlock, argName: string): unknown => {
    const fields = shadowBlock.fields ?? {};
    if (fields[argName]) return fields[argName][0];
    const keys = Object.keys(fields);
    if (keys.length === 1) return fields[keys[0]][0];
    if (fields.NUM) return fields.NUM[0];
    if (fields.TEXT) return fields.TEXT[0];
    if (fields.COLOUR) return fields.COLOUR[0];
    if (fields.BROADCAST_OPTION) return fields.BROADCAST_OPTION[0];
    return undefined;
  };

  const makeVarGetNode = (varId: string, parentBlockId?: string): IrNodeId => {
    const id = allocId(`var_${varId}`);
    const node: IrNode = {
      id,
      kind: "variable_ref",
      op: "var.get",
      targetObjectId: varId as IrNode["targetObjectId"],
      params: { varId },
    };
    nodes.push(node);
    sourceMap.push({
      irNodeId: id,
      ...(parentBlockId ? { blockId: parentBlockId } : {}),
      ...(isUiObjectId(varId) ? { uiObjectId: varId } : {}),
    });
    return id;
  };

  const resolveInput = (
    parentNodeId: IrNodeId,
    parentBlockId: string,
    blk: VmBlock,
    arg: CatalogArgSpec,
    irParam?: IrParamSpec
  ): unknown => {
    // 1. Native fields (e.g. VARIABLE, BROADCAST_OPTION, OPERATOR, STOP_OPTION, VALUE)
    const field = blk.fields?.[arg.name];
    if (field) {
      if (arg.kind === "variable") {
        const varId = String(field[1] ?? field[0] ?? "");
        return varId;
      }
      return coerceLiteral(field[0], irParam, arg);
    }

    // 2. Inputs tuple: [shadowType, activeValue, obscuredShadow?]
    const inp = blk.inputs?.[arg.name];
    if (!inp || inp.length < 2 || inp[1] === null || inp[1] === undefined) {
      if (arg.default !== undefined) return coerceLiteral(arg.default, irParam, arg);
      return irParam?.default;
    }

    const active = inp[1];

    // 2a. Compressed primitive array: [primCode, value, id?]
    if (Array.isArray(active)) {
      const primCode = active[0];
      if (primCode === 12) {
        // Variable reporter [12, varName, varId]
        const varId = String(active[2] ?? active[1] ?? "");
        if (irParam && !irParam.expr) {
          addDiag("EXPR_NOT_ALLOWED", "error", `${blk.opcode}.${arg.name} 不接受表达式`, {
            blockId: parentBlockId,
          });
          return varId;
        }
        const varNodeId = makeVarGetNode(varId, parentBlockId);
        edges.push({ from: parentNodeId, to: varNodeId, relation: "argument" });
        return { $expr: varNodeId };
      }
      if (primCode === 11) {
        // Broadcast [11, name, id]
        return coerceLiteral(active[1], irParam, arg);
      }
      if (typeof primCode === "number" && primCode >= 4 && primCode <= 8) {
        return coerceLiteral(Number(active[1]), irParam, arg);
      }
      return coerceLiteral(active[1], irParam, arg);
    }

    // 2b. Child block ID
    if (typeof active === "string") {
      const child = blocks[active];
      if (!child) {
        addDiag("MISSING_INPUT_BLOCK", "error", `找不到输入积木 ${active}`, { blockId: parentBlockId });
        return arg.default;
      }
      if (child.shadow) {
        const raw = extractShadowValue(child, arg.name);
        return coerceLiteral(raw ?? arg.default, irParam, arg);
      }
      // Non-shadow block plugged into input -> expression
      if (irParam && !irParam.expr) {
        addDiag("EXPR_NOT_ALLOWED", "error", `${blk.opcode}.${arg.name} 不接受表达式`, {
          blockId: parentBlockId,
        });
        return arg.default;
      }
      const exprId = convertExpression(active);
      if (!exprId) return arg.default;
      edges.push({ from: parentNodeId, to: exprId, relation: "argument" });
      return { $expr: exprId };
    }

    return coerceLiteral(active, irParam, arg);
  };

  const populateArgs = (
    node: IrNode,
    blockId: string,
    blk: VmBlock,
    spec: CatalogBlockSpec
  ) => {
    const opSpec = getIrOp(spec.ir.op);
    if (spec.fixedParams) {
      Object.assign(node.params, spec.fixedParams);
    }

    for (const arg of spec.args) {
      const irParam = opSpec?.params.find((p) => p.name === arg.irParam);
      let val = resolveInput(node.id, blockId, blk, arg, irParam);

      // Special transform: control_wait DURATION (seconds) -> ms
      if (spec.opcode === "control_wait" && arg.name === "DURATION") {
        if (typeof val === "object" && val !== null && "$expr" in val) {
          const mulId = allocId(`${blockId}_ms`);
          const durExprId = (val as { $expr: string }).$expr as IrNodeId;
          // Redirect argument edge from node -> durExprId to mulId -> durExprId
          const idx = edges.findIndex(
            (e) => e.from === node.id && e.to === durExprId && e.relation === "argument"
          );
          if (idx >= 0) edges.splice(idx, 1);
          nodes.push({
            id: mulId,
            kind: "logic_expression",
            op: "expr.mul",
            params: { left: { $expr: durExprId }, right: 1000 },
          });
          edges.push({ from: mulId, to: durExprId, relation: "argument" });
          edges.push({ from: node.id, to: mulId, relation: "argument" });
          sourceMap.push({ irNodeId: mulId, blockId });
          val = { $expr: mulId };
        } else {
          val = Math.round(toNum(val, 1) * 1000);
        }
      }

      if (REF_KINDS.has(arg.kind) && val === EMPTY_REF) {
        addDiag("UNBOUND_REFERENCE", "warning", `积木 ${spec.opcode} 的参数 ${arg.name} 未选择有效对象`, {
          blockId,
        });
      }

      node.params[arg.irParam] = val;

      if (opSpec?.target === arg.irParam && typeof val === "string" && val && val !== EMPTY_REF) {
        node.targetObjectId = val as IrNode["targetObjectId"];
      }
    }

    // Special handling for raw_c
    if (spec.opcode === "nxfunc_rawC") {
      node.rawCode = String(node.params.rawCode ?? "");
    }

    // Branches (SUBSTACK, SUBSTACK2)
    if (spec.branches) {
      for (const [inputName, irParamName] of Object.entries(spec.branches)) {
        const inp = blk.inputs?.[inputName];
        const firstChild = inp && typeof inp[1] === "string" ? inp[1] : null;
        const childIds = firstChild ? convertChain(firstChild) : [];
        node.params[irParamName] = childIds;
        if (childIds.length > 0) {
          const rel: IrEdge["relation"] =
            irParamName === "elseChildren" ? "branch_false" : "branch_true";
          edges.push({ from: node.id, to: childIds[0], relation: rel });
        }
      }
    }
  };

  const convertExpression = (blockId: string): IrNodeId | null => {
    const existing = blockToIrId.get(blockId);
    if (existing) return existing;
    if (visiting.has(blockId)) {
      addDiag("BLOCK_CYCLE", "error", `检测到循环引用的积木 ${blockId}`, { blockId });
      return null;
    }
    const blk = blocks[blockId];
    if (!blk) return null;

    const spec = CATALOG_BY_OPCODE.get(blk.opcode);
    if (!spec) {
      addDiag("UNKNOWN_BLOCK_OPCODE", "error", `未知积木 opcode: ${blk.opcode}`, { blockId });
      return null;
    }
    if (!isExpressionOp(spec.ir.op)) {
      addDiag("EXPECTED_EXPRESSION_BLOCK", "error", `积木 ${blk.opcode} 不是表达式积木`, { blockId });
      return null;
    }

    visiting.add(blockId);
    const id = allocId(blockId);
    blockToIrId.set(blockId, id);
    const node: IrNode = {
      id,
      kind: spec.ir.kind,
      op: spec.ir.op,
      params: {},
    };
    nodes.push(node);

    if (spec.opcode === "argument_reporter_string_number" || spec.opcode === "argument_reporter_boolean") {
      const argName = String(blk.fields?.VALUE?.[0] ?? "x");
      node.params = { name: argName };
      if (spec.opcode === "argument_reporter_boolean") {
        node.params.argType = "bool";
      }
    } else {
      populateArgs(node, blockId, blk, spec);
    }

    sourceMap.push({
      irNodeId: id,
      blockId,
      ...(isUiObjectId(node.targetObjectId) ? { uiObjectId: node.targetObjectId } : {}),
    });
    visiting.delete(blockId);
    return id;
  };

  const convertStatement = (blockId: string): IrNodeId | null => {
    const existing = blockToIrId.get(blockId);
    if (existing) return existing;
    if (visiting.has(blockId)) {
      addDiag("BLOCK_CYCLE", "error", `检测到循环语句积木 ${blockId}`, { blockId });
      return null;
    }
    const blk = blocks[blockId];
    if (!blk || blk.shadow) return null;

    const spec = CATALOG_BY_OPCODE.get(blk.opcode);
    if (!spec) {
      addDiag("UNKNOWN_BLOCK_OPCODE", "error", `未知积木 opcode: ${blk.opcode}`, { blockId });
      return null;
    }

    visiting.add(blockId);
    const id = allocId(blockId);
    blockToIrId.set(blockId, id);
    const node: IrNode = {
      id,
      kind: spec.ir.kind,
      op: spec.ir.op,
      params: {},
    };
    nodes.push(node);

    if (spec.opcode === "procedures_call") {
      const mut = blk.mutation ?? {};
      const proccode = String(mut.proccode ?? "");
      let argIds: string[] = [];
      try {
        argIds = JSON.parse(String(mut.argumentids ?? "[]"));
      } catch {
        argIds = [];
      }
      const argValues: unknown[] = [];
      for (const argId of argIds) {
        const fakeArg: CatalogArgSpec = { name: argId, kind: "string", irParam: argId };
        const fakeIrParam: IrParamSpec = {
          name: argId,
          type: "any",
          expr: true,
          required: false,
          description: "函数实参",
        };
        argValues.push(resolveInput(id, blockId, blk, fakeArg, fakeIrParam));
      }
      node.params = { name: proccode, args: argValues };
    } else {
      populateArgs(node, blockId, blk, spec);
    }

    sourceMap.push({
      irNodeId: id,
      blockId,
      ...(isUiObjectId(node.targetObjectId) ? { uiObjectId: node.targetObjectId } : {}),
    });
    visiting.delete(blockId);
    return id;
  };

  const convertChain = (startBlockId: string | null | undefined): IrNodeId[] => {
    const chain: IrNodeId[] = [];
    const seen = new Set<string>();
    let cur: string | null | undefined = startBlockId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const nodeId = convertStatement(cur);
      if (nodeId) {
        if (chain.length > 0) {
          edges.push({ from: chain[chain.length - 1], to: nodeId, relation: "next" });
        }
        chain.push(nodeId);
      }
      cur = blocks[cur]?.next ?? null;
    }
    return chain;
  };

  const convertHat = (blockId: string, blk: VmBlock, spec: CatalogBlockSpec) => {
    const id = allocId(blockId);
    blockToIrId.set(blockId, id);
    const node: IrNode = {
      id,
      kind: spec.ir.kind,
      op: spec.ir.op,
      params: {},
    };
    nodes.push(node);

    if (spec.opcode === "procedures_definition") {
      const protoInp = blk.inputs?.custom_block;
      const protoId = protoInp && typeof protoInp[1] === "string" ? protoInp[1] : null;
      const proto = protoId ? blocks[protoId] : null;
      const mut = proto?.mutation ?? {};
      const proccode = String(mut.proccode ?? "fn");
      let argNames: string[] = [];
      try {
        argNames = JSON.parse(String(mut.argumentnames ?? "[]"));
      } catch {
        argNames = [];
      }
      node.params = { name: proccode, params: argNames };
    } else {
      populateArgs(node, blockId, blk, spec);
    }

    const bodyIds = blk.next ? convertChain(blk.next) : [];
    if (spec.ir.kind === "event_handler" || spec.opcode === "procedures_definition") {
      node.children = bodyIds;
      if (bodyIds.length > 0) {
        edges.push({ from: id, to: bodyIds[0], relation: "handles" });
      }
    }

    sourceMap.push({
      irNodeId: id,
      blockId,
      ...(isUiObjectId(node.targetObjectId) ? { uiObjectId: node.targetObjectId } : {}),
    });
  };

  // Traverse all top-level non-shadow blocks in deterministic order
  for (const [blockId, blk] of Object.entries(blocks)) {
    if (!blk || !blk.topLevel || blk.shadow) continue;
    const spec = CATALOG_BY_OPCODE.get(blk.opcode);
    if (!spec) {
      addDiag("UNKNOWN_BLOCK_OPCODE", "error", `未知顶层积木 opcode: ${blk.opcode}`, { blockId });
      continue;
    }
    if (spec.shape === "hat") {
      convertHat(blockId, blk, spec);
    } else {
      addDiag(
        "UNATTACHED_TOP_LEVEL_BLOCK",
        "warning",
        `顶层积木 ${blk.opcode} 未连接到事件或函数入口，已忽略`,
        { blockId }
      );
    }
  }

  // Validate expressions with @nexora/block-catalog
  const irIssues = validateIrExprs({ nodes, edges });
  for (const issue of irIssues) {
    const sm = sourceMap.find((s) => s.irNodeId === issue.nodeId);
    addDiag(issue.code, "error", issue.message, {
      ...(sm?.blockId ? { blockId: sm.blockId } : {}),
      targetId: issue.nodeId,
      targetKind: "ir",
      ...(issue.param ? { path: `logic.ir.nodes.${issue.nodeId}.params.${issue.param}` } : {}),
    });
  }

  const nowIso = new Date().toISOString();
  const ir: UnifiedIrGraph = {
    version: "1.0.0",
    nodes,
    edges,
    sourceMap,
    syncStatus: {
      lastSyncedAt: nowIso,
      state: diagnostics.some((d) => d.severity === "error") ? "conflict" : "synced",
      conflicts: [],
    },
  };

  return {
    ok: !diagnostics.some((d) => d.severity === "error"),
    ir,
    diagnostics,
  };
}

export const SUPPORTED_CATALOG_OPCODES: readonly string[] = BLOCK_SPECS.map((b) => b.opcode);

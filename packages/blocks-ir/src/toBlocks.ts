import {
  BLOCK_SPECS,
  CATEGORIES,
  getIrOp,
  isExprRef,
  type CatalogArgSpec,
  type CatalogBlockSpec,
} from "@nexora/block-catalog";
import { createBlankVmProject, type Diagnostic, type IrToBlocksResult, type NexoraProjectV2, type VmBlock } from "@nexora/contracts";
import type { IrNode, UnifiedIrGraph } from "@nexora/core-model";

const NATIVE_FIELD_ARGS: Readonly<Record<string, ReadonlySet<string>>> = {
  data_variable: new Set(["VARIABLE"]),
  data_setvariableto: new Set(["VARIABLE"]),
  data_changevariableby: new Set(["VARIABLE"]),
  event_whenbroadcastreceived: new Set(["BROADCAST_OPTION"]),
  operator_mathop: new Set(["OPERATOR"]),
  control_stop: new Set(["STOP_OPTION"]),
  argument_reporter_string_number: new Set(["VALUE"]),
  argument_reporter_boolean: new Set(["VALUE"]),
};

// Precompute menu names per (opcode, argName) matching apps/gui/src/nexora/blocks/extensions.js
const MENU_NAME_MAP = new Map<string, string>();
for (const cat of CATEGORIES) {
  if (!cat.extensionId) continue;
  const specs = BLOCK_SPECS.filter((b) => b.origin === "nexora" && b.category === cat.id);
  const used: Record<string, string> = {};
  for (const spec of specs) {
    for (const arg of spec.args) {
      if (!arg.source && !arg.options) continue;
      const sig = JSON.stringify([arg.kind, arg.filter || null, arg.options || null]);
      let name = arg.name;
      let i = 1;
      while (used[name] && used[name] !== sig) {
        i += 1;
        name = `${arg.name}${i}`;
      }
      used[name] = sig;
      MENU_NAME_MAP.set(`${spec.opcode}.${arg.name}`, name);
    }
  }
}

const OP_TO_SPECS = new Map<string, CatalogBlockSpec[]>();
for (const spec of BLOCK_SPECS) {
  const list = OP_TO_SPECS.get(spec.ir.op) ?? [];
  list.push(spec);
  OP_TO_SPECS.set(spec.ir.op, list);
}

const pickSpecForNode = (node: IrNode): CatalogBlockSpec | undefined => {
  const candidates = OP_TO_SPECS.get(node.op);
  if (!candidates || candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];
  if (node.op === "ctrl.if") {
    const elseKids = node.params?.elseChildren;
    const hasElse = Array.isArray(elseKids) && elseKids.length > 0;
    return candidates.find((c) => c.opcode === (hasElse ? "control_if_else" : "control_if")) ?? candidates[0];
  }
  if (node.op === "fn.arg") {
    const isBool = node.params?.argType === "bool";
    return candidates.find((c) =>
      c.opcode === (isBool ? "argument_reporter_boolean" : "argument_reporter_string_number")
    ) ?? candidates[0];
  }
  return candidates[0];
};

const sanitizeBlockId = (raw: string): string =>
  raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "blk";

export function irToBlocks(ir: UnifiedIrGraph, project: NexoraProjectV2): IrToBlocksResult {
  const diagnostics: Diagnostic[] = [];
  const vmProject = createBlankVmProject();
  const stage = vmProject.targets[0];
  const blocks: Record<string, VmBlock> = stage.blocks;
  const usedExtensions = new Set<string>();
  const usedBlockIds = new Set<string>();

  // Sync project variables onto stage
  const varNameById = new Map<string, string>();
  for (const v of project.logic?.variables ?? []) {
    const init = typeof v.initialValue === "boolean" ? Number(v.initialValue) : v.initialValue;
    stage.variables[v.id] = [v.name, init];
    varNameById.set(v.id, v.name);
  }

  const nodeById = new Map<string, IrNode>(ir.nodes.map((n) => [n.id, n]));
  const preferredBlockId = new Map<string, string>();
  for (const sm of ir.sourceMap ?? []) {
    if (sm.blockId && !preferredBlockId.has(sm.irNodeId)) {
      preferredBlockId.set(sm.irNodeId, sm.blockId);
    }
  }

  const allocBlockId = (hint: string): string => {
    const base = sanitizeBlockId(hint);
    let candidate = base;
    let i = 1;
    while (usedBlockIds.has(candidate)) {
      candidate = `${base}_${i++}`;
    }
    usedBlockIds.add(candidate);
    return candidate;
  };

  const formatMenuValue = (val: unknown, arg: CatalogArgSpec): string => {
    if (typeof val === "boolean") return val ? "1" : "0";
    if (val === undefined || val === null) {
      if (arg.default !== undefined) return String(arg.default);
      if (arg.options?.length) return arg.options[0].value;
      return "__none__";
    }
    return String(val);
  };

  const defaultShadowPrimitive = (arg: CatalogArgSpec): unknown[] => {
    if (arg.kind === "number") return [4, String(arg.default ?? 0)];
    if (arg.kind === "color") return [9, String(arg.default ?? "#4C97FF")];
    return [10, String(arg.default ?? "")];
  };

  const makeShadowMenu = (
    parentId: string,
    spec: CatalogBlockSpec,
    arg: CatalogArgSpec,
    rawVal: unknown
  ): string => {
    const extId = spec.opcode.split("_")[0];
    const menuName = MENU_NAME_MAP.get(`${spec.opcode}.${arg.name}`) ?? arg.name;
    const shadowId = allocBlockId(`${parentId}_${arg.name.toLowerCase()}`);
    blocks[shadowId] = {
      opcode: `${extId}_menu_${menuName}`,
      next: null,
      parent: parentId,
      inputs: {},
      fields: { [arg.name]: [formatMenuValue(rawVal, arg), null] },
      shadow: true,
      topLevel: false,
    };
    return shadowId;
  };

  const buildExprInput = (
    parentId: string,
    arg: CatalogArgSpec,
    exprNodeId: string,
    shadowMenuId?: string
  ): unknown[] => {
    const exprNode = nodeById.get(exprNodeId);
    if (!exprNode) {
      diagnostics.push({
        code: "EXPR_MISSING",
        severity: "error",
        message: `找不到表达式 IR 节点 ${exprNodeId}`,
        targetId: exprNodeId,
        targetKind: "ir",
      });
      return shadowMenuId ? [1, shadowMenuId] : [1, defaultShadowPrimitive(arg)];
    }

    // Inline variable getter as Scratch 3 compressed primitive [12, name, id] when not boolean
    if (exprNode.op === "var.get" && arg.kind !== "boolean") {
      const varId = String(exprNode.params?.varId ?? exprNode.targetObjectId ?? "");
      const varName = varNameById.get(varId) ?? varId;
      return [3, [12, varName, varId], shadowMenuId ?? defaultShadowPrimitive(arg)];
    }

    const childBlockId = buildNodeBlock(exprNode, parentId, false);
    if (!childBlockId) {
      return shadowMenuId ? [1, shadowMenuId] : [1, defaultShadowPrimitive(arg)];
    }
    if (arg.kind === "boolean") {
      return [2, childBlockId];
    }
    return [3, childBlockId, shadowMenuId ?? defaultShadowPrimitive(arg)];
  };

  const buildLiteralInput = (
    parentId: string,
    spec: CatalogBlockSpec,
    arg: CatalogArgSpec,
    rawVal: unknown
  ): unknown[] | undefined => {
    if (arg.source || arg.options) {
      const shadowId = makeShadowMenu(parentId, spec, arg, rawVal);
      return [1, shadowId];
    }
    if (arg.kind === "boolean") {
      return undefined;
    }
    if (arg.kind === "number") {
      const n = rawVal !== undefined && rawVal !== null ? Number(rawVal) : Number(arg.default ?? 0);
      return [1, [4, String(Number.isFinite(n) ? n : 0)]];
    }
    if (arg.kind === "color") {
      return [1, [9, String(rawVal ?? arg.default ?? "#4C97FF")]];
    }
    if (spec.opcode === "event_broadcast" || spec.opcode === "event_broadcastandwait") {
      const msgName = String(rawVal ?? arg.default ?? "message1");
      const bId = `bcast_${sanitizeBlockId(msgName)}`;
      stage.broadcasts[bId] = msgName;
      return [1, [11, msgName, bId]];
    }
    return [1, [10, String(rawVal ?? arg.default ?? "")]];
  };

  const buildChain = (nodeIds: readonly string[], parentId: string): string | null => {
    let firstId: string | null = null;
    let prevId: string | null = null;
    for (const irId of nodeIds) {
      const childNode = nodeById.get(irId);
      if (!childNode) {
        diagnostics.push({
          code: "MISSING_IR_NODE",
          severity: "warning",
          message: `找不到子节点 ${irId}`,
          targetId: irId,
          targetKind: "ir",
        });
        continue;
      }
      const blkId = buildNodeBlock(childNode, prevId ?? parentId, false);
      if (!blkId) continue;
      if (!firstId) firstId = blkId;
      if (prevId && blocks[prevId]) {
        blocks[prevId].next = blkId;
      }
      prevId = blkId;
    }
    return firstId;
  };

  const buildNodeBlock = (
    node: IrNode,
    parentId: string | null,
    topLevel: boolean,
    coords?: { x: number; y: number }
  ): string | null => {
    let spec = pickSpecForNode(node);
    if (!spec) {
      // Preserve rawCode as nxfunc_rawC if present
      if (typeof node.rawCode === "string") {
        spec = OP_TO_SPECS.get("raw_c")?.[0];
      } else {
        diagnostics.push({
          code: "UNSUPPORTED_IR_OP",
          severity: "error",
          message: `无法将 IR 操作 ${node.op} 转换回积木`,
          targetId: node.id,
          targetKind: "ir",
        });
        return null;
      }
    }
    if (!spec) return null;

    if (spec.origin === "nexora") {
      usedExtensions.add(spec.opcode.split("_")[0]);
    }

    const blockId = allocBlockId(preferredBlockId.get(node.id) ?? `blk_${node.id}`);
    const blk: VmBlock = {
      opcode: spec.opcode,
      next: null,
      parent: parentId,
      inputs: {},
      fields: {},
      shadow: false,
      topLevel,
      ...(topLevel && coords ? { x: coords.x, y: coords.y } : {}),
    };
    blocks[blockId] = blk;

    // Special: procedures_definition
    if (spec.opcode === "procedures_definition") {
      const proccode = String(node.params?.name ?? "fn");
      const argNames = Array.isArray(node.params?.params) ? node.params.params.map(String) : [];
      const argIds = argNames.map((_, i) => `arg_${i}`);
      const protoId = allocBlockId(`${blockId}_proto`);
      blocks[protoId] = {
        opcode: "procedures_prototype",
        next: null,
        parent: blockId,
        inputs: {},
        fields: {},
        shadow: true,
        topLevel: false,
        mutation: {
          tagName: "mutation",
          children: [],
          proccode,
          argumentids: JSON.stringify(argIds),
          argumentnames: JSON.stringify(argNames),
          argumentdefaults: JSON.stringify(argNames.map(() => "")),
          warp: "false",
        },
      };
      blk.inputs.custom_block = [1, protoId];
      const bodyIds = Array.isArray(node.children) ? node.children : [];
      if (bodyIds.length > 0) {
        const first = buildChain(bodyIds, blockId);
        if (first) blk.next = first;
      }
      return blockId;
    }

    // Special: procedures_call
    if (spec.opcode === "procedures_call") {
      const proccode = String(node.params?.name ?? "fn");
      const argsList = Array.isArray(node.params?.args) ? node.params.args : [];
      const argIds = argsList.map((_, i) => `arg_${i}`);
      blk.mutation = {
        tagName: "mutation",
        children: [],
        proccode,
        argumentids: JSON.stringify(argIds),
        warp: "false",
      };
      argsList.forEach((val, i) => {
        const argId = argIds[i];
        const fakeArg: CatalogArgSpec = { name: argId, kind: "string", irParam: argId };
        if (isExprRef(val)) {
          blk.inputs[argId] = buildExprInput(blockId, fakeArg, val.$expr);
        } else {
          blk.inputs[argId] = [1, [10, String(val ?? "")]];
        }
      });
      return blockId;
    }

    // Special: raw_c
    if (spec.opcode === "nxfunc_rawC") {
      const code = String(node.rawCode ?? node.params?.rawCode ?? "");
      blk.inputs.CODE = [1, [10, code]];
      return blockId;
    }

    const opSpec = getIrOp(spec.ir.op);
    const nativeFields = NATIVE_FIELD_ARGS[spec.opcode];

    for (const arg of spec.args) {
      let rawVal: unknown = node.params?.[arg.irParam];
      if (rawVal === undefined && opSpec?.target === arg.irParam && node.targetObjectId) {
        rawVal = node.targetObjectId;
      }

      // Reverse transform for control_wait: ms -> DURATION (seconds)
      if (spec.opcode === "control_wait" && arg.name === "DURATION") {
        if (isExprRef(rawVal)) {
          const exprNode = nodeById.get(rawVal.$expr);
          if (
            exprNode &&
            exprNode.op === "expr.mul" &&
            exprNode.params?.right === 1000 &&
            isExprRef(exprNode.params?.left)
          ) {
            rawVal = exprNode.params.left;
          }
        } else if (rawVal !== undefined) {
          rawVal = Number(rawVal) / 1000;
        }
      }

      if (nativeFields?.has(arg.name)) {
        if (arg.kind === "variable") {
          const varId = String(rawVal ?? "");
          const varName = varNameById.get(varId) ?? varId;
          blk.fields[arg.name] = [varName, varId];
        } else if (arg.name === "BROADCAST_OPTION") {
          const msgName = String(rawVal ?? arg.default ?? "message1");
          const bId = `bcast_${sanitizeBlockId(msgName)}`;
          stage.broadcasts[bId] = msgName;
          blk.fields[arg.name] = [msgName, bId];
        } else {
          blk.fields[arg.name] = [String(rawVal ?? arg.default ?? ""), null];
        }
        continue;
      }

      if (isExprRef(rawVal)) {
        const shadowMenuId = arg.source || arg.options
          ? makeShadowMenu(blockId, spec, arg, arg.default)
          : undefined;
        blk.inputs[arg.name] = buildExprInput(blockId, arg, rawVal.$expr, shadowMenuId);
      } else {
        const built = buildLiteralInput(blockId, spec, arg, rawVal);
        if (built) blk.inputs[arg.name] = built;
      }
    }

    // Branches
    if (spec.branches) {
      for (const [inputName, irParamName] of Object.entries(spec.branches)) {
        const branchIds = node.params?.[irParamName];
        if (Array.isArray(branchIds) && branchIds.length > 0) {
          const first = buildChain(branchIds.map(String), blockId);
          if (first) blk.inputs[inputName] = [2, first];
        }
      }
    }

    // Hat body
    if (spec.shape === "hat" && Array.isArray(node.children) && node.children.length > 0) {
      const first = buildChain(node.children, blockId);
      if (first) blk.next = first;
    }

    return blockId;
  };

  // Top-level roots: event_handler, fn.define, config.display_spi
  const roots = ir.nodes.filter(
    (n) => n.kind === "event_handler" || n.op === "fn.define" || n.op === "config.display_spi"
  );
  roots.forEach((root, index) => {
    buildNodeBlock(root, null, true, { x: 40, y: 40 + index * 200 });
  });

  vmProject.extensions = [...usedExtensions].sort();

  return {
    ok: !diagnostics.some((d) => d.severity === "error"),
    vmProject,
    diagnostics,
  };
}

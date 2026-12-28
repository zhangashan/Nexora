import {
  createEmptyIrGraph,
  createObjectId,
  isValidObjectId,
  type CodeSpan,
  type IrNode,
  type IrNodeId,
  type NexoraObjectId,
  type NexoraProject,
  type SyncConflict,
  type UnifiedIrGraph,
} from "@nexora/core-model";

export interface ParseCCodeResult {
  ir: UnifiedIrGraph;
  unrepresentableNodes: IrNode[];
  diagnostics: SyncConflict[];
}

function unquote(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    try {
      return JSON.parse(t.startsWith("'") ? `"${t.slice(1, -1)}"` : t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
}

function splitCArgs(argsStr: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuote = false;
  let quoteChar = "";
  let depth = 0;

  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i]!;
    if (inQuote) {
      current += ch;
      if (ch === "\\" && i + 1 < argsStr.length) {
        current += argsStr[++i]!;
      } else if (ch === quoteChar) {
        inQuote = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = true;
      quoteChar = ch;
      current += ch;
    } else if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth -= 1;
      current += ch;
    } else if (ch === "," && depth === 0) {
      result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    result.push(current.trim());
  }
  return result;
}

function parseValueLiteral(raw: string): string | number | boolean {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?f?$/.test(t)) {
    return Number(t.replace(/f$/, ""));
  }
  return unquote(t);
}

function resolveVarIdBySymbol(project: NexoraProject, symbol: string): string | undefined {
  const v = project.logic.variables.find((x) => x.cSymbol === symbol || x.id === symbol);
  return v?.id;
}

function stripInlineComment(line: string): { code: string; nodeIdHint?: IrNodeId } {
  const hintMatch = line.match(/\/\*\s*@nexora:node\s+(ir_[a-z0-9_-]+)/);
  const code = line.replace(/\/\*.*?\*\/\s*$/, "").replace(/\/\/.*$/, "").trim();
  const hint = hintMatch?.[1];
  return {
    code,
    nodeIdHint: hint && isValidObjectId(hint, "ir") ? (hint as IrNodeId) : undefined,
  };
}

/**
 * 将 C/C++ 代码反向解析为统一 IR：
 * - 受支持的 8 大积木语法子集完整回写为结构化 IrNode
 * - 任何无法解析的语法（内联汇编、复杂指针、宏、C++ 模板/类等）完整保留为 kind="custom_code" 节点，绝不静默丢失
 */
export function parseCCodeToIr(
  code: string,
  filePath: string,
  project: NexoraProject,
  nowIso = new Date().toISOString()
): ParseCCodeResult {
  const ir = createEmptyIrGraph(nowIso);
  const unrepresentableNodes: IrNode[] = [];
  const diagnostics: SyncConflict[] = [];
  const usedIds = new Set<string>();
  const lines = code.split("\n");

  const allocId = (hint?: IrNodeId, slug = "parsed"): IrNodeId => {
    if (hint && !usedIds.has(hint)) {
      usedIds.add(hint);
      return hint;
    }
    let idx = usedIds.size + 1;
    let candidate = createObjectId("ir", `${slug}_${idx}`);
    while (usedIds.has(candidate)) {
      idx += 1;
      candidate = createObjectId("ir", `${slug}_${idx}`);
    }
    usedIds.add(candidate);
    return candidate;
  };

  const pushNode = (node: IrNode, span: CodeSpan, uiObjectId?: NexoraObjectId): IrNodeId => {
    ir.nodes.push(node);
    ir.sourceMap.push({
      irNodeId: node.id,
      ...(uiObjectId ? { uiObjectId } : {}),
      codeFile: filePath,
      codeSpan: span,
    });
    return node.id;
  };

  const findMatchingBrace = (startIdx: number): number => {
    let depth = 0;
    for (let i = startIdx; i < lines.length; i++) {
      const l = lines[i]!;
      for (const ch of l) {
        if (ch === "{") depth += 1;
        else if (ch === "}") {
          depth -= 1;
          if (depth === 0) return i;
        }
      }
    }
    return lines.length - 1;
  };

  const parseStatementBlock = (startIdx: number, endIdx: number): IrNodeId[] => {
    const ids: IrNodeId[] = [];
    let prevId: IrNodeId | undefined;
    let i = startIdx;

    const appendId = (nid: IrNodeId) => {
      ids.push(nid);
      if (prevId) {
        ir.edges.push({ from: prevId, to: nid, relation: "next" });
      }
      prevId = nid;
    };

    while (i <= endIdx) {
      const rawLine = lines[i]!;
      const trimmed = rawLine.trim();
      if (trimmed.length === 0 || trimmed.startsWith("//")) {
        i += 1;
        continue;
      }

      // 显式保留的 custom_code 区块
      const customStart = trimmed.match(/^\/\*\s*@nexora:custom_code\s+(ir_[a-z0-9_-]+)?\s*\*\//);
      if (customStart) {
        const blockStartLine = i + 1;
        const hint = customStart[1] && isValidObjectId(customStart[1], "ir") ? (customStart[1] as IrNodeId) : undefined;
        const bodyLines: string[] = [];
        i += 1;
        while (i <= endIdx && !lines[i]!.includes("@nexora:end_custom_code")) {
          bodyLines.push(lines[i]!.replace(/^\s{2}/, ""));
          i += 1;
        }
        const nid = allocId(hint, "custom");
        const node: IrNode = {
          id: nid,
          kind: "custom_code",
          op: "raw_c",
          label: "自定义 C/C++ 代码",
          params: {},
          rawCode: bodyLines.join("\n"),
        };
        pushNode(node, { startLine: blockStartLine, startColumn: 1, endLine: i + 1, endColumn: 1 });
        unrepresentableNodes.push(node);
        appendId(nid);
        i += 1;
        continue;
      }

      // 纯注释行跳过
      if (trimmed.startsWith("/*") && trimmed.endsWith("*/")) {
        i += 1;
        continue;
      }

      const { code: stmt, nodeIdHint } = stripInlineComment(rawLine);
      if (stmt.length === 0) {
        i += 1;
        continue;
      }

      // 1. if (...) { ... } [else { ... }]
      const ifMatch = stmt.match(/^if\s*\((.+)\)\s*\{$/);
      if (ifMatch) {
        const closeIf = findMatchingBrace(i);
        const thenIds = parseStatementBlock(i + 1, closeIf - 1);
        let elseIds: IrNodeId[] = [];
        let blockEnd = closeIf;
        const closeLine = lines[closeIf]!.trim();
        if (/^\}\s*else\s*\{$/.test(closeLine)) {
          const closeElse = findMatchingBrace(closeIf);
          elseIds = parseStatementBlock(closeIf + 1, closeElse - 1);
          blockEnd = closeElse;
        }
        const nid = allocId(nodeIdHint, "if");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.if",
            label: `如果 (${ifMatch[1]!.trim()})`,
            params: { condition: ifMatch[1]!.trim(), thenChildren: thenIds, elseChildren: elseIds },
            children: [...thenIds, ...elseIds],
          },
          { startLine: i + 1, startColumn: 1, endLine: blockEnd + 1, endColumn: 1 }
        );
        if (thenIds[0]) ir.edges.push({ from: nid, to: thenIds[0], relation: "branch_true" });
        if (elseIds[0]) ir.edges.push({ from: nid, to: elseIds[0], relation: "branch_false" });
        appendId(nid);
        i = blockEnd + 1;
        continue;
      }

      // 2. for (int _rep = 0; _rep < N; _rep++) { ... } -> ctrl.repeat
      const repMatch = stmt.match(/^for\s*\(\s*int\s+_rep\s*=\s*0\s*;\s*_rep\s*<\s*(\d+)\s*;\s*_rep\+\+\s*\)\s*\{$/);
      if (repMatch) {
        const closeIdx = findMatchingBrace(i);
        const bodyIds = parseStatementBlock(i + 1, closeIdx - 1);
        const nid = allocId(nodeIdHint, "repeat");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.repeat",
            label: `重复执行 ${repMatch[1]} 次`,
            params: { times: Number(repMatch[1]) },
            children: bodyIds,
          },
          { startLine: i + 1, startColumn: 1, endLine: closeIdx + 1, endColumn: 1 }
        );
        appendId(nid);
        i = closeIdx + 1;
        continue;
      }

      // 3. for (int i = a; i < b; i += s) { ... } -> ctrl.for
      const forMatch = stmt.match(
        /^for\s*\(\s*int\s+([a-zA-Z_]\w*)\s*=\s*(-?\d+)\s*;\s*\1\s*<\s*(-?\d+)\s*;\s*\1\s*(?:\+=\s*(-?\d+)|\+\+)\s*\)\s*\{$/
      );
      if (forMatch) {
        const closeIdx = findMatchingBrace(i);
        const bodyIds = parseStatementBlock(i + 1, closeIdx - 1);
        const nid = allocId(nodeIdHint, "for");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.for",
            label: `循环 ${forMatch[1]} 从 ${forMatch[2]} 到 ${forMatch[3]}`,
            params: {
              iterator: forMatch[1]!,
              from: Number(forMatch[2]),
              to: Number(forMatch[3]),
              step: forMatch[4] ? Number(forMatch[4]) : 1,
            },
            children: bodyIds,
          },
          { startLine: i + 1, startColumn: 1, endLine: closeIdx + 1, endColumn: 1 }
        );
        appendId(nid);
        i = closeIdx + 1;
        continue;
      }

      // 4. while (...) { ... }
      const whileMatch = stmt.match(/^while\s*\((.+)\)\s*\{$/);
      if (whileMatch) {
        const closeIdx = findMatchingBrace(i);
        const bodyIds = parseStatementBlock(i + 1, closeIdx - 1);
        const nid = allocId(nodeIdHint, "while");
        pushNode(
          {
            id: nid,
            kind: "logic_statement",
            op: "ctrl.while",
            label: `当 (${whileMatch[1]!.trim()}) 重复执行`,
            params: { condition: whileMatch[1]!.trim() },
            children: bodyIds,
          },
          { startLine: i + 1, startColumn: 1, endLine: closeIdx + 1, endColumn: 1 }
        );
        appendId(nid);
        i = closeIdx + 1;
        continue;
      }

      // 5. 单行语句解析
      const span: CodeSpan = {
        startLine: i + 1,
        startColumn: 1,
        endLine: i + 1,
        endColumn: rawLine.length,
      };
      const parsedSingle = parseSingleStatement(stmt, nodeIdHint, allocId, project);
      if (parsedSingle) {
        pushNode(parsedSingle.node, span, parsedSingle.uiObjectId);
        appendId(parsedSingle.node.id);
        i += 1;
        continue;
      }

      // 6. 无法解析的复合块或单行语句 -> 完整保留为 custom_code 节点！
      let endBlock = i;
      let rawCaptured = trimmed;
      if (stmt.endsWith("{")) {
        endBlock = findMatchingBrace(i);
        rawCaptured = lines.slice(i, endBlock + 1).map((l) => l.replace(/^\s{2}/, "")).join("\n");
      }
      const customId = allocId(nodeIdHint, "custom");
      const customSpan: CodeSpan = {
        startLine: i + 1,
        startColumn: 1,
        endLine: endBlock + 1,
        endColumn: lines[endBlock]!.length,
      };
      const customNode: IrNode = {
        id: customId,
        kind: "custom_code",
        op: "raw_c",
        label: "无法转回积木的原生 C/C++ 代码",
        params: { preservedFromFile: filePath },
        rawCode: rawCaptured,
      };
      pushNode(customNode, customSpan);
      unrepresentableNodes.push(customNode);
      diagnostics.push({
        id: `conflict_unrep_${customId}`,
        kind: "unrepresentable_code",
        irNodeId: customId,
        codeFile: filePath,
        codeSpan: customSpan,
        message: `第 ${customSpan.startLine} 行包含无法转为积木的 C/C++ 语法，已保留为自定义代码节点`,
        codeSnippet: rawCaptured,
        resolution: "unresolved",
      });
      appendId(customId);
      i = endBlock + 1;
    }

    return ids;
  };

  // 顶层扫描：识别 @nexora:event / @nexora:fn / 普通函数
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx]!.trim();

    // 事件处理函数标记
    const evtMarker = line.match(/^\/\*\s*@nexora:event\s+(ir_[a-z0-9_-]+)\s+op=([^\s]+)\s+target=([^\s]+)\s*\*\//);
    if (evtMarker && idx + 1 < lines.length && lines[idx + 1]!.includes("{")) {
      const irId = allocId(isValidObjectId(evtMarker[1]!, "ir") ? (evtMarker[1] as IrNodeId) : undefined, "evt");
      const op = evtMarker[2]!;
      const target = evtMarker[3]!;
      const openIdx = idx + 1;
      const closeIdx = findMatchingBrace(openIdx);
      const bodyIds = parseStatementBlock(openIdx + 1, closeIdx - 1);
      const params: Record<string, unknown> = {};
      let targetObjectId: IrNode["targetObjectId"];
      let uiObjectId: NexoraObjectId | undefined;

      if (target.startsWith("widget_") && isValidObjectId(target, "widget")) {
        params.widgetId = target;
        params.eventType = op.replace(/^event\./, "").replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
        uiObjectId = target;
        const ev = project.logic.events.find((e) => e.sourceId === target);
        targetObjectId = ev?.id ?? target;
      } else if (target.startsWith("pin_") && isValidObjectId(target, "pin")) {
        params.pinId = target;
        uiObjectId = target;
        targetObjectId = target;
      } else if (op === "event.on_timer") {
        params.timerName = target;
        params.intervalMs = 1000;
      }

      pushNode(
        {
          id: irId,
          kind: "event_handler",
          op,
          label: `事件处理器 ${op}`,
          targetObjectId,
          params,
          children: bodyIds,
        },
        { startLine: idx + 1, startColumn: 1, endLine: closeIdx + 1, endColumn: 1 },
        uiObjectId
      );
      if (bodyIds[0]) ir.edges.push({ from: irId, to: bodyIds[0], relation: "handles" });
      idx = closeIdx + 1;
      continue;
    }

    // 自定义函数标记
    const fnMarker = line.match(/^\/\*\s*@nexora:fn\s+(ir_[a-z0-9_-]+)\s+([a-zA-Z_]\w*)\s*\*\//);
    if (fnMarker && idx + 1 < lines.length && lines[idx + 1]!.includes("{")) {
      const irId = allocId(isValidObjectId(fnMarker[1]!, "ir") ? (fnMarker[1] as IrNodeId) : undefined, "fn");
      const fnName = fnMarker[2]!;
      const openIdx = idx + 1;
      const sigLine = lines[openIdx]!.trim();
      const sigMatch = sigLine.match(/^(.+?)\s+[a-zA-Z_]\w*\s*\((.*)\)\s*\{$/);
      const closeIdx = findMatchingBrace(openIdx);
      const bodyIds = parseStatementBlock(openIdx + 1, closeIdx - 1);
      pushNode(
        {
          id: irId,
          kind: "function_call",
          op: "fn.define",
          label: `定义函数 ${fnName}`,
          params: {
            name: fnName,
            returnType: sigMatch?.[1]?.trim() === "void" ? "void" : "int32",
            paramsSpec: sigMatch?.[2]?.trim() === "void" ? "" : (sigMatch?.[2]?.trim() ?? ""),
          },
          children: bodyIds,
        },
        { startLine: idx + 1, startColumn: 1, endLine: closeIdx + 1, endColumn: 1 }
      );
      idx = closeIdx + 1;
      continue;
    }

    // 无标记的独立函数（例如用户直接编写 void nexora_handle_xxx(void) 或自定义 C++ 类/宏）
    const topMacroOrClass = line.match(/^(#define\b|#pragma\b|class\s+\w+|template\s*<|__asm__|asm\s+volatile)/);
    if (topMacroOrClass) {
      let endIdx = idx;
      if (line.includes("{") || line.startsWith("class ") || line.startsWith("template")) {
        endIdx = findMatchingBrace(idx);
      }
      const rawCaptured = lines.slice(idx, endIdx + 1).join("\n");
      const cid = allocId(undefined, "custom_top");
      const customSpan: CodeSpan = { startLine: idx + 1, startColumn: 1, endLine: endIdx + 1, endColumn: lines[endIdx]!.length };
      const customNode: IrNode = {
        id: cid,
        kind: "custom_code",
        op: "raw_c",
        label: "顶层不可转换 C/C++ 代码",
        params: { preservedFromFile: filePath },
        rawCode: rawCaptured,
      };
      pushNode(customNode, customSpan);
      unrepresentableNodes.push(customNode);
      diagnostics.push({
        id: `conflict_unrep_${cid}`,
        kind: "unrepresentable_code",
        irNodeId: cid,
        codeFile: filePath,
        codeSpan: customSpan,
        message: `第 ${customSpan.startLine} 行包含无法转为积木的顶层 C/C++ 语法，已完整保留`,
        codeSnippet: rawCaptured,
        resolution: "unresolved",
      });
      idx = endIdx + 1;
      continue;
    }

    idx += 1;
  }

  return { ir, unrepresentableNodes, diagnostics };
}

function parseSingleStatement(
  stmt: string,
  hint: IrNodeId | undefined,
  allocId: (hint?: IrNodeId, slug?: string) => IrNodeId,
  project: NexoraProject
): { node: IrNode; uiObjectId?: NexoraObjectId } | null {
  // delay
  const delayMatch = stmt.match(/^(?:vTaskDelay\(pdMS_TO_TICKS\((\d+)\)\)|nexora_delay_ms\((\d+)\));$/);
  if (delayMatch) {
    const ms = Number(delayMatch[1] ?? delayMatch[2]);
    return {
      node: { id: allocId(hint, "delay"), kind: "logic_statement", op: "ctrl.delay_ms", label: `延时 ${ms} ms`, params: { ms } },
    };
  }
  if (stmt === "break;") {
    return { node: { id: allocId(hint, "break"), kind: "logic_statement", op: "ctrl.break", label: "跳出循环", params: {} } };
  }
  if (stmt === "continue;") {
    return { node: { id: allocId(hint, "cont"), kind: "logic_statement", op: "ctrl.continue", label: "继续循环", params: {} } };
  }
  const retMatch = stmt.match(/^return(?:\s+(.+))?;$/);
  if (retMatch) {
    return {
      node: {
        id: allocId(hint, "ret"),
        kind: "function_call",
        op: "fn.return",
        label: "返回",
        params: { value: (retMatch[1] ?? "").trim() },
      },
    };
  }

  // 变量翻转: g_x = !g_x;
  const toggleMatch = stmt.match(/^([a-zA-Z_]\w*)\s*=\s*!\1\s*;$/);
  if (toggleMatch) {
    const varId = resolveVarIdBySymbol(project, toggleMatch[1]!);
    const targetId = varId && isValidObjectId(varId, "var") ? varId : undefined;
    return {
      node: {
        id: allocId(hint, "toggle"),
        kind: "logic_statement",
        op: "var.toggle",
        label: `翻转变量 ${toggleMatch[1]}`,
        targetObjectId: targetId,
        params: targetId ? {} : { varId: toggleMatch[1]! },
      },
      uiObjectId: targetId,
    };
  }

  // 变量增减: g_x += 10; / g_x -= 5;
  const changeMatch = stmt.match(/^([a-zA-Z_]\w*)\s*(\+=|-=)\s*(-?\d+(?:\.\d+)?)\s*;$/);
  if (changeMatch) {
    const varId = resolveVarIdBySymbol(project, changeMatch[1]!);
    const targetId = varId && isValidObjectId(varId, "var") ? varId : undefined;
    const rawDelta = Number(changeMatch[3]);
    const delta = changeMatch[2] === "-=" ? -rawDelta : rawDelta;
    return {
      node: {
        id: allocId(hint, "change"),
        kind: "logic_statement",
        op: "var.change",
        label: `变量 ${changeMatch[1]} 变化 ${delta}`,
        targetObjectId: targetId,
        params: { varId: targetId ?? changeMatch[1]!, delta },
      },
      uiObjectId: targetId,
    };
  }

  // 函数调用类 API
  const callMatch = stmt.match(/^([a-zA-Z_]\w*)\s*\((.*)\)\s*;$/);
  if (callMatch) {
    const fnName = callMatch[1]!;
    const args = splitCArgs(callMatch[2]!);

    if (fnName === "nexora_ui_set_text" && args.length === 2) {
      const wid = unquote(args[0]!);
      const targetId = isValidObjectId(wid, "widget") ? wid : undefined;
      const condMatch = args[1]!.match(/^([a-zA-Z_]\w*)\s*\?\s*(".*")\s*:\s*(".*")$/);
      if (condMatch) {
        const condVarId = resolveVarIdBySymbol(project, condMatch[1]!) ?? condMatch[1]!;
        return {
          node: {
            id: allocId(hint, "ui_txt_cond"),
            kind: "ui_op",
            op: "ui.set_text_conditional",
            targetObjectId: targetId,
            params: { conditionVarId: condVarId, trueText: unquote(condMatch[2]!), falseText: unquote(condMatch[3]!) },
          },
          uiObjectId: targetId,
        };
      }
      return {
        node: {
          id: allocId(hint, "ui_txt"),
          kind: "ui_op",
          op: "ui.set_text",
          targetObjectId: targetId,
          params: { widgetId: wid, text: unquote(args[1]!) },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_set_led_state" && args.length === 2) {
      const wid = unquote(args[0]!);
      const targetId = isValidObjectId(wid, "widget") ? wid : undefined;
      const stateVarId = resolveVarIdBySymbol(project, args[1]!) ?? args[1]!;
      return {
        node: {
          id: allocId(hint, "ui_led"),
          kind: "ui_op",
          op: "ui.set_led_state",
          targetObjectId: targetId,
          params: { stateVarId },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_set_value" && args.length === 2) {
      const wid = unquote(args[0]!);
      const targetId = isValidObjectId(wid, "widget") ? wid : undefined;
      return {
        node: {
          id: allocId(hint, "ui_val"),
          kind: "ui_op",
          op: "ui.set_value",
          targetObjectId: targetId,
          params: { widgetId: wid, value: parseValueLiteral(args[1]!) },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_set_visible" && args.length === 2) {
      const wid = unquote(args[0]!);
      const targetId = isValidObjectId(wid, "widget") ? wid : undefined;
      return {
        node: {
          id: allocId(hint, "ui_vis"),
          kind: "ui_op",
          op: "ui.set_visible",
          targetObjectId: targetId,
          params: { widgetId: wid, visible: args[1] === "true" },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_set_style" && args.length === 3) {
      const wid = unquote(args[0]!);
      const targetId = isValidObjectId(wid, "widget") ? wid : undefined;
      return {
        node: {
          id: allocId(hint, "ui_sty"),
          kind: "ui_op",
          op: "ui.set_style",
          targetObjectId: targetId,
          params: { widgetId: wid, property: unquote(args[1]!), value: unquote(args[2]!) },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_navigate" && args.length === 1) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "page") ? pid : undefined;
      return {
        node: {
          id: allocId(hint, "ui_nav"),
          kind: "ui_op",
          op: "ui.navigate",
          targetObjectId: targetId,
          params: { pageId: pid },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_ui_show_toast" && args.length === 2) {
      return {
        node: {
          id: allocId(hint, "ui_toast"),
          kind: "ui_op",
          op: "ui.show_toast",
          params: { message: unquote(args[0]!), durationMs: Number(args[1]) },
        },
      };
    }

    if (fnName === "nexora_periph_gpio_write" && args.length === 2) {
      const periphId = unquote(args[0]!);
      const targetId = isValidObjectId(periphId, "periph") ? periphId : undefined;
      const ternMatch = args[1]!.match(/^([a-zA-Z_]\w*)\s*\?\s*1\s*:\s*0$/);
      if (ternMatch) {
        const varId = resolveVarIdBySymbol(project, ternMatch[1]!) ?? ternMatch[1]!;
        return {
          node: {
            id: allocId(hint, "periph_gpio"),
            kind: "hardware_op",
            op: "peripheral.gpio_write",
            targetObjectId: targetId,
            params: { valueVarId: varId },
          },
          uiObjectId: targetId,
        };
      }
      return {
        node: {
          id: allocId(hint, "periph_gpio"),
          kind: "hardware_op",
          op: "peripheral.gpio_write",
          targetObjectId: targetId,
          params: { level: Number(args[1]) },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "gpio_set_level" && args.length === 2) {
      const gpioNumMatch = args[0]!.match(/^GPIO_NUM_(\d+)$/);
      const pinObj = gpioNumMatch
        ? project.hardware.pins.find((p) => p.gpio === Number(gpioNumMatch[1]))
        : project.hardware.pins.find((p) => p.id === unquote(args[0]!));
      return {
        node: {
          id: allocId(hint, "gpio_w"),
          kind: "hardware_op",
          op: "gpio.write",
          targetObjectId: pinObj?.id,
          params: { pinId: pinObj?.id ?? unquote(args[0]!), level: Number(args[1]) },
        },
        uiObjectId: pinObj?.id,
      };
    }

    if (fnName === "nexora_pwm_set" && args.length === 3) {
      const periphId = unquote(args[0]!);
      const targetId = isValidObjectId(periphId, "periph") ? periphId : undefined;
      return {
        node: {
          id: allocId(hint, "pwm"),
          kind: "hardware_op",
          op: "pwm.set_duty",
          targetObjectId: targetId,
          params: { periphId, dutyPercent: Number(args[1]), freqHz: Number(args[2]) },
        },
        uiObjectId: targetId,
      };
    }

    if (fnName === "nexora_i2c_write" && args.length === 3) {
      return {
        node: {
          id: allocId(hint, "i2c"),
          kind: "hardware_op",
          op: "i2c.write",
          params: { busId: unquote(args[0]!), address: unquote(args[1]!), data: unquote(args[2]!) },
        },
      };
    }

    if (fnName === "nexora_spi_transfer" && args.length === 2) {
      return {
        node: {
          id: allocId(hint, "spi"),
          kind: "hardware_op",
          op: "spi.transfer",
          params: { busId: unquote(args[0]!), txHex: unquote(args[1]!) },
        },
      };
    }

    if (fnName === "nexora_uart_send" && args.length === 2) {
      return {
        node: {
          id: allocId(hint, "uart"),
          kind: "hardware_op",
          op: "uart.send",
          params: { busId: unquote(args[0]!), payload: unquote(args[1]!) },
        },
      };
    }

    if (fnName === "nexora_dev_led" && args.length === 2) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
      return {
        node: { id: allocId(hint, "dev_led"), kind: "hardware_op", op: "device.led", targetObjectId: targetId, params: { periphId: pid, on: args[1] === "true" } },
        uiObjectId: targetId,
      };
    }
    if (fnName === "nexora_dev_buzzer" && args.length === 3) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
      return {
        node: { id: allocId(hint, "dev_buz"), kind: "hardware_op", op: "device.buzzer", targetObjectId: targetId, params: { periphId: pid, freqHz: Number(args[1]), durationMs: Number(args[2]) } },
        uiObjectId: targetId,
      };
    }
    if (fnName === "nexora_dev_relay" && args.length === 2) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
      return {
        node: { id: allocId(hint, "dev_rel"), kind: "hardware_op", op: "device.relay", targetObjectId: targetId, params: { periphId: pid, closed: args[1] === "true" } },
        uiObjectId: targetId,
      };
    }
    if (fnName === "nexora_dev_motor" && args.length === 3) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
      return {
        node: { id: allocId(hint, "dev_mot"), kind: "hardware_op", op: "device.motor", targetObjectId: targetId, params: { periphId: pid, speed: Number(args[1]), direction: unquote(args[2]!) } },
        uiObjectId: targetId,
      };
    }
    if (fnName === "nexora_dev_servo" && args.length === 2) {
      const pid = unquote(args[0]!);
      const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
      return {
        node: { id: allocId(hint, "dev_srv"), kind: "hardware_op", op: "device.servo", targetObjectId: targetId, params: { periphId: pid, angle: Number(args[1]) } },
        uiObjectId: targetId,
      };
    }
    if (fnName === "nexora_dev_backlight" && args.length === 1) {
      return { node: { id: allocId(hint, "dev_bl"), kind: "hardware_op", op: "device.backlight", params: { brightness: Number(args[0]) } } };
    }
    if (fnName === "nexora_dev_sleep" && args.length === 2) {
      return { node: { id: allocId(hint, "dev_slp"), kind: "hardware_op", op: "device.sleep", params: { mode: unquote(args[0]!), wakeupMs: Number(args[1]) } } };
    }
    if (fnName === "nexora_dev_reboot" && args.length === 0) {
      return { node: { id: allocId(hint, "dev_rbt"), kind: "hardware_op", op: "device.reboot", params: {} } };
    }

    if (fnName === "nexora_net_wifi_connect" && args.length === 2) {
      return { node: { id: allocId(hint, "net_wifi"), kind: "hardware_op", op: "net.wifi_connect", params: { ssid: unquote(args[0]!), password: unquote(args[1]!) } } };
    }
    if (fnName === "nexora_net_mqtt_publish" && args.length === 3) {
      return { node: { id: allocId(hint, "net_mqttp"), kind: "hardware_op", op: "net.mqtt_publish", params: { topic: unquote(args[0]!), payload: unquote(args[1]!), qos: Number(args[2]) } } };
    }
    if (fnName === "nexora_net_mqtt_subscribe" && args.length === 2) {
      return { node: { id: allocId(hint, "net_mqtts"), kind: "hardware_op", op: "net.mqtt_subscribe", params: { topic: unquote(args[0]!), qos: Number(args[1]) } } };
    }
    if (fnName === "nexora_net_http_request" && args.length === 3) {
      return { node: { id: allocId(hint, "net_http"), kind: "hardware_op", op: "net.http_request", params: { method: unquote(args[0]!), url: unquote(args[1]!), body: unquote(args[2]!) } } };
    }
    if (fnName === "nexora_net_ws_send" && args.length === 2) {
      return { node: { id: allocId(hint, "net_ws"), kind: "hardware_op", op: "net.ws_send", params: { url: unquote(args[0]!), message: unquote(args[1]!) } } };
    }

    // 已知工程自定义函数调用
    const projFn = project.logic.functions.find((f) => f.cSymbol === fnName || f.name === fnName);
    if (projFn) {
      return {
        node: {
          id: allocId(hint, "fncall"),
          kind: "function_call",
          op: "fn.call",
          targetObjectId: projFn.id,
          params: { fnId: projFn.id, name: projFn.cSymbol, args: callMatch[2]!.trim() },
        },
        uiObjectId: projFn.id,
      };
    }
  }

  // 变量赋值: g_x = <val>; （仅匹配已知项目变量，排除复杂指针/位运算）
  const assignMatch = stmt.match(/^([a-zA-Z_]\w*)\s*=\s*([^;]+);$/);
  if (assignMatch) {
    const varId = resolveVarIdBySymbol(project, assignMatch[1]!);
    const rhs = assignMatch[2]!.trim();
    if (varId && isValidObjectId(varId, "var")) {
      // adc / sensor / gpio read
      const adcMatch = rhs.match(/^nexora_adc_read\((.*)\)$/);
      if (adcMatch) {
        const pid = unquote(adcMatch[1]!);
        const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
        return {
          node: { id: allocId(hint, "adc"), kind: "hardware_op", op: "adc.read", targetObjectId: targetId, params: { periphId: pid, targetVarId: varId } },
          uiObjectId: targetId,
        };
      }
      const sensorMatch = rhs.match(/^nexora_sensor_read\((.*)\)$/);
      if (sensorMatch) {
        const args = splitCArgs(sensorMatch[1]!);
        if (args.length === 2) {
          const pid = unquote(args[0]!);
          const targetId = isValidObjectId(pid, "periph") ? pid : undefined;
          return {
            node: { id: allocId(hint, "sensor"), kind: "hardware_op", op: "sensor.read", targetObjectId: targetId, params: { periphId: pid, metric: unquote(args[1]!), targetVarId: varId } },
            uiObjectId: targetId,
          };
        }
      }
      // 简单字面量赋值
      if (/^(?:true|false|-?\d+(?:\.\d+)?f?|".*")$/.test(rhs)) {
        return {
          node: {
            id: allocId(hint, "var_set"),
            kind: "logic_statement",
            op: "var.set",
            targetObjectId: varId,
            params: { varId, value: parseValueLiteral(rhs) },
          },
          uiObjectId: varId,
        };
      }
      // 算术表达式 (left) op (right)
      const mathMatch = rhs.match(/^\(([^()]+)\)\s*([+\-*/%])\s*\(([^()]+)\)$/);
      if (mathMatch) {
        return {
          node: {
            id: allocId(hint, "var_math"),
            kind: "logic_expression",
            op: "var.math",
            targetObjectId: varId,
            params: { varId, left: mathMatch[1]!.trim(), operator: mathMatch[2]!, right: mathMatch[3]!.trim() },
          },
          uiObjectId: varId,
        };
      }
    }
  }

  return null;
}

export type DiffHunkKind = "equal" | "graphical_only" | "code_only" | "conflict";

export interface DiffHunk {
  id: string;
  kind: DiffHunkKind;
  startLine: number;
  endLine: number;
  baseLines: string[];
  graphicalLines: string[];
  codeLines: string[];
  selectedSide?: "graphical" | "code" | "custom";
  customText?: string;
}

export interface ThreeWayDiffView {
  conflictId: string;
  filePath: string;
  baseCode: string;
  graphicalCode: string;
  codeSideCode: string;
  hunks: DiffHunk[];
  conflictHunkCount: number;
}

export interface ManualMergeChoice {
  side: "graphical" | "code" | "custom";
  customText?: string;
}

export interface SyncBaseline {
  syncedAt: string;
  graphicalHash: string;
  codeHashes: Record<string, string>;
  generatedCode: Record<string, string>;
}

/**
 * 计算三方（Base / Graphical / Code）行级对比 Hunk，供冲突比较视图与手动合并使用。
 */
export function computeThreeWayDiff(
  baseCode: string,
  graphicalCode: string,
  codeSideCode: string,
  filePath: string,
  conflictId: string
): ThreeWayDiffView {
  const baseLines = baseCode.length === 0 ? [] : baseCode.split("\n");
  const gLines = graphicalCode.length === 0 ? [] : graphicalCode.split("\n");
  const cLines = codeSideCode.length === 0 ? [] : codeSideCode.split("\n");
  const maxLen = Math.max(baseLines.length, gLines.length, cLines.length);

  const rawLineKinds: Array<{
    kind: DiffHunkKind;
    base?: string;
    g?: string;
    c?: string;
    line: number;
  }> = [];

  for (let i = 0; i < maxLen; i++) {
    const b = baseLines[i];
    const g = gLines[i];
    const c = cLines[i];
    let kind: DiffHunkKind;
    if (g === c) {
      kind = "equal";
    } else if (g === b && c !== b) {
      kind = "code_only";
    } else if (c === b && g !== b) {
      kind = "graphical_only";
    } else {
      kind = "conflict";
    }
    rawLineKinds.push({ kind, base: b, g, c, line: i + 1 });
  }

  const hunks: DiffHunk[] = [];
  let idx = 0;
  for (const item of rawLineKinds) {
    const prev = hunks[hunks.length - 1];
    if (prev && prev.kind === item.kind) {
      prev.endLine = item.line;
      if (item.base !== undefined) prev.baseLines.push(item.base);
      if (item.g !== undefined) prev.graphicalLines.push(item.g);
      if (item.c !== undefined) prev.codeLines.push(item.c);
    } else {
      idx += 1;
      hunks.push({
        id: `hunk_${idx}`,
        kind: item.kind,
        startLine: item.line,
        endLine: item.line,
        baseLines: item.base !== undefined ? [item.base] : [],
        graphicalLines: item.g !== undefined ? [item.g] : [],
        codeLines: item.c !== undefined ? [item.c] : [],
      });
    }
  }

  return {
    conflictId,
    filePath,
    baseCode,
    graphicalCode,
    codeSideCode,
    hunks,
    conflictHunkCount: hunks.filter((h) => h.kind === "conflict").length,
  };
}

/**
 * 按逐 hunk 选择（保留图形化 / 保留代码 / 自定义文本）生成手动合并结果。
 */
export function applyManualMerge(
  diff: ThreeWayDiffView,
  choices: Record<string, ManualMergeChoice>
): string {
  const outLines: string[] = [];
  for (const hunk of diff.hunks) {
    if (hunk.kind === "equal") {
      outLines.push(...hunk.graphicalLines);
      continue;
    }
    if (hunk.kind === "graphical_only") {
      const choice = choices[hunk.id];
      if (choice?.side === "code") {
        outLines.push(...hunk.codeLines);
      } else if (choice?.side === "custom" && choice.customText !== undefined) {
        outLines.push(...choice.customText.split("\n"));
      } else {
        outLines.push(...hunk.graphicalLines);
      }
      continue;
    }
    if (hunk.kind === "code_only") {
      const choice = choices[hunk.id];
      if (choice?.side === "graphical") {
        outLines.push(...hunk.graphicalLines);
      } else if (choice?.side === "custom" && choice.customText !== undefined) {
        outLines.push(...choice.customText.split("\n"));
      } else {
        outLines.push(...hunk.codeLines);
      }
      continue;
    }
    // conflict hunk
    const choice = choices[hunk.id];
    if (choice?.side === "code") {
      outLines.push(...hunk.codeLines);
    } else if (choice?.side === "custom" && choice.customText !== undefined) {
      outLines.push(...choice.customText.split("\n"));
    } else {
      // 默认或选择 graphical 时保留图形化侧
      outLines.push(...hunk.graphicalLines);
    }
  }
  return outLines.join("\n");
}

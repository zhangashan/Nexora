import type { CodeEditorDocument } from "@nexora/core-model";

export interface SearchOptions {
  caseSensitive?: boolean;
  useRegex?: boolean;
}

export interface SearchMatch {
  filePath: string;
  line: number;
  column: number;
  length: number;
  matchedText: string;
  linePreview: string;
}

export interface ReplaceDocumentResult {
  filePath: string;
  replacedCount: number;
  content: string;
  blocked: boolean;
  reason?: string;
}

export interface ReplaceAcrossResult {
  results: ReplaceDocumentResult[];
  totalReplaced: number;
  skippedReadOnlyFiles: string[];
}

function buildSearchRegex(query: string, options: SearchOptions): RegExp {
  const flags = options.caseSensitive ? "g" : "gi";
  if (options.useRegex) {
    return new RegExp(query, flags);
  }
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, flags);
}

export function searchInDocument(
  doc: CodeEditorDocument,
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  if (!query) return [];
  const regex = buildSearchRegex(query, options);
  const lines = doc.content.split("\n");
  const matches: SearchMatch[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!;
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(lineText)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      matches.push({
        filePath: doc.filePath,
        line: i + 1,
        column: m.index + 1,
        length: m[0].length,
        matchedText: m[0],
        linePreview: lineText.trim(),
      });
    }
  }
  return matches;
}

export function searchAcrossDocuments(
  docs: CodeEditorDocument[],
  query: string,
  options: SearchOptions = {}
): SearchMatch[] {
  const all: SearchMatch[] = [];
  for (const doc of docs) {
    all.push(...searchInDocument(doc, query, options));
  }
  return all;
}

export function replaceInDocument(
  doc: CodeEditorDocument,
  query: string,
  replacement: string,
  options: SearchOptions & { replaceAll?: boolean } = {}
): ReplaceDocumentResult {
  if (doc.readOnly || doc.zone === "framework") {
    return {
      filePath: doc.filePath,
      replacedCount: 0,
      content: doc.content,
      blocked: true,
      reason: `只读文件 "${doc.filePath}" (${doc.zone}) 不允许替换修改`,
    };
  }
  if (!query) {
    return { filePath: doc.filePath, replacedCount: 0, content: doc.content, blocked: false };
  }

  const baseRegex = buildSearchRegex(query, options);
  if (options.replaceAll === false) {
    const singleFlags = options.caseSensitive ? "" : "i";
    const singleRegex = new RegExp(baseRegex.source, singleFlags);
    let count = 0;
    const next = doc.content.replace(singleRegex, () => {
      count += 1;
      return replacement;
    });
    return { filePath: doc.filePath, replacedCount: count, content: next, blocked: false };
  }

  let count = 0;
  const next = doc.content.replace(baseRegex, () => {
    count += 1;
    return replacement;
  });
  return { filePath: doc.filePath, replacedCount: count, content: next, blocked: false };
}

export function replaceAcrossDocuments(
  docs: CodeEditorDocument[],
  query: string,
  replacement: string,
  options: SearchOptions = {}
): ReplaceAcrossResult {
  const results: ReplaceDocumentResult[] = [];
  const skippedReadOnlyFiles: string[] = [];
  let totalReplaced = 0;

  for (const doc of docs) {
    const res = replaceInDocument(doc, query, replacement, { ...options, replaceAll: true });
    results.push(res);
    if (res.blocked) {
      skippedReadOnlyFiles.push(doc.filePath);
    } else {
      totalReplaced += res.replacedCount;
    }
  }

  return { results, totalReplaced, skippedReadOnlyFiles };
}

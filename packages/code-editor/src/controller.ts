import type {
  CodeEditorController,
  CodeEditorDocument,
  ProjectDiagnostic,
} from "@nexora/core-model";
import { getBreadcrumbs, getZoneBadge } from "./file-tree.js";
import { formatCCode } from "./language.js";

export interface EditorTabState {
  filePath: string;
  title: string;
  zone: CodeEditorDocument["zone"];
  readOnly: boolean;
  dirty: boolean;
  breadcrumbs: string[];
}

export interface RevealTarget {
  filePath: string;
  line: number;
  column: number;
}

export interface UpdateContentResult {
  ok: boolean;
  reason?: string;
}

export class DefaultCodeEditorController implements CodeEditorController {
  private documents = new Map<string, CodeEditorDocument>();
  private savedSnapshots = new Map<string, string>();
  private openTabOrder: string[] = [];
  private activeFilePath: string | null = null;
  private diagnosticsMap = new Map<string, ProjectDiagnostic[]>();
  private lastReveal: RevealTarget | null = null;

  openDocument(doc: CodeEditorDocument): void {
    const normalized: CodeEditorDocument = {
      ...doc,
      readOnly: doc.readOnly || doc.zone === "framework",
    };
    const isNew = !this.documents.has(normalized.filePath);
    this.documents.set(normalized.filePath, normalized);
    if (isNew) {
      this.savedSnapshots.set(normalized.filePath, normalized.content);
    }
    if (!this.openTabOrder.includes(normalized.filePath)) {
      this.openTabOrder.push(normalized.filePath);
    }
    this.activeFilePath = normalized.filePath;
  }

  getActiveDocument(): CodeEditorDocument | null {
    if (!this.activeFilePath) return null;
    return this.documents.get(this.activeFilePath) ?? null;
  }

  getDocument(filePath: string): CodeEditorDocument | null {
    return this.documents.get(filePath) ?? null;
  }

  listDocuments(): CodeEditorDocument[] {
    return Array.from(this.documents.values());
  }

  getOpenTabs(): EditorTabState[] {
    return this.openTabOrder
      .map((fp) => this.documents.get(fp))
      .filter((d): d is CodeEditorDocument => Boolean(d))
      .map((doc) => ({
        filePath: doc.filePath,
        title: doc.filePath.split("/").pop() ?? doc.filePath,
        zone: doc.zone,
        readOnly: doc.readOnly || doc.zone === "framework",
        dirty: this.isDirty(doc.filePath),
        breadcrumbs: getBreadcrumbs(doc.filePath),
      }));
  }

  switchTab(filePath: string): boolean {
    if (!this.documents.has(filePath)) return false;
    if (!this.openTabOrder.includes(filePath)) {
      this.openTabOrder.push(filePath);
    }
    this.activeFilePath = filePath;
    return true;
  }

  closeTab(filePath: string): boolean {
    const idx = this.openTabOrder.indexOf(filePath);
    if (idx === -1) return false;
    this.openTabOrder.splice(idx, 1);
    if (this.activeFilePath === filePath) {
      this.activeFilePath = this.openTabOrder[Math.max(0, idx - 1)] ?? null;
    }
    return true;
  }

  isDirty(filePath: string): boolean {
    const doc = this.documents.get(filePath);
    if (!doc) return false;
    return doc.content !== this.savedSnapshots.get(filePath);
  }

  markSaved(filePath: string): void {
    const doc = this.documents.get(filePath);
    if (doc) {
      this.savedSnapshots.set(filePath, doc.content);
    }
  }

  updateDocumentContent(filePath: string, nextContent: string): UpdateContentResult {
    const doc = this.documents.get(filePath);
    if (!doc) {
      return { ok: false, reason: `文档 "${filePath}" 未打开` };
    }
    if (doc.readOnly || doc.zone === "framework") {
      const { readOnlyReason } = getZoneBadge(doc.zone);
      return {
        ok: false,
        reason: readOnlyReason ?? `文档 "${filePath}" 为只读状态，禁止编辑`,
      };
    }
    doc.content = nextContent;
    return { ok: true };
  }

  formatActiveDocument(indentSize = 2): UpdateContentResult {
    const doc = this.getActiveDocument();
    if (!doc) return { ok: false, reason: "当前没有活动文档" };
    if (doc.language !== "c" && doc.language !== "cpp") {
      return { ok: false, reason: `当前语言 ${doc.language} 不支持 C/C++ 格式化` };
    }
    return this.updateDocumentContent(doc.filePath, formatCCode(doc.content, indentSize));
  }

  revealLine(filePath: string, line: number, column = 1): void {
    if (this.documents.has(filePath)) {
      this.switchTab(filePath);
    }
    this.lastReveal = {
      filePath,
      line: Math.max(1, line),
      column: Math.max(1, column),
    };
  }

  getLastReveal(): RevealTarget | null {
    return this.lastReveal;
  }

  setDiagnostics(filePath: string, diagnostics: ProjectDiagnostic[]): void {
    this.diagnosticsMap.set(filePath, [...diagnostics]);
  }

  getDiagnostics(filePath: string): ProjectDiagnostic[] {
    return this.diagnosticsMap.get(filePath) ?? [];
  }

  getAllDiagnostics(): Array<{ filePath: string; diagnostic: ProjectDiagnostic }> {
    const list: Array<{ filePath: string; diagnostic: ProjectDiagnostic }> = [];
    for (const [filePath, diags] of this.diagnosticsMap.entries()) {
      for (const diagnostic of diags) {
        list.push({ filePath, diagnostic });
      }
    }
    return list;
  }
}

export function createCodeEditorController(): DefaultCodeEditorController {
  return new DefaultCodeEditorController();
}

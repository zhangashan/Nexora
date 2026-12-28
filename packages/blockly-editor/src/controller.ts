import {
  type BlocklyEditorController,
  type BlocklyWorkspaceState,
  type NexoraProject,
} from "@nexora/core-model";
import {
  syncUiEventsToWorkspace,
  type WorkspaceBlockNode,
  type WorkspaceJsonRoot,
} from "./linkers.js";
import { createDefaultFieldsForBlock } from "./toolbox.js";

function cloneWorkspace(ws: BlocklyWorkspaceState): BlocklyWorkspaceState {
  return structuredClone(ws);
}

export class DefaultBlocklyEditorController implements BlocklyEditorController {
  private project: NexoraProject | null = null;
  private workspace: BlocklyWorkspaceState = {
    version: "1.0.0",
    workspace: { blocks: { languageVersion: 0, blocks: [] } },
  };
  private listeners = new Set<(state: BlocklyWorkspaceState) => void>();
  private undoStack: BlocklyWorkspaceState[] = [];
  private redoStack: BlocklyWorkspaceState[] = [];
  private focusedBlockId: string | null = null;
  private zoom = 1;
  private blockSeq = 1;

  loadFromProject(project: NexoraProject): void {
    this.project = project;
    syncUiEventsToWorkspace(project);
    this.workspace = cloneWorkspace(project.logic.blockly);
    this.undoStack = [];
    this.redoStack = [];
    this.focusedBlockId = null;
  }

  serializeWorkspace(): BlocklyWorkspaceState {
    return cloneWorkspace(this.workspace);
  }

  focusEventEntry(eventId: string): void {
    const topBlocks = this.getTopBlocks();
    const evt = this.project?.logic.events.find((e) => e.id === eventId);
    const targetBlock = topBlocks.find(
      (b) =>
        b.id === evt?.blocklyEntryBlockId ||
        b.id === eventId ||
        (evt?.sourceId &&
          b.type === "nexora_on_widget_event" &&
          b.fields?.WIDGET_ID === evt.sourceId &&
          b.fields?.EVENT_TYPE === evt.eventType)
    );
    this.focusedBlockId = targetBlock?.id ?? null;
  }

  onWorkspaceChanged(listener: (state: BlocklyWorkspaceState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getFocusedBlockId(): string | null {
    return this.focusedBlockId;
  }

  getZoom(): number {
    return this.zoom;
  }

  setZoom(nextZoom: number): void {
    this.zoom = Math.min(2, Math.max(0.5, Number(nextZoom.toFixed(2))));
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.redoStack.push(cloneWorkspace(this.workspace));
    this.workspace = prev;
    this.syncToProjectAndEmit();
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.pop();
    if (!next) return false;
    this.undoStack.push(cloneWorkspace(this.workspace));
    this.workspace = next;
    this.syncToProjectAndEmit();
    return true;
  }

  getTopBlocks(): WorkspaceBlockNode[] {
    const root = this.workspace.workspace as WorkspaceJsonRoot;
    if (!root.blocks) {
      root.blocks = { languageVersion: 0, blocks: [] };
    }
    if (!root.blocks.blocks) {
      root.blocks.blocks = [];
    }
    return root.blocks.blocks;
  }

  private pushUndoSnapshot(): void {
    this.undoStack.push(cloneWorkspace(this.workspace));
    if (this.undoStack.length > 50) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  private syncToProjectAndEmit(): void {
    const snapshot = cloneWorkspace(this.workspace);
    if (this.project) {
      this.project.logic.blockly = snapshot;
    }
    for (const listener of this.listeners) {
      listener(cloneWorkspace(snapshot));
    }
  }

  private generateBlockId(type: string): string {
    const slug = type.replace(/^nexora_/, "");
    return `blk_${slug}_${Date.now().toString(36)}_${this.blockSeq++}`;
  }

  private findBlockById(id: string): WorkspaceBlockNode | null {
    const search = (node?: WorkspaceBlockNode): WorkspaceBlockNode | null => {
      if (!node) return null;
      if (node.id === id) return node;
      if (node.inputs) {
        for (const inp of Object.values(node.inputs)) {
          const found = search(inp.block);
          if (found) return found;
        }
      }
      return search(node.next?.block);
    };
    for (const top of this.getTopBlocks()) {
      const found = search(top);
      if (found) return found;
    }
    return null;
  }

  addTopBlock(
    type: string,
    fields?: Record<string, string | number | boolean>,
    position?: { x: number; y: number }
  ): WorkspaceBlockNode {
    this.pushUndoSnapshot();
    const topBlocks = this.getTopBlocks();
    const block: WorkspaceBlockNode = {
      type,
      id: this.generateBlockId(type),
      x: position?.x ?? 40,
      y: position?.y ?? 40 + topBlocks.length * 160,
      fields: {
        ...createDefaultFieldsForBlock(type),
        ...(fields ?? {}),
      },
    };
    topBlocks.push(block);
    this.focusedBlockId = block.id;
    this.syncToProjectAndEmit();
    return block;
  }

  insertBlockAfter(
    targetBlockId: string,
    type: string,
    fields?: Record<string, string | number | boolean>
  ): WorkspaceBlockNode | null {
    const target = this.findBlockById(targetBlockId);
    if (!target) return null;
    this.pushUndoSnapshot();
    const refreshedTarget = this.findBlockById(targetBlockId)!;
    const newBlock: WorkspaceBlockNode = {
      type,
      id: this.generateBlockId(type),
      fields: {
        ...createDefaultFieldsForBlock(type),
        ...(fields ?? {}),
      },
      ...(refreshedTarget.next ? { next: refreshedTarget.next } : {}),
    };
    refreshedTarget.next = { block: newBlock };
    this.focusedBlockId = newBlock.id;
    this.syncToProjectAndEmit();
    return newBlock;
  }

  nestBlockInInput(
    parentBlockId: string,
    inputName: string,
    type: string,
    fields?: Record<string, string | number | boolean>
  ): WorkspaceBlockNode | null {
    const parent = this.findBlockById(parentBlockId);
    if (!parent) return null;
    this.pushUndoSnapshot();
    const refreshedParent = this.findBlockById(parentBlockId)!;
    const existing = refreshedParent.inputs?.[inputName]?.block;
    const newBlock: WorkspaceBlockNode = {
      type,
      id: this.generateBlockId(type),
      fields: {
        ...createDefaultFieldsForBlock(type),
        ...(fields ?? {}),
      },
      ...(existing ? { next: { block: existing } } : {}),
    };
    refreshedParent.inputs = {
      ...(refreshedParent.inputs ?? {}),
      [inputName]: { block: newBlock },
    };
    this.focusedBlockId = newBlock.id;
    this.syncToProjectAndEmit();
    return newBlock;
  }

  updateBlockFields(
    blockId: string,
    patch: Record<string, string | number | boolean>
  ): boolean {
    if (!this.findBlockById(blockId)) return false;
    this.pushUndoSnapshot();
    const block = this.findBlockById(blockId)!;
    block.fields = { ...(block.fields ?? {}), ...patch };
    this.syncToProjectAndEmit();
    return true;
  }

  moveBlock(blockId: string, x: number, y: number): boolean {
    const top = this.getTopBlocks().find((b) => b.id === blockId);
    if (!top) return false;
    this.pushUndoSnapshot();
    const refreshed = this.getTopBlocks().find((b) => b.id === blockId)!;
    refreshed.x = x;
    refreshed.y = y;
    this.syncToProjectAndEmit();
    return true;
  }

  deleteBlock(blockId: string): boolean {
    if (!this.findBlockById(blockId)) return false;
    this.pushUndoSnapshot();
    const topBlocks = this.getTopBlocks();
    const topIdx = topBlocks.findIndex((b) => b.id === blockId);
    if (topIdx >= 0) {
      topBlocks.splice(topIdx, 1);
      if (this.focusedBlockId === blockId) this.focusedBlockId = null;
      this.syncToProjectAndEmit();
      return true;
    }

    const unlink = (node?: WorkspaceBlockNode): boolean => {
      if (!node) return false;
      if (node.next?.block?.id === blockId) {
        const after = node.next.block.next;
        if (after) node.next = after;
        else delete node.next;
        return true;
      }
      if (node.inputs) {
        for (const [key, inp] of Object.entries(node.inputs)) {
          if (inp.block?.id === blockId) {
            const after = inp.block.next?.block;
            if (after) node.inputs[key] = { block: after };
            else delete node.inputs[key];
            return true;
          }
          if (unlink(inp.block)) return true;
        }
      }
      return unlink(node.next?.block);
    };

    for (const top of topBlocks) {
      if (unlink(top)) {
        if (this.focusedBlockId === blockId) this.focusedBlockId = null;
        this.syncToProjectAndEmit();
        return true;
      }
    }
    return false;
  }
}

export function createBlocklyEditorController(): DefaultBlocklyEditorController {
  return new DefaultBlocklyEditorController();
}

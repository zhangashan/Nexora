import type { BlocksIrConverter, Diagnostic } from "@nexora/contracts";

const todo: Diagnostic = { code: "NOT_IMPLEMENTED", severity: "error", message: "blocks-ir 尚未实现" };

/** 占位：未实现时明确失败。 */
export const blocksIr: BlocksIrConverter = {
  toIr: (project) => ({ ok: false, ir: project.logic.ir, diagnostics: [todo] }),
  toBlocks: (_ir, project) => ({ ok: false, vmProject: project.logic.blocks.vmProject, diagnostics: [todo] }),
};

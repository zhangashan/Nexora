import type { ProjectPatchV2 } from "../../../contracts/src/index.js";
import type { AiProjectSnapshot, AiToolInterfaces } from "./dispatcher.js";

/** 测试与演示用的内存接口实现：记录调用，不依赖其他团队模块。 */
export interface MockAiToolInterfaces extends AiToolInterfaces {
  calls: string[];
  undoCount: number;
  redoCount: number;
  snapshot: AiProjectSnapshot;
}

export function createMockToolInterfaces(project: unknown, extra: Partial<AiToolInterfaces> = {}): MockAiToolInterfaces {
  const snapshot: AiProjectSnapshot = { project: JSON.parse(JSON.stringify(project)), activePageId: null, selectedWidgetIds: [] };
  const mock: MockAiToolInterfaces = {
    calls: [],
    undoCount: 0,
    redoCount: 0,
    snapshot,
    readProject: () => {
      mock.calls.push("readProject");
      return snapshot;
    },
    dryRunPatch: (patch: ProjectPatchV2) => {
      mock.calls.push("dryRunPatch");
      return { ok: Array.isArray(patch.actions) && patch.actions.length > 0, errors: [] };
    },
    undo: () => {
      mock.calls.push("undo");
      mock.undoCount += 1;
    },
    redo: () => {
      mock.calls.push("redo");
      mock.redoCount += 1;
    },
    compile: async (req) => {
      mock.calls.push("compile");
      return { jobId: `job_mock_${req.mode ?? "debug"}` };
    },
    readBuildDiagnostics: async () => {
      mock.calls.push("readBuildDiagnostics");
      return { diagnostics: [{ code: "MOCK", severity: "error", message: "main/ui.c:12: error: 'foo' undeclared" }], logTail: ["[mock] build failed"] };
    },
    readSerialLog: async (req) => {
      mock.calls.push("readSerialLog");
      return { lines: ["[mock] boot", "[mock] ui ready"].slice(0, req.maxLines ?? 100) };
    },
    createEventScript: async (req) => {
      mock.calls.push("createEventScript");
      const rootId = `evt_${req.sourceId}_${req.eventType}`;
      return { rootId, blocks: { [rootId]: { opcode: "nxevent_whenWidgetEvent", next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true } } };
    },
    ...extra,
  };
  return mock;
}

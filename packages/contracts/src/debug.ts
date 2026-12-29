import type { DebugSessionState, VariableId, VariableValue, WidgetId } from "@nexora/core-model";
import type { NexoraProjectV2 } from "./model.js";

export type DebugSyncRequest =
  | { kind: "widget"; widgetId: WidgetId; property: string; value: VariableValue }
  | { kind: "variable"; variableId: VariableId; value: VariableValue }
  | { kind: "mode"; mode: DebugSessionState["syncMode"] };

export interface JtagService {
  start(req: { port?: string }): Promise<{ running: boolean }>;
  stop(): Promise<void>;
  halt(): Promise<void>;
  resume(): Promise<void>;
  step(): Promise<void>;
}

export interface DebugHostService {
  connect(req: { port: string; project: NexoraProjectV2 }): Promise<DebugSessionState>;
  disconnect(): Promise<void>;
  sync(req: DebugSyncRequest): Promise<void>;
  watch(req: { variableIds: VariableId[] }): Promise<void>;
  jtag: JtagService;
}

export type DebugEvent = { timestamp: number } & (
  | { kind: "session"; state: DebugSessionState }
  | { kind: "variable"; variableId: VariableId; value: VariableValue }
  | { kind: "touch"; widgetId: WidgetId; eventType: string; value?: number }
  | { kind: "log"; level: "info" | "warn" | "error"; message: string }
);

export interface DebugEvents {
  "debug.event": DebugEvent;
}

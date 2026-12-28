import type { VariableId, WidgetId } from "@nexora/core-model";
import type { CrashReportPayload, MemoryStatsPayload } from "./protocol.js";

export interface WatchedVariableSnapshot {
  variableId: VariableId;
  value: unknown;
  updatedAtMs: number;
  deviceTimestampMs: number;
}

export interface WidgetRuntimeSnapshot {
  widgetId: WidgetId;
  visible: boolean;
  enabled: boolean;
  pressed: boolean;
  properties: Record<string, unknown>;
  updatedAtMs: number;
}

export interface TaskRuntimeInfo {
  name: string;
  state: "running" | "ready" | "blocked" | "suspended" | "deleted";
  priority: number;
  stackHighWaterMarkBytes: number;
  coreId?: number;
}

export interface TimerRuntimeInfo {
  id: string;
  periodMs: number;
  active: boolean;
  repeatCount: number;
}

export interface RuntimeLogEntry {
  timestampMs: number;
  level: "DEBUG" | "INFO" | "WARN" | "ERROR";
  tag: string;
  message: string;
}

export interface DecodedCrashReport extends CrashReportPayload {
  resetReasonLabel: string;
  receivedAtMs: number;
}

export const ESP32_RESET_REASON_LABELS: Record<number, string> = {
  0: "ESP_RST_UNKNOWN (未知重启原因)",
  1: "ESP_RST_POWERON (上电复位)",
  2: "ESP_RST_EXT (外部引脚复位)",
  3: "ESP_RST_SW (软件调用 esp_restart)",
  4: "ESP_RST_PANIC (异常/崩溃 Panic 复位)",
  5: "ESP_RST_INT_WDT (中断看门狗超时)",
  6: "ESP_RST_TASK_WDT (任务看门狗超时)",
  7: "ESP_RST_WDT (其他看门狗复位)",
  8: "ESP_RST_DEEPSLEEP (深度睡眠唤醒)",
  9: "ESP_RST_BROWNOUT (欠压保护复位)",
  10: "ESP_RST_SDIO (SDIO 复位)",
  11: "ESP_RST_USB (USB 外设复位)",
  12: "ESP_RST_JTAG (JTAG 调试复位)",
};

export function describeResetReason(code: number): string {
  return ESP32_RESET_REASON_LABELS[code] ?? `ESP_RST_CODE_${code}`;
}

export interface RuntimeDiagnosticsSnapshot {
  variables: WatchedVariableSnapshot[];
  widgets: WidgetRuntimeSnapshot[];
  tasks: TaskRuntimeInfo[];
  timers: TimerRuntimeInfo[];
  memory: MemoryStatsPayload | null;
  resetReasonLabel: string;
  crashes: DecodedCrashReport[];
  logs: RuntimeLogEntry[];
}

/**
 * 应用层运行诊断状态仓库：
 * 聚合变量监视、UI 控件运行时状态、FreeRTOS 任务/LVGL 定时器、堆/PSRAM/Flash 统计与崩溃/重启原因。
 */
export class RuntimeDiagnosticsStore {
  private readonly variables = new Map<VariableId, WatchedVariableSnapshot>();
  private readonly widgets = new Map<WidgetId, WidgetRuntimeSnapshot>();
  private tasks: TaskRuntimeInfo[] = [];
  private timers: TimerRuntimeInfo[] = [];
  private memory: MemoryStatsPayload | null = null;
  private crashes: DecodedCrashReport[] = [];
  private logs: RuntimeLogEntry[] = [];
  private readonly listeners = new Set<(snap: RuntimeDiagnosticsSnapshot) => void>();

  recordVariable(variableId: VariableId, value: unknown, deviceTimestampMs: number): void {
    this.variables.set(variableId, {
      variableId,
      value,
      deviceTimestampMs,
      updatedAtMs: Date.now(),
    });
    this.emit();
  }

  recordWidgetState(
    widgetId: WidgetId,
    patch: Partial<Omit<WidgetRuntimeSnapshot, "widgetId" | "updatedAtMs">>
  ): void {
    const existing = this.widgets.get(widgetId);
    this.widgets.set(widgetId, {
      widgetId,
      visible: patch.visible ?? existing?.visible ?? true,
      enabled: patch.enabled ?? existing?.enabled ?? true,
      pressed: patch.pressed ?? existing?.pressed ?? false,
      properties: { ...(existing?.properties ?? {}), ...(patch.properties ?? {}) },
      updatedAtMs: Date.now(),
    });
    this.emit();
  }

  updateTasksAndTimers(tasks: TaskRuntimeInfo[], timers: TimerRuntimeInfo[]): void {
    this.tasks = tasks.map((t) => ({ ...t }));
    this.timers = timers.map((t) => ({ ...t }));
    this.emit();
  }

  recordMemoryStats(stats: MemoryStatsPayload): void {
    this.memory = { ...stats };
    this.emit();
  }

  recordCrash(crash: CrashReportPayload): void {
    this.crashes.push({
      ...crash,
      resetReasonLabel: describeResetReason(crash.resetReason),
      receivedAtMs: Date.now(),
    });
    if (this.crashes.length > 50) {
      this.crashes.shift();
    }
    this.emit();
  }

  recordLog(entry: Omit<RuntimeLogEntry, "timestampMs"> & { timestampMs?: number }): void {
    this.logs.push({
      timestampMs: entry.timestampMs ?? Date.now(),
      level: entry.level,
      tag: entry.tag,
      message: entry.message,
    });
    if (this.logs.length > 500) {
      this.logs.shift();
    }
    this.emit();
  }

  getSnapshot(): RuntimeDiagnosticsSnapshot {
    return {
      variables: [...this.variables.values()],
      widgets: [...this.widgets.values()],
      tasks: this.tasks.map((t) => ({ ...t })),
      timers: this.timers.map((t) => ({ ...t })),
      memory: this.memory ? { ...this.memory } : null,
      resetReasonLabel: this.memory ? describeResetReason(this.memory.resetReason) : "未采集",
      crashes: this.crashes.map((c) => ({ ...c })),
      logs: this.logs.map((l) => ({ ...l })),
    };
  }

  clear(): void {
    this.variables.clear();
    this.widgets.clear();
    this.tasks = [];
    this.timers = [];
    this.memory = null;
    this.crashes = [];
    this.logs = [];
    this.emit();
  }

  onChanged(listener: (snap: RuntimeDiagnosticsSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}

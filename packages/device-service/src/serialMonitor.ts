import type { DeviceService } from "@nexora/core-model";

export type SerialDisplayMode = "ascii" | "hex";
export type SerialLineEnding = "" | "\n" | "\r\n" | "\r";
export type SerialLogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR" | "RAW";
export type SerialLogDirection = "rx" | "tx" | "system";
export type SerialExportFormat = "txt" | "csv" | "json";

export interface SerialMonitorEntry {
  id: number;
  timestampMs: number;
  direction: SerialLogDirection;
  level: SerialLogLevel;
  text: string;
  rawBytes: Uint8Array;
  hex: string;
}

export interface SerialMonitorFilter {
  levels?: SerialLogLevel[];
  keyword?: string;
  caseSensitive?: boolean;
  useRegex?: boolean;
  direction?: SerialLogDirection | "all";
}

export interface SerialMonitorState {
  port: string | null;
  baudRate: number;
  connected: boolean;
  displayMode: SerialDisplayMode;
  showTimestamps: boolean;
  autoScroll: boolean;
  lineEnding: SerialLineEnding;
  maxEntries: number;
}

export function bytesToHex(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i++) {
    parts.push(bytes[i].toString(16).toUpperCase().padStart(2, "0"));
  }
  return parts.join(" ");
}

export function parseHexString(input: string): Uint8Array {
  const cleaned = input.replace(/0x/gi, "").replace(/[\s,:-]+/g, "");
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }
  if (cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
    throw new Error(`无效的 HEX 字节流: "${input}"`);
  }
  const out = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * 解析 ESP-IDF 标准日志级别（E/W/I/D (timestamp)）及通用日志前缀。
 */
export function detectLogLevel(line: string): SerialLogLevel {
  const trimmed = line.trim();
  if (/^E\s*\(\d+\)/.test(trimmed) || /\b(ERROR|FATAL|PANIC|Guru Meditation)\b/i.test(trimmed)) {
    return "ERROR";
  }
  if (/^W\s*\(\d+\)/.test(trimmed) || /\b(WARN|WARNING)\b/i.test(trimmed)) {
    return "WARN";
  }
  if (/^I\s*\(\d+\)/.test(trimmed) || /\bINFO\b/i.test(trimmed)) {
    return "INFO";
  }
  if (/^D\s*\(\d+\)/.test(trimmed) || /^V\s*\(\d+\)/.test(trimmed) || /\b(DEBUG|TRACE)\b/i.test(trimmed)) {
    return "DEBUG";
  }
  return "RAW";
}

export function formatTimestamp(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

/**
 * 串口监视器核心服务：支持 ASCII/HEX 双模式、波特率配置、时间戳、自动滚动、
 * 日志级别解析与筛选、关键字搜索与 TXT/CSV/JSON 导出。
 */
export class SerialMonitorService {
  private readonly deviceService: DeviceService;
  private state: SerialMonitorState;
  private entries: SerialMonitorEntry[] = [];
  private nextEntryId = 1;
  private lineBuffer = "";
  private offData: (() => void) | null = null;
  private readonly entryListeners = new Set<(entry: SerialMonitorEntry) => void>();
  private readonly stateListeners = new Set<(state: SerialMonitorState) => void>();
  private readonly decoder = new TextDecoder();
  private readonly encoder = new TextEncoder();

  constructor(
    deviceService: DeviceService,
    initial?: Partial<Omit<SerialMonitorState, "connected">>
  ) {
    this.deviceService = deviceService;
    this.state = {
      port: initial?.port ?? null,
      baudRate: initial?.baudRate ?? 115200,
      connected: false,
      displayMode: initial?.displayMode ?? "ascii",
      showTimestamps: initial?.showTimestamps ?? true,
      autoScroll: initial?.autoScroll ?? true,
      lineEnding: initial?.lineEnding ?? "\r\n",
      maxEntries: initial?.maxEntries ?? 2000,
    };
  }

  getState(): SerialMonitorState {
    return { ...this.state };
  }

  updateConfig(patch: Partial<Pick<SerialMonitorState, "displayMode" | "showTimestamps" | "autoScroll" | "lineEnding" | "baudRate" | "maxEntries">>): void {
    this.state = { ...this.state, ...patch };
    if (this.entries.length > this.state.maxEntries) {
      this.entries = this.entries.slice(-this.state.maxEntries);
    }
    this.emitState();
  }

  async connect(port: string, baudRate = this.state.baudRate): Promise<void> {
    if (this.state.connected && this.state.port) {
      await this.disconnect();
    }
    await this.deviceService.acquirePort(port, "monitor", baudRate);
    this.state = { ...this.state, port, baudRate, connected: true };
    this.lineBuffer = "";
    this.offData = this.deviceService.onData(port, (chunk) => {
      this.ingestRx(chunk);
    });
    this.appendSystemMessage(`已连接串口 ${port} @ ${baudRate} bps`);
    this.emitState();
  }

  async disconnect(): Promise<void> {
    const port = this.state.port;
    this.flushLineBuffer();
    this.offData?.();
    this.offData = null;
    if (port && this.state.connected) {
      await this.deviceService.releasePort(port, "monitor");
    }
    this.state = { ...this.state, connected: false };
    if (port) {
      this.appendSystemMessage(`已断开串口 ${port}`);
    }
    this.emitState();
  }

  async sendText(text: string, lineEnding: SerialLineEnding = this.state.lineEnding): Promise<void> {
    if (!this.state.connected || !this.state.port) {
      throw new Error("串口监视器尚未连接");
    }
    const full = text + lineEnding;
    const bytes = this.encoder.encode(full);
    await this.deviceService.writeBytes(this.state.port, "monitor", bytes);
    this.pushEntry({
      direction: "tx",
      level: "RAW",
      text,
      rawBytes: bytes,
    });
  }

  async sendHex(hexInput: string): Promise<void> {
    if (!this.state.connected || !this.state.port) {
      throw new Error("串口监视器尚未连接");
    }
    const bytes = parseHexString(hexInput);
    await this.deviceService.writeBytes(this.state.port, "monitor", bytes);
    this.pushEntry({
      direction: "tx",
      level: "RAW",
      text: bytesToHex(bytes),
      rawBytes: bytes,
    });
  }

  /** 将接收到的字节流按显示模式解析为日志条目 */
  ingestRx(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;

    if (this.state.displayMode === "hex") {
      this.pushEntry({
        direction: "rx",
        level: "RAW",
        text: bytesToHex(chunk),
        rawBytes: new Uint8Array(chunk),
      });
      return;
    }

    const decoded = this.decoder.decode(chunk, { stream: true });
    this.lineBuffer += decoded;
    const lines = this.lineBuffer.split(/\r?\n/);
    this.lineBuffer = lines.pop() ?? "";

    for (const line of lines) {
      const bytes = this.encoder.encode(line);
      this.pushEntry({
        direction: "rx",
        level: detectLogLevel(line),
        text: line,
        rawBytes: bytes,
      });
    }
  }

  flushLineBuffer(): void {
    if (this.lineBuffer.length === 0) return;
    const line = this.lineBuffer;
    this.lineBuffer = "";
    const bytes = this.encoder.encode(line);
    this.pushEntry({
      direction: "rx",
      level: detectLogLevel(line),
      text: line,
      rawBytes: bytes,
    });
  }

  getEntries(filter?: SerialMonitorFilter): SerialMonitorEntry[] {
    if (!filter) {
      return [...this.entries];
    }
    const allowedLevels =
      filter.levels && filter.levels.length > 0 ? new Set(filter.levels) : null;

    let regex: RegExp | null = null;
    const keyword = filter.keyword?.trim() ?? "";
    if (keyword.length > 0 && filter.useRegex) {
      regex = new RegExp(keyword, filter.caseSensitive ? "" : "i");
    }

    return this.entries.filter((entry) => {
      if (filter.direction && filter.direction !== "all" && entry.direction !== filter.direction) {
        return false;
      }
      if (allowedLevels && !allowedLevels.has(entry.level)) {
        return false;
      }
      if (keyword.length > 0) {
        const target = this.state.displayMode === "hex" ? entry.hex : entry.text;
        if (regex) {
          return regex.test(target);
        }
        if (filter.caseSensitive) {
          return target.includes(keyword);
        }
        return target.toLowerCase().includes(keyword.toLowerCase());
      }
      return true;
    });
  }

  formatEntry(entry: SerialMonitorEntry): string {
    const ts = this.state.showTimestamps ? `[${formatTimestamp(entry.timestampMs)}] ` : "";
    const dir = entry.direction.toUpperCase();
    const content = this.state.displayMode === "hex" ? entry.hex : entry.text;
    return `${ts}[${dir}][${entry.level}] ${content}`;
  }

  exportLogs(format: SerialExportFormat, filter?: SerialMonitorFilter): string {
    const rows = this.getEntries(filter);
    if (format === "json") {
      return JSON.stringify(
        rows.map((r) => ({
          id: r.id,
          timestamp: new Date(r.timestampMs).toISOString(),
          direction: r.direction,
          level: r.level,
          text: r.text,
          hex: r.hex,
        })),
        null,
        2
      );
    }
    if (format === "csv") {
      const escapeCsv = (val: string): string =>
        `"${val.replace(/"/g, '""')}"`;
      const header = "id,timestamp,direction,level,text,hex";
      const lines = rows.map((r) =>
        [
          r.id,
          escapeCsv(new Date(r.timestampMs).toISOString()),
          r.direction,
          r.level,
          escapeCsv(r.text),
          escapeCsv(r.hex),
        ].join(",")
      );
      return [header, ...lines].join("\n");
    }
    return rows.map((r) => this.formatEntry(r)).join("\n");
  }

  clear(): void {
    this.entries = [];
    this.lineBuffer = "";
  }

  onEntry(listener: (entry: SerialMonitorEntry) => void): () => void {
    this.entryListeners.add(listener);
    return () => this.entryListeners.delete(listener);
  }

  onStateChanged(listener: (state: SerialMonitorState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private appendSystemMessage(text: string): void {
    const bytes = this.encoder.encode(text);
    this.pushEntry({
      direction: "system",
      level: "INFO",
      text,
      rawBytes: bytes,
    });
  }

  private pushEntry(input: {
    direction: SerialLogDirection;
    level: SerialLogLevel;
    text: string;
    rawBytes: Uint8Array;
  }): void {
    const entry: SerialMonitorEntry = {
      id: this.nextEntryId++,
      timestampMs: Date.now(),
      direction: input.direction,
      level: input.level,
      text: input.text,
      rawBytes: input.rawBytes,
      hex: bytesToHex(input.rawBytes),
    };
    this.entries.push(entry);
    if (this.entries.length > this.state.maxEntries) {
      this.entries.shift();
    }
    for (const listener of this.entryListeners) {
      listener(entry);
    }
  }

  private emitState(): void {
    const snapshot = this.getState();
    for (const listener of this.stateListeners) {
      listener(snapshot);
    }
  }
}

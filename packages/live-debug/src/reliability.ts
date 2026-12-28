import {
  DebugErrorCode,
  DebugFrameFlags,
  DebugFrameStreamParser,
  DebugMsgType,
  NEXORA_PROTO_MAX_PAYLOAD_SIZE,
  decodeAck,
  decodeNack,
  encodeDebugFrame,
  type DebugFrame,
  type DecodedDebugFrame,
  type StreamParseErrorEvent,
} from "./protocol.js";

export interface ReliableChannelOptions {
  writeBytes: (data: Uint8Array) => Promise<void>;
  ackTimeoutMs?: number;
  maxRetries?: number;
  maxFragmentPayloadBytes?: number;
  onFrameReceived?: (frame: DecodedDebugFrame) => void;
  onParseError?: (err: StreamParseErrorEvent) => void;
}

export interface FailedCommandRecord {
  timestampMs: number;
  msgType: number;
  seq: number;
  attempts: number;
  errorCode?: number;
  reason: string;
}

export class DebugProtocolError extends Error {
  readonly code: number;
  readonly seq: number;
  readonly msgType: number;

  constructor(message: string, code: number, seq: number, msgType: number) {
    super(message);
    this.name = "DebugProtocolError";
    this.code = code;
    this.seq = seq;
    this.msgType = msgType;
  }
}

interface PendingRequest {
  seq: number;
  msgType: number;
  resolve: (frame: DecodedDebugFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 可靠二进制帧通道：
 * - 自动序号分配
 * - 超大负载自动分包发送（FRAGMENTED 标志）
 * - ACK / NACK 关联、超时重传（可配置超时与最大重试次数）
 * - 失败命令审计日志与断线恢复清理
 */
export class ReliableFrameChannel {
  private readonly writeBytes: (data: Uint8Array) => Promise<void>;
  private readonly ackTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly maxFragmentPayloadBytes: number;
  private readonly onFrameReceived?: (frame: DecodedDebugFrame) => void;
  private readonly onParseError?: (err: StreamParseErrorEvent) => void;

  private readonly parser = new DebugFrameStreamParser();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly failedCommands: FailedCommandRecord[] = [];
  private nextSeq = 1;
  private retransmitCount = 0;

  constructor(options: ReliableChannelOptions) {
    this.writeBytes = options.writeBytes;
    this.ackTimeoutMs = options.ackTimeoutMs ?? 300;
    this.maxRetries = options.maxRetries ?? 3;
    this.maxFragmentPayloadBytes = Math.min(
      options.maxFragmentPayloadBytes ?? NEXORA_PROTO_MAX_PAYLOAD_SIZE,
      NEXORA_PROTO_MAX_PAYLOAD_SIZE
    );
    this.onFrameReceived = options.onFrameReceived;
    this.onParseError = options.onParseError;
  }

  allocateSeq(): number {
    const seq = this.nextSeq;
    this.nextSeq = (this.nextSeq + 1) & 0xffff;
    if (this.nextSeq === 0) this.nextSeq = 1;
    return seq;
  }

  getRetransmitCount(): number {
    return this.retransmitCount;
  }

  getFailedCommands(): FailedCommandRecord[] {
    return [...this.failedCommands];
  }

  getParserStats() {
    return this.parser.getStats();
  }

  /** 喂入从串口收到的字节流 */
  feedBytes(chunk: Uint8Array): void {
    const frames = this.parser.feed(chunk, (err) => {
      this.onParseError?.(err);
    });

    for (const frame of frames) {
      this.dispatchFrame(frame);
    }
  }

  /**
   * 发送一帧（若负载超过单帧上限则自动分包）并等待 ACK/对应响应帧，失败时按策略重传。
   */
  async sendReliable(
    frameInput: Omit<DebugFrame, "seq"> & { seq?: number }
  ): Promise<DecodedDebugFrame> {
    if (frameInput.payload.byteLength > this.maxFragmentPayloadBytes) {
      return this.sendFragmented(frameInput);
    }

    const seq = frameInput.seq && frameInput.seq > 0 ? frameInput.seq : this.allocateSeq();
    const flags = (frameInput.flags ?? DebugFrameFlags.NONE) | DebugFrameFlags.ACK_REQ;
    const raw = encodeDebugFrame({
      version: frameInput.version,
      flags,
      msgType: frameInput.msgType,
      seq,
      payload: frameInput.payload,
    });

    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
      if (attempt > 1) {
        this.retransmitCount += 1;
      }
      try {
        return await this.sendOnceAndWait(seq, frameInput.msgType, raw);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        // 若收到明确 NACK 错误（非 BUSY），不盲目重试直接抛出
        if (err instanceof DebugProtocolError && err.code !== DebugErrorCode.BUSY) {
          this.recordFailure(frameInput.msgType, seq, attempt, err.code, err.message);
          throw err;
        }
      }
    }

    const reason = lastError?.message ?? "发送超时";
    this.recordFailure(frameInput.msgType, seq, this.maxRetries + 1, undefined, reason);
    throw lastError ?? new Error(reason);
  }

  /** 无需等待应答的单向帧发送（如心跳） */
  async sendFireAndForget(
    frameInput: Omit<DebugFrame, "seq"> & { seq?: number }
  ): Promise<number> {
    const seq = frameInput.seq && frameInput.seq > 0 ? frameInput.seq : this.allocateSeq();
    const raw = encodeDebugFrame({
      version: frameInput.version,
      flags: frameInput.flags ?? DebugFrameFlags.NONE,
      msgType: frameInput.msgType,
      seq,
      payload: frameInput.payload,
    });
    await this.writeBytes(raw);
    return seq;
  }

  /** 断线时清理所有未决请求与半包缓存 */
  resetOnDisconnect(reason = "链路已断开"): void {
    this.parser.reset();
    for (const [seq, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new Error(`帧 seq=${seq} 中止: ${reason}`));
    }
    this.pending.clear();
  }

  private async sendFragmented(
    frameInput: Omit<DebugFrame, "seq"> & { seq?: number }
  ): Promise<DecodedDebugFrame> {
    const payload = frameInput.payload;
    // 每片前 4 字节为分片头：[fragIndex u16 LE][fragTotal u16 LE]
    const fragHeaderSize = 4;
    const maxDataPerFrag = this.maxFragmentPayloadBytes - fragHeaderSize;
    const totalFrags = Math.ceil(payload.byteLength / maxDataPerFrag);
    let lastResp: DecodedDebugFrame | null = null;

    for (let idx = 0; idx < totalFrags; idx++) {
      const start = idx * maxDataPerFrag;
      const slice = payload.subarray(start, Math.min(payload.byteLength, start + maxDataPerFrag));
      const fragPayload = new Uint8Array(fragHeaderSize + slice.byteLength);
      const view = new DataView(fragPayload.buffer);
      view.setUint16(0, idx, true);
      view.setUint16(2, totalFrags, true);
      fragPayload.set(slice, fragHeaderSize);

      lastResp = await this.sendReliable({
        version: frameInput.version,
        msgType: frameInput.msgType,
        flags: (frameInput.flags ?? DebugFrameFlags.NONE) | DebugFrameFlags.FRAGMENTED,
        payload: fragPayload,
      });
    }

    return lastResp!;
  }

  private sendOnceAndWait(
    seq: number,
    msgType: number,
    raw: Uint8Array
  ): Promise<DecodedDebugFrame> {
    return new Promise<DecodedDebugFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error(`帧应答超时 (msgType=0x${msgType.toString(16)}, seq=${seq})`));
      }, this.ackTimeoutMs);

      this.pending.set(seq, { seq, msgType, resolve, reject, timer });

      void this.writeBytes(raw).catch((err) => {
        const entry = this.pending.get(seq);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(seq);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  }

  private dispatchFrame(frame: DecodedDebugFrame): void {
    // 1. 通用 ACK
    if (frame.msgType === DebugMsgType.ACK) {
      let targetSeq = frame.seq;
      if (frame.payload.byteLength >= 2) {
        try {
          targetSeq = decodeAck(frame.payload).ackedSeq;
        } catch {
          targetSeq = frame.seq;
        }
      }
      const req = this.pending.get(targetSeq);
      if (req) {
        clearTimeout(req.timer);
        this.pending.delete(targetSeq);
        req.resolve(frame);
        return;
      }
    }

    // 2. 通用 NACK
    if (frame.msgType === DebugMsgType.NACK) {
      let targetSeq = frame.seq;
      let errCode: number = DebugErrorCode.INTERNAL_ERROR;
      let msg = "设备返回 NACK";
      if (frame.payload.byteLength >= 4) {
        try {
          const nack = decodeNack(frame.payload);
          targetSeq = nack.nackedSeq;
          errCode = nack.errorCode;
          if (nack.message) msg = nack.message;
        } catch {
          // 保持默认错误信息
        }
      }
      const req = this.pending.get(targetSeq);
      if (req) {
        clearTimeout(req.timer);
        this.pending.delete(targetSeq);
        req.reject(new DebugProtocolError(msg, errCode, targetSeq, req.msgType));
        return;
      }
    }

    // 3. 带 IS_ACK 标志的显式响应帧（如 HANDSHAKE_RESP / DEVICE_INFO_RESP）
    if ((frame.flags & DebugFrameFlags.IS_ACK) !== 0) {
      const req = this.pending.get(frame.seq);
      if (req) {
        clearTimeout(req.timer);
        this.pending.delete(frame.seq);
        req.resolve(frame);
        return;
      }
    }

    // 4. 其它异步上报帧（触摸事件、变量上报、遥测、日志、崩溃等）
    this.onFrameReceived?.(frame);
  }

  private recordFailure(
    msgType: number,
    seq: number,
    attempts: number,
    errorCode: number | undefined,
    reason: string
  ): void {
    this.failedCommands.push({
      timestampMs: Date.now(),
      msgType,
      seq,
      attempts,
      errorCode,
      reason,
    });
    if (this.failedCommands.length > 200) {
      this.failedCommands.shift();
    }
  }
}

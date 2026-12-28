/**
 * GDB/MI v2/v3 协议行记录与递归值解析器。
 * 支持 Result (^done/^running/^connected/^error/^exit)、Async (* / + / =)、
 * Stream (~ / @ / &)、C 字符串转义以及任意嵌套的 tuple ({...}) 与 list ([...])。
 */

export type MiValue = string | MiTuple | MiValue[];
export interface MiTuple {
  [key: string]: MiValue;
}

export type GdbMiResultClass = "done" | "running" | "connected" | "error" | "exit";

export type GdbMiRecord =
  | {
      kind: "result";
      token?: number;
      resultClass: GdbMiResultClass;
      results: MiTuple;
      raw: string;
    }
  | {
      kind: "async";
      asyncKind: "exec" | "status" | "notify";
      token?: number;
      asyncClass: string;
      results: MiTuple;
      raw: string;
    }
  | {
      kind: "stream";
      streamKind: "console" | "target" | "log";
      text: string;
      raw: string;
    }
  | {
      kind: "prompt";
      raw: string;
    }
  | {
      kind: "unknown";
      raw: string;
    };

class Cursor {
  readonly input: string;
  pos = 0;

  constructor(input: string, start = 0) {
    this.input = input;
    this.pos = start;
  }

  get eof(): boolean {
    return this.pos >= this.input.length;
  }

  peek(): string {
    return this.input[this.pos] ?? "";
  }

  next(): string {
    return this.input[this.pos++] ?? "";
  }

  consumeIf(ch: string): boolean {
    if (this.peek() === ch) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  readIdentifier(): string {
    const start = this.pos;
    while (!this.eof && /[a-zA-Z0-9_-]/.test(this.peek())) {
      this.pos += 1;
    }
    return this.input.slice(start, this.pos);
  }

  readCString(): string {
    if (!this.consumeIf('"')) {
      throw new Error(`期望 '"' 在位置 ${this.pos}`);
    }
    let out = "";
    while (!this.eof) {
      const ch = this.next();
      if (ch === '"') {
        return out;
      }
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      if (this.eof) break;
      const esc = this.next();
      switch (esc) {
        case '"':
          out += '"';
          break;
        case "\\":
          out += "\\";
          break;
        case "n":
          out += "\n";
          break;
        case "r":
          out += "\r";
          break;
        case "t":
          out += "\t";
          break;
        case "b":
          out += "\b";
          break;
        case "f":
          out += "\f";
          break;
        case "v":
          out += "\v";
          break;
        case "x": {
          const hex = this.input.slice(this.pos, this.pos + 2);
          if (/^[0-9a-fA-F]{2}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            this.pos += 2;
          } else {
            out += "x";
          }
          break;
        }
        default: {
          if (/[0-7]/.test(esc)) {
            let oct = esc;
            while (oct.length < 3 && !this.eof && /[0-7]/.test(this.peek())) {
              oct += this.next();
            }
            out += String.fromCharCode(parseInt(oct, 8));
          } else {
            out += esc;
          }
          break;
        }
      }
    }
    return out;
  }

  readValue(): MiValue {
    const ch = this.peek();
    if (ch === '"') {
      return this.readCString();
    }
    if (ch === "{") {
      return this.readTuple();
    }
    if (ch === "[") {
      return this.readList();
    }
    // 兜底：读取未加引号的简单值直到分隔符
    const start = this.pos;
    while (!this.eof && !/[,}\]]/.test(this.peek())) {
      this.pos += 1;
    }
    return this.input.slice(start, this.pos);
  }

  readTuple(): MiTuple {
    if (!this.consumeIf("{")) {
      throw new Error(`期望 '{' 在位置 ${this.pos}`);
    }
    const obj: MiTuple = {};
    if (this.consumeIf("}")) {
      return obj;
    }
    while (!this.eof) {
      const key = this.readIdentifier();
      if (!key) break;
      if (this.consumeIf("=")) {
        const val = this.readValue();
        const existing = obj[key];
        if (existing === undefined) {
          obj[key] = val;
        } else if (Array.isArray(existing)) {
          existing.push(val);
        } else {
          obj[key] = [existing, val];
        }
      }
      if (this.consumeIf(",")) {
        continue;
      }
      if (this.consumeIf("}")) {
        break;
      }
      // 防死循环
      this.pos += 1;
    }
    return obj;
  }

  readList(): MiValue[] {
    if (!this.consumeIf("[")) {
      throw new Error(`期望 '[' 在位置 ${this.pos}`);
    }
    const list: MiValue[] = [];
    if (this.consumeIf("]")) {
      return list;
    }
    while (!this.eof) {
      const ch = this.peek();
      if (ch === '"' || ch === "{" || ch === "[") {
        list.push(this.readValue());
      } else {
        // Result list 形式，如 [frame={...},frame={...}] 或 [bkpt={...}]
        const saved = this.pos;
        const key = this.readIdentifier();
        if (key && this.consumeIf("=")) {
          const val = this.readValue();
          list.push({ [key]: val });
        } else {
          this.pos = saved;
          list.push(this.readValue());
        }
      }
      if (this.consumeIf(",")) {
        continue;
      }
      if (this.consumeIf("]")) {
        break;
      }
      this.pos += 1;
    }
    return list;
  }

  readCommaSeparatedResults(): MiTuple {
    const results: MiTuple = {};
    while (this.consumeIf(",")) {
      const key = this.readIdentifier();
      if (!key) break;
      if (this.consumeIf("=")) {
        const val = this.readValue();
        const existing = results[key];
        if (existing === undefined) {
          results[key] = val;
        } else if (Array.isArray(existing)) {
          existing.push(val);
        } else {
          results[key] = [existing, val];
        }
      }
    }
    return results;
  }
}

export class GdbMiParser {
  parseLine(rawLine: string): GdbMiRecord {
    const line = rawLine.replace(/\r?\n$/, "");
    const trimmed = line.trim();

    if (trimmed === "(gdb)") {
      return { kind: "prompt", raw: line };
    }

    if (line.length === 0) {
      return { kind: "unknown", raw: line };
    }

    // Stream records: ~"..." / @"..." / &"..."
    const first = line[0];
    if (first === "~" || first === "@" || first === "&") {
      const streamKind = first === "~" ? "console" : first === "@" ? "target" : "log";
      try {
        const cursor = new Cursor(line, 1);
        const text = cursor.readCString();
        return { kind: "stream", streamKind, text, raw: line };
      } catch {
        return { kind: "stream", streamKind, text: line.slice(1), raw: line };
      }
    }

    // Optional numeric token prefix
    const tokenMatch = /^(\d+)([*+=^])([\s\S]*)$/.exec(line);
    let token: number | undefined;
    let marker: string;
    let rest: string;

    if (tokenMatch) {
      token = Number(tokenMatch[1]);
      marker = tokenMatch[2];
      rest = tokenMatch[3];
    } else if (first === "^" || first === "*" || first === "+" || first === "=") {
      marker = first;
      rest = line.slice(1);
    } else {
      return { kind: "unknown", raw: line };
    }

    const cursor = new Cursor(rest, 0);
    const recordClass = cursor.readIdentifier();
    const results = cursor.readCommaSeparatedResults();

    if (marker === "^") {
      const validClasses: GdbMiResultClass[] = [
        "done",
        "running",
        "connected",
        "error",
        "exit",
      ];
      const resultClass = validClasses.includes(recordClass as GdbMiResultClass)
        ? (recordClass as GdbMiResultClass)
        : "error";
      return { kind: "result", token, resultClass, results, raw: line };
    }

    const asyncKind =
      marker === "*" ? "exec" : marker === "+" ? "status" : "notify";
    return {
      kind: "async",
      asyncKind,
      token,
      asyncClass: recordClass,
      results,
      raw: line,
    };
  }

  parseOutput(text: string): GdbMiRecord[] {
    return text
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((l) => this.parseLine(l));
  }
}

import { spawn } from "node:child_process";

export interface CommandRunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  signal?: AbortSignal;
}

export interface CommandRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(command: string, args: string[], options?: CommandRunOptions): Promise<CommandRunResult>;
}

/**
 * 基于 Node child_process.spawn 的跨平台命令执行器（不使用 POSIX shell 字符串拼接）
 */
export class NodeCommandRunner implements CommandRunner {
  run(command: string, args: string[], options?: CommandRunOptions): Promise<CommandRunResult> {
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        cwd: options?.cwd,
        env: options?.env ?? process.env,
        shell: false,
        // 可取消的任务放进独立进程组，便于连同 ninja/gcc 子进程一起结束
        detached: Boolean(options?.signal) && process.platform !== "win32",
      });

      let stdout = "";
      let stderr = "";
      let stdoutBuf = "";
      let stderrBuf = "";

      const flushLines = (
        chunk: string,
        buf: string,
        cb?: (line: string) => void
      ): string => {
        const combined = buf + chunk;
        const parts = combined.split(/\r?\n/);
        const rest = parts.pop() ?? "";
        if (cb) {
          for (const line of parts) cb(line);
        }
        return rest;
      };

      child.stdout?.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        stdout += text;
        stdoutBuf = flushLines(text, stdoutBuf, options?.onStdoutLine);
      });

      child.stderr?.on("data", (data: Buffer) => {
        const text = data.toString("utf8");
        stderr += text;
        stderrBuf = flushLines(text, stderrBuf, options?.onStderrLine);
      });

      const onAbort = () => {
        if (child.pid && process.platform === "win32") {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]).on("error", () => child.kill());
          return;
        }
        try {
          if (child.pid) process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      };
      if (options?.signal?.aborted) onAbort();
      options?.signal?.addEventListener("abort", onAbort, { once: true });

      child.on("error", (err) => {
        options?.signal?.removeEventListener("abort", onAbort);
        const msg = err.message;
        stderr += msg;
        options?.onStderrLine?.(msg);
        resolve({ exitCode: 127, stdout, stderr });
      });

      child.on("close", (code) => {
        options?.signal?.removeEventListener("abort", onAbort);
        if (stdoutBuf.length > 0) options?.onStdoutLine?.(stdoutBuf);
        if (stderrBuf.length > 0) options?.onStderrLine?.(stderrBuf);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  }
}

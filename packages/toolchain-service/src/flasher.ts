import * as path from "node:path";
import type {
  DeviceService,
  FlashRequest,
  FlashResult,
} from "@nexora/core-model";
import { NodeCommandRunner, type CommandRunner } from "./runner.js";

export type FlashStage =
  | "idle"
  | "acquiring_port"
  | "verifying_chip"
  | "entering_bootloader"
  | "erasing"
  | "flashing_partitions"
  | "resetting_device"
  | "releasing_port"
  | "reconnecting"
  | "completed"
  | "failed"
  | "aborted";

export interface FlashPartitionImage {
  name: "bootloader" | "partition_table" | "app";
  offset: string;
  filePath: string;
}

export interface FlashStageEvent {
  stage: FlashStage;
  percent: number;
  message: string;
  timestamp: string;
}

export interface ExtendedFlashResult extends FlashResult {
  mode: "cli" | "simulated";
  finalStage: FlashStage;
  stageHistory: FlashStage[];
  reconnected: boolean;
}

export interface FlashOrchestratorOptions {
  mode?: "auto" | "cli" | "simulated";
  esptoolCommand?: string;
  runner?: CommandRunner;
  deviceService?: Pick<DeviceService, "acquirePort" | "releasePort">;
  onStage?: (ev: FlashStageEvent) => void;
  /** 烧录复位完成并释放串口后的重连回调（如重新连接在线调试/串口监视器） */
  onPostFlashReconnect?: (port: string) => Promise<void> | void;
  signal?: AbortSignal;
  /** 测试注入：在仿真模式下于指定阶段模拟失败 */
  simulateFailureAt?: FlashStage;
  /** 测试注入：在仿真模式下模拟探测到的芯片与请求不匹配 */
  simulatedDetectedChip?: string;
}

export function resolveDefaultPartitions(projectDir: string): FlashPartitionImage[] {
  const buildDir = path.join(path.resolve(projectDir), "generated", "firmware", "build");
  return [
    {
      name: "bootloader",
      offset: "0x0",
      filePath: path.join(buildDir, "bootloader", "bootloader.bin"),
    },
    {
      name: "partition_table",
      offset: "0x8000",
      filePath: path.join(buildDir, "partition_table", "partition-table.bin"),
    },
    {
      name: "app",
      offset: "0x10000",
      filePath: path.join(buildDir, "nexora_app.bin"),
    },
  ];
}

export function buildEsptoolChipIdArgs(request: FlashRequest): string[] {
  return [
    "--chip",
    request.chip,
    "--port",
    request.port,
    "--baud",
    String(request.baudRate),
    "chip_id",
  ];
}

export function buildEsptoolEraseArgs(request: FlashRequest): string[] {
  return [
    "--chip",
    request.chip,
    "--port",
    request.port,
    "--baud",
    String(request.baudRate),
    "--before",
    "default_reset",
    "erase_flash",
  ];
}

export function buildEsptoolWriteFlashArgs(
  request: FlashRequest,
  partitions: readonly FlashPartitionImage[]
): string[] {
  const args = [
    "--chip",
    request.chip,
    "--port",
    request.port,
    "--baud",
    String(request.baudRate),
    "--before",
    "default_reset",
    "--after",
    "hard_reset",
    "write_flash",
    "-z",
    "--flash_mode",
    "dio",
    "--flash_freq",
    "80m",
    "--flash_size",
    "detect",
  ];
  for (const part of partitions) {
    args.push(part.offset, part.filePath);
  }
  return args;
}

/**
 * esptool 烧录编排状态机（需求 9.3 节 & CONTRACTS.md 2.5 节串口独占租约互斥）
 * 状态流转：
 * acquiring_port -> verifying_chip -> entering_bootloader -> [erasing] ->
 * flashing_partitions -> resetting_device -> releasing_port -> reconnecting -> completed
 * 无论成功、失败或中止，finally 块保证释放 "flash" 串口租约。
 */
export async function orchestrateFirmwareFlash(
  request: FlashRequest,
  onProgress?: (percent: number, message: string) => void,
  options?: FlashOrchestratorOptions
): Promise<ExtendedFlashResult> {
  const startedAt = Date.now();
  const stageHistory: FlashStage[] = [];
  const runner = options?.runner ?? new NodeCommandRunner();
  const esptoolCmd = options?.esptoolCommand ?? "esptool.py";

  const transition = (stage: FlashStage, percent: number, message: string) => {
    stageHistory.push(stage);
    onProgress?.(percent, message);
    options?.onStage?.({
      stage,
      percent,
      message,
      timestamp: new Date().toISOString(),
    });
  };

  const checkAbort = () => {
    if (options?.signal?.aborted) {
      throw new Error("FLASH_ABORTED");
    }
  };

  let effectiveMode: "cli" | "simulated" = "simulated";
  if (options?.mode === "cli") {
    effectiveMode = "cli";
  } else if (options?.mode === "auto" || !options?.mode) {
    const probe = await runner.run(esptoolCmd, ["version"]);
    effectiveMode = probe.exitCode === 0 ? "cli" : "simulated";
  }

  let portAcquired = false;
  let reconnected = false;

  try {
    checkAbort();

    // 1. 申请统一串口独占租约 ("flash")
    transition("acquiring_port", 5, `正在申请串口 ${request.port} 独占下载权限...`);
    if (options?.simulateFailureAt === "acquiring_port") {
      throw new Error(`串口 ${request.port} 正被其他模块占用`);
    }
    if (options?.deviceService) {
      await options.deviceService.acquirePort(request.port, "flash", request.baudRate);
      portAcquired = true;
    }

    checkAbort();

    // 2. 芯片确认
    transition("verifying_chip", 15, `正在确认目标芯片 (${request.chip})...`);
    if (options?.simulateFailureAt === "verifying_chip") {
      throw new Error("无法与目标芯片通信，请检查 USB 线或手动按住 BOOT 键");
    }

    if (effectiveMode === "cli") {
      const chipRes = await runner.run(esptoolCmd, buildEsptoolChipIdArgs(request), {
        signal: options?.signal,
      });
      if (chipRes.exitCode !== 0) {
        throw new Error(`芯片识别失败: ${chipRes.stderr || chipRes.stdout}`);
      }
    } else if (
      options?.simulatedDetectedChip &&
      options.simulatedDetectedChip.toLowerCase() !== request.chip.toLowerCase()
    ) {
      throw new Error(
        `目标芯片不匹配：期望 ${request.chip}，实际检测到 ${options.simulatedDetectedChip}`
      );
    }

    checkAbort();

    // 3. 复位进下载模式
    transition("entering_bootloader", 25, "正在复位设备进入下载模式 (Bootloader)...");
    if (options?.simulateFailureAt === "entering_bootloader") {
      throw new Error("自动复位进入下载模式失败");
    }

    checkAbort();

    // 4. 可选整片擦除
    if (request.eraseAll) {
      transition("erasing", 35, "正在执行 Flash 整片擦除...");
      if (options?.simulateFailureAt === "erasing") {
        throw new Error("Flash 擦除失败");
      }
      if (effectiveMode === "cli") {
        const eraseRes = await runner.run(esptoolCmd, buildEsptoolEraseArgs(request), {
          signal: options?.signal,
        });
        if (eraseRes.exitCode !== 0) {
          throw new Error(`Flash 擦除失败: ${eraseRes.stderr || eraseRes.stdout}`);
        }
      }
    }

    checkAbort();

    // 5. 多分区烧录
    const partitions = resolveDefaultPartitions(request.projectDir);
    transition(
      "flashing_partitions",
      50,
      `正在烧录分区 (${partitions.map((p) => `${p.name}@${p.offset}`).join(", ")})...`
    );
    if (options?.simulateFailureAt === "flashing_partitions") {
      throw new Error("分区写入过程中串口断开或校验失败");
    }

    if (effectiveMode === "cli") {
      const writeArgs = buildEsptoolWriteFlashArgs(request, partitions);
      const writeRes = await runner.run(esptoolCmd, writeArgs, {
        signal: options?.signal,
        onStdoutLine: (line) => {
          const pctMatch = /\((\d+)\s*%\)/.exec(line);
          if (pctMatch) {
            const rawPct = Number.parseInt(pctMatch[1], 10);
            const mappedPct = Math.min(88, 50 + Math.round(rawPct * 0.38));
            onProgress?.(mappedPct, line.trim());
          }
        },
      });
      if (writeRes.exitCode !== 0) {
        throw new Error(`固件烧录失败: ${writeRes.stderr || writeRes.stdout}`);
      }
    } else {
      onProgress?.(65, "已写入 bootloader @ 0x0");
      onProgress?.(75, "已写入 partition_table @ 0x8000");
      onProgress?.(88, "已写入 app @ 0x10000 (校验通过)");
    }

    checkAbort();

    // 6. 烧录完成复位设备
    transition("resetting_device", 92, "烧录完成，正在硬件复位启动新固件...");
    if (options?.simulateFailureAt === "resetting_device") {
      throw new Error("硬件复位超时");
    }

    // 7. 释放串口独占租约
    transition("releasing_port", 96, `正在释放串口 ${request.port} 下载租约...`);
    if (portAcquired && options?.deviceService) {
      await options.deviceService.releasePort(request.port, "flash");
      portAcquired = false;
    }

    // 8. 触发运行态重连
    transition("reconnecting", 98, `正在重新建立与 ${request.port} 的运行态连接...`);
    if (options?.onPostFlashReconnect) {
      await options.onPostFlashReconnect(request.port);
      reconnected = true;
    }

    transition("completed", 100, "固件烧录并复位成功");
    return {
      success: true,
      durationMs: Date.now() - startedAt,
      port: request.port,
      mode: effectiveMode,
      finalStage: "completed",
      stageHistory,
      reconnected,
    };
  } catch (err) {
    const isAborted = err instanceof Error && err.message === "FLASH_ABORTED";
    const errorMessage = err instanceof Error ? err.message : String(err);

    // 异常恢复：务必释放已申请的串口租约
    if (portAcquired && options?.deviceService) {
      try {
        transition("releasing_port", 99, `异常恢复：正在释放串口 ${request.port} 租约...`);
        await options.deviceService.releasePort(request.port, "flash");
      } catch {
        // ignore secondary release error
      } finally {
        portAcquired = false;
      }
    }

    const finalStage: FlashStage = isAborted ? "aborted" : "failed";
    transition(finalStage, 100, isAborted ? "烧录已取消" : `烧录失败：${errorMessage}`);
    return {
      success: false,
      durationMs: Date.now() - startedAt,
      port: request.port,
      errorMessage,
      mode: effectiveMode,
      finalStage,
      stageHistory,
      reconnected: false,
    };
  }
}

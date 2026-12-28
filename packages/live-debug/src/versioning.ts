import type { NexoraProject } from "@nexora/core-model";
import { NEXORA_PROTO_VERSION, crc32 } from "./protocol.js";

export interface LocalProjectVersionInfo {
  protocolVersion: number;
  expectedFirmwareVersion?: string;
  projectModelHash: string;
  assetManifestHash: string;
}

export interface RemoteDeviceVersionInfo {
  protocolVersion: number;
  firmwareVersion: string;
  projectModelHash: string;
  assetManifestHash: string;
}

export type VersionRecoveryAction =
  | "none"
  | "incremental_resync"
  | "full_ui_sync"
  | "reflash_firmware"
  | "readonly_diagnostics";

export interface VersionMismatchItem {
  field: "protocolVersion" | "firmwareVersion" | "projectModelHash" | "assetManifestHash";
  local: string;
  remote: string;
  severity: "warning" | "error";
}

export interface VersionCompatibilityReport {
  matched: boolean;
  mismatches: VersionMismatchItem[];
  recommendedAction: VersionRecoveryAction;
  summary: string;
}

function stableHashHex(input: unknown): string {
  const json = JSON.stringify(input);
  const bytes = new TextEncoder().encode(json);
  return crc32(bytes).toString(16).padStart(8, "0");
}

/**
 * 基于统一项目模型计算确定性模型哈希与资源清单哈希，用于握手与断线重连后版本核对。
 */
export function computeProjectVersionInfo(
  project: NexoraProject,
  expectedFirmwareVersion?: string
): LocalProjectVersionInfo {
  const projectModelHash = stableHashHex({
    schemaVersion: project.meta.schemaVersion,
    targetMcuId: project.meta.targetMcuId,
    displayProfileId: project.meta.displayProfileId,
    pages: project.ui.pages,
    variables: project.logic.variables,
    events: project.logic.events,
  });

  const assetManifestHash = stableHashHex({
    assets: project.assets.entries.map((a) => ({
      id: a.id,
      kind: a.kind,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
    })),
  });

  return {
    protocolVersion: NEXORA_PROTO_VERSION,
    expectedFirmwareVersion,
    projectModelHash,
    assetManifestHash,
  };
}

/**
 * 核对 PC 端项目版本与设备端固件/模型/资源版本，给出明确的恢复策略。
 */
export function evaluateVersionCompatibility(
  local: LocalProjectVersionInfo,
  remote: RemoteDeviceVersionInfo
): VersionCompatibilityReport {
  const mismatches: VersionMismatchItem[] = [];

  if (local.protocolVersion !== remote.protocolVersion) {
    mismatches.push({
      field: "protocolVersion",
      local: String(local.protocolVersion),
      remote: String(remote.protocolVersion),
      severity: "error",
    });
  }

  if (
    local.expectedFirmwareVersion &&
    remote.firmwareVersion &&
    local.expectedFirmwareVersion !== remote.firmwareVersion
  ) {
    mismatches.push({
      field: "firmwareVersion",
      local: local.expectedFirmwareVersion,
      remote: remote.firmwareVersion,
      severity: "error",
    });
  }

  if (local.projectModelHash !== remote.projectModelHash) {
    mismatches.push({
      field: "projectModelHash",
      local: local.projectModelHash,
      remote: remote.projectModelHash,
      severity: "warning",
    });
  }

  if (local.assetManifestHash !== remote.assetManifestHash) {
    mismatches.push({
      field: "assetManifestHash",
      local: local.assetManifestHash,
      remote: remote.assetManifestHash,
      severity: "warning",
    });
  }

  if (mismatches.length === 0) {
    return {
      matched: true,
      mismatches: [],
      recommendedAction: "none",
      summary: "协议、固件、UI 模型与资源版本完全一致，可直接进行增量同步。",
    };
  }

  const hasProtocolMismatch = mismatches.some((m) => m.field === "protocolVersion");
  const hasFirmwareMismatch = mismatches.some((m) => m.field === "firmwareVersion");
  const hasModelMismatch = mismatches.some((m) => m.field === "projectModelHash");
  const hasAssetMismatch = mismatches.some((m) => m.field === "assetManifestHash");

  if (hasProtocolMismatch) {
    return {
      matched: false,
      mismatches,
      recommendedAction: "readonly_diagnostics",
      summary: "设备协议版本不兼容，建议降级为只读诊断或重新烧录匹配固件。",
    };
  }

  if (hasFirmwareMismatch) {
    return {
      matched: false,
      mismatches,
      recommendedAction: "reflash_firmware",
      summary: "设备固件版本与当前工程不一致，建议重新编译并烧录固件后再同步。",
    };
  }

  if (hasModelMismatch) {
    return {
      matched: false,
      mismatches,
      recommendedAction: "full_ui_sync",
      summary: "设备端 UI 模型哈希与本地工程不一致，建议执行全量 UI 同步（不盲目发送增量更新）。",
    };
  }

  if (hasAssetMismatch) {
    return {
      matched: false,
      mismatches,
      recommendedAction: "incremental_resync",
      summary: "设备端资源清单版本不一致，建议重新分块同步变更的图片/字体资源。",
    };
  }

  return {
    matched: false,
    mismatches,
    recommendedAction: "full_ui_sync",
    summary: "检测到版本差异，建议重新全量同步。",
  };
}

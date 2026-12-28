import { access } from "node:fs/promises";
import * as path from "node:path";
import {
  checkReferentialIntegrity,
  loadProjectFromDir,
  validateProjectModel,
  type HardwareConfigService,
  type NexoraProject,
  type ProjectDiagnostic,
} from "@nexora/core-model";

const ESP32_S3_UNAVAILABLE_GPIOS = new Set([22, 23, 24, 25]);
const ESP32_S3_OCTAL_PSRAM_GPIOS = new Set([33, 34, 35, 36, 37]);

export interface PreBuildCheckResult {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ProjectDiagnostic[];
  project?: NexoraProject;
}

function dedupeDiagnostics(items: ProjectDiagnostic[]): ProjectDiagnostic[] {
  const seen = new Set<string>();
  const out: ProjectDiagnostic[] = [];
  for (const d of items) {
    const key = `${d.code}|${d.targetId ?? ""}|${d.path ?? ""}|${d.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(d);
    }
  }
  return out;
}

/**
 * 编译前项目完整性、硬件引脚冲突、控件/事件/资源引用预检（需求 9.2 节）
 */
export function runPreBuildCheck(
  project: NexoraProject,
  hardwareService?: Pick<HardwareConfigService, "validateHardware">
): PreBuildCheckResult {
  const diagnostics: ProjectDiagnostic[] = [];

  // 1. 统一模型结构校验
  const validation = validateProjectModel(project);
  diagnostics.push(...validation.diagnostics);

  // 2. 跨模块引用完整性校验（控件/事件/变量/外设/引脚/资源）
  const integrity = checkReferentialIntegrity(project);
  for (const broken of integrity.danglingReferences) {
    diagnostics.push({
      code: `INTEGRITY_BROKEN_${broken.toKind.toUpperCase()}`,
      severity: "error",
      message: `${broken.fromKind}("${broken.fromId}") 通过 ${broken.relation} 引用了不存在的 ${broken.toKind}("${broken.toId}")`,
      targetId: broken.fromId,
      targetKind: broken.fromKind,
      path: broken.location,
    });
  }

  // 3. 若外部注入了 HardwareConfigService，则复用其完整硬件冲突引擎；否则补充关键 ESP32-S3 检查
  if (hardwareService) {
    const hwReport = hardwareService.validateHardware(project.hardware);
    diagnostics.push(...hwReport.diagnostics);
  } else if (project.hardware.board.chip === "esp32s3") {
    for (const pin of project.hardware.pins) {
      if (ESP32_S3_UNAVAILABLE_GPIOS.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_UNAVAILABLE_ON_CHIP",
          severity: "error",
          message: `GPIO${pin.gpio} (${pin.label}) 在 ESP32-S3 封装上不存在`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
        });
      }
      if (
        project.hardware.board.psramMode === "octal" &&
        ESP32_S3_OCTAL_PSRAM_GPIOS.has(pin.gpio)
      ) {
        diagnostics.push({
          code: "GPIO_RESERVED_OCTAL_PSRAM",
          severity: pin.riskAcknowledged ? "warning" : "error",
          message: `GPIO${pin.gpio} (${pin.label}) 被 Octal PSRAM 占用`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
        });
      }
    }
  }

  const unique = dedupeDiagnostics(diagnostics);
  const errorCount = unique.filter((d) => d.severity === "error").length;
  const warningCount = unique.filter((d) => d.severity === "warning").length;

  return {
    ok: errorCount === 0,
    errorCount,
    warningCount,
    diagnostics: unique,
    project,
  };
}

/**
 * 从磁盘项目目录加载项目并执行编译预检
 */
export async function runPreBuildCheckForDir(
  projectDir: string,
  hardwareService?: Pick<HardwareConfigService, "validateHardware">
): Promise<PreBuildCheckResult> {
  const rootDir = path.resolve(projectDir);
  const projectJsonPath = path.join(rootDir, "project.json");
  try {
    await access(projectJsonPath);
  } catch {
    return {
      ok: false,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [
        {
          code: "PRECHECK_PROJECT_JSON_MISSING",
          severity: "error",
          message: `未找到项目元数据文件: ${projectJsonPath}`,
          path: "project.json",
        },
      ],
    };
  }

  const loaded = await loadProjectFromDir(rootDir);
  return runPreBuildCheck(loaded.project, hardwareService);
}

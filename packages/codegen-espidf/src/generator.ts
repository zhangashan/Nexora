import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import {
  PROJECT_SCHEMA_VERSION,
  validateProjectModel,
  type EspIdfCodeGenerator,
  type GeneratedCodeOutput,
  type GeneratedFileRecord,
  type GeneratedManifest,
  type NexoraProject,
  type ProjectDiagnostic,
} from "@nexora/core-model";
import { emitAssetsComponent, emitDebugAgentComponent } from "./assetsAndDebugEmitter.js";
import { emitBspComponent, SUPPORTED_TOUCH_CONTROLLERS } from "./bspEmitter.js";
import { emitDriversComponent } from "./driverSources.js";
import { emitLogicComponent } from "./logicEmitter.js";
import { importLegacyIr } from "./legacyImport.js";
import { normalizeProjectForCodegen } from "./normalize.js";
import { emitRuntimeComponent } from "./runtimeSources.js";
import { emitTopLevelProjectFiles } from "./projectFilesEmitter.js";
import { emitStm32HalSkeleton, resolveTargetBackend, type TargetBackendInfo } from "./stm32HalEmitter.js";
import { emitUiComponent } from "./uiEmitter.js";
import {
  computeProjectModelHash,
  sha256Hex,
  type EmittedFile,
  type GeneratedSourceMapFile,
  type SourceMapSpanRecord,
} from "./utils.js";

const DEFAULT_USER_HOOKS_H = [
  "#pragma once",
  "// Nexora 用户自定义扩展钩子声明（由用户维护，代码生成器永不覆盖此文件）",
  "#ifdef __cplusplus",
  'extern "C" {',
  "#endif",
  "",
  "void nexora_user_on_boot(void);",
  "",
  "#ifdef __cplusplus",
  "}",
  "#endif",
  "",
].join("\n");

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function listFilesRecursive(baseDir: string, currentDir = baseDir): Promise<string[]> {
  if (!(await pathExists(currentDir))) return [];
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(baseDir, full)));
    } else if (entry.isFile() && entry.name !== ".gitkeep") {
      results.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return results.sort();
}

export interface PlannedEspIdfOutput {
  backend: TargetBackendInfo;
  projectModelHash: string;
  files: EmittedFile[];
  sourceMap: GeneratedSourceMapFile;
  manifest: GeneratedManifest;
  backendDiagnostics: ProjectDiagnostic[];
}

function collectGapWarnings(project: NexoraProject): ProjectDiagnostic[] {
  const out: ProjectDiagnostic[] = [];
  // 中文文本已由 projectFilesEmitter 启用 CONFIG_LV_FONT_SOURCE_HAN_SANS_SC_16_CJK，并由 uiEmitter 为控件设置该字体，不再告警。
  // 图片/音频资源已由 assetsAndDebugEmitter 转为 C 常量数组与 LVGL 图片描述符嵌入固件，不再发出资源未嵌入告警。
  if (project.hardware.display.touch?.enabled) {
    const tc = (project.hardware.display.touch.controller ?? "").trim().toUpperCase();
    if (!(SUPPORTED_TOUCH_CONTROLLERS as readonly string[]).includes(tc)) {
      out.push({
        code: "CODEGEN_TOUCH_DRIVER_MISSING",
        severity: "warning",
        message: `未知触摸控制器 ${tc || "(empty)"}，当前支持 XPT2046 / CST816 / GT911`,
        path: "hardware.display.touch",
      });
    }
  }
  const ic = project.hardware.display.driverIc.trim().toUpperCase();
  if (!["ST7789", "ILI9341", "ST7796", "SSD1306"].includes(ic)) {
    out.push({ code: "CODEGEN_UNKNOWN_DISPLAY_DRIVER", severity: "warning", message: `未知屏幕驱动 ${ic}，已按 ST7789 生成`, path: "hardware.display.driverIc" });
  }
  return out;
}

export interface CodegenOptions {
  /**
   * 过渡开关：生成前先执行 importLegacyIr。示例项目仍是旧 IR 且尚无导入器，故默认开启；
   * 设为 false 后旧 op 一律按未知操作报错。
   */
  legacyImport?: boolean;
}

export function planEspIdfProjectFiles(
  input: NexoraProject,
  nowIso: string = new Date().toISOString(),
  options: CodegenOptions = {}
): PlannedEspIdfOutput {
  const projectModelHash = computeProjectModelHash(input);
  const imported = options.legacyImport === false ? { project: input, mapped: [] } : importLegacyIr(input);
  const { project, diagnostics: backendDiagnostics } = normalizeProjectForCodegen(imported.project);
  if (imported.mapped.length) {
    backendDiagnostics.push({
      code: "CODEGEN_LEGACY_IR_IMPORTED",
      severity: "info",
      message: `${imported.mapped.length} 个旧版 IR 节点已在导入时映射为新操作：${[...new Set(imported.mapped.map((m) => m.from === m.to ? m.from + "（参数）" : m.from + "→" + m.to))].join("、")}`,
      path: "logic.ir",
    });
  }
  const backend = resolveTargetBackend(project.hardware.board.chip);

  let files: EmittedFile[];
  if (backend.kind === "espidf") {
    files = [
      ...emitTopLevelProjectFiles(project),
      ...emitRuntimeComponent(),
      ...emitDriversComponent(),
      ...emitBspComponent(project),
      ...emitUiComponent(project),
      ...emitLogicComponent(project, backendDiagnostics),
      ...emitAssetsComponent(project),
      ...emitDebugAgentComponent(project, projectModelHash),
    ];
    backendDiagnostics.push(...collectGapWarnings(project));
  } else {
    files = [
      ...emitStm32HalSkeleton(project),
      ...emitUiComponent(project),
      ...emitLogicComponent(project, backendDiagnostics),
      ...emitAssetsComponent(project),
    ];
    backendDiagnostics.push({
      code: "CODEGEN_NON_ESPIDF_TARGET",
      severity: "warning",
      message: `目标芯片 "${project.hardware.board.chip}" 不属于 ESP-IDF 平台，已生成通用 STM32 HAL 骨架文件 (generated/firmware/stm32_hal_skeleton/)；如需完整编译烧录请安装/启用对应的后端代码生成插件（如 @nexora/codegen-stm32hal）`,
      path: "hardware.board.chip",
      suggestion: "请安装并切换至 STM32Cube/HAL 后端插件，或将目标芯片切换为 esp32s3 / esp32c3 / esp32",
    });
  }

  const allSpans: SourceMapSpanRecord[] = [];
  const fileRecords: GeneratedFileRecord[] = [];

  for (const f of files) {
    allSpans.push(...f.sourceMapEntries);
    fileRecords.push({
      path: f.relativePath,
      sha256: sha256Hex(f.content),
      sourceIrIds: f.sourceIrIds,
    });
  }

  const sourceMap: GeneratedSourceMapFile = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    generatedAt: nowIso,
    projectModelHash,
    entries: allSpans,
  };

  const manifest: GeneratedManifest = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    generatedAt: nowIso,
    projectModelHash,
    firmwareVersion: project.generated.firmwareVersion || "0.1.0",
    files: fileRecords,
  };

  return {
    backend,
    projectModelHash,
    files,
    sourceMap,
    manifest,
    backendDiagnostics,
  };
}

export class DefaultEspIdfCodeGenerator implements EspIdfCodeGenerator {
  constructor(private readonly options: CodegenOptions = {}) {}
  async generateProject(
    project: NexoraProject,
    projectDir: string
  ): Promise<GeneratedCodeOutput> {
    const rootDir = path.resolve(projectDir);
    const generatedDir = path.join(rootDir, "generated");
    const userDir = path.join(rootDir, "user");
    const userIncludeDir = path.join(userDir, "include");
    const userSrcDir = path.join(userDir, "src");

    const validation = validateProjectModel(project);

    await mkdir(userIncludeDir, { recursive: true });
    await mkdir(userSrcDir, { recursive: true });
    const existingUserFiles = await listFilesRecursive(userDir);

    const userHooksPath = path.join(userIncludeDir, "user_hooks.h");
    if (!(await pathExists(userHooksPath))) {
      await writeFile(userHooksPath, DEFAULT_USER_HOOKS_H, "utf8");
    }

    const preservedUserFiles = existingUserFiles.map((rel) => `user/${rel}`);

    const manifestPath = path.join(generatedDir, "manifest.json");
    let previousPaths: string[] = [];
    if (await pathExists(manifestPath)) {
      try {
        const raw = await readFile(manifestPath, "utf8");
        const prev = JSON.parse(raw) as Partial<GeneratedManifest>;
        if (Array.isArray(prev.files)) {
          previousPaths = prev.files
            .map((f) => f.path)
            .filter((p): p is string => typeof p === "string");
        }
      } catch {
        previousPaths = [];
      }
    }

    const planned = planEspIdfProjectFiles(project, undefined, this.options);
    const newPathSet = new Set(planned.files.map((f) => f.relativePath));

    for (const oldRel of previousPaths) {
      if (newPathSet.has(oldRel)) continue;
      const parts = oldRel.replace(/\\/g, "/").split("/").filter(Boolean);
      const target = path.resolve(generatedDir, ...parts);
      const relCheck = path.relative(generatedDir, target);
      if (!relCheck.startsWith("..") && !path.isAbsolute(relCheck)) {
        await rm(target, { force: true });
      }
    }

    await mkdir(generatedDir, { recursive: true });
    const filesWritten: string[] = [];

    for (const f of planned.files) {
      const parts = f.relativePath.split("/").filter(Boolean);
      const absPath = path.join(generatedDir, ...parts);
      await mkdir(path.dirname(absPath), { recursive: true });
      // 内容未变不重写，保留增量编译
      const prev = (await pathExists(absPath)) ? await readFile(absPath, "utf8") : null;
      if (prev !== f.content) {
        // 已存在的 sdkconfig 会盖过新的 sdkconfig.defaults
        if (prev !== null && f.relativePath === "firmware/sdkconfig.defaults") {
          await rm(path.join(path.dirname(absPath), "sdkconfig"), { force: true });
        }
        await writeFile(absPath, f.content, "utf8");
      }
      filesWritten.push(`generated/${f.relativePath}`);
    }

    const sourceMapPath = path.join(generatedDir, "source-map.json");
    await writeFile(sourceMapPath, JSON.stringify(planned.sourceMap, null, 2) + "\n", "utf8");
    filesWritten.push("generated/source-map.json");

    await writeFile(manifestPath, JSON.stringify(planned.manifest, null, 2) + "\n", "utf8");
    filesWritten.push("generated/manifest.json");

    return {
      outputDir: path.join(generatedDir, "firmware"),
      filesWritten,
      preservedUserFiles,
      manifest: planned.manifest,
      diagnostics: [...validation.diagnostics, ...planned.backendDiagnostics],
    };
  }
}

export function createEspIdfCodeGenerator(options?: CodegenOptions): DefaultEspIdfCodeGenerator {
  return new DefaultEspIdfCodeGenerator(options);
}

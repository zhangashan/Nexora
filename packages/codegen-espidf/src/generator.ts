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
} from "@nexora/core-model";
import { emitAssetsComponent, emitDebugAgentComponent } from "./assetsAndDebugEmitter.js";
import { emitBspComponent } from "./bspEmitter.js";
import { emitLogicComponent } from "./logicEmitter.js";
import { emitTopLevelProjectFiles } from "./projectFilesEmitter.js";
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
  projectModelHash: string;
  files: EmittedFile[];
  sourceMap: GeneratedSourceMapFile;
  manifest: GeneratedManifest;
}

export function planEspIdfProjectFiles(
  project: NexoraProject,
  nowIso: string = new Date().toISOString()
): PlannedEspIdfOutput {
  const projectModelHash = computeProjectModelHash(project);

  const files: EmittedFile[] = [
    ...emitTopLevelProjectFiles(project),
    ...emitBspComponent(project),
    ...emitUiComponent(project),
    ...emitLogicComponent(project),
    ...emitAssetsComponent(project),
    ...emitDebugAgentComponent(project, projectModelHash),
  ];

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
    projectModelHash,
    files,
    sourceMap,
    manifest,
  };
}

export class DefaultEspIdfCodeGenerator implements EspIdfCodeGenerator {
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

    const planned = planEspIdfProjectFiles(project);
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
      await writeFile(absPath, f.content, "utf8");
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
      diagnostics: validation.diagnostics,
    };
  }
}

export function createEspIdfCodeGenerator(): DefaultEspIdfCodeGenerator {
  return new DefaultEspIdfCodeGenerator();
}

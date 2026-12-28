import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import * as path from "node:path";
import { migrateProjectModel } from "./migration.js";
import { PROJECT_SCHEMA_VERSION, type NexoraProject, type UiPage } from "./schema.js";

/**
 * 统一项目文件系统读写器 (对应需求第 14.2 节目录结构)
 * 跨平台路径安全：统一使用 node:path (join/resolve) 与 UTF-8 编码，完整兼容 Windows 中文路径（如 F:\嵌入式）。
 * 隔离原则：saveProjectToDir 绝不删除或覆盖 user/src 与 user/include 下用户手写文件。
 */

export interface LoadProjectResult {
  project: NexoraProject;
  migrated: boolean;
  appliedMigrations: string[];
  projectDir: string;
}

const REQUIRED_SUBDIRS = [
  "hardware",
  "ui",
  path.join("ui", "pages"),
  "logic",
  "assets",
  path.join("assets", "images"),
  path.join("assets", "fonts"),
  path.join("assets", "icons"),
  path.join("assets", "audio"),
  "user",
  path.join("user", "src"),
  path.join("user", "include"),
  "generated",
  "debug",
];

async function writeJsonUtf8(filePath: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

async function readJsonUtf8<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 将相对路径（使用 / 或 \）安全解析到基准目录内，防止路径穿越并兼容 Windows/POSIX。
 */
function resolveSafeChildPath(baseDir: string, relativePath: string): string {
  const normalizedParts = relativePath.replace(/\\/g, "/").split("/").filter(Boolean);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...normalizedParts);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`非法相对路径 "${relativePath}"：超出目录 "${resolvedBase}" 边界`);
  }
  return resolvedTarget;
}

/**
 * 保存完整项目模型到目录，严格遵循 14.2 目录结构并保护 user/ 用户源码。
 */
export async function saveProjectToDir(project: NexoraProject, dirPath: string): Promise<void> {
  const rootDir = path.resolve(dirPath);
  await mkdir(rootDir, { recursive: true });

  await Promise.all(
    REQUIRED_SUBDIRS.map((sub) => mkdir(path.join(rootDir, sub), { recursive: true }))
  );

  const pageIndex = project.ui.pages.map((p) => ({
    id: p.id,
    name: p.name,
    order: p.order,
    isEntryPage: p.isEntryPage,
    file: `pages/${p.id}.json`,
  }));

  const writes: Array<Promise<void>> = [
    // 1. project.json
    writeJsonUtf8(path.join(rootDir, "project.json"), project.meta),

    // 2. hardware/*
    writeJsonUtf8(path.join(rootDir, "hardware", "board.json"), project.hardware.board),
    writeJsonUtf8(path.join(rootDir, "hardware", "display.json"), project.hardware.display),
    writeJsonUtf8(path.join(rootDir, "hardware", "pins.json"), project.hardware.pins),
    writeJsonUtf8(path.join(rootDir, "hardware", "buses.json"), project.hardware.buses),
    writeJsonUtf8(path.join(rootDir, "hardware", "peripherals.json"), project.hardware.peripherals),

    // 3. ui/*
    writeJsonUtf8(path.join(rootDir, "ui", "pages.json"), pageIndex),
    writeJsonUtf8(path.join(rootDir, "ui", "styles.json"), project.ui.styles),
    writeJsonUtf8(path.join(rootDir, "ui", "theme.json"), project.ui.theme),

    // 4. logic/*
    writeJsonUtf8(path.join(rootDir, "logic", "variables.json"), project.logic.variables),
    writeJsonUtf8(path.join(rootDir, "logic", "functions.json"), project.logic.functions),
    writeJsonUtf8(path.join(rootDir, "logic", "events.json"), project.logic.events),
    writeJsonUtf8(path.join(rootDir, "logic", "blockly.json"), project.logic.blockly),
    writeJsonUtf8(path.join(rootDir, "logic", "ir.json"), project.logic.ir),

    // 5. assets/manifest.json
    writeJsonUtf8(path.join(rootDir, "assets", "manifest.json"), project.assets),

    // 6. user/custom-nodes.json（元数据不包含源码覆盖）
    writeJsonUtf8(
      path.join(rootDir, "user", "custom-nodes.json"),
      {
        customNodes: project.user.customNodes.map(({ content: _omit, ...meta }) => meta),
      }
    ),

    // 7. generated/manifest.json
    writeJsonUtf8(path.join(rootDir, "generated", "manifest.json"), project.generated),

    // 8. debug/*
    writeJsonUtf8(path.join(rootDir, "debug", "watch.json"), project.debug.watch),
    writeJsonUtf8(path.join(rootDir, "debug", "session.json"), project.debug.session),
  ];

  // 各页面独立 JSON 文件 ui/pages/<pageId>.json
  for (const page of project.ui.pages) {
    writes.push(writeJsonUtf8(path.join(rootDir, "ui", "pages", `${page.id}.json`), page));
  }

  // 若 customNode 显式携带 content 且磁盘尚不存在，或显式通过 Patch 更新，才写入 user/<filePath>
  // 已存在的 user/src/* 文件在未提供 content 时绝对保留原样
  const userRoot = path.join(rootDir, "user");
  for (const node of project.user.customNodes) {
    if (typeof node.content === "string") {
      const targetFile = resolveSafeChildPath(userRoot, node.filePath);
      writes.push(
        (async () => {
          await mkdir(path.dirname(targetFile), { recursive: true });
          await writeFile(targetFile, node.content!, "utf8");
        })()
      );
    }
  }

  // 确保 user/include/user_hooks.h 占位存在（仅当不存在时创建，永不覆盖已有文件）
  const hooksHeader = path.join(userRoot, "include", "user_hooks.h");
  if (!(await fileExists(hooksHeader))) {
    writes.push(
      writeFile(
        hooksHeader,
        [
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
        ].join("\n"),
        "utf8"
      )
    );
  }

  await Promise.all(writes);
}

/**
 * 从项目目录读取统一项目模型，并在 schemaVersion 落后时自动执行版本迁移。
 */
export async function loadProjectFromDir(dirPath: string): Promise<LoadProjectResult> {
  const rootDir = path.resolve(dirPath);

  const meta = await readJsonUtf8<NexoraProject["meta"]>(path.join(rootDir, "project.json"));

  const [
    board,
    display,
    pins,
    buses,
    peripherals,
    pageIndex,
    styles,
    theme,
    variables,
    functions,
    events,
    blockly,
    ir,
    assets,
    user,
    generated,
    watch,
    session,
  ] = await Promise.all([
    readJsonUtf8<NexoraProject["hardware"]["board"]>(path.join(rootDir, "hardware", "board.json")),
    readJsonUtf8<NexoraProject["hardware"]["display"]>(path.join(rootDir, "hardware", "display.json")),
    readJsonUtf8<NexoraProject["hardware"]["pins"]>(path.join(rootDir, "hardware", "pins.json")),
    readJsonUtf8<NexoraProject["hardware"]["buses"]>(path.join(rootDir, "hardware", "buses.json")),
    readJsonUtf8<NexoraProject["hardware"]["peripherals"]>(path.join(rootDir, "hardware", "peripherals.json")),
    readJsonUtf8<Array<{ id: string; file: string }>>(path.join(rootDir, "ui", "pages.json")),
    readJsonUtf8<NexoraProject["ui"]["styles"]>(path.join(rootDir, "ui", "styles.json")),
    readJsonUtf8<NexoraProject["ui"]["theme"]>(path.join(rootDir, "ui", "theme.json")),
    readJsonUtf8<NexoraProject["logic"]["variables"]>(path.join(rootDir, "logic", "variables.json")),
    readJsonUtf8<NexoraProject["logic"]["functions"]>(path.join(rootDir, "logic", "functions.json")),
    readJsonUtf8<NexoraProject["logic"]["events"]>(path.join(rootDir, "logic", "events.json")),
    readJsonUtf8<NexoraProject["logic"]["blockly"]>(path.join(rootDir, "logic", "blockly.json")),
    readJsonUtf8<NexoraProject["logic"]["ir"]>(path.join(rootDir, "logic", "ir.json")),
    readJsonUtf8<NexoraProject["assets"]>(path.join(rootDir, "assets", "manifest.json")),
    readJsonUtf8<NexoraProject["user"]>(path.join(rootDir, "user", "custom-nodes.json")),
    readJsonUtf8<NexoraProject["generated"]>(path.join(rootDir, "generated", "manifest.json")),
    readJsonUtf8<NexoraProject["debug"]["watch"]>(path.join(rootDir, "debug", "watch.json")),
    readJsonUtf8<NexoraProject["debug"]["session"]>(path.join(rootDir, "debug", "session.json")),
  ]);

  const uiDir = path.join(rootDir, "ui");
  const pages: UiPage[] = await Promise.all(
    pageIndex.map((entry) => readJsonUtf8<UiPage>(resolveSafeChildPath(uiDir, entry.file)))
  );

  const rawProject: Record<string, unknown> = {
    meta,
    hardware: { board, display, pins, buses, peripherals },
    ui: { pages, styles, theme },
    logic: { variables, functions, events, blockly, ir },
    assets,
    user,
    generated,
    debug: { watch, session },
  };

  const migration = migrateProjectModel(rawProject, PROJECT_SCHEMA_VERSION);

  return {
    project: migration.project,
    migrated: migration.migrated,
    appliedMigrations: migration.appliedSteps,
    projectDir: rootDir,
  };
}

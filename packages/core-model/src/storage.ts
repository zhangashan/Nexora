import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import * as path from "node:path";
import { isValidObjectId } from "./ids.js";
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

/** 页面 ID 作为文件名时允许的安全标识符：字母、数字、下划线、连字符，长度 1–128。 */
const SAFE_PAGE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * 校验页面 ID 可安全用作 `ui/pages/<id>.json` 文件名。
 * 拒绝 `..`、路径分隔符、控制字符，并要求符合稳定页面 ID 格式（`page_...`）。
 */
export function assertSafePageId(pageId: unknown): asserts pageId is string {
  if (typeof pageId !== "string" || pageId.length === 0) {
    throw new Error("非法页面 ID：页面 ID 必须是非空字符串");
  }
  if (
    pageId.includes("..") ||
    pageId.includes("/") ||
    pageId.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(pageId) ||
    !SAFE_PAGE_ID_PATTERN.test(pageId) ||
    !isValidObjectId(pageId, "page")
  ) {
    throw new Error(`非法页面 ID "${pageId}"：禁止路径穿越或不安全标识符`);
  }
}

/**
 * 将相对路径（使用 / 或 \\）安全解析到基准目录内的文件，防止路径穿越并兼容 Windows/POSIX。
 * 解析结果必须严格位于 baseDir 之内，且不能等于 baseDir 本身。
 */
export function resolveSafeChildPath(baseDir: string, relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new Error("非法相对路径：路径必须是非空字符串");
  }
  if (/[\u0000-\u001f\u007f]/.test(relativePath)) {
    throw new Error(`非法相对路径 "${relativePath}"：包含控制字符`);
  }

  const normalized = relativePath.replace(/\\/g, "/");
  if (
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new Error(`非法相对路径 "${relativePath}"：不允许绝对路径`);
  }

  const normalizedParts = normalized.split("/").filter((part) => part.length > 0 && part !== ".");
  if (normalizedParts.some((part) => part === "..")) {
    throw new Error(`非法相对路径 "${relativePath}"：禁止 ".." 路径段`);
  }
  if (normalizedParts.length === 0) {
    throw new Error(`非法相对路径 "${relativePath}"：目标不能是基准目录本身`);
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...normalizedParts);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (
    rel.length === 0 ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    path.isAbsolute(rel)
  ) {
    throw new Error(`非法相对路径 "${relativePath}"：超出目录 "${resolvedBase}" 边界`);
  }
  return resolvedTarget;
}

function resolvePageFilePath(pagesDir: string, pageId: unknown): string {
  assertSafePageId(pageId);
  return resolveSafeChildPath(pagesDir, `${pageId}.json`);
}

/**
 * 保存完整项目模型到目录，严格遵循 14.2 目录结构并保护 user/ 用户源码。
 */
export async function saveProjectToDir(project: NexoraProject, dirPath: string): Promise<void> {
  const rootDir = path.resolve(dirPath);

  // 在写入任何文件之前校验全部页面 ID，避免非法 ID 被写入 pages.json 或拼出项目目录之外的路径。
  for (const page of project.ui.pages) {
    assertSafePageId(page.id);
  }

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
    const pagesDir = path.join(rootDir, "ui", "pages");
    writes.push(writeJsonUtf8(resolvePageFilePath(pagesDir, page.id), page));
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
  const pagesDir = path.join(uiDir, "pages");
  const pages: UiPage[] = await Promise.all(
    pageIndex.map((entry) => {
      // 索引中的 id 与 file 都来自磁盘，必须同时通过标识符与目录边界检查。
      if (entry && typeof entry === "object" && "id" in entry && entry.id !== undefined) {
        assertSafePageId(entry.id);
      }
      const fileRef = typeof entry?.file === "string" ? entry.file : "";
      const resolved = resolveSafeChildPath(uiDir, fileRef);
      // 页面文件必须落在 ui/pages/ 内，防止索引把读取指向 ui/ 下的其它文件或项目外路径。
      const pagesRoot = path.resolve(pagesDir);
      const relToPages = path.relative(pagesRoot, resolved);
      if (
        relToPages.length === 0 ||
        relToPages === ".." ||
        relToPages.startsWith(`..${path.sep}`) ||
        relToPages.startsWith("../") ||
        path.isAbsolute(relToPages)
      ) {
        throw new Error(`非法页面文件路径 "${fileRef}"：必须位于 ui/pages 目录内`);
      }
      return readJsonUtf8<UiPage>(resolved);
    })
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

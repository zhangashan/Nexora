import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkReferentialIntegrity,
  createEsp32S3MotorDemoProject,
  loadProjectFromDir,
  saveProjectToDir,
  validateProjectModel,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

describe("文件系统读写 (14.2 目录结构) 与基准模板验证", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("支持含中文路径的目录读写往返，且不覆盖 user/src 下的用户手写源码", async () => {
    const baseTmp = await mkdtemp(path.join(os.tmpdir(), "nexora-fs-"));
    tempDirs.push(baseTmp);
    // 模拟 Windows F:\嵌入式\演示工程 中文目录
    const projectDir = path.join(baseTmp, "嵌入式", "电机控制工程");

    const project = createEsp32S3MotorDemoProject();
    await saveProjectToDir(project, projectDir);

    // 用户在 user/src/ 下手写自定义驱动文件
    const userFile = path.join(projectDir, "user", "src", "my_custom_driver.c");
    const userContent = "// 用户手写电机保护驱动，严禁被覆盖\nvoid my_custom_guard(void) {}\n";
    await writeFile(userFile, userContent, "utf8");

    // 再次保存项目模型更新
    project.meta.description = "更新后的工程描述";
    await saveProjectToDir(project, projectDir);

    // 验证用户源码完好无损
    const preserved = await readFile(userFile, "utf8");
    expect(preserved).toBe(userContent);

    // 验证加载往返完全一致
    const loaded = await loadProjectFromDir(projectDir);
    expect(loaded.migrated).toBe(false);
    expect(loaded.project.meta.description).toBe("更新后的工程描述");
    expect(loaded.project.ui.pages[0].widgets).toHaveLength(4);
    expect(validateProjectModel(loaded.project).valid).toBe(true);
    expect(checkReferentialIntegrity(loaded.project).valid).toBe(true);
  });

  it("磁盘上的首期基准演示工程模板 templates/esp32s3-st7789-motor-demo 可无错加载并校验通过", async () => {
    const templateDir = path.join(REPO_ROOT, "templates", "esp32s3-st7789-motor-demo");
    const loaded = await loadProjectFromDir(templateDir);
    expect(loaded.project.hardware.board.chip).toBe("esp32s3");
    expect(loaded.project.hardware.display.driverIc).toBe("ST7789");
    expect(loaded.project.hardware.display.width).toBe(240);
    expect(loaded.project.hardware.display.height).toBe(320);
    expect(validateProjectModel(loaded.project).valid).toBe(true);
    expect(checkReferentialIntegrity(loaded.project).valid).toBe(true);
  });
});

describe("SEC-04 页面 ID 路径穿越防护", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  const traversalIds = [
    "../evil",
    "../../../nexsec_traversal_poc",
    "a/b",
    "a\\b",
    "page_main\u0000",
    "page_../evil",
    "..",
    "page_main/../../outside",
  ];

  it("saveProjectToDir 拒绝路径穿越页面 ID，且不会写出项目目录之外", async () => {
    const baseTmp = await mkdtemp(path.join(os.tmpdir(), "nexora-sec04-save-"));
    tempDirs.push(baseTmp);
    const projectDir = path.join(baseTmp, "proj");

    for (const badId of traversalIds) {
      const project = createEsp32S3MotorDemoProject();
      project.ui.pages[0].id = badId as typeof project.ui.pages[0].id;
      await expect(saveProjectToDir(project, projectDir)).rejects.toThrow(/非法页面 ID/);
    }

    const escaped = path.join(baseTmp, "nexsec_traversal_poc.json");
    const escapedEvil = path.join(baseTmp, "evil.json");
    await expect(readFile(escaped, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(escapedEvil, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("loadProjectFromDir 拒绝 pages.json 中的路径穿越 file/id", async () => {
    const baseTmp = await mkdtemp(path.join(os.tmpdir(), "nexora-sec04-load-"));
    tempDirs.push(baseTmp);
    const projectDir = path.join(baseTmp, "proj");
    const project = createEsp32S3MotorDemoProject();
    await saveProjectToDir(project, projectDir);

    const outside = path.join(baseTmp, "outside.json");
    await writeFile(outside, JSON.stringify(project.ui.pages[0]), "utf8");

    const pagesJson = path.join(projectDir, "ui", "pages.json");
    const attacks = [
      { id: "page_main", file: "../../outside.json" },
      { id: "page_main", file: "..\\..\\outside.json" },
      { id: "../evil", file: "pages/page_main.json" },
      { id: "page_main", file: "pages/page_main.json\u0000" },
      { id: "a/b", file: "pages/page_main.json" },
    ];

    for (const attack of attacks) {
      await writeFile(pagesJson, JSON.stringify([attack], null, 2), "utf8");
      await expect(loadProjectFromDir(projectDir)).rejects.toThrow(/非法/);
    }
  });
});

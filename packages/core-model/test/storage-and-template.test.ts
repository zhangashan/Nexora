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

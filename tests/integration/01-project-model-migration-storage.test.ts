import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_SCHEMA_VERSION,
  analyzeDeletionImpact,
  checkReferentialIntegrity,
  createEsp32S3MotorDemoProject,
  loadProjectFromDir,
  migrateProjectModel,
  saveProjectToDir,
  validateProjectModel,
} from "@nexora/core-model";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("① 项目模型序列化/反序列化、版本迁移与中文目录路径读写", () => {
  it("基准演示工程满足 Schema 校验、稳定 ID 唯一性与引用完整性", () => {
    const project = createEsp32S3MotorDemoProject();
    expect(project.meta.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);

    const validation = validateProjectModel(project);
    expect(validation.valid).toBe(true);
    expect(validation.errorCount).toBe(0);

    const integrity = checkReferentialIntegrity(project);
    expect(integrity.valid).toBe(true);
    expect(integrity.danglingReferences).toHaveLength(0);

    // 关键依赖删除影响分析准确
    const btnImpact = analyzeDeletionImpact(project, "widget_btn_start");
    expect(btnImpact.canDeleteSafely).toBe(false);
    expect(btnImpact.impacts.some((i) => i.dependentId === "event_btn_start_click")).toBe(true);
  });

  it("支持在包含中文字符与空格的目录路径下保存与加载往返一致，且相对路径使用正斜杠规范化", async () => {
    const project = createEsp32S3MotorDemoProject();
    project.assets.entries.push({
      id: "asset_img_motor_icon",
      kind: "image",
      name: "电机图标",
      relativePath: "assets/images/motor_icon.png",
      mimeType: "image/png",
      byteSize: 4096,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      width: 48,
      height: 48,
      colorFormat: "rgb565",
    });

    const chineseDir = await makeTempDir("nexora-中文工程-嵌入式测试-");
    await saveProjectToDir(project, chineseDir);

    // 验证标准目录结构与文件已落盘
    const projectJsonPath = path.join(chineseDir, "project.json");
    const st = await stat(projectJsonPath);
    expect(st.isFile()).toBe(true);

    // 反序列化往返校验
    const loaded = await loadProjectFromDir(chineseDir);
    expect(loaded.migrated).toBe(false);
    expect(loaded.project.meta.id).toBe(project.meta.id);
    expect(loaded.project.meta.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(loaded.project.ui.pages).toEqual(project.ui.pages);
    expect(loaded.project.hardware).toEqual(project.hardware);
    expect(loaded.project.logic.variables).toEqual(project.logic.variables);
    expect(loaded.project.logic.events).toEqual(project.logic.events);

    // 确认资产相对路径保持正斜杠规范化（兼容 Windows 中文路径 F:\嵌入式）
    const manifestRaw = await readFile(path.join(chineseDir, "assets", "manifest.json"), "utf8");
    expect(manifestRaw).toContain("assets/images/motor_icon.png");
    expect(manifestRaw).not.toContain("\\\\");

    expect(validateProjectModel(loaded.project).valid).toBe(true);
    expect(checkReferentialIntegrity(loaded.project).valid).toBe(true);
  });

  it("支持旧版本模型（0.9.0）自动迁移到当前版本并保持数据完整", () => {
    const current = createEsp32S3MotorDemoProject();
    const legacyRaw: Record<string, unknown> = {
      meta: {
        ...current.meta,
        schemaVersion: "0.9.0",
      },
      hardware: current.hardware,
      ui: current.ui,
      logic: current.logic,
      assets: current.assets,
    };

    const migrated = migrateProjectModel(legacyRaw);
    expect(migrated.migrated).toBe(true);
    expect(migrated.fromVersion).toBe("0.9.0");
    expect(migrated.toVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(migrated.project.meta.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(validateProjectModel(migrated.project).valid).toBe(true);
    expect(checkReferentialIntegrity(migrated.project).valid).toBe(true);
  });
});

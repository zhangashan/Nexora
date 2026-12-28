import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyProjectPatch, createEsp32S3MotorDemoProject, type GeneratedManifest } from "@nexora/core-model";
import { createEspIdfCodeGenerator } from "../../packages/codegen-espidf/src/index.js";
import {
  createUiDesignerController,
  createWidgetFromCatalog,
} from "../../packages/ui-designer/src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nexora-ui-codegen-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("② UI 控件属性与 ESP-IDF/LVGL 生成代码一致性及 generated/user 隔离", () => {
  it("修改按钮/文字/图片/指示灯属性与样式后，生成的 LVGL C 代码应严格保持一致", async () => {
    let project = createEsp32S3MotorDemoProject();
    const designer = createUiDesignerController({
      getProject: () => project,
      dispatchPatch: (patch) => {
        const r = applyProjectPatch(project, patch);
        if (r.applied) project = r.project;
        return r;
      },
    });
    const page = designer.getActivePage()!;

    const imgWidget = createWidgetFromCatalog(page.id, "image", {
      name: "Logo图片",
      x: 96,
      y: 28,
      width: 48,
      height: 48,
      zIndex: 20,
    });
    designer.addWidget(page.id, imgWidget);
    expect(project.ui.pages[0]!.widgets.some((w) => w.id === imgWidget.id)).toBe(true);

    const activePage = project.ui.pages[0]!;
    const btn = activePage.widgets.find((w) => w.id === "widget_btn_start")!;
    btn.x = 32;
    btn.y = 188;
    btn.width = 176;
    btn.height = 54;
    btn.props.text = "立即启动电机";
    btn.style.backgroundColor = "#16A34A";

    const statusLbl = activePage.widgets.find((w) => w.id === "widget_lbl_status")!;
    statusLbl.props.text = "待机中";
    statusLbl.style.textColor = "#FACC15";

    const outDir = await makeTempDir();
    const generator = createEspIdfCodeGenerator();
    const res = await generator.generateProject(project, outDir);
    expect(res.diagnostics.filter((d) => d.severity === "error")).toHaveLength(0);

    const uiC = await readFile(
      path.join(outDir, "generated/firmware/components/nexora_ui/nexora_ui.c"),
      "utf8"
    );

    expect(uiC).toContain("ui_widget_btn_start = lv_button_create(ui_page_main);");
    expect(uiC).toContain("lv_obj_set_pos(ui_widget_btn_start, 32, 188);");
    expect(uiC).toContain("lv_obj_set_size(ui_widget_btn_start, 176, 54);");
    expect(uiC).toContain("立即启动电机");
    expect(uiC).toContain("0x16A34A");

    expect(uiC).toContain("ui_widget_lbl_status = lv_label_create(ui_page_main);");
    expect(uiC).toContain("待机中");
    expect(uiC).toContain("0xFACC15");

    expect(uiC).toContain("lv_image_create(ui_page_main);");
    expect(uiC).toContain("ui_widget_led_status = lv_led_create(ui_page_main);");
    expect(uiC).toContain("/* @nexora-map widget=widget_btn_start page=page_main */");
    expect(uiC).toContain("nexora_on_event_btn_start_click");
  });

  it("重复生成代码严禁覆盖 user/ 目录中的用户手写代码，且 CMake 与 app_main 正确挂载扩展入口", async () => {
    const project = createEsp32S3MotorDemoProject();
    const outDir = await makeTempDir();

    const userSrcDir = path.join(outDir, "user", "src");
    const userIncDir = path.join(outDir, "user", "include");
    await mkdir(userSrcDir, { recursive: true });
    await mkdir(userIncDir, { recursive: true });

    const userCustomC = '#include "user_hooks.h"\nvoid nexora_user_on_boot(void) {\n  /* user-owned PID init v1 */\n}\n';
    const userCustomH = "#pragma once\nvoid nexora_user_on_boot(void);\nvoid user_pid_step(float target);\n";
    await writeFile(path.join(userSrcDir, "user_pid.c"), userCustomC, "utf8");
    await writeFile(path.join(userIncDir, "user_hooks.h"), userCustomH, "utf8");

    const generator = createEspIdfCodeGenerator();
    const first = await generator.generateProject(project, outDir);
    expect(first.manifest.files.length).toBeGreaterThan(0);

    project.ui.pages[0]!.widgets[0]!.props.text = "二次生成标题";
    const second = await generator.generateProject(project, outDir);
    expect(second.manifest.projectModelHash).not.toBe(first.manifest.projectModelHash);

    expect(await readFile(path.join(userSrcDir, "user_pid.c"), "utf8")).toBe(userCustomC);
    expect(await readFile(path.join(userIncDir, "user_hooks.h"), "utf8")).toBe(userCustomH);

    const manifestRaw = await readFile(path.join(outDir, "generated", "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw) as GeneratedManifest;
    expect(manifest.files.every((f) => f.sha256.length === 64)).toBe(true);
    expect(manifest.files.some((f) => f.path.includes("user/"))).toBe(false);

    const topCmake = await readFile(path.join(outDir, "generated/firmware/CMakeLists.txt"), "utf8");
    expect(topCmake).toContain("../../user/include");
    expect(topCmake).toContain("../../user/src");

    const appMain = await readFile(path.join(outDir, "generated/firmware/main/app_main.c"), "utf8");
    expect(appMain).toContain("nexora_user_on_boot()");
  });
});

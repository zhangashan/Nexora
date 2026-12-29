import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOT, guiRequire, loadGui } from "./gui-harness.js";

const React = guiRequire("react");
const { renderToStaticMarkup } = guiRequire("react-dom/server");
const demo = JSON.parse(readFileSync(join(ROOT, "fixtures/demo-project.json"), "utf8"));
let g: any;
let cleanup: () => void;
const html = (C: any) => renderToStaticMarkup(React.createElement(C, { vm: {} }));

beforeAll(async () => {
  ({ mod: g, cleanup } = await loadGui(`
    export * from './nexora/code-mode';
    export * from './nexora/code-mode/nav';
    export * from './nexora/code-mode/files';
    export * as core from './nexora/core';
  `));
});
afterAll(() => cleanup?.());

describe("代码模式组件", () => {
  it("按钮渲染并可往返切换", () => {
    g.core.navigateTo("screen");
    const before = html(g.CodeModeButton);
    expect(before).toContain('data-testid="code-mode-code-mode-button"');
    expect(before).toContain("C 代码");
    expect(before).toContain("切换到代码模式");
    expect(before).toContain('aria-pressed="false"');
    g.toggleCodeMode();
    expect(g.core.getCurrentView()).toBe("code");
    expect(html(g.CodeModeButton)).toContain('aria-pressed="true"');
    g.toggleCodeMode();
    expect(g.core.getCurrentView()).toBe("screen");
  });

  it("视图含三组文件，逻辑源码支持同步回积木", () => {
    const out = html(g.CodeModeView);
    for (const id of [
      "code-mode-code-mode-view",
      "code-mode-group-logic",
      "code-mode-group-user",
      "code-mode-group-generated",
      "code-mode-notice",
      "code-mode-sync-to-blocks",
    ]) {
      expect(out).toContain(`data-testid="${id}"`);
    }
    expect(out).toContain("同步回积木");
  });

  it("文件列表来自项目模型", () => {
    const p = { ...demo, user: { customNodes: [{ filePath: "src/a.c", content: "int a;" }] }, generated: { files: [{ path: "firmware/main.c" }] } };
    const [logic, user, gen] = g.buildFileGroups(p);
    expect(logic.files[0].content).toContain("int32_t g_motor_speed = 1200;");
    expect(user.files[0]).toEqual({ id: "user/src/a.c", name: "src/a.c", content: "int a;" });
    expect(gen.files[0].id).toBe("generated/firmware/main.c");
  });

  it("中英文案键一致", () => {
    expect(Object.keys(g.messages.en).sort()).toEqual(Object.keys(g.messages["zh-cn"]).sort());
  });
});

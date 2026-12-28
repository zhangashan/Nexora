import { describe, expect, it } from "vitest";
import { createEsp32S3MotorDemoProject, type CodeEditorDocument } from "@nexora/core-model";
import {
  buildProjectFileTree,
  createCodeEditorController,
  findMatchingBracket,
  formatCCode,
  getCompletionSuggestions,
  replaceAcrossDocuments,
  replaceInDocument,
  searchAcrossDocuments,
  searchInDocument,
  tokenizeCCode,
} from "../src/index.js";

function sampleDocs(): CodeEditorDocument[] {
  return [
    {
      filePath: "generated/logic/nexora_logic.c",
      language: "c",
      zone: "generated",
      readOnly: false,
      content: [
        '#include "nexora_logic.h"',
        "void nexora_logic_setup(void) {",
        '  nexora_ui_set_text("widget_lbl_status", "已停止");',
        "}",
      ].join("\n"),
    },
    {
      filePath: "user/src/motor_hooks.c",
      language: "c",
      zone: "user",
      readOnly: false,
      content: "void nexora_user_on_boot(void) {\n  // motor boot hook\n  int speed = 100;\n}",
    },
    {
      filePath: "framework/esp-idf/components/driver/gpio.c",
      language: "c",
      zone: "framework",
      readOnly: true,
      content: "int gpio_set_level(int gpio_num, int level) {\n  // motor framework driver\n  return 0;\n}",
    },
  ];
}

describe("@nexora/code-editor", () => {
  it("classifies generated/, user/, and read-only framework/ files and blocks framework edits", () => {
    const docs = sampleDocs();
    const tree = buildProjectFileTree(docs);
    expect(tree.map((g) => g.zone)).toEqual(["user", "generated", "framework"]);
    expect(tree[2]!.readOnly).toBe(true);
    expect(tree[2]!.children![0]!.readOnly).toBe(true);

    const ctrl = createCodeEditorController();
    for (const d of docs) ctrl.openDocument(d);
    expect(ctrl.getOpenTabs().length).toBe(3);

    const fwAttempt = ctrl.updateDocumentContent(
      "framework/esp-idf/components/driver/gpio.c",
      "// hacked"
    );
    expect(fwAttempt.ok).toBe(false);
    expect(fwAttempt.reason).toContain("只读");

    const userEdit = ctrl.updateDocumentContent("user/src/motor_hooks.c", "// updated");
    expect(userEdit.ok).toBe(true);
    expect(ctrl.isDirty("user/src/motor_hooks.c")).toBe(true);
    ctrl.markSaved("user/src/motor_hooks.c");
    expect(ctrl.isDirty("user/src/motor_hooks.c")).toBe(false);
  });

  it("supports C/C++ syntax highlighting, bracket matching, formatting, and project-aware completions", () => {
    const tokens = tokenizeCCode('#include <stdint.h>\nstatic int32_t g_val = 42; // comment\nconst char* s = "hi";');
    expect(tokens[0]![0]!.kind).toBe("preprocessor");
    expect(tokens[1]!.some((t) => t.kind === "keyword" && t.text === "static")).toBe(true);
    expect(tokens[1]!.some((t) => t.kind === "type" && t.text === "int32_t")).toBe(true);
    expect(tokens[1]!.some((t) => t.kind === "number" && t.text === "42")).toBe(true);
    expect(tokens[1]!.some((t) => t.kind === "comment")).toBe(true);
    expect(tokens[2]!.some((t) => t.kind === "string" && t.text === '"hi"')).toBe(true);

    const bracketSrc = 'if (ok) { const char* x = "}"; return (1 + 2); }';
    const openBraceIdx = bracketSrc.indexOf("{");
    const matched = findMatchingBracket(bracketSrc, openBraceIdx);
    expect(matched).not.toBeNull();
    expect(matched!.closeOffset).toBe(bracketSrc.length - 1);

    const messy = '#include <stdio.h>\nvoid foo(void) {\nif (1) {\nprintf("ok");\n}\n}';
    const formatted = formatCCode(messy, 2);
    expect(formatted).toBe('#include <stdio.h>\nvoid foo(void) {\n  if (1) {\n    printf("ok");\n  }\n}\n');

    const project = createEsp32S3MotorDemoProject();
    expect(getCompletionSuggestions(project, "g_motor").some((c) => c.label === "g_motor_running")).toBe(true);
    expect(getCompletionSuggestions(project, "widget_btn").some((c) => c.label === "widget_btn_start")).toBe(true);
    expect(getCompletionSuggestions(project, "periph_").some((c) => c.label === "periph_motor_ctrl")).toBe(true);
    expect(getCompletionSuggestions(project, "GPIO_NUM_5").some((c) => c.label === "GPIO_NUM_5")).toBe(true);
  });

  it("supports single-file & cross-file search/replace (case-sensitive, regex) while skipping read-only framework files", () => {
    const docs = sampleDocs();
    const singleMatches = searchInDocument(docs[0]!, "nexora_\\w+", { useRegex: true });
    expect(singleMatches.length).toBeGreaterThanOrEqual(3);

    const across = searchAcrossDocuments(docs, "motor", { caseSensitive: false });
    expect(across.length).toBe(2);

    const blocked = replaceInDocument(docs[2]!, "motor", "servo");
    expect(blocked.blocked).toBe(true);

    const batch = replaceAcrossDocuments(docs, "motor", "servo");
    expect(batch.totalReplaced).toBe(1);
    expect(batch.skippedReadOnlyFiles).toEqual(["framework/esp-idf/components/driver/gpio.c"]);
  });

  it("supports diagnostics annotation and line/column reveal navigation", () => {
    const ctrl = createCodeEditorController();
    for (const d of sampleDocs()) ctrl.openDocument(d);

    ctrl.setDiagnostics("generated/logic/nexora_logic.c", [
      {
        code: "C_SYNTAX_ERR",
        severity: "error",
        message: "第 3 行缺少分号",
        path: "generated/logic/nexora_logic.c:3",
      },
    ]);
    expect(ctrl.getDiagnostics("generated/logic/nexora_logic.c").length).toBe(1);
    expect(ctrl.getAllDiagnostics().length).toBe(1);

    ctrl.revealLine("generated/logic/nexora_logic.c", 3, 12);
    expect(ctrl.getActiveDocument()?.filePath).toBe("generated/logic/nexora_logic.c");
    expect(ctrl.getLastReveal()).toEqual({
      filePath: "generated/logic/nexora_logic.c",
      line: 3,
      column: 12,
    });

    ctrl.closeTab("user/src/motor_hooks.c");
    expect(ctrl.getOpenTabs().length).toBe(2);
  });
});

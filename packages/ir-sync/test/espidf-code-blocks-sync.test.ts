import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateIrExprs } from "../../block-catalog/src/index.js";
import { blocksIr } from "../../blocks-ir/src/index.js";
import { planEspIdfProjectFiles } from "../../codegen-espidf/src/index.js";
import type { NexoraProjectV2 } from "../../contracts/src/index.js";
import {
  analyzeCodeToBlocksSync,
  computeContentHash,
  computeProjectBlocksHash,
  isSyncableLogicFile,
  parseEspIdfLogicCToIr,
} from "../src/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function loadDemoProject(): NexoraProjectV2 {
  return JSON.parse(readFileSync(resolve(ROOT, "fixtures/demo-project.json"), "utf8"));
}

describe("ESP-IDF C <-> Unified IR <-> Scratch Blocks 双向同步", () => {
  it("示例项目完整往返：积木 -> IR -> ESP-IDF C -> IR -> 积木 -> IR 语义等价", () => {
    const demo = loadDemoProject();
    const ir1 = blocksIr.toIr(demo);
    expect(ir1.ok, JSON.stringify(ir1.diagnostics)).toBe(true);

    const projectWithIr: NexoraProjectV2 = {
      ...demo,
      logic: { ...demo.logic, ir: ir1.ir, events: [] },
    };

    const planned = planEspIdfProjectFiles(projectWithIr as any, "2026-12-29T00:00:00Z", {
      legacyImport: false,
    });
    const logicFile = planned.files.find((f) => f.relativePath.endsWith("nexora_logic.c"));
    expect(logicFile).toBeDefined();

    // C -> IR
    const analysis = analyzeCodeToBlocksSync({
      cCode: logicFile!.content,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });

    expect(analysis.ok, JSON.stringify(analysis.conflicts)).toBe(true);
    expect(analysis.hasSyntaxError).toBe(false);
    expect(analysis.conflicts).toEqual([]);
    expect(analysis.degradedStatements).toEqual([]);
    expect(analysis.summary.handlerCount).toBeGreaterThanOrEqual(2);
    expect(analysis.summary.convertedStatements).toBeGreaterThan(0);
    expect(analysis.summary.rawCStatements).toBe(0);
    expect(validateIrExprs(analysis.ir)).toEqual([]);

    // IR -> Blocks
    const toBlocksRes = blocksIr.toBlocks(analysis.ir, projectWithIr);
    expect(toBlocksRes.ok, JSON.stringify(toBlocksRes.diagnostics)).toBe(true);

    // Blocks -> IR 再次验证
    const syncedProject: NexoraProjectV2 = {
      ...projectWithIr,
      logic: {
        ...projectWithIr.logic,
        blocks: { format: "scratch3", vmProject: toBlocksRes.vmProject },
      },
    };
    const ir2 = blocksIr.toIr(syncedProject);
    expect(ir2.ok, JSON.stringify(ir2.diagnostics)).toBe(true);
    expect(validateIrExprs(ir2.ir)).toEqual([]);

    // 确认事件根保持一致
    const hats1 = ir1.ir.nodes.filter((n) => n.kind === "event_handler").map((n) => n.op).sort();
    const hats2 = ir2.ir.nodes.filter((n) => n.kind === "event_handler").map((n) => n.op).sort();
    expect(hats2).toEqual(hats1);

    // 再次生成 C 应 0 错误
    const replanned = planEspIdfProjectFiles(
      { ...syncedProject, logic: { ...syncedProject.logic, ir: ir2.ir } } as any,
      "2026-12-29T00:00:01Z",
      { legacyImport: false }
    );
    const errors = replanned.backendDiagnostics.filter((d) => d.severity === "error");
    expect(errors, JSON.stringify(errors)).toEqual([]);
  });

  it("编辑 C 逻辑代码（修改字面量、新增变量增量/延时/循环/条件/打印）可准确同步回积木", () => {
    const demo = loadDemoProject();
    const ir1 = blocksIr.toIr(demo);
    const projectWithIr: NexoraProjectV2 = { ...demo, logic: { ...demo.logic, ir: ir1.ir } };
    const planned = planEspIdfProjectFiles(projectWithIr as any, "2026-12-29T00:00:00Z", {
      legacyImport: false,
    });
    const origC = planned.files.find((f) => f.relativePath.endsWith("nexora_logic.c"))!.content;

    // 在启动事件处理函数中修改打印文本，并追加 vTaskDelay、变量 += 15、for 重复循环
    const editedC = origC.replace(
      'nexora_rt_print("Nexora motor demo ready");',
      [
        'nexora_rt_print("Edited from C mode");',
        "    vTaskDelay(pdMS_TO_TICKS(500));",
        "    g_motor_speed += 15;",
        "    for (int i = 0; i < 3; i++) {",
        '        ESP_LOGI(TAG, "loop tick");',
        "    }",
      ].join("\n")
    );

    const analysis = analyzeCodeToBlocksSync({
      cCode: editedC,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });

    expect(analysis.ok, JSON.stringify(analysis.conflicts)).toBe(true);
    expect(analysis.degradedStatements).toEqual([]);
    expect(analysis.ir.nodes.some((n) => n.op === "log.print" && n.params?.text === "Edited from C mode")).toBe(true);
    expect(analysis.ir.nodes.some((n) => n.op === "ctrl.delay_ms" && n.params?.ms === 500)).toBe(true);
    expect(analysis.ir.nodes.some((n) => n.op === "var.change" && n.params?.delta === 15)).toBe(true);
    expect(analysis.ir.nodes.some((n) => n.op === "ctrl.repeat" && n.params?.times === 3)).toBe(true);

    const rebuilt = blocksIr.toBlocks(analysis.ir, projectWithIr);
    expect(rebuilt.ok, JSON.stringify(rebuilt.diagnostics)).toBe(true);
    const allBlocks = Object.values(rebuilt.vmProject.targets[0]!.blocks);
    expect(allBlocks.some((b) => b.opcode === "control_wait")).toBe(true);
    expect(allBlocks.some((b) => b.opcode === "control_repeat")).toBe(true);
    expect(allBlocks.some((b) => b.opcode === "data_changevariableby")).toBe(true);
  });

  it("不可反向表示的手写 C 语句与 USER_CODE 区域优雅降级为 nxfunc_rawC 积木并保留诊断", () => {
    const demo = loadDemoProject();
    const ir1 = blocksIr.toIr(demo);
    const projectWithIr: NexoraProjectV2 = { ...demo, logic: { ...demo.logic, ir: ir1.ir } };
    const planned = planEspIdfProjectFiles(projectWithIr as any, "2026-12-29T00:00:00Z", {
      legacyImport: false,
    });
    const origC = planned.files.find((f) => f.relativePath.endsWith("nexora_logic.c"))!.content;

    const editedC = origC.replace(
      'nexora_rt_print("Nexora motor demo ready");',
      [
        'nexora_rt_print("Nexora motor demo ready");',
        "    volatile uint32_t *reg = (volatile uint32_t *)0x3FF44004;",
        "    /* USER_CODE:BEGIN custom_init */",
        "    my_custom_driver_init(42);",
        "    /* USER_CODE:END custom_init */",
      ].join("\n")
    );

    const analysis = analyzeCodeToBlocksSync({
      cCode: editedC,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });

    expect(analysis.ok).toBe(true);
    expect(analysis.summary.rawCStatements).toBe(2);
    expect(analysis.summary.userRegionCount).toBe(1);
    expect(analysis.degradedStatements).toHaveLength(2);
    expect(analysis.degradedStatements[0]!.region).toBe("generated");
    expect(analysis.degradedStatements[0]!.code).toContain("0x3FF44004");
    expect(analysis.degradedStatements[1]!.region).toBe("user");
    expect(analysis.degradedStatements[1]!.code).toContain("my_custom_driver_init(42);");

    const rebuilt = blocksIr.toBlocks(analysis.ir, projectWithIr);
    expect(rebuilt.ok, JSON.stringify(rebuilt.diagnostics)).toBe(true);
    const rawCBlocks = Object.values(rebuilt.vmProject.targets[0]!.blocks).filter(
      (b) => b.opcode === "nxfunc_rawC"
    );
    expect(rawCBlocks).toHaveLength(2);
    const rawTexts = rawCBlocks.map((b) => String((b.inputs.CODE as any)?.[1]?.[1] ?? ""));
    expect(rawTexts.some((t) => t.includes("0x3FF44004"))).toBe(true);
    expect(rawTexts.some((t) => t.includes("my_custom_driver_init(42);"))).toBe(true);
  });

  it("冲突检测：拒绝非逻辑文件、阻塞语法错误、提示区域标记损坏与双侧并发编辑冲突", () => {
    const demo = loadDemoProject();
    const ir1 = blocksIr.toIr(demo);
    const projectWithIr: NexoraProjectV2 = { ...demo, logic: { ...demo.logic, ir: ir1.ir } };
    const planned = planEspIdfProjectFiles(projectWithIr as any, "2026-12-29T00:00:00Z", {
      legacyImport: false,
    });
    const validC = planned.files.find((f) => f.relativePath.endsWith("nexora_logic.c"))!.content;

    // 1. 非逻辑文件判定
    expect(isSyncableLogicFile("logic/nx_logic.c")).toBe(true);
    expect(isSyncableLogicFile("firmware/components/nexora_logic/nexora_logic.c")).toBe(true);
    expect(isSyncableLogicFile("generated/CMakeLists.txt")).toBe(false);
    expect(isSyncableLogicFile("generated/firmware/components/nexora_ui/nexora_ui.c")).toBe(false);

    const nonLogic = analyzeCodeToBlocksSync({
      cCode: "cmake_minimum_required(VERSION 3.16)",
      project: projectWithIr as any,
      filePath: "generated/CMakeLists.txt",
    });
    expect(nonLogic.ok).toBe(false);
    expect(nonLogic.canForceSync).toBe(false);
    expect(nonLogic.conflicts[0]!.kind).toBe("non_logic_file");

    // 2. 语法错误（未闭合花括号）
    const brokenC = validC + "\nvoid nexora_on_broken(lv_event_t *e) {\n    (void)e;\n";
    const syntaxRes = analyzeCodeToBlocksSync({
      cCode: brokenC,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });
    expect(syntaxRes.ok).toBe(false);
    expect(syntaxRes.hasSyntaxError).toBe(true);
    expect(syntaxRes.canForceSync).toBe(false);
    expect(syntaxRes.conflicts.some((c) => c.kind === "syntax_error")).toBe(true);

    // 3. 区域标记损坏（可确认强制同步）
    const badMarkerC = "/* NEXORA:BEGIN broken */\n" + validC;
    const markerRes = analyzeCodeToBlocksSync({
      cCode: badMarkerC,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });
    expect(markerRes.ok).toBe(false);
    expect(markerRes.canForceSync).toBe(true);
    expect(markerRes.requiresConfirmation).toBe(true);
    expect(markerRes.conflicts.some((c) => c.kind === "marker_corrupted")).toBe(true);

    // 4. 双侧并发编辑冲突（基线代码与积木哈希均与当前不一致）
    const editedC = validC.replace("Nexora motor demo ready", "Side C edited");
    const concurrentRes = analyzeCodeToBlocksSync({
      cCode: editedC,
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
      baselineCodeHash: computeContentHash(validC),
      baselineBlocksHash: "stale_blocks_hash_different_from_current",
      currentBlocksHash: computeProjectBlocksHash(projectWithIr as any),
    });
    expect(concurrentRes.ok).toBe(false);
    expect(concurrentRes.canForceSync).toBe(true);
    expect(concurrentRes.requiresConfirmation).toBe(true);
    expect(concurrentRes.conflicts.some((c) => c.kind === "concurrent_edit")).toBe(true);

    // 5. 空/无处理函数冲突保护
    const emptyRes = analyzeCodeToBlocksSync({
      cCode: "/* all handlers removed */\nint helper(void) { return 0; }\n",
      project: projectWithIr as any,
      filePath: "logic/nx_logic.c",
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.requiresConfirmation).toBe(true);
    expect(emptyRes.conflicts.some((c) => c.kind === "no_handlers_found")).toBe(true);
  });

  it("支持解析 preview 模式生成的 void nx_script_N(void) 骨架", () => {
    const demo = loadDemoProject();
    const previewC = [
      "/* Nexora ESP-IDF logic preview */",
      "void nx_script_1(void)",
      "{",
      '    nexora_rt_print("from preview");',
      "}",
    ].join("\n");
    const parsed = parseEspIdfLogicCToIr(previewC, demo as any, { filePath: "logic/nx_logic.c" });
    expect(parsed.ok).toBe(true);
    expect(parsed.handlers).toHaveLength(1);
    expect(parsed.ir.nodes.some((n) => n.op === "log.print" && n.params?.text === "from preview")).toBe(true);
  });
});

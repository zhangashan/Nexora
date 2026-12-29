import { describe, expect, it } from "vitest";
import { validateIrExprs } from "@nexora/block-catalog";
import { createBlankProject, type NexoraProjectV2 } from "@nexora/contracts";
import { analyzeCodeToBlocksSync } from "../../ir-sync/src/index.js";
import { blocksIr } from "../src/index.js";

describe("blocks-ir: C 反向解析 IR -> toBlocks 往返", () => {
  it("支持将 C 解析出的 raw_c、条件分支、循环与自定义函数转为有效 Scratch 积木", () => {
    const proj = createBlankProject("bidir_test");
    proj.logic.variables.push({
      id: "var_flag",
      name: "运行标志",
      cSymbol: "g_flag",
      type: "bool",
      scope: "global",
      initialValue: false,
      persistent: false,
      debugWatch: true,
    });
    proj.logic.variables.push({
      id: "var_cnt",
      name: "次数",
      cSymbol: "g_cnt",
      type: "int32",
      scope: "global",
      initialValue: 0,
      persistent: false,
      debugWatch: true,
    });

    const cCode = [
      "static float nx_fn_double_it(float _p0) {",
      "    (void)_p0;",
      "    return (float)((float)(_p0) * 2);",
      "    return 0.0f;",
      "}",
      "",
      "void nexora_on_boot(lv_event_t *e) {",
      "    (void)e;",
      "    if (g_flag) {",
      "        for (int i = 0; i < 4; i++) {",
      "            g_cnt += 1;",
      "        }",
      "    } else {",
      "        g_cnt = 0;",
      "    }",
      "    /* USER_CODE:BEGIN hw_reg */",
      "    REG_WRITE(0x100, 0xFF);",
      "    /* USER_CODE:END hw_reg */",
      "}",
      "",
      "void nexora_logic_init(void) {",
      "    nexora_on_boot(NULL);",
      "}",
    ].join("\n");

    const analysis = analyzeCodeToBlocksSync({
      cCode,
      project: proj as any,
      filePath: "logic/nx_logic.c",
    });

    expect(analysis.ok, JSON.stringify(analysis.conflicts)).toBe(true);
    expect(analysis.summary.rawCStatements).toBe(1);
    expect(validateIrExprs(analysis.ir)).toEqual([]);

    const rebuilt = blocksIr.toBlocks(analysis.ir, proj as NexoraProjectV2);
    expect(rebuilt.ok, JSON.stringify(rebuilt.diagnostics)).toBe(true);

    const blocks = Object.values(rebuilt.vmProject.targets[0]!.blocks);
    expect(blocks.some((b) => b.opcode === "procedures_definition")).toBe(true);
    expect(blocks.some((b) => b.opcode === "control_if_else")).toBe(true);
    expect(blocks.some((b) => b.opcode === "control_repeat")).toBe(true);
    expect(blocks.some((b) => b.opcode === "nxfunc_rawC")).toBe(true);
    expect(rebuilt.vmProject.extensions).toContain("nxfunc");

    // 再次转回 IR 校验无错误
    const proj2: NexoraProjectV2 = {
      ...proj,
      logic: { ...proj.logic, blocks: { format: "scratch3", vmProject: rebuilt.vmProject } },
    };
    const ir2 = blocksIr.toIr(proj2);
    expect(ir2.ok, JSON.stringify(ir2.diagnostics)).toBe(true);
    expect(validateIrExprs(ir2.ir)).toEqual([]);
  });
});

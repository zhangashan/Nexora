import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@nexora/core-model/browser";
import { createBlankProject, decodeNexora, encodeNexora, projectToFiles, type NexoraProjectV2 } from "../src/index.js";

const fx = (f: string) => new Uint8Array(readFileSync(resolve(__dirname, "../../../fixtures", f)));
const demo = JSON.parse(new TextDecoder().decode(fx("demo-project.json"))) as NexoraProjectV2;

describe(".nexora", () => {
  it("sha256 与 node 一致", () => {
    for (const n of [0, 3, 55, 56, 64, 1000]) { const s = "a".repeat(n); expect(sha256Hex(s)).toBe(createHash("sha256").update(s).digest("hex")); }
  });
  it("读取示例并往返一致", () => {
    const { project } = decodeNexora(fx("demo.nexora"));
    expect(project.ui).toEqual(demo.ui);
    expect(project.hardware).toEqual(demo.hardware);
    expect(project.logic.blocks).toEqual(demo.logic.blocks);
    expect(project.logic.events.map((e) => e.blockId)).toEqual(demo.logic.events.map((e) => e.blockId));
    expect(project.logic.events[1].sourceId).toBe("widget_btn_start");
    expect(Object.keys(project.extraFiles!)).toContain("user/src/user_hooks.c");
    expect(decodeNexora(encodeNexora(project)).project).toEqual(project);
    const blank = createBlankProject();
    expect(decodeNexora(encodeNexora(blank)).project).toEqual(blank);
    expect(Object.keys(projectToFiles(blank)).some((k) => k.startsWith("generated"))).toBe(false);
  });
  it("拒绝非法归档", () => {
    expect(() => decodeNexora(strToU8("nope"))).toThrow();
    expect(() => decodeNexora(zipSync({ "../evil": strToU8("x") }))).toThrow(/非法路径/);
    expect(() => decodeNexora(zipSync({ "/abs": strToU8("x") }))).toThrow(/非法路径/);
    const t = unzipSync(fx("demo.nexora"));
    t["project.json"] = strToU8("{}");
    expect(() => decodeNexora(zipSync(t))).toThrow(/校验失败/);
  });
});

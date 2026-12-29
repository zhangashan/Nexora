import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { MOUNT_POINTS, type NexoraManifest, type NexoraProjectV2 } from "@nexora/contracts";

const root = resolve(__dirname, "../..");
const json = (p: string) => JSON.parse(readFileSync(resolve(root, p), "utf8"));

it("挂载点文件齐全", () => {
  for (const m of MOUNT_POINTS) expect(existsSync(resolve(root, "apps/gui/src/nexora", m.file)), m.file).toBe(true);
});
it("示例项目清单与内容一致", () => {
  const man: NexoraManifest = json("fixtures/demo-project/manifest.json");
  for (const [f, sha] of Object.entries(man.files)) {
    expect(createHash("sha256").update(readFileSync(resolve(root, "fixtures/demo-project", f))).digest("hex"), f).toBe(sha);
  }
  const p: NexoraProjectV2 = json("fixtures/demo-project.json");
  expect(p.logic.blocks.vmProject).toEqual(json("fixtures/demo-project/logic/scratch.json"));
  expect(p.ui.pages[0]).toEqual(json("fixtures/demo-project/ui/pages/page_main.json"));
  const stage = p.logic.blocks.vmProject.targets[0];
  expect(Object.keys(stage.variables)).toEqual(p.logic.variables.map((v) => v.id));
  for (const e of p.logic.events) expect(stage.blocks[e.blockId]?.topLevel).toBe(true);
});

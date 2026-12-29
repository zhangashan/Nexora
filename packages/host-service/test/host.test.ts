import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBlankProject } from "@nexora/contracts";
import { expect, it } from "vitest";
import { createHostService } from "../src/index.js";
const paths = { dataDir: "d", buildCacheDir: "b" };
it("占位域返回 NOT_IMPLEMENTED，白名单外拒绝", async () => {
  const h = await createHostService(paths, []);
  expect(await h.invoke("device", "list")).toMatchObject({ ok: false, error: { code: "NOT_IMPLEMENTED" } });
  expect(await h.invoke("device", "toString")).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT" } });
});
it("分发已注册实现", async () => {
  const h = await createHostService(paths, [(r) => r.provide("device", { list: async () => [] })]);
  expect(await h.invoke("device", "list")).toEqual({ ok: true, result: [] });
});

it("project 域保存、打开、最近列表", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nx-"));
  const file = join(dir, "测试");
  const h = await createHostService({ dataDir: join(dir, "data"), buildCacheDir: dir });
  await h.dispose();
  const { register } = await import("../src/project/index.js");
  const s = await createHostService({ dataDir: join(dir, "data"), buildCacheDir: dir }, [
    (r) => r.provideInternal("fileDialog", { pickOpen: async () => file + ".nexora", pickSave: async () => file }), register,
  ]);
  const project = createBlankProject("测试");
  const saved: any = await s.invoke("project", "save", { project });
  expect(saved.result.displayName).toBe("测试.nexora");
  expect(await s.invoke("project", "save", { handleId: saved.result.handleId, project })).toMatchObject({ ok: true });
  expect(await s.invoke("project", "save", { handleId: "/etc/passwd", project })).toMatchObject({ ok: false });
  const recent: any = await s.invoke("project", "listRecent");
  expect(recent.result[0].file).toBeUndefined();
  const opened: any = await s.invoke("project", "open", { recentId: recent.result[0].recentId });
  expect(opened.result.project).toEqual(project);
  await rm(dir, { recursive: true });
});

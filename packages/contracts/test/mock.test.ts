import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createMockHostClient, HOST_METHODS, type HostClient, type HostEventName, type HostEvents, type NexoraProjectV2 } from "../src/index.js";

const project = JSON.parse(readFileSync(resolve(__dirname, "../../../fixtures/demo-project.json"), "utf8")) as NexoraProjectV2;
const once = <E extends HostEventName>(h: HostClient, e: E) => new Promise<HostEvents[E]>((r) => { const off = h.on(e, (p) => { off(); r(p); }); });

describe("mock HostClient", () => {
  it("覆盖全部方法", () => {
    const h = createMockHostClient() as any;
    expect(h.simulated).toBe(true);
    for (const [d, ms] of Object.entries(HOST_METHODS)) for (const m of ms) expect(typeof m.split(".").reduce((o, k) => o[k], h[d])).toBe("function");
  });
  it("编译、烧录、取消、失败", async () => {
    const h = createMockHostClient({ stepMs: 0 });
    let done = once(h, "toolchain.done");
    const { jobId } = await h.toolchain.build({ project });
    expect((await done).status).toBe("success");
    done = once(h, "toolchain.done");
    await h.toolchain.flash({ buildJobId: jobId, port: "MOCK0" });
    expect((await done).kind).toBe("flash");
    const j = await h.toolchain.build({ project });
    expect(await h.toolchain.cancel(j)).toEqual({ cancelled: true });
    const f = createMockHostClient({ stepMs: 0, failJobs: ["build"] });
    done = once(f, "toolchain.done");
    await f.toolchain.build({ project });
    expect((await done).status).toBe("failed");
    await expect(createMockHostClient({ toolchainAvailable: false }).toolchain.build({ project })).rejects.toMatchObject({ code: "TOOLCHAIN_MISSING" });
  });
  it("设备、调试、AI、账号、项目、插件", async () => {
    const h = createMockHostClient({ stepMs: 0, sampleProject: project });
    await h.device.open({ port: "MOCK0", baudRate: 115200 });
    await expect(h.debug.connect({ port: "MOCK0", project })).rejects.toMatchObject({ code: "PORT_BUSY" });
    expect((await h.device.write({ port: "MOCK0", text: "hi" })).bytesWritten).toBe(2);
    await h.device.close({ port: "MOCK0" });
    expect((await h.debug.connect({ port: "MOCK0", project })).connected).toBe(true);
    expect(await h.debug.jtag.start({})).toEqual({ running: true });
    const ai = once(h, "ai.done");
    await h.ai.chat({ profileId: "ai_profile_mock", sessionId: "s", messages: [], project });
    expect((await ai).proposedPatch?.actions).toHaveLength(1);
    await h.account.register({ username: "u", password: "p" });
    expect((await h.account.current())?.username).toBe("u");
    const o = await h.project.open();
    expect(await h.project.save({ handleId: o!.handle.handleId, project })).toEqual(o!.handle);
    const p = await h.plugins.install({ source: "local" });
    expect((await h.plugins.disable({ id: p!.id })).enabled).toBe(false);
  });
});

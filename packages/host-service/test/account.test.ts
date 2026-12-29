import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostService } from "../src/index.js";
import { createFileDataStore } from "../src/internal.js";
import { createLocalAccountService } from "../src/account/index.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "nx-account-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const svc = () => createLocalAccountService(createFileDataStore(join(dir, "store")));
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("本机账号服务", () => {
  it("注册后自动登录，返回 local 会话且不含密码信息", async () => {
    const a = svc();
    const s = await a.register({ username: "alice", password: "secret1", displayName: "爱丽丝" });
    expect(s).toMatchObject({ username: "alice", displayName: "爱丽丝", kind: "local" });
    expect(s.userId).toMatch(/^user_/);
    expect(JSON.stringify(s)).not.toMatch(/secret1|hash|salt/);
    expect(await a.current()).toEqual(s);
  });

  it("磁盘上只保存 scrypt 加盐哈希，不保存明文密码", async () => {
    const a = svc();
    await a.register({ username: "alice", password: "secret1" });
    const raw = await readFile(join(dir, "store", "account", "users.json"), "utf8");
    expect(raw).not.toContain("secret1");
    const u = JSON.parse(raw).users[0];
    expect(u.kdf.algo).toBe("scrypt");
    expect(Buffer.from(u.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(u.hash, "base64")).toHaveLength(64);
  });

  it("相同密码的两个用户盐和哈希不同", async () => {
    const a = svc();
    await a.register({ username: "alice", password: "secret1" });
    await a.register({ username: "bobby", password: "secret1" });
    const users = JSON.parse(await readFile(join(dir, "store", "account", "users.json"), "utf8")).users;
    expect(users[0].salt).not.toBe(users[1].salt);
    expect(users[0].hash).not.toBe(users[1].hash);
  });

  it("用户名重复（忽略大小写）被拒绝，参数非法被拒绝", async () => {
    const a = svc();
    await a.register({ username: "Alice", password: "secret1" });
    await expect(a.register({ username: "alice", password: "secret2" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(a.register({ username: "ab", password: "secret2" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(a.register({ username: "carol", password: "123" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(a.register({ username: "bad name", password: "secret2" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("登录校验密码，用户名不区分大小写，错误时统一提示", async () => {
    const a = svc();
    await a.register({ username: "Alice", password: "secret1" });
    await a.logout();
    expect(await a.current()).toBeNull();
    await expect(a.login({ username: "alice", password: "wrong-pw" })).rejects.toMatchObject({ code: "UNAUTHORIZED", message: "用户名或密码错误" });
    await expect(a.login({ username: "nobody", password: "secret1" })).rejects.toMatchObject({ code: "UNAUTHORIZED", message: "用户名或密码错误" });
    const s = await a.login({ username: "ALICE", password: "secret1" });
    expect(s.username).toBe("Alice");
    expect(await a.current()).toEqual(s);
  });

  it("连续失败 5 次后暂时锁定", async () => {
    let t = 1_000_000;
    const a = createLocalAccountService(createFileDataStore(join(dir, "store")), { now: () => t });
    await a.register({ username: "alice", password: "secret1" });
    for (let i = 0; i < 5; i++) await expect(a.login({ username: "alice", password: "bad" + i + "xx" })).rejects.toMatchObject({ message: "用户名或密码错误" });
    await expect(a.login({ username: "alice", password: "secret1" })).rejects.toMatchObject({ message: "失败次数过多，请稍后再试" });
    t += 31_000;
    expect((await a.login({ username: "alice", password: "secret1" })).username).toBe("alice");
  });

  it("会话持久化：新建服务实例仍能读到当前登录", async () => {
    await svc().register({ username: "alice", password: "secret1" });
    expect((await svc().current())?.username).toBe("alice");
    await svc().logout();
    expect(await svc().current()).toBeNull();
  });

  it("修改资料：显示名与头像，未登录时拒绝", async () => {
    const a = svc();
    await expect(a.updateProfile({ displayName: "x" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await a.register({ username: "alice", password: "secret1" });
    const s = await a.updateProfile({ displayName: "  新名字 ", avatarDataUrl: PNG });
    expect(s).toMatchObject({ displayName: "新名字", avatarDataUrl: PNG });
    expect((await svc().current())?.avatarDataUrl).toBe(PNG);
    const cleared = await a.updateProfile({ avatarDataUrl: null });
    expect(cleared.avatarDataUrl).toBeUndefined();
    expect((await a.updateProfile({ displayName: "" })).displayName).toBe("alice");
    await expect(a.updateProfile({ avatarDataUrl: "data:text/html;base64,AAAA" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
  });

  it("修改密码：校验原密码，新密码生效，旧密码失效", async () => {
    const a = svc();
    await expect(a.changePassword({ oldPassword: "a", newPassword: "bbbbbb" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await a.register({ username: "alice", password: "secret1" });
    await expect(a.changePassword({ oldPassword: "nope", newPassword: "secret2" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(a.changePassword({ oldPassword: "secret1", newPassword: "123" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await expect(a.changePassword({ oldPassword: "secret1", newPassword: "secret1" })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    await a.changePassword({ oldPassword: "secret1", newPassword: "secret2" });
    await a.logout();
    await expect(a.login({ username: "alice", password: "secret1" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect((await a.login({ username: "alice", password: "secret2" })).username).toBe("alice");
  });

  it("通过 host-service 调用 account 域方法", async () => {
    const h = await createHostService({ dataDir: dir, buildCacheDir: dir });
    const reg = await h.invoke("account", "register", { username: "alice", password: "secret1" });
    expect(reg).toMatchObject({ ok: true, result: { username: "alice", kind: "local" } });
    expect(await h.invoke("account", "current")).toMatchObject({ ok: true, result: { username: "alice" } });
    expect(await h.invoke("account", "logout")).toMatchObject({ ok: true });
    expect(await h.invoke("account", "current")).toEqual({ ok: true, result: null });
    expect(await h.invoke("account", "login", { username: "alice", password: "bad" })).toMatchObject({ ok: false, error: { code: "UNAUTHORIZED" } });
    expect(await h.invoke("account", "login", { username: "alice", password: "secret1" })).toMatchObject({ ok: true });
    await h.dispose();
  });
});

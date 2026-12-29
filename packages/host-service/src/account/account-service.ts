import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { HostError, type AccountHostService, type AccountSession, type Credentials, type DataStore, type PasswordChange, type ProfileUpdate } from "@nexora/contracts";

/**
 * 本机账号服务：用户名 + 密码，密码用 scrypt 加盐哈希后保存在用户数据目录
 * <dataDir>/store/account/users.json，当前会话保存在 account/session.json。
 * 不保存明文密码，返回给界面的会话不含任何哈希信息。
 */

export const ACCOUNT_STORE_KEYS = { users: "account/users", session: "account/session" } as const;

const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 64 } as const;
const USERNAME_RE = /^[\p{L}\p{N}_.\-@]{3,32}$/u;
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 128;
const MAX_DISPLAY_NAME = 32;
const MAX_AVATAR_CHARS = 300 * 1024;
const MAX_FAILED = 5;
const LOCK_MS = 30_000;

interface StoredUser {
  userId: string;
  username: string;
  displayName: string;
  avatarDataUrl?: string;
  salt: string;
  hash: string;
  kdf: { algo: "scrypt"; N: number; r: number; p: number; keyLen: number };
  createdAt: string;
  updatedAt: string;
}
interface UsersFile { version: 1; users: StoredUser[] }
interface SessionFile { userId: string; issuedAt: string }

const bad = (msg: string): never => { throw new HostError("INVALID_ARGUMENT", msg); };
const unauthorized = (msg: string): never => { throw new HostError("UNAUTHORIZED", msg); };

function derive(password: string, salt: Buffer, kdf: StoredUser["kdf"]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, kdf.keyLen, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password: string): Promise<Pick<StoredUser, "salt" | "hash" | "kdf">> {
  const salt = randomBytes(16);
  const kdf = { algo: "scrypt" as const, ...SCRYPT };
  const hash = await derive(password, salt, kdf);
  return { salt: salt.toString("base64"), hash: hash.toString("base64"), kdf };
}

async function verifyPassword(password: string, user: StoredUser): Promise<boolean> {
  const expected = Buffer.from(user.hash, "base64");
  const actual = await derive(password, Buffer.from(user.salt, "base64"), user.kdf ?? { algo: "scrypt", ...SCRYPT });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const normalizeUsername = (u: unknown) => String(u ?? "").trim();
const keyOf = (u: string) => u.normalize("NFKC").toLowerCase();

function checkUsername(u: unknown): string {
  const name = normalizeUsername(u);
  if (!USERNAME_RE.test(name)) bad("用户名需为 3–32 个字符，只能包含文字、数字、_ . - @");
  return name;
}
function checkPassword(p: unknown, label = "密码"): string {
  if (typeof p !== "string" || p.length < MIN_PASSWORD) bad(label + "至少 " + MIN_PASSWORD + " 位");
  if ((p as string).length > MAX_PASSWORD) bad(label + "最多 " + MAX_PASSWORD + " 位");
  return p as string;
}
function checkDisplayName(d: unknown, fallback: string): string {
  if (d === undefined || d === null) return fallback;
  if (typeof d !== "string") bad("显示名称格式不正确");
  const name = (d as string).trim();
  if (!name) return fallback;
  if (name.length > MAX_DISPLAY_NAME) bad("显示名称最多 " + MAX_DISPLAY_NAME + " 个字符");
  return name;
}
function checkAvatar(a: unknown): string | null | undefined {
  if (a === undefined) return undefined;
  if (a === null || a === "") return null;
  if (typeof a !== "string" || !/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(a)) bad("头像必须是 PNG、JPEG、GIF、WebP 或 SVG 图片");
  if ((a as string).length > MAX_AVATAR_CHARS) bad("头像图片过大，请使用 200 KB 以内的图片");
  return a as string;
}

function toSession(u: StoredUser): AccountSession {
  const s: AccountSession = { userId: u.userId, username: u.username, displayName: u.displayName, kind: "local" };
  if (u.avatarDataUrl) s.avatarDataUrl = u.avatarDataUrl;
  return s;
}

export interface LocalAccountOptions {
  now?: () => number;
}

export function createLocalAccountService(store: DataStore, options: LocalAccountOptions = {}): AccountHostService {
  const now = options.now ?? Date.now;
  let chain: Promise<unknown> = Promise.resolve();
  // 串行化读写，避免并发注册互相覆盖
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = chain.then(fn, fn);
    chain = r.catch(() => undefined);
    return r;
  };
  const failures = new Map<string, { count: number; until: number }>();

  const loadUsers = async (): Promise<UsersFile> => {
    const data = await store.read<UsersFile>(ACCOUNT_STORE_KEYS.users);
    return data && Array.isArray(data.users) ? data : { version: 1, users: [] };
  };
  const saveUsers = (f: UsersFile) => store.write(ACCOUNT_STORE_KEYS.users, f);
  const loadSession = () => store.read<SessionFile>(ACCOUNT_STORE_KEYS.session);

  const requireUser = async (): Promise<{ file: UsersFile; user: StoredUser }> => {
    const session = await loadSession();
    if (!session) return unauthorized("尚未登录");
    const file = await loadUsers();
    const user = file.users.find((u) => u.userId === session.userId);
    if (!user) {
      await store.remove(ACCOUNT_STORE_KEYS.session);
      return unauthorized("登录已失效，请重新登录");
    }
    return { file, user };
  };

  const startSession = async (u: StoredUser) => {
    await store.write(ACCOUNT_STORE_KEYS.session, { userId: u.userId, issuedAt: new Date(now()).toISOString() } satisfies SessionFile);
    return toSession(u);
  };

  return {
    register: (req: Credentials & { displayName?: string }) => serial(async () => {
      const username = checkUsername(req?.username);
      const password = checkPassword(req?.password);
      const displayName = checkDisplayName(req?.displayName, username);
      const file = await loadUsers();
      if (file.users.some((u) => keyOf(u.username) === keyOf(username))) bad("用户名已存在");
      const ts = new Date(now()).toISOString();
      const user: StoredUser = { userId: "user_" + randomUUID(), username, displayName, ...(await hashPassword(password)), createdAt: ts, updatedAt: ts };
      file.users.push(user);
      await saveUsers(file);
      return startSession(user);
    }),

    login: (req: Credentials) => serial(async () => {
      const username = normalizeUsername(req?.username);
      const password = typeof req?.password === "string" ? req.password : "";
      if (!username || !password) bad("用户名和密码不能为空");
      const k = keyOf(username);
      const f = failures.get(k);
      if (f && f.until > now()) unauthorized("失败次数过多，请稍后再试");
      const file = await loadUsers();
      const user = file.users.find((u) => keyOf(u.username) === k);
      const ok = user ? await verifyPassword(password, user) : (await hashPassword(password), false);
      if (!ok || !user) {
        const count = (f && f.until <= now() && f.count >= MAX_FAILED ? 0 : f?.count ?? 0) + 1;
        failures.set(k, { count, until: count >= MAX_FAILED ? now() + LOCK_MS : 0 });
        return unauthorized("用户名或密码错误");
      }
      failures.delete(k);
      return startSession(user);
    }),

    logout: () => serial(async () => { await store.remove(ACCOUNT_STORE_KEYS.session); }),

    current: () => serial(async () => {
      const session = await loadSession();
      if (!session) return null;
      const file = await loadUsers();
      const user = file.users.find((u) => u.userId === session.userId);
      if (!user) { await store.remove(ACCOUNT_STORE_KEYS.session); return null; }
      return toSession(user);
    }),

    updateProfile: (req: ProfileUpdate) => serial(async () => {
      const { file, user } = await requireUser();
      if (req?.displayName !== undefined) user.displayName = checkDisplayName(req.displayName, user.username);
      const avatar = checkAvatar(req?.avatarDataUrl);
      if (avatar === null) delete user.avatarDataUrl;
      else if (avatar !== undefined) user.avatarDataUrl = avatar;
      user.updatedAt = new Date(now()).toISOString();
      await saveUsers(file);
      return toSession(user);
    }),

    changePassword: (req: PasswordChange) => serial(async () => {
      const { file, user } = await requireUser();
      const oldPassword = typeof req?.oldPassword === "string" ? req.oldPassword : "";
      const newPassword = checkPassword(req?.newPassword, "新密码");
      if (!(await verifyPassword(oldPassword, user))) unauthorized("原密码错误");
      if (oldPassword === newPassword) bad("新密码不能与原密码相同");
      Object.assign(user, await hashPassword(newPassword));
      user.updatedAt = new Date(now()).toISOString();
      await saveUsers(file);
    }),
  };
}

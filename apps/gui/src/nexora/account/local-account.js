// 本机账号（浏览器 / Electron 渲染进程）：注册、登录、退出、资料、修改密码、会话锁定。
// 账号保存在 localStorage，密码只保存 PBKDF2-SHA256 加盐哈希（Web Crypto），不保存明文。
// 桌面版本机服务（packages/host-service account 域）使用同样的规则，哈希算法为 scrypt。

export const STORAGE_KEY = 'nexora.account.v1';
export const PBKDF2_ITERATIONS = 120000;
export const MIN_PASSWORD = 6;
export const MAX_PASSWORD = 128;
export const MAX_DISPLAY_NAME = 32;
export const AVATAR_COLORS = ['#855CD6', '#4C97FF', '#0FBD8C', '#FFAB19', '#FF6680', '#FF8C1A', '#5CB1D6', '#575E75'];
export const AVATAR_ICONS = ['', '🐼', '🤖', '🚀', '⭐', '🌵', '🎧', '🦊'];

const USERNAME_RE = /^[\p{L}\p{N}_.\-@]{3,32}$/u;
const MAX_FAILED = 5;
const LOCK_MS = 30000;
const MAX_AVATAR_CHARS = 300 * 1024;

export class AccountError extends Error {
    constructor (code, message) {
        super(message);
        this.name = 'AccountError';
        this.code = code;
    }
}
const fail = (code, message) => {
    throw new AccountError(code, message);
};

const keyOf = u => String(u || '').trim()
    .normalize('NFKC')
    .toLowerCase();

const getCrypto = () => {
    if (typeof window !== 'undefined' && window.crypto) return window.crypto;
    return null;
};

const toHex = buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0'))
    .join('');
const fromHex = hex => new Uint8Array((hex.match(/../g) || []).map(h => parseInt(h, 16)));

const randomHex = n => {
    const a = new Uint8Array(n);
    getCrypto().getRandomValues(a);
    return toHex(a);
};

export const hashPassword = async (password, saltHex, iterations = PBKDF2_ITERATIONS) => {
    const c = getCrypto();
    const subtle = c && c.subtle;
    if (!subtle) {
        fail('UNSUPPORTED', '当前环境不支持安全加密，无法使用本机账号');
    }
    const enc = new TextEncoder();
    const key = await subtle.importKey(
        'raw', enc.encode(String(password).normalize('NFKC')), 'PBKDF2', false, ['deriveBits']
    );
    const bits = await subtle.deriveBits(
        {name: 'PBKDF2', salt: fromHex(saltHex), iterations, hash: 'SHA-256'}, key, 256
    );
    return toHex(bits);
};

const safeEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
};

export const initialsOf = name => {
    const s = String(name || '').trim();
    if (!s) return '?';
    const parts = s.split(/\s+/).filter(Boolean);
    if (parts.length > 1 && Array.from(s).every(ch => ch.charCodeAt(0) < 128)) {
        return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return Array.from(s)[0].toUpperCase();
};

export const colorFor = name => {
    const s = keyOf(name);
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
};

const memoryStorage = () => {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k)
    };
};

const defaultStorage = () => {
    try {
        if (typeof localStorage !== 'undefined' && localStorage) {
            localStorage.getItem(STORAGE_KEY);
            return localStorage;
        }
    } catch (e) { /* 隐私模式等场景下不可用，退回内存 */ }
    return memoryStorage();
};

const checkUsername = u => {
    const name = String(u || '').trim();
    if (!USERNAME_RE.test(name)) fail('INVALID_ARGUMENT', '用户名需为 3–32 个字符，只能包含文字、数字、_ . - @');
    return name;
};
const checkPassword = (p, label = '密码') => {
    if (typeof p !== 'string' || p.length < MIN_PASSWORD) fail('INVALID_ARGUMENT', `${label}至少 ${MIN_PASSWORD} 位`);
    if (p.length > MAX_PASSWORD) fail('INVALID_ARGUMENT', `${label}最多 ${MAX_PASSWORD} 位`);
    return p;
};
const checkDisplayName = (d, fallback) => {
    if (typeof d === 'undefined' || d === null) return fallback;
    const name = String(d).trim();
    if (!name) return fallback;
    if (Array.from(name).length > MAX_DISPLAY_NAME) fail('INVALID_ARGUMENT', `显示名称最多 ${MAX_DISPLAY_NAME} 个字符`);
    return name;
};
const checkEmail = e => {
    const v = String(e || '').trim();
    if (v && (v.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) fail('INVALID_ARGUMENT', '邮箱格式不正确');
    return v;
};
const checkAvatarImage = a => {
    if (a === null || a === '' || typeof a === 'undefined') return null;
    if (typeof a !== 'string' || !/^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(a)) {
        fail('INVALID_ARGUMENT', '头像必须是 PNG、JPEG、GIF 或 WebP 图片');
    }
    if (a.length > MAX_AVATAR_CHARS) fail('INVALID_ARGUMENT', '头像图片过大，请使用 200 KB 以内的图片');
    return a;
};

/**
 * 创建本机账号服务。
 * @param {object} options storage / now 可注入，便于测试
 * @returns {object} 本机账号服务
 * 返回的会话：{userId, username, displayName, email, note, avatarColor, avatarIcon, avatarDataUrl?, kind:'local', locked}
 */
export const createLocalAccount = (options = {}) => {
    const storage = options.storage || defaultStorage();
    const now = options.now || (() => Date.now());
    const listeners = new Set();
    const failures = new Map();
    let memoryFallback = null;

    const empty = () => ({version: 1, users: [], session: null});
    const load = () => {
        if (memoryFallback) return memoryFallback;
        try {
            const raw = storage.getItem(STORAGE_KEY);
            if (!raw) return empty();
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.users)) return empty();
            return data;
        } catch (e) {
            return empty();
        }
    };
    const save = data => {
        try {
            storage.setItem(STORAGE_KEY, JSON.stringify(data));
            memoryFallback = null;
        } catch (e) {
            memoryFallback = data;
        }
    };

    const findUser = (data, userId) => data.users.find(u => u.userId === userId);
    const toSession = (u, locked) => {
        if (!u) return null;
        const s = {
            userId: u.userId,
            username: u.username,
            displayName: u.displayName || u.username,
            email: u.email || '',
            note: u.note || '',
            avatarColor: u.avatarColor || colorFor(u.username),
            avatarIcon: u.avatarIcon || '',
            kind: 'local',
            locked: Boolean(locked)
        };
        if (u.avatarDataUrl) s.avatarDataUrl = u.avatarDataUrl;
        return s;
    };
    const snapshot = () => {
        const data = load();
        if (!data.session) return null;
        return toSession(findUser(data, data.session.userId), data.session.locked);
    };
    let current = snapshot();
    const notify = () => {
        current = snapshot();
        listeners.forEach(fn => fn(current));
    };

    const requireSession = (allowLocked = false) => {
        const data = load();
        const user = data.session && findUser(data, data.session.userId);
        if (!user) fail('UNAUTHORIZED', '尚未登录');
        if (data.session.locked && !allowLocked) fail('LOCKED', '会话已锁定，请先解锁');
        return {data, user};
    };
    const startSession = (data, user) => {
        data.session = {userId: user.userId, locked: false, issuedAt: now()};
        save(data);
        notify();
        return toSession(user, false);
    };
    const verify = async (user, password) => safeEqual(
        await hashPassword(password, user.salt, user.iterations),
        user.hash
    );

    const api = {
        getSession: () => current,
        subscribe: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        // 其他标签页修改了账号数据时刷新
        reload: () => notify(),
        hasAccounts: () => load().users.length > 0,
        listUsernames: () => load().users.map(u => u.username),

        register: async ({username, password, displayName} = {}) => {
            const name = checkUsername(username);
            checkPassword(password);
            const display = checkDisplayName(displayName, name);
            const data = load();
            if (data.users.some(u => keyOf(u.username) === keyOf(name))) fail('INVALID_ARGUMENT', '用户名已存在');
            const salt = randomHex(16);
            const user = {
                userId: `user_${randomHex(12)}`,
                username: name,
                displayName: display,
                email: '',
                note: '',
                avatarColor: colorFor(name),
                avatarIcon: '',
                salt,
                iterations: PBKDF2_ITERATIONS,
                hash: await hashPassword(password, salt),
                createdAt: now()
            };
            // 哈希期间可能有其他写入，重新读取
            const fresh = load();
            if (fresh.users.some(u => keyOf(u.username) === keyOf(name))) fail('INVALID_ARGUMENT', '用户名已存在');
            fresh.users.push(user);
            return startSession(fresh, user);
        },

        login: async ({username, password} = {}) => {
            const name = String(username || '').trim();
            if (!name || !password) fail('INVALID_ARGUMENT', '用户名和密码不能为空');
            const k = keyOf(name);
            const f = failures.get(k);
            if (f && f.until > now()) fail('UNAUTHORIZED', '失败次数过多，请稍后再试');
            const data = load();
            const user = data.users.find(u => keyOf(u.username) === k);
            const ok = user ? await verify(user, String(password)) : false;
            if (!ok) {
                const prev = f && !(f.until && f.until <= now()) ? f.count : 0;
                const count = prev + 1;
                failures.set(k, {count, until: count >= MAX_FAILED ? now() + LOCK_MS : 0});
                fail('UNAUTHORIZED', '用户名或密码错误');
            }
            failures.delete(k);
            return startSession(data, user);
        },

        logout: async () => {
            await Promise.resolve();
            const data = load();
            data.session = null;
            save(data);
            notify();
        },

        current: async () => {
            await Promise.resolve();
            return snapshot();
        },

        updateProfile: async (req = {}) => {
            await Promise.resolve();
            const {data, user} = requireSession();
            if (typeof req.displayName !== 'undefined') {
                user.displayName = checkDisplayName(req.displayName, user.username);
            }
            if (typeof req.email !== 'undefined') user.email = checkEmail(req.email);
            if (typeof req.note !== 'undefined') {
                const note = String(req.note || '');
                if (note.length > 200) fail('INVALID_ARGUMENT', '备注最多 200 个字符');
                user.note = note;
            }
            if (typeof req.avatarColor !== 'undefined') {
                if (!/^#[0-9a-fA-F]{6}$/.test(req.avatarColor)) fail('INVALID_ARGUMENT', '头像颜色格式不正确');
                user.avatarColor = req.avatarColor;
            }
            if (typeof req.avatarIcon !== 'undefined') user.avatarIcon = String(req.avatarIcon || '').slice(0, 4);
            if (typeof req.avatarDataUrl !== 'undefined') {
                const img = checkAvatarImage(req.avatarDataUrl);
                if (img) user.avatarDataUrl = img;
                else delete user.avatarDataUrl;
            }
            save(data);
            notify();
            return toSession(user, false);
        },

        changePassword: async ({oldPassword, newPassword} = {}) => {
            const {data, user} = requireSession();
            checkPassword(newPassword, '新密码');
            if (!(await verify(user, String(oldPassword || '')))) fail('UNAUTHORIZED', '原密码错误');
            if (oldPassword === newPassword) fail('INVALID_ARGUMENT', '新密码不能与原密码相同');
            user.salt = randomHex(16);
            user.iterations = PBKDF2_ITERATIONS;
            user.hash = await hashPassword(newPassword, user.salt);
            save(data);
        },

        // 会话锁定：保留登录状态，但需要输入密码才能继续以该账号操作
        lock: async () => {
            await Promise.resolve();
            const data = load();
            if (!data.session) fail('UNAUTHORIZED', '尚未登录');
            data.session.locked = true;
            save(data);
            notify();
        },
        unlock: async password => {
            const {data, user} = requireSession(true);
            if (!(await verify(user, String(password || '')))) fail('UNAUTHORIZED', '密码错误');
            data.session.locked = false;
            save(data);
            notify();
            return toSession(user, false);
        }
    };
    return api;
};

let singleton = null;
export const getLocalAccount = () => {
    if (!singleton) singleton = createLocalAccount();
    return singleton;
};
export const setLocalAccountForTest = impl => {
    singleton = impl;
};

if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('storage', event => {
        if (singleton && (!event.key || event.key === STORAGE_KEY)) singleton.reload();
    });
}

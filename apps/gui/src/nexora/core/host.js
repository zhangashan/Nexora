import {
    createHostClient, createIpcTransport, createMockHostClient, createUnavailableTransport
} from '@nexora/contracts';

// 选择传输：
// - Electron（window.nexoraHost）：所有域都走 IPC 到真实 host-service。
// - 浏览器：若本机运行了 apps/agent 本地代理（默认 http://127.0.0.1:47821），所有域走 HTTP 到代理；
//   否则开发构建或 ?mock=1 用 mock，生产浏览器构建默认无本地服务（调用返回 HOST_UNAVAILABLE）。
// - ?mock=1 强制 mock；?mock=0 禁用 mock；?agent=<url> 指定代理地址；?agent=0 禁用代理探测；?agentToken=<token> 代理令牌。
const search = typeof window === 'undefined' ? '' : window.location.search;
const readParam = name => {
    const m = new RegExp(`[?&]${name}=([^&]*)`).exec(search);
    return m ? decodeURIComponent(m[1]) : null;
};
const bridge = typeof window === 'undefined' ? null : window.nexoraHost;
const mockFlag = readParam('mock');
const useMock = mockFlag ? mockFlag === '1' : process.env.NODE_ENV !== 'production';
const agentParam = readParam('agent');
const agentDisabled = agentParam === '0' || mockFlag === '1';
const AGENT_DEFAULT_URL = 'http://127.0.0.1:47821';
const agentBaseUrl = (agentParam && /^https?:\/\//.test(agentParam) ? agentParam : AGENT_DEFAULT_URL)
    .replace(/\/+$/, '');
const agentToken = readParam('agentToken') || null;

/**
 * 浏览器 → 本地代理（apps/agent）的 HostTransport，协议：POST /invoke、GET /events（SSE）。
 * @param {string} baseUrl 代理地址
 * @param {?string} token 可选访问令牌
 * @returns {object} HostTransport
 */
const createAgentTransport = (baseUrl, token) => {
    const listeners = new Set();
    let source = null;
    let available = true;
    const ensureEvents = () => {
        if (source || typeof EventSource === 'undefined') return;
        source = new EventSource(token ? `${baseUrl}/events?token=${encodeURIComponent(token)}` : `${baseUrl}/events`);
        source.addEventListener('host', ev => {
            try {
                const parsed = JSON.parse(String(ev.data));
                if (parsed && parsed.event) listeners.forEach(fn => fn(parsed.event, parsed.payload));
            } catch (e) {
                // 忽略格式异常的事件帧
            }
        });
    };
    return {
        kind: 'http',
        isAvailable: () => available,
        invoke: async (domain, method, req) => {
            const headers = {'Content-Type': 'application/json'};
            if (token) headers.Authorization = `Bearer ${token}`;
            try {
                const res = await fetch(`${baseUrl}/invoke`, {
                    method: 'POST', headers, body: JSON.stringify({domain, method, req})
                });
                available = true;
                return await res.json();
            } catch (err) {
                available = false;
                const detail = err && err.message ? err.message : String(err);
                return {ok: false, error: {code: 'HOST_UNAVAILABLE', message: `连接本地代理失败：${detail}`}};
            }
        },
        subscribe: listener => {
            listeners.add(listener);
            ensureEvents();
            return () => listeners.delete(listener);
        },
        dispose: () => {
            listeners.clear();
            if (source) source.close();
            source = null;
        }
    };
};

const ipcClient = bridge ? createHostClient(createIpcTransport(bridge)) : null;
const fallback = useMock ? createMockHostClient() :
    (ipcClient || createHostClient(createUnavailableTransport()));

let current = ipcClient || fallback;
const onListeners = new Map(); // event -> Set(fn)，切换传输后重新挂到新客户端
const currentOff = new Map();

const attachOn = (event, fn) => {
    const offs = currentOff.get(fn) || [];
    offs.push(current.on(event, fn));
    currentOff.set(fn, offs);
};

// 代理对象：始终转发到当前客户端，便于浏览器在探测到本地代理后无感切换。
const host = {};
const syncHost = () => {
    Object.keys(host).forEach(k => {
        if (!(k in current)) delete host[k];
    });
    Object.keys(current).forEach(k => {
        const v = current[k];
        host[k] = typeof v === 'function' ? v.bind(current) : v;
    });
    host.on = (event, fn) => {
        const set = onListeners.get(event) || new Set();
        set.add(fn);
        onListeners.set(event, set);
        attachOn(event, fn);
        return () => {
            set.delete(fn);
            (currentOff.get(fn) || []).forEach(off => off());
            currentOff.delete(fn);
        };
    };
};
syncHost();

const switchTo = client => {
    current = client;
    currentOff.forEach(offs => offs.forEach(off => off()));
    currentOff.clear();
    onListeners.forEach((set, event) => set.forEach(fn => attachOn(event, fn)));
    syncHost();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
        window.dispatchEvent(new Event('nexora-host-changed'));
    }
};

let agentProbe = Promise.resolve(false);
if (!ipcClient && !agentDisabled && typeof window !== 'undefined' && typeof fetch === 'function') {
    agentProbe = fetch(`${agentBaseUrl}/health`, {method: 'GET'})
        .then(res => (res.ok ? res.json() : null))
        .then(info => {
            if (info && info.ok && Array.isArray(info.domains)) {
                switchTo(createHostClient(createAgentTransport(agentBaseUrl, agentToken)));
                return true;
            }
            return false;
        })
        .catch(() => false);
}

export const hasNativeProject = Boolean(ipcClient);
/** 浏览器模式下等待本地代理探测完成（true 表示已切换到本地代理）。 */
export const hostReady = agentProbe;
export {host};

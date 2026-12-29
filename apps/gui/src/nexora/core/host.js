import {
    createHostClient, createIpcTransport, createMockHostClient, createUnavailableTransport, HOST_METHODS
} from '@nexora/contracts';

// 选择传输：Electron 走 IPC；开发构建或 ?mock=1 用 mock；生产浏览器构建默认无本地服务。
const search = typeof window === 'undefined' ? '' : window.location.search;
const bridge = typeof window === 'undefined' ? null : window.nexoraHost;
const mockFlag = /[?&]mock=([01])/.exec(search);
const useMock = mockFlag ? mockFlag[1] === '1' : process.env.NODE_ENV !== 'production';

const primary = bridge ? createHostClient(createIpcTransport(bridge)) : null;
let fallback;
if (useMock) fallback = createMockHostClient();
else fallback = primary || createHostClient(createUnavailableTransport());

const base = primary || fallback;
const host = {...base, kind: fallback.kind, simulated: fallback.simulated};
if (primary && primary !== fallback) {
    // 开发期：项目域走真实 host-service，其余域暂用 mock。
    Object.keys(HOST_METHODS).forEach(d => {
        host[d] = d === 'project' ? primary[d] : fallback[d];
    });
    host.on = (e, fn) => fallback.on(e, fn);
    host.isAvailable = () => true;
}

export const hasNativeProject = Boolean(primary);
export {host};

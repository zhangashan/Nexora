// 编译/烧录状态机。纯 JS，不依赖 React，可在 Node 中单测。
// 状态：idle（空闲）| running（进行中）| success（成功）| failed（失败）
// 默认走真实 host.toolchain；仅在显式开启 simulationMode 时才运行模拟。

export const JOB_STATES = ['idle', 'running', 'success', 'failed'];

const idleJob = () => ({
    status: 'idle',
    jobId: null,
    percent: 0,
    message: '',
    errorCode: null,
    diagnostics: [],
    durationMs: null,
    flashUsedBytes: null,
    ramUsedBytes: null,
    cancelled: false
});

export const initialBuildState = () => ({
    build: idleJob(),
    flash: idleJob(),
    lastBuildJobId: null,
    port: null,
    simulationMode: false
});

export const isBusy = state => state.build.status === 'running' || state.flash.status === 'running';
export const canFlash = state => !isBusy(state) && Boolean(state.lastBuildJobId);

const clampPercent = n => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));

const firstError = list => {
    const d = (list || []).find(x => x.severity === 'error');
    return d ? d.message : '';
};

const firstErrorCode = list => {
    const d = (list || []).find(x => x.severity === 'error' && x.code);
    return d ? d.code : null;
};

export const buildReducer = (state, action) => {
    if (action.type === 'reset') {
        return isBusy(state) ? state : Object.assign(initialBuildState(), {simulationMode: state.simulationMode});
    }
    if (action.type === 'setSimulation') {
        if (isBusy(state)) return state;
        const enabled = Boolean(action.enabled);
        if (enabled === state.simulationMode) return state;
        return Object.assign(initialBuildState(), {simulationMode: enabled});
    }
    const job = state[action.kind];
    if (!job) return state;
    const set = (patch, extra) => Object.assign({}, state, {[action.kind]: Object.assign({}, job, patch)}, extra);
    switch (action.type) {
    case 'start':
        if (isBusy(state)) return state;
        return set(Object.assign(idleJob(), {status: 'running'}),
            action.kind === 'build' ? {lastBuildJobId: null, flash: idleJob()} : null);
    case 'accepted':
        return set({jobId: action.jobId});
    case 'progress':
        if (job.status !== 'running') return state;
        return set({percent: clampPercent(action.percent), message: action.message || ''});
    case 'done': {
        if (job.status !== 'running') return state;
        const r = action.result;
        const common = {diagnostics: r.diagnostics || [], durationMs: r.durationMs};
        if (r.status === 'success') {
            return set(Object.assign(common, {
                status: 'success',
                percent: 100,
                flashUsedBytes: typeof r.flashUsedBytes === 'number' ? r.flashUsedBytes : null,
                ramUsedBytes: typeof r.ramUsedBytes === 'number' ? r.ramUsedBytes : null
            }), action.kind === 'build' ? {lastBuildJobId: r.jobId} : null);
        }
        if (r.status === 'cancelled') return set(Object.assign(idleJob(), {cancelled: true}));
        return set(Object.assign(common, {
            status: 'failed',
            errorCode: firstErrorCode(r.diagnostics),
            message: firstError(r.diagnostics)
        }));
    }
    case 'error':
        return set(Object.assign(idleJob(), {
            status: 'failed',
            errorCode: action.code || 'INTERNAL',
            message: action.message || '',
            diagnostics: action.diagnostics || []
        }));
    default:
        return state;
    }
};

const pickPort = (devices, preferred) => {
    const list = devices || [];
    const hit = list.find(d => d.port === preferred) || list.find(d => d.isEsp32S3Likely) || list[0];
    return hit ? hit.port : null;
};

// 把 HostClient 的 toolchain 域接到状态机上。
// deps: {host, getProject, beforeBuild?, onToolchainMissing?}
export const createBuildController = deps => {
    const host = deps.host;
    let state = initialBuildState();
    const listeners = new Set();
    let offs = [];
    let active = null; // {kind, jobId, early: [], cancelRequested, localSimTimer?}
    let simSeq = 0;

    const dispatch = action => {
        const next = buildReducer(state, action);
        if (next === state) return;
        state = next;
        listeners.forEach(fn => fn(state));
    };

    const handle = (type, payload) => {
        if (!active || payload.kind !== active.kind) return;
        // 事件可能早于 jobId 返回，先缓存
        if (!active.jobId) {
            active.early.push([type, payload]);
            return;
        }
        if (payload.jobId !== active.jobId) return;
        const kind = active.kind;
        if (type === 'progress') {
            dispatch({type, kind, percent: payload.percent, message: payload.message});
        } else {
            active = null;
            dispatch({type, kind, result: payload});
            if (payload.status === 'failed' &&
                firstErrorCode(payload.diagnostics) === 'TOOLCHAIN_MISSING' &&
                deps.onToolchainMissing) {
                deps.onToolchainMissing();
            }
        }
    };

    const connect = () => {
        if (offs.length || !host || typeof host.on !== 'function') return;
        offs = [
            host.on('toolchain.progress', p => handle('progress', p)),
            host.on('toolchain.done', p => handle('done', p))
        ];
    };
    const disconnect = () => {
        offs.forEach(off => off());
        offs = [];
    };

    const requestCancel = jobId => {
        if (active && active.localSimCancel) {
            active.localSimCancel();
            return Promise.resolve({cancelled: true});
        }
        return host && host.toolchain ? host.toolchain.cancel({jobId}).catch(() => null) : Promise.resolve(null);
    };

    const fail = (code, message) => {
        const err = new Error(message || '');
        err.code = code;
        throw err;
    };

    const runLocalSimulation = (kind, current) => {
        simSeq += 1;
        const jobId = `sim_${kind}_${simSeq}`;
        const steps = kind === 'build' ?
            ['[模拟] 生成 ESP-IDF 代码', '[模拟] 编译组件', '[模拟] 链接固件'] :
            ['[模拟] 连接设备', '[模拟] 写入分区', '[模拟] 硬件复位'];
        let step = 0;
        let cancelled = false;
        let timer = null;
        current.localSimCancel = () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
            if (active === current) {
                handle('done', {
                    jobId,
                    kind,
                    status: 'cancelled',
                    durationMs: 1,
                    simulated: true,
                    diagnostics: []
                });
            }
        };
        const advance = () => {
            if (cancelled || active !== current) return;
            if (step < steps.length) {
                const pct = Math.round(((step + 1) / (steps.length + 1)) * 100);
                handle('progress', {jobId, kind, percent: pct, message: steps[step]});
                step += 1;
                timer = setTimeout(advance, 5);
                return;
            }
            handle('done', {
                jobId,
                kind,
                status: 'success',
                durationMs: 15,
                simulated: true,
                diagnostics: [],
                flashUsedBytes: kind === 'build' ? 524288 : null,
                ramUsedBytes: kind === 'build' ? 131072 : null
            });
        };
        timer = setTimeout(advance, 5);
        return Promise.resolve({jobId});
    };

    const run = async (kind, start) => {
        if (active || isBusy(state)) return;
        const current = {kind, jobId: null, early: [], cancelRequested: false};
        active = current;
        const useSim = state.simulationMode;
        dispatch({type: 'start', kind});
        try {
            if (!useSim) {
                // 真实模式：绝不静默回退到模拟成功
                if (!host || !host.toolchain) {
                    fail('HOST_UNAVAILABLE', '未检测到本地编译服务，请启动桌面端或显式开启「模拟」模式');
                }
                if (host.simulated) {
                    fail('HOST_UNAVAILABLE', '当前未连接本地 ESP-IDF 服务，请启动桌面端或显式开启「模拟」模式');
                }
            }
            connect();
            const ref = useSim && (!host || !host.simulated || !host.toolchain) ?
                await runLocalSimulation(kind, current) :
                await start();
            current.jobId = ref.jobId;
            dispatch({type: 'accepted', kind, jobId: ref.jobId});
            current.early.forEach(([type, p]) => handle(type, p));
            if (current.cancelRequested && active === current) await requestCancel(ref.jobId);
        } catch (e) {
            if (active === current) active = null;
            const code = (e && e.code) || 'INTERNAL';
            dispatch({type: 'error', kind, code, message: e && e.message, diagnostics: e && e.diagnostics});
            if (code === 'TOOLCHAIN_MISSING' && deps.onToolchainMissing) deps.onToolchainMissing();
        }
    };

    return {
        get simulated () {
            return state.simulationMode;
        },
        getState: () => state,
        subscribe: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        connect,
        disconnect,
        setSimulation: enabled => dispatch({type: 'setSimulation', enabled}),
        toggleSimulation: () => dispatch({type: 'setSimulation', enabled: !state.simulationMode}),
        build: () => run('build', async () => {
            if (deps.beforeBuild) await deps.beforeBuild();
            return host.toolchain.build({project: deps.getProject(), mode: 'debug'});
        }),
        flash: () => {
            if (!canFlash(state)) return Promise.resolve();
            const buildJobId = state.lastBuildJobId;
            return run('flash', async () => {
                const project = deps.getProject();
                const session = project && project.debug && project.debug.session;
                const devices = host && host.device ? await host.device.list() : [];
                const port = pickPort(devices, session && session.lastPort);
                if (!port) fail('DEVICE_MISSING');
                state = Object.assign({}, state, {port});
                return host.toolchain.flash({buildJobId, port});
            });
        },
        cancel: () => {
            if (!active) return Promise.resolve();
            if (active.jobId) return requestCancel(active.jobId);
            active.cancelRequested = true;
            return Promise.resolve();
        },
        reset: () => dispatch({type: 'reset'})
    };
};

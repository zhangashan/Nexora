// 编译/烧录状态机。纯 JS，不依赖 React，可在 Node 中单测。
// 状态：idle（空闲）| running（进行中）| success（成功）| failed（失败）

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
    port: null
});

export const isBusy = state => state.build.status === 'running' || state.flash.status === 'running';
export const canFlash = state => !isBusy(state) && Boolean(state.lastBuildJobId);

const clampPercent = n => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));

const firstError = list => {
    const d = (list || []).find(x => x.severity === 'error');
    return d ? d.message : '';
};

export const buildReducer = (state, action) => {
    const job = state[action.kind];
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
        return set(Object.assign(common, {status: 'failed', message: firstError(r.diagnostics)}));
    }
    case 'error':
        return set(Object.assign(idleJob(), {
            status: 'failed',
            errorCode: action.code || 'INTERNAL',
            message: action.message || '',
            diagnostics: action.diagnostics || []
        }));
    case 'reset':
        return isBusy(state) ? state : initialBuildState();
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
    let active = null; // {kind, jobId, early: [], cancelRequested}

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
        }
    };

    const connect = () => {
        if (offs.length || !host) return;
        offs = [
            host.on('toolchain.progress', p => handle('progress', p)),
            host.on('toolchain.done', p => handle('done', p))
        ];
    };
    const disconnect = () => {
        offs.forEach(off => off());
        offs = [];
    };

    const requestCancel = jobId => host.toolchain.cancel({jobId}).catch(() => null);

    const run = async (kind, start) => {
        if (active || isBusy(state)) return;
        const current = {kind, jobId: null, early: [], cancelRequested: false};
        active = current;
        dispatch({type: 'start', kind});
        try {
            if (!host || !host.toolchain) {
                const err = new Error('');
                err.code = 'HOST_UNAVAILABLE';
                throw err;
            }
            connect();
            const ref = await start();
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

    const fail = code => {
        const err = new Error('');
        err.code = code;
        throw err;
    };

    return {
        simulated: Boolean(host && host.simulated),
        getState: () => state,
        subscribe: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        connect,
        disconnect,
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
                const port = pickPort(await host.device.list(), session && session.lastPort);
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

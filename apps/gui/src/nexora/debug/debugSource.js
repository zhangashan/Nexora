/**
 * 在线调试面板数据源抽象：
 *   - real：通过 host.debug 连接真实 nexora_debug_agent 后端
 *   - simulation：用户显式开启「模拟调试」开关后的无硬件仿真会话（绝不静默伪装）
 */

export const TELEMETRY_LOG_PREFIX = '[telemetry] ';
export const WIDGET_SYNC_LOG_PREFIX = '[widget] ';

export const parseTelemetryMessage = message => {
    if (typeof message !== 'string' || !message.startsWith(TELEMETRY_LOG_PREFIX)) return null;
    try {
        const raw = JSON.parse(message.slice(TELEMETRY_LOG_PREFIX.length));
        if (!raw || typeof raw !== 'object') return null;
        const heapTotalBytes = Number(raw.heapTotalBytes) || 0;
        const heapFreeBytes = Number(raw.heapFreeBytes) || 0;
        const heapUsedBytes = typeof raw.heapUsedBytes === 'number' ?
            raw.heapUsedBytes : Math.max(0, heapTotalBytes - heapFreeBytes);
        const heapUsagePercent = typeof raw.heapUsagePercent === 'number' ?
            raw.heapUsagePercent :
            (heapTotalBytes > 0 ? Math.round((heapUsedBytes / heapTotalBytes) * 1000) / 10 : 0);
        const psramTotalBytes = Number(raw.psramTotalBytes) || 0;
        const psramFreeBytes = Number(raw.psramFreeBytes) || 0;
        const cpuPercent = typeof raw.cpuPercent === 'number' ?
            raw.cpuPercent :
            Math.min(100, Math.round((Number(raw.taskCount) || 0) * 3.5));
        return {
            heapFreeBytes,
            heapTotalBytes,
            heapUsedBytes,
            heapUsagePercent,
            heapMinFreeBytes: Number(raw.heapMinFreeBytes) || 0,
            psramFreeBytes,
            psramTotalBytes,
            taskCount: Number(raw.taskCount) || 0,
            timerCount: Number(raw.timerCount) || 0,
            uptimeMs: Number(raw.uptimeMs) || 0,
            cpuPercent
        };
    } catch (e) {
        return null;
    }
};

export const extractProjectVariables = project => {
    const vars = (project && project.logic && project.logic.variables) || [];
    return vars.map(v => ({
        id: v.id,
        name: v.name || v.id,
        type: v.type || typeof v.initialValue,
        value: v.initialValue !== null && typeof v.initialValue !== 'undefined' ? v.initialValue : 0
    }));
};

const collectWidgets = (list, pageId, out) => {
    if (!Array.isArray(list)) return;
    list.forEach(w => {
        if (!w || !w.id) return;
        out.push({
            id: w.id,
            name: w.name || w.id,
            type: w.type || 'widget',
            pageId,
            props: w.props ? {...w.props} : {}
        });
        if (Array.isArray(w.children)) {
            collectWidgets(w.children, pageId, out);
        }
    });
};

export const extractProjectWidgets = project => {
    const pages = (project && project.ui && project.ui.pages) || [];
    const out = [];
    pages.forEach(page => {
        collectWidgets(page && page.widgets, (page && page.id) || 'page_1', out);
    });
    return out;
};

export const parseVariableInput = (rawText, typeHint) => {
    const trimmed = String(rawText).trim();
    if (typeHint === 'boolean' || trimmed === 'true' || trimmed === 'false') {
        return trimmed === 'true';
    }
    if (typeHint === 'number' || (trimmed !== '' && !Number.isNaN(Number(trimmed)))) {
        const n = Number(trimmed);
        if (!Number.isNaN(n)) return n;
    }
    return rawText;
};

export const hasRealDebugHost = host => Boolean(
    host &&
    host.debug &&
    host.simulated !== true &&
    (typeof host.isAvailable !== 'function' || host.isAvailable())
);

export const createRealHostDebugSource = host => ({
    simulated: false,
    isAvailable: () => hasRealDebugHost(host),
    listPorts: () => {
        if (!hasRealDebugHost(host) || !host.device || typeof host.device.list !== 'function') {
            return Promise.resolve([]);
        }
        return Promise.resolve(host.device.list()).then(list => (list || []).map(d => ({
            port: d.port,
            label: d.displayName || d.product || d.port
        })));
    },
    connect: ({port, project}) => host.debug.connect({port, project}),
    disconnect: () => host.debug.disconnect(),
    watch: ({variableIds}) => host.debug.watch({variableIds}),
    setVariable: (variableId, value) => host.debug.sync({kind: 'variable', variableId, value}),
    setWidgetProp: (widgetId, property, value) => host.debug.sync({kind: 'widget', widgetId, property, value}),
    setSyncMode: mode => host.debug.sync({kind: 'mode', mode}),
    onEvent: fn => (host && typeof host.on === 'function' ? host.on('debug.event', fn) : () => null),
    dispose: () => null
});

export const createSimulationDebugSource = () => {
    const listeners = new Set();
    let timer = null;
    let uptimeMs = 12000;
    let connected = false;
    let syncMode = 'design_sync';
    const vars = new Map([
        ['var_speed', 42],
        ['var_temp', 25.6],
        ['var_running', true]
    ]);

    const emit = ev => {
        const payload = {...ev, timestamp: Date.now()};
        listeners.forEach(fn => fn(payload));
    };

    const emitTelemetrySample = () => {
        uptimeMs += 2000;
        const heapTotalBytes = 327680;
        const heapFreeBytes = 192000 + Math.round((Math.sin(uptimeMs / 4000) * 8192));
        const heapUsedBytes = heapTotalBytes - heapFreeBytes;
        const heapUsagePercent = Math.round((heapUsedBytes / heapTotalBytes) * 1000) / 10;
        const cpuPercent = Math.round(18 + (Math.abs(Math.cos(uptimeMs / 3000)) * 22));
        emit({
            kind: 'log',
            level: 'info',
            message: TELEMETRY_LOG_PREFIX + JSON.stringify({
                heapFreeBytes,
                heapTotalBytes,
                heapUsedBytes,
                heapUsagePercent,
                heapMinFreeBytes: 165000,
                psramFreeBytes: 6291456,
                psramTotalBytes: 8388608,
                taskCount: 10,
                timerCount: 3,
                uptimeMs,
                cpuPercent
            })
        });
    };

    const stopTimer = () => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    };

    return {
        simulated: true,
        isAvailable: () => true,
        listPorts: () => Promise.resolve([
            {port: 'SIM-ESP32S3', label: '[模拟] ESP32-S3 Debug Agent'}
        ]),
        connect: ({port, project}) => {
            connected = true;
            syncMode = 'design_sync';
            extractProjectVariables(project).forEach(v => {
                if (!vars.has(v.id)) vars.set(v.id, v.value);
            });
            const session = {
                connected: true,
                port: port || 'SIM-ESP32S3',
                protocolVersion: 1,
                firmwareVersion: 'sim-debug-agent-0.4',
                projectModelHash: 'sim0000000000000',
                versionMatched: true,
                syncMode
            };
            emit({kind: 'session', state: session});
            emit({kind: 'log', level: 'info', message: '[模拟] 已建立模拟在线调试会话'});
            emitTelemetrySample();
            stopTimer();
            timer = setInterval(emitTelemetrySample, 2000);
            return Promise.resolve(session);
        },
        disconnect: () => {
            stopTimer();
            connected = false;
            emit({
                kind: 'session',
                state: {
                    connected: false,
                    port: null,
                    protocolVersion: 1,
                    versionMatched: false,
                    syncMode: 'normal_run'
                }
            });
            return Promise.resolve();
        },
        watch: ({variableIds}) => {
            if (!connected) return Promise.reject(new Error('模拟调试未连接'));
            const list = Array.isArray(variableIds) && variableIds.length > 0 ?
                variableIds : Array.from(vars.keys());
            list.forEach(id => {
                if (vars.has(id)) {
                    emit({kind: 'variable', variableId: id, value: vars.get(id)});
                }
            });
            return Promise.resolve();
        },
        setVariable: (variableId, value) => {
            if (!connected) return Promise.reject(new Error('模拟调试未连接'));
            vars.set(variableId, value);
            emit({kind: 'variable', variableId, value});
            return Promise.resolve();
        },
        setWidgetProp: (widgetId, property, value) => {
            if (!connected) return Promise.reject(new Error('模拟调试未连接'));
            emit({
                kind: 'log',
                level: 'info',
                message: `${WIDGET_SYNC_LOG_PREFIX}${JSON.stringify({widgetId, property, value})}`
            });
            emit({kind: 'touch', widgetId, eventType: 'value_changed', value: Number(value) || 0});
            return Promise.resolve();
        },
        setSyncMode: mode => {
            if (!connected) return Promise.reject(new Error('模拟调试未连接'));
            syncMode = mode;
            emit({
                kind: 'session',
                state: {
                    connected: true,
                    port: 'SIM-ESP32S3',
                    protocolVersion: 1,
                    firmwareVersion: 'sim-debug-agent-0.4',
                    versionMatched: true,
                    syncMode
                }
            });
            return Promise.resolve();
        },
        onEvent: fn => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        dispose: () => {
            stopTimer();
            listeners.clear();
        }
    };
};

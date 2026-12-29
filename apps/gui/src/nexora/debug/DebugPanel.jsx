import PropTypes from 'prop-types';
import React from 'react';
import {getProjectState, host, subscribeProject} from '../core';
import messages from './messages';
import styles from './debug-panel.css';
import {
    createRealHostDebugSource,
    createSimulationDebugSource,
    extractProjectVariables,
    extractProjectWidgets,
    parseTelemetryMessage,
    parseVariableInput
} from './debugSource';

let sourceOverride = null;
export const setDebugSourceForTest = source => {
    sourceOverride = source;
};

const formatKb = bytes => `${Math.round((Number(bytes) || 0) / 1024)} KB`;

const safeGetProject = () => {
    try {
        if (typeof getProjectState === 'function') {
            const st = getProjectState();
            return st && st.project ? st.project : null;
        }
    } catch (e) {
        // ignore in isolated tests
    }
    return null;
};

class DebugPanel extends React.Component {
    constructor (props) {
        super(props);
        const project = safeGetProject();
        const projectVars = extractProjectVariables(project);
        const projectWidgets = extractProjectWidgets(project);
        const draftValues = {};
        projectVars.forEach(v => {
            draftValues[v.id] = String(v.value);
        });

        this.state = {
            simulationEnabled: Boolean(sourceOverride && sourceOverride.simulated),
            hostAvailable: false,
            ports: [],
            port: '',
            connecting: false,
            session: {
                connected: false,
                port: null,
                protocolVersion: 1,
                firmwareVersion: '',
                versionMatched: false,
                syncMode: 'normal_run'
            },
            variables: projectVars,
            draftValues,
            widgets: projectWidgets,
            selectedWidgetId: projectWidgets[0] ? projectWidgets[0].id : '',
            widgetProperty: 'text',
            widgetValue: '',
            lastTouch: null,
            telemetry: null,
            logs: [],
            error: null
        };

        this.source = null;
        this.unsubEvent = null;
        this.unsubProject = null;
        this.mounted = false;

        this.handleSimToggle = this.handleSimToggle.bind(this);
        this.handlePortChange = this.handlePortChange.bind(this);
        this.handleRefreshPorts = this.handleRefreshPorts.bind(this);
        this.handleToggleConnect = this.handleToggleConnect.bind(this);
        this.handleModeChange = this.handleModeChange.bind(this);
        this.handleWatchAll = this.handleWatchAll.bind(this);
        this.handleVarDraftChange = this.handleVarDraftChange.bind(this);
        this.handleVarWrite = this.handleVarWrite.bind(this);
        this.handleWidgetSelectChange = this.handleWidgetSelectChange.bind(this);
        this.handleWidgetPropChange = this.handleWidgetPropChange.bind(this);
        this.handleWidgetValueChange = this.handleWidgetValueChange.bind(this);
        this.handleWidgetSync = this.handleWidgetSync.bind(this);
        this.handleDebugEvent = this.handleDebugEvent.bind(this);
    }

    componentDidMount () {
        this.mounted = true;
        this.attachSource(this.state.simulationEnabled);
        if (typeof subscribeProject === 'function') {
            this.unsubProject = subscribeProject(() => {
                if (!this.mounted) return;
                const project = safeGetProject();
                const vars = extractProjectVariables(project);
                const widgets = extractProjectWidgets(project);
                this.setState(prev => {
                    const nextDrafts = {...prev.draftValues};
                    vars.forEach(v => {
                        if (typeof nextDrafts[v.id] === 'undefined') nextDrafts[v.id] = String(v.value);
                    });
                    return {
                        variables: vars.length > 0 ? vars : prev.variables,
                        draftValues: nextDrafts,
                        widgets: widgets.length > 0 ? widgets : prev.widgets,
                        selectedWidgetId: prev.selectedWidgetId || (widgets[0] ? widgets[0].id : '')
                    };
                });
            });
        }
    }

    componentWillUnmount () {
        this.mounted = false;
        if (this.unsubProject) this.unsubProject();
        this.detachSource();
    }

    detachSource () {
        if (this.unsubEvent) {
            this.unsubEvent();
            this.unsubEvent = null;
        }
        if (this.source) {
            if (this.state.session.connected && typeof this.source.disconnect === 'function') {
                Promise.resolve(this.source.disconnect()).catch(() => null);
            }
            if (typeof this.source.dispose === 'function' && this.source !== sourceOverride) {
                this.source.dispose();
            }
            this.source = null;
        }
    }

    attachSource (useSimulation) {
        this.detachSource();
        let nextSource;
        if (useSimulation) {
            nextSource = createSimulationDebugSource();
        } else if (sourceOverride) {
            nextSource = sourceOverride;
        } else {
            nextSource = createRealHostDebugSource(host);
        }
        this.source = nextSource;
        const available = typeof nextSource.isAvailable === 'function' ? nextSource.isAvailable() : true;
        this.unsubEvent = typeof nextSource.onEvent === 'function' ?
            nextSource.onEvent(this.handleDebugEvent) : null;
        this.setState({
            simulationEnabled: Boolean(useSimulation || nextSource.simulated),
            hostAvailable: available,
            error: null,
            telemetry: null,
            session: {
                connected: false,
                port: null,
                protocolVersion: 1,
                firmwareVersion: '',
                versionMatched: false,
                syncMode: 'normal_run'
            }
        }, () => {
            this.refreshPorts();
        });
    }

    refreshPorts () {
        if (!this.source || typeof this.source.listPorts !== 'function') return;
        Promise.resolve(this.source.listPorts()).then(list => {
            if (!this.mounted) return;
            const ports = Array.isArray(list) ? list : [];
            this.setState(prev => ({
                ports,
                port: ports.some(p => p.port === prev.port) ? prev.port : (ports[0] ? ports[0].port : '')
            }));
        })
            .catch(() => null);
    }

    handleDebugEvent (ev) {
        if (!this.mounted || !ev) return;
        if (ev.kind === 'session' && ev.state) {
            this.setState({session: {...ev.state}});
            return;
        }
        if (ev.kind === 'variable') {
            this.setState(prev => {
                const exists = prev.variables.some(v => v.id === ev.variableId);
                const nextVars = exists ?
                    prev.variables.map(v => (v.id === ev.variableId ? {...v, value: ev.value} : v)) :
                    prev.variables.concat([{
                        id: ev.variableId,
                        name: ev.variableId,
                        type: typeof ev.value,
                        value: ev.value
                    }]);
                return {
                    variables: nextVars,
                    draftValues: {...prev.draftValues, [ev.variableId]: String(ev.value)}
                };
            });
            return;
        }
        if (ev.kind === 'touch') {
            this.setState(prev => ({
                lastTouch: {
                    widgetId: ev.widgetId,
                    eventType: ev.eventType,
                    value: ev.value
                },
                logs: prev.logs.concat([{
                    id: `${ev.timestamp || Date.now()}-${prev.logs.length}`,
                    level: 'info',
                    text: `触摸事件: ${ev.widgetId} (${ev.eventType})`
                }]).slice(-100)
            }));
            return;
        }
        if (ev.kind === 'log') {
            const telemetry = parseTelemetryMessage(ev.message);
            if (telemetry) {
                this.setState({telemetry});
                return;
            }
            this.setState(prev => ({
                logs: prev.logs.concat([{
                    id: `${ev.timestamp || Date.now()}-${prev.logs.length}`,
                    level: ev.level || 'info',
                    text: ev.message
                }]).slice(-100)
            }));
        }
    }

    handleSimToggle (e) {
        this.attachSource(Boolean(e.target.checked));
    }

    handlePortChange (e) {
        this.setState({port: e.target.value});
    }

    handleRefreshPorts () {
        this.refreshPorts();
    }

    async handleToggleConnect () {
        const {session, port, variables} = this.state;
        if (!this.source) return;
        if (session.connected) {
            try {
                await this.source.disconnect();
                if (this.mounted) {
                    this.setState(prev => ({
                        session: {...prev.session, connected: false, port: null},
                        error: null
                    }));
                }
            } catch (err) {
                if (this.mounted) this.setState({error: err.message || '断开失败'});
            }
            return;
        }

        if (!port) {
            this.setState({error: '请先选择调试串口'});
            return;
        }
        this.setState({connecting: true, error: null});
        try {
            const project = safeGetProject();
            const nextSession = await this.source.connect({port, project});
            if (!this.mounted) return;
            this.setState({session: nextSession, connecting: false});
            if (variables.length > 0 && typeof this.source.watch === 'function') {
                await this.source.watch({variableIds: variables.map(v => v.id)});
            }
        } catch (err) {
            if (this.mounted) {
                this.setState({
                    connecting: false,
                    error: err && err.message ? err.message : '连接在线调试失败'
                });
            }
        }
    }

    async handleModeChange (e) {
        const mode = e.target.value;
        if (!this.source || !this.state.session.connected) return;
        try {
            await this.source.setSyncMode(mode);
            if (this.mounted) {
                this.setState(prev => ({session: {...prev.session, syncMode: mode}, error: null}));
            }
        } catch (err) {
            if (this.mounted) this.setState({error: err.message || '切换同步模式失败'});
        }
    }

    async handleWatchAll () {
        if (!this.source || !this.state.session.connected) return;
        try {
            await this.source.watch({variableIds: this.state.variables.map(v => v.id)});
            if (this.mounted) this.setState({error: null});
        } catch (err) {
            if (this.mounted) this.setState({error: err.message || '订阅变量失败'});
        }
    }

    handleVarDraftChange (e) {
        const id = e.currentTarget.getAttribute('data-var-id');
        const value = e.target.value;
        this.setState(prev => ({
            draftValues: {...prev.draftValues, [id]: value}
        }));
    }

    async handleVarWrite (e) {
        const id = e.currentTarget.getAttribute('data-var-id');
        const item = this.state.variables.find(v => v.id === id);
        const raw = this.state.draftValues[id];
        if (!this.source || !this.state.session.connected) return;
        try {
            const parsed = parseVariableInput(raw, item ? item.type : '');
            await this.source.setVariable(id, parsed);
            if (this.mounted) this.setState({error: null});
        } catch (err) {
            if (this.mounted) this.setState({error: err.message || '写入变量失败'});
        }
    }

    handleWidgetSelectChange (e) {
        this.setState({selectedWidgetId: e.target.value});
    }

    handleWidgetPropChange (e) {
        this.setState({widgetProperty: e.target.value});
    }

    handleWidgetValueChange (e) {
        this.setState({widgetValue: e.target.value});
    }

    async handleWidgetSync () {
        const {selectedWidgetId, widgetProperty, widgetValue, session} = this.state;
        if (!this.source || !session.connected) return;
        if (!selectedWidgetId || !widgetProperty) {
            this.setState({error: '请填写目标控件 ID 与属性名'});
            return;
        }
        try {
            await this.source.setWidgetProp(selectedWidgetId, widgetProperty, parseVariableInput(widgetValue));
            if (this.mounted) this.setState({error: null});
        } catch (err) {
            if (this.mounted) this.setState({error: err.message || '控件同步失败'});
        }
    }

    render () {
        const {
            simulationEnabled,
            hostAvailable,
            ports,
            port,
            connecting,
            session,
            variables,
            draftValues,
            widgets,
            selectedWidgetId,
            widgetProperty,
            widgetValue,
            lastTouch,
            telemetry,
            logs,
            error
        } = this.state;

        return (
            <div
                className={styles.panel}
                data-testid="debug-debug-panel"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                <div className={styles.toolbar}>
                    <span className={styles.title}>{messages['zh-cn']['nexora.debug.debugPanel']}</span>
                    {simulationEnabled && (
                        <span
                            className={styles.simBadge}
                            data-testid="debug-sim-badge"
                        >
                            {messages['zh-cn']['nexora.debug.simBadge']}
                        </span>
                    )}
                    <span
                        className={`${styles.statusBadge} ${session.connected ? styles.statusConnected : ''}`}
                        data-testid="debug-session-status"
                    >
                        {session.connected ?
                            `已连接 ${session.port} (${session.firmwareVersion || 'agent'})` :
                            '未连接'}
                    </span>
                    <label className={styles.checkbox}>
                        <input
                            type="checkbox"
                            data-testid="debug-sim-toggle"
                            checked={simulationEnabled}
                            onChange={this.handleSimToggle}
                        />
                        {messages['zh-cn']['nexora.debug.simToggle']}
                    </label>
                    <select
                        className={styles.select}
                        data-testid="debug-port-select"
                        value={port}
                        disabled={session.connected || !hostAvailable}
                        onChange={this.handlePortChange}
                    >
                        {ports.length === 0 ?
                            <option value="">{'无可用串口'}</option> :
                            ports.map(p => (
                                <option
                                    key={p.port}
                                    value={p.port}
                                >
                                    {p.label || p.port}
                                </option>
                            ))}
                    </select>
                    <button
                        className={`${styles.button} ${styles.buttonSecondary}`}
                        disabled={session.connected || !hostAvailable}
                        onClick={this.handleRefreshPorts}
                    >
                        {'刷新'}
                    </button>
                    <button
                        className={`${styles.button} ${session.connected ? styles.buttonDanger : ''}`}
                        data-testid="debug-connect-button"
                        disabled={connecting || (!session.connected && (!hostAvailable || !port))}
                        onClick={this.handleToggleConnect}
                    >
                        {session.connected ?
                            messages['zh-cn']['nexora.debug.disconnect'] :
                            messages['zh-cn']['nexora.debug.connect']}
                    </button>
                    <select
                        className={styles.select}
                        data-testid="debug-mode-select"
                        value={session.syncMode}
                        disabled={!session.connected}
                        onChange={this.handleModeChange}
                    >
                        <option value="design_sync">{'设计同步'}</option>
                        <option value="normal_run">{'正常运行'}</option>
                    </select>
                </div>

                {!hostAvailable && !simulationEnabled && (
                    <div
                        className={styles.notice}
                        data-testid="debug-host-unavailable"
                    >
                        {'未检测到本地调试服务或硬件，请连接设备后刷新，或手动勾选「模拟调试」进行无硬件演练。'}
                    </div>
                )}

                {error && (
                    <div
                        className={styles.errorBar}
                        data-testid="debug-error"
                    >
                        {error}
                    </div>
                )}

                <div className={styles.grid}>
                    <div
                        className={styles.card}
                        data-testid="debug-telemetry"
                    >
                        <div className={styles.cardHeader}>
                            <span>{'堆内存 / CPU 遥测'}</span>
                            {telemetry && (
                                <span>{
                                    `任务 ${telemetry.taskCount} · ` +
                                    `运行 ${Math.round(telemetry.uptimeMs / 1000)}s`
                                }</span>
                            )}
                        </div>
                        {telemetry ? (
                            <React.Fragment>
                                <div className={styles.telemetryRow}>
                                    <div
                                        className={styles.telemetryMeta}
                                        data-testid="debug-heap-usage"
                                    >
                                        <span>{'Heap 占用'}</span>
                                        <span>{
                                            `${formatKb(telemetry.heapUsedBytes)} / ` +
                                            `${formatKb(telemetry.heapTotalBytes)} (${telemetry.heapUsagePercent}%)`
                                        }</span>
                                    </div>
                                    <div className={styles.barTrack}>
                                        <div
                                            className={styles.barFill}
                                            style={{width: `${Math.min(100, telemetry.heapUsagePercent)}%`}}
                                        />
                                    </div>
                                </div>
                                <div className={styles.telemetryRow}>
                                    <div
                                        className={styles.telemetryMeta}
                                        data-testid="debug-cpu-usage"
                                    >
                                        <span>{'CPU 负载'}</span>
                                        <span>{`${telemetry.cpuPercent}%`}</span>
                                    </div>
                                    <div className={styles.barTrack}>
                                        <div
                                            className={styles.barFill}
                                            style={{width: `${Math.min(100, telemetry.cpuPercent)}%`}}
                                        />
                                    </div>
                                </div>
                            </React.Fragment>
                        ) : (
                            <div className={styles.empty}>{'连接设备后将实时显示堆内存与 CPU 遥测数据'}</div>
                        )}
                    </div>

                    <div
                        className={styles.card}
                        data-testid="debug-variables"
                    >
                        <div className={styles.cardHeader}>
                            <span>{'变量实时监视与写入'}</span>
                            <button
                                className={`${styles.button} ${styles.buttonSecondary}`}
                                data-testid="debug-watch-button"
                                disabled={!session.connected}
                                onClick={this.handleWatchAll}
                            >
                                {'刷新订阅'}
                            </button>
                        </div>
                        {variables.length === 0 ? (
                            <div className={styles.empty}>{'暂无项目变量，连接并上报变量后将自动列出'}</div>
                        ) : (
                            variables.map(v => (
                                <div
                                    key={v.id}
                                    className={styles.varRow}
                                    data-testid={`debug-var-row-${v.id}`}
                                >
                                    <span className={styles.varName}>{v.name}</span>
                                    <input
                                        className={`${styles.input} ${styles.varValueInput}`}
                                        data-var-id={v.id}
                                        data-testid={`debug-var-input-${v.id}`}
                                        value={
                                            typeof draftValues[v.id] === 'undefined' ?
                                                String(v.value) : draftValues[v.id]
                                        }
                                        disabled={!session.connected}
                                        onChange={this.handleVarDraftChange}
                                    />
                                    <button
                                        className={styles.button}
                                        data-var-id={v.id}
                                        data-testid={`debug-var-write-${v.id}`}
                                        disabled={!session.connected}
                                        onClick={this.handleVarWrite}
                                    >
                                        {'写入'}
                                    </button>
                                </div>
                            ))
                        )}
                    </div>

                    <div
                        className={styles.card}
                        data-testid="debug-widgets"
                    >
                        <div className={styles.cardHeader}>
                            <span>{'控件状态检查与同步'}</span>
                            {lastTouch && (
                                <span data-testid="debug-last-touch">
                                    {`最近触摸: ${lastTouch.widgetId} (${lastTouch.eventType})`}</span>
                            )}
                        </div>
                        <div className={styles.widgetForm}>
                            {widgets.length > 0 ? (
                                <select
                                    className={styles.select}
                                    data-testid="debug-widget-select"
                                    value={selectedWidgetId}
                                    disabled={!session.connected}
                                    onChange={this.handleWidgetSelectChange}
                                >
                                    {widgets.map(w => (
                                        <option
                                            key={w.id}
                                            value={w.id}
                                        >
                                            {`${w.name} (${w.type})`} </option>
                                    ))}
                                </select>
                            ) : (
                                <input
                                    className={styles.input}
                                    data-testid="debug-widget-id-input"
                                    placeholder="控件 ID (如 btn_start)"
                                    value={selectedWidgetId}
                                    disabled={!session.connected}
                                    onChange={this.handleWidgetSelectChange}
                                />
                            )}
                            <input
                                className={styles.input}
                                data-testid="debug-widget-prop-input"
                                placeholder="属性 (如 text)"
                                value={widgetProperty}
                                disabled={!session.connected}
                                onChange={this.handleWidgetPropChange}
                            />
                            <input
                                className={styles.input}
                                data-testid="debug-widget-val-input"
                                placeholder="属性值"
                                value={widgetValue}
                                disabled={!session.connected}
                                onChange={this.handleWidgetValueChange}
                            />
                            <button
                                className={styles.button}
                                data-testid="debug-widget-sync-button"
                                disabled={!session.connected || !selectedWidgetId}
                                onClick={this.handleWidgetSync}
                            >
                                {'同步控件'}
                            </button>
                        </div>
                    </div>
                </div>

                {logs.length > 0 && (
                    <div
                        className={styles.card}
                        data-testid="debug-logs"
                    >
                        <div className={styles.cardHeader}>{'调试日志'}</div>
                        <div className={styles.logList}>
                            {logs.map(item => (
                                <div key={item.id}>{item.text}</div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }
}

DebugPanel.propTypes = {
    vm: PropTypes.shape({})
};

export default DebugPanel;

import PropTypes from 'prop-types';
import React from 'react';
import DebugPanel from '../debug/DebugPanel.jsx';
import {bus, host} from '../core';
import styles from './console-panel.css';
import {
    BAUD_RATES,
    bytesToHex,
    concatBytes,
    createHostConsoleSource,
    createLineSplitter,
    decodeText,
    detectLevel,
    encodeText,
    formatTimestamp,
    lineEndingBytes,
    nextLineId,
    parseHexInput,
    pushCapped
} from './consoleSource';
import {setDeviceState} from './deviceState';

// 负责人：Nexora-设备通信与在线调试工程师
// 右下面板：串口｜编译｜下载｜调试。挂载契约：默认导出，props 仅 {vm}。

const TAB_LABELS = {
    serial: '串口',
    build: '编译',
    flash: '下载',
    debug: '调试'
};
const TABS = ['serial', 'build', 'flash', 'debug'];

let sourceOverride = null;
/**
 * 测试或后续接线时注入自定义数据源。
 * @param {object|null} source 数据源，传 null 恢复默认
 * @returns {void}
 */
export const setConsoleSourceForTest = source => {
    sourceOverride = source;
};

const toolTabOf = kind => {
    if (kind === 'flash') return 'flash';
    if (kind === 'build' || kind === 'generate' || kind === 'install') return 'build';
    return null;
};

const levelClass = level => ({
    warn: styles.levelWarn,
    error: styles.levelError,
    debug: styles.levelDebug
}[level] || '');

class ConsolePanel extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            tab: 'serial',
            ports: [],
            port: '',
            baudRate: 115200,
            connected: false,
            connecting: false,
            displayMode: 'text',
            showTimestamp: true,
            autoScroll: true,
            lineEnding: 'lf',
            sendText: '',
            serialLines: [],
            buildLines: [],
            flashLines: [],
            debugLines: [],
            progress: {build: null, flash: null},
            unread: {serial: 0, build: 0, flash: 0, debug: 0},
            error: null,
            rxBytes: 0,
            txBytes: 0
        };
        this.splitter = createLineSplitter();
        this.logRef = React.createRef();
        this.mounted = false;
        this.bindHandlers();
    }

    componentDidMount () {
        this.mounted = true;
        this.source = sourceOverride || createHostConsoleSource(host, bus);
        const src = this.source;
        this.unsubs = [
            src.onSerialData(payload => this.handleSerialData(payload)),
            src.onDevicesChanged(ports => this.mounted && this.setState({ports})),
            src.onToolLog(payload => this.handleToolLog(payload)),
            src.onToolProgress(payload => this.handleToolProgress(payload)),
            src.onToolDone(payload => this.handleToolDone(payload)),
            src.onSimPrint(payload => this.appendSerial([{
                dir: 'rx',
                bytes: encodeText(payload.text),
                text: `[模拟] ${payload.text}`,
                timestamp: payload.timestamp,
                level: 'info'
            }])),
            src.onDebugEvent(payload => this.handleDebugEvent(payload)),
            bus.on('nav.changed', ({target}) => {
                if (target && target.view === 'console' && TABS.includes(target.tab)) {
                    this.setState({tab: target.tab});
                }
            })
        ];
        this.refreshPorts(true);
        this.forceUpdate();
    }

    componentDidUpdate (prevProps, prevState) {
        const changed = prevState.serialLines !== this.state.serialLines || prevState.tab !== this.state.tab ||
            prevState.buildLines !== this.state.buildLines || prevState.flashLines !== this.state.flashLines ||
            prevState.debugLines !== this.state.debugLines;
        if (this.state.autoScroll && this.logRef.current && changed) {
            this.logRef.current.scrollTop = this.logRef.current.scrollHeight;
        }
    }

    componentWillUnmount () {
        this.mounted = false;
        (this.unsubs || []).forEach(off => off && off());
        if (this.source) {
            if (this.source.stopMockPrints) this.source.stopMockPrints();
            if (!sourceOverride) this.source.dispose();
        }
    }

    bindHandlers () {
        [
            'handleTabClick', 'handlePortChange', 'handleBaudChange', 'handleRefreshPorts',
            'handleToggleConnect', 'handleSend', 'handleSendKey', 'handleSendTextChange',
            'handleClear', 'handleLineEndingChange', 'handleModeClick', 'handleTimestampChange',
            'handleAutoScrollChange', 'handleMockJobClick'
        ].forEach(name => {
            this[name] = this[name].bind(this);
        });
    }

    refreshPorts (autoSelect) {
        return this.source.listPorts().then(ports => {
            if (!this.mounted) return;
            this.setState(prev => ({
                ports,
                port: prev.port || (autoSelect && ports[0] ? ports[0].port : prev.port)
            }));
        })
            .catch(err => this.setError(err));
    }

    setError (err) {
        const message = err && err.message ? err.message : String(err);
        if (this.mounted) this.setState({error: message});
    }

    handleSerialData ({port, bytes, timestamp}) {
        if (this.state.port && port && port !== this.state.port) return;
        const lines = this.splitter.push(bytes).map(lineBytes => {
            const text = decodeText(lineBytes);
            return {dir: 'rx', bytes: lineBytes, text, timestamp, level: detectLevel(text)};
        });
        if (this.mounted) this.setState(prev => ({rxBytes: prev.rxBytes + bytes.length}));
        if (lines.length) this.appendSerial(lines);
    }

    appendSerial (lines) {
        if (!this.mounted) return;
        const stamped = lines.map(l => ({...l, id: nextLineId()}));
        this.setState(prev => ({
            serialLines: pushCapped(prev.serialLines, stamped),
            unread: prev.tab === 'serial' ? prev.unread : {...prev.unread, serial: prev.unread.serial + stamped.length}
        }));
    }

    appendTool (tab, lines) {
        if (!this.mounted) return;
        const key = tab === 'flash' ? 'flashLines' : 'buildLines';
        const stamped = lines.map(l => ({...l, id: nextLineId()}));
        this.setState(prev => ({
            [key]: pushCapped(prev[key], stamped),
            unread: prev.tab === tab ? prev.unread : {...prev.unread, [tab]: prev.unread[tab] + stamped.length}
        }));
    }

    handleToolLog ({kind, stream, line, timestamp}) {
        const tab = toolTabOf(kind);
        if (!tab) return;
        const level = stream === 'stderr' ? 'error' : detectLevel(line);
        this.appendTool(tab, [{text: line, stream, timestamp, level}]);
    }

    handleToolProgress ({kind, percent}) {
        const tab = toolTabOf(kind);
        if (!tab || !this.mounted) return;
        // 开始编译或下载时自动切到对应页签
        this.setState(prev => ({
            progress: {...prev.progress, [tab]: percent},
            tab: percent < 100 && prev.progress[tab] === null ? tab : prev.tab,
            unread: {...prev.unread, [tab]: 0}
        }));
    }

    handleToolDone ({kind, status, durationMs, timestamp}) {
        const tab = toolTabOf(kind);
        if (!tab) return;
        const label = TAB_LABELS[tab];
        const statusText = {success: '成功', failed: '失败', cancelled: '已取消'}[status] || status;
        const duration = typeof durationMs === 'number' ? `，耗时 ${durationMs} ms` : '';
        this.appendTool(tab, [{
            text: `${label}${statusText}${duration}`,
            stream: status === 'failed' ? 'stderr' : 'stdout',
            timestamp: timestamp || Date.now(),
            level: status === 'failed' ? 'error' : 'info'
        }]);
        if (this.mounted) {
            this.setState(prev => ({progress: {...prev.progress, [tab]: null}}));
        }
    }

    handleDebugEvent (ev) {
        let text = '';
        if (ev.kind === 'log') text = ev.message;
        else if (ev.kind === 'session') text = `会话：${ev.state.connected ? '已连接' : '已断开'} ${ev.state.port || ''}`;
        else if (ev.kind === 'variable') text = `变量 ${ev.variableId} = ${JSON.stringify(ev.value)}`;
        else if (ev.kind === 'touch') text = `触摸 ${ev.widgetId} ${ev.eventType}`;
        else text = JSON.stringify(ev);
        if (!this.mounted) return;
        this.setState(prev => ({
            debugLines: pushCapped(prev.debugLines, [{
                id: nextLineId(),
                text,
                timestamp: ev.timestamp || Date.now(),
                level: ev.level || 'info'
            }]),
            unread: prev.tab === 'debug' ? prev.unread : {...prev.unread, debug: prev.unread.debug + 1}
        }));
    }

    handleTabClick (e) {
        const tab = e.currentTarget.getAttribute('data-tab');
        this.setState(prev => ({tab, unread: {...prev.unread, [tab]: 0}, error: null}));
    }

    handlePortChange (e) {
        this.setState({port: e.target.value});
    }

    handleBaudChange (e) {
        this.setState({baudRate: Number(e.target.value)});
    }

    handleRefreshPorts () {
        this.refreshPorts(false);
    }

    handleLineEndingChange (e) {
        this.setState({lineEnding: e.target.value});
    }

    handleSendTextChange (e) {
        this.setState({sendText: e.target.value});
    }

    handleSendKey (e) {
        if (e.key === 'Enter') this.handleSend();
    }

    handleModeClick (e) {
        this.setState({displayMode: e.currentTarget.getAttribute('data-mode')});
    }

    handleTimestampChange (e) {
        this.setState({showTimestamp: e.target.checked});
    }

    handleAutoScrollChange (e) {
        this.setState({autoScroll: e.target.checked});
    }

    handleMockJobClick (e) {
        const kind = e.currentTarget.getAttribute('data-kind');
        if (!this.source.runMockJob) return;
        this.setState({error: null});
        this.source.runMockJob(kind, {port: this.state.port}).catch(err => this.setError(err));
    }

    handleToggleConnect () {
        const {connected, port, baudRate, ports} = this.state;
        if (!port) return;
        const info = ports.find(p => p.port === port);
        const label = info ? info.label : port;
        if (connected) {
            this.source.close({port}).then(() => {
                if (this.source.stopMockPrints) this.source.stopMockPrints();
                if (!this.mounted) return;
                this.setState({connected: false});
                setDeviceState({status: 'disconnected', purpose: null});
                this.appendSerial([{
                    dir: 'sys',
                    bytes: new Uint8Array(0),
                    text: `已断开 ${port}`,
                    timestamp: Date.now(),
                    level: 'info'
                }]);
            })
                .catch(err => this.setError(err));
            return;
        }
        this.setState({connecting: true, error: null});
        setDeviceState({
            status: 'connecting',
            port,
            label,
            baudRate,
            simulated: this.source.simulated
        });
        this.source.open({port, baudRate}).then(() => {
            if (!this.mounted) return;
            this.setState({connected: true, connecting: false});
            setDeviceState({status: 'connected', port, label, baudRate, purpose: 'monitor', error: null});
            const sim = this.source.simulated ? '（模拟）' : '';
            this.appendSerial([{
                dir: 'sys',
                bytes: new Uint8Array(0),
                text: `已连接 ${port} @ ${baudRate}${sim}`,
                timestamp: Date.now(),
                level: 'info'
            }]);
            if (this.source.startMockPrints) this.source.startMockPrints(port);
        })
            .catch(err => {
                if (this.mounted) this.setState({connecting: false});
                setDeviceState({status: 'error', error: err && err.message ? err.message : String(err)});
                this.setError(err);
            });
    }

    handleSend () {
        const {connected, port, sendText, displayMode, lineEnding} = this.state;
        if (!connected || sendText === '') return;
        let bytes;
        try {
            bytes = displayMode === 'hex' ? parseHexInput(sendText) : encodeText(sendText);
        } catch (err) {
            this.setError(err);
            return;
        }
        bytes = concatBytes(bytes, lineEndingBytes(lineEnding));
        this.source.write({port, bytes}).then(() => {
            if (!this.mounted) return;
            this.setState(prev => ({sendText: '', error: null, txBytes: prev.txBytes + bytes.length}));
            this.appendSerial([{
                dir: 'tx',
                bytes,
                text: decodeText(bytes).replace(/\r?\n$/, ''),
                timestamp: Date.now(),
                level: 'info'
            }]);
        })
            .catch(err => this.setError(err));
    }

    handleClear () {
        const {tab} = this.state;
        if (tab === 'serial') this.setState({serialLines: [], rxBytes: 0, txBytes: 0});
        if (tab === 'build') this.setState({buildLines: []});
        if (tab === 'flash') this.setState({flashLines: []});
        if (tab === 'debug') this.setState({debugLines: []});
    }

    renderTabs () {
        const {tab, unread} = this.state;
        return (
            <div
                className={styles.tabBar}
                role="tablist"
            >
                {TABS.map(id => (
                    <button
                        key={id}
                        role="tab"
                        aria-selected={tab === id}
                        className={tab === id ? `${styles.tab} ${styles.tabSelected}` : styles.tab}
                        data-testid={`console-tab-${id}`}
                        data-tab={id}
                        onClick={this.handleTabClick}
                    >
                        {TAB_LABELS[id]}
                        {unread[id] > 0 && <span className={styles.tabBadge}>{unread[id]}</span>}
                    </button>
                ))}
                {this.source && this.source.simulated && (
                    <span
                        className={styles.simBadge}
                        data-testid="console-sim-badge"
                    >
                        {'模拟数据'}
                    </span>
                )}
            </div>
        );
    }

    renderSerialToolbar () {
        const {ports, port, baudRate, connected, connecting, displayMode, showTimestamp, autoScroll} = this.state;
        return (
            <div className={styles.toolbar}>
                <label>
                    {'端口'}
                    <select
                        className={styles.select}
                        data-testid="console-port-select"
                        value={port}
                        disabled={connected}
                        onChange={this.handlePortChange}
                    >
                        {ports.length === 0 && <option value="">{'无可用端口'}</option>}
                        {ports.map(p => (
                            <option
                                key={p.port}
                                value={p.port}
                            >{p.label ? `${p.port} · ${p.label}` : p.port}</option>
                        ))}
                    </select>
                </label>
                <button
                    className={`${styles.button} ${styles.buttonSecondary}`}
                    data-testid="console-refresh-ports"
                    disabled={connected}
                    onClick={this.handleRefreshPorts}
                >
                    {'刷新'}
                </button>
                <label>
                    {'波特率'}
                    <select
                        className={styles.select}
                        data-testid="console-baud-select"
                        value={baudRate}
                        disabled={connected}
                        onChange={this.handleBaudChange}
                    >
                        {BAUD_RATES.map(b => (
                            <option
                                key={b}
                                value={b}
                            >{b}</option>
                        ))}
                    </select>
                </label>
                <button
                    className={styles.button}
                    data-testid="console-connect-toggle"
                    disabled={!port || connecting}
                    onClick={this.handleToggleConnect}
                >
                    {connecting ? '连接中…' : (connected ? '断开' : '连接')}
                </button>
                <div className={styles.segmented}>
                    {['text', 'hex'].map(mode => (
                        <button
                            key={mode}
                            className={displayMode === mode ? styles.segmentActive : ''}
                            data-testid={`console-mode-${mode}`}
                            data-mode={mode}
                            onClick={this.handleModeClick}
                        >
                            {mode === 'text' ? '文本' : 'HEX'}
                        </button>
                    ))}
                </div>
                <label className={styles.checkbox}>
                    <input
                        type="checkbox"
                        data-testid="console-timestamp-toggle"
                        checked={showTimestamp}
                        onChange={this.handleTimestampChange}
                    />
                    {'时间戳'}
                </label>
                <label className={styles.checkbox}>
                    <input
                        type="checkbox"
                        data-testid="console-autoscroll-toggle"
                        checked={autoScroll}
                        onChange={this.handleAutoScrollChange}
                    />
                    {'自动滚动'}
                </label>
                <span className={styles.spacer} />
                <button
                    className={`${styles.button} ${styles.buttonSecondary}`}
                    data-testid="console-clear"
                    onClick={this.handleClear}
                >
                    {'清空'}
                </button>
            </div>
        );
    }

    renderToolToolbar (tab) {
        const pct = this.state.progress[tab];
        return (
            <div className={styles.toolbar}>
                <span>{tab === 'build' ? '编译输出' : '下载输出'}</span>
                {pct === null ? null : (
                    <React.Fragment>
                        <div className={styles.progressTrack}>
                            <div
                                className={styles.progressFill}
                                style={{width: `${pct}%`}}
                            />
                        </div>
                        <span data-testid={`console-${tab}-progress`}>{`${pct}%`}</span>
                    </React.Fragment>
                )}
                <span className={styles.spacer} />
                {this.source && this.source.simulated && this.source.runMockJob && (
                    <button
                        className={styles.button}
                        data-testid={`console-mock-${tab}`}
                        data-kind={tab}
                        onClick={this.handleMockJobClick}
                    >
                        {tab === 'build' ? '模拟编译' : '模拟下载'}
                    </button>
                )}
                <button
                    className={`${styles.button} ${styles.buttonSecondary}`}
                    data-testid="console-clear"
                    onClick={this.handleClear}
                >
                    {'清空'}
                </button>
            </div>
        );
    }

    renderLines (lines, emptyText, withDirection) {
        const {displayMode, showTimestamp} = this.state;
        return (
            <div
                className={styles.logView}
                ref={this.logRef}
                data-testid="console-log-view"
            >
                {lines.length === 0 && <div className={styles.empty}>{emptyText}</div>}
                {lines.map(line => {
                    const useHex = withDirection && displayMode === 'hex' && line.bytes && line.bytes.length;
                    const content = useHex ? bytesToHex(line.bytes) : line.text;
                    let dirMark = '';
                    if (withDirection && line.dir === 'tx') dirMark = '→ ';
                    if (withDirection && line.dir === 'rx') dirMark = '← ';
                    const cls = [
                        styles.logLine,
                        line.dir === 'tx' ? styles.logDirTx : styles.logDirRx,
                        levelClass(line.level),
                        line.stream === 'stderr' ? styles.streamStderr : ''
                    ].join(' ');
                    return (
                        <div
                            key={line.id}
                            className={cls}
                            data-level={line.level}
                        >
                            {showTimestamp && <span className={styles.logTime}>{formatTimestamp(line.timestamp)}</span>}
                            <span>{dirMark + content}</span>
                        </div>
                    );
                })}
            </div>
        );
    }

    renderSendBar () {
        const {connected, sendText, displayMode, lineEnding} = this.state;
        const placeholder = connected ?
            (displayMode === 'hex' ? '输入 HEX，如 AA 55 01' : '输入要发送的文本') :
            '请先连接串口';
        return (
            <div className={styles.sendBar}>
                <input
                    className={`${styles.input} ${styles.sendInput}`}
                    data-testid="console-send-input"
                    placeholder={placeholder}
                    value={sendText}
                    disabled={!connected}
                    onChange={this.handleSendTextChange}
                    onKeyDown={this.handleSendKey}
                />
                <select
                    className={styles.select}
                    data-testid="console-line-ending"
                    value={lineEnding}
                    onChange={this.handleLineEndingChange}
                >
                    <option value="none">{'无换行'}</option>
                    <option value="lf">{'LF'}</option>
                    <option value="crlf">{'CRLF'}</option>
                    <option value="cr">{'CR'}</option>
                </select>
                <button
                    className={styles.button}
                    data-testid="console-send-button"
                    disabled={!connected || sendText === ''}
                    onClick={this.handleSend}
                >
                    {'发送'}
                </button>
            </div>
        );
    }

    renderBody () {
        const {tab, serialLines, buildLines, flashLines, debugLines} = this.state;
        if (tab === 'serial') {
            return (
                <React.Fragment>
                    {this.renderSerialToolbar()}
                    {this.renderLines(serialLines, '暂无串口数据。选择端口后点击“连接”。', true)}
                    {this.renderSendBar()}
                </React.Fragment>
            );
        }
        if (tab === 'build' || tab === 'flash') {
            const lines = tab === 'build' ? buildLines : flashLines;
            const empty = tab === 'build' ?
                '暂无编译输出。点击顶栏“编译”后在此显示。' :
                '暂无下载输出。点击顶栏“烧录”后在此显示。';
            return (
                <React.Fragment>
                    {this.renderToolToolbar(tab)}
                    {this.renderLines(lines, empty, false)}
                </React.Fragment>
            );
        }
        return (
            <React.Fragment>
                <div className={styles.debugEmbed}>
                    <DebugPanel vm={this.props.vm} />
                </div>
                {this.renderLines(debugLines, '暂无调试事件。', false)}
            </React.Fragment>
        );
    }

    renderStatusBar () {
        const {connected, port, baudRate, rxBytes, txBytes, error, tab} = this.state;
        let left = TAB_LABELS[tab];
        if (tab === 'serial') left = connected ? `已连接 ${port} @ ${baudRate}` : '未连接';
        return (
            <div
                className={styles.statusBar}
                data-testid="console-status-bar"
            >
                <span>{left}</span>
                {error ?
                    <span
                        className={styles.errorText}
                        data-testid="console-error"
                    >{error}</span> :
                    <span>{tab === 'serial' ? `接收 ${rxBytes} 字节 · 发送 ${txBytes} 字节` : ''}</span>}
            </div>
        );
    }

    render () {
        return (
            <div
                className={styles.consolePanel}
                data-testid="console-console-panel"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                {this.renderTabs()}
                {this.renderBody()}
                {this.renderStatusBar()}
            </div>
        );
    }
}

ConsolePanel.propTypes = {
    vm: PropTypes.shape({})
};

export default ConsolePanel;

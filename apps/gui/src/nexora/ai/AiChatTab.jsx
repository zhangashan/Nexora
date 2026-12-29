import PropTypes from 'prop-types';
import React from 'react';
import classNames from 'classnames';

import {bus, dispatchPatch, flushBlocks, getProjectState, undo} from '../core';
import {buildProposalFromPatch, loadAiProfiles, startAiChatStream} from './aiClient';
import {nextMessageId} from './chatMock';
import styles from './ai-chat-tab.css';

const CONTEXT_CHIPS = [
    {id: 'screen', label: '当前屏幕'},
    {id: 'widget', label: '选中控件'},
    {id: 'blocks', label: '积木'},
    {id: 'variables', label: '变量'},
    {id: 'hardware', label: '硬件配置'},
    {id: 'errors', label: '编译报错'}
];

const SUGGESTIONS = [
    '在主页面添加一个温度显示标签',
    '把 ST7789 的 SCL 引脚改成 GPIO12',
    '新建一个计数器变量并在按钮点击时加一'
];

const WELCOME = '你好！我是 Nexora AI 助手。告诉我你想做什么，例如“在主页面加一个按钮”，' +
    '我会生成结构化变更预览，确认后才会修改项目，并支持随时撤销。';

const readContext = () => {
    try {
        const s = getProjectState();
        const project = s && s.project;
        const pages = (project && project.ui && project.ui.pages) || [];
        const page = pages.find(p => p.id === s.activePageId) || pages[0];
        return {
            project,
            revision: typeof s.revision === 'number' ? s.revision : null,
            projectName: project && project.meta ? project.meta.name : '未命名项目',
            pageName: page ? page.name : '无页面',
            selectionCount: (s && s.selectedWidgetIds && s.selectedWidgetIds.length) || 0,
            canUndo: Boolean(s && s.canUndo)
        };
    } catch (e) {
        return {
            project: null,
            revision: null,
            projectName: '未命名项目',
            pageName: '主页面',
            selectionCount: 0,
            canUndo: false
        };
    }
};

const createInitialSession = (id, title) => ({
    id,
    title,
    messages: [{id: nextMessageId(), role: 'assistant', content: WELCOME, createdAt: new Date().toISOString()}],
    proposal: null,
    proposalState: 'pending',
    rejected: {},
    appliedPatchId: null
});

/**
 * AI 聊天标签页：接入真实 AI 后端（host.ai），支持流式输出、中断、结构化变更预览、应用补丁与撤销。
 * 默认导出，props 仅 {vm}。
 */
class AiChatTab extends React.Component {
    constructor (props) {
        super(props);
        const firstSession = createInitialSession('s1', '新对话');
        this.state = {
            profiles: [],
            selectedProfileId: '',
            sessions: [firstSession],
            activeSessionId: firstSession.id,
            messages: firstSession.messages,
            input: '',
            streaming: false,
            chips: {screen: true, widget: true, blocks: true, variables: true, hardware: true, errors: false},
            proposal: null,
            proposalState: 'pending',
            rejected: {},
            appliedPatchId: null,
            error: '',
            notice: ''
        };
        this.activeStream = null;
        this.mounted = false;
        this.unsubs = [];
        this.listRef = React.createRef();
        this.handleSend = this.handleSend.bind(this);
        this.handleStop = this.handleStop.bind(this);
        this.handleInput = this.handleInput.bind(this);
        this.handleKeyDown = this.handleKeyDown.bind(this);
        this.handleApply = this.handleApply.bind(this);
        this.handleUndo = this.handleUndo.bind(this);
        this.handleNewSession = this.handleNewSession.bind(this);
        this.handleSelectSession = this.handleSelectSession.bind(this);
        this.handleProfileChange = this.handleProfileChange.bind(this);
        this.handleChipClick = this.handleChipClick.bind(this);
        this.handleItemToggle = this.handleItemToggle.bind(this);
        this.handleSuggestion = this.handleSuggestion.bind(this);
        this.handleSendClick = this.handleSendClick.bind(this);
    }

    componentDidMount () {
        this.mounted = true;
        this.refreshProfiles();
        if (bus && typeof bus.on === 'function') {
            this.unsubs.push(bus.on('ai.profiles.changed', profiles => {
                if (!this.mounted || !Array.isArray(profiles)) return;
                this.applyLoadedProfiles(profiles);
            }));
        }
    }

    componentDidUpdate () {
        const el = this.listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }

    componentWillUnmount () {
        this.mounted = false;
        if (this.activeStream) {
            this.activeStream.cleanup();
            this.activeStream = null;
        }
        this.unsubs.splice(0).forEach(off => off && off());
    }

    applyLoadedProfiles (profiles) {
        const list = Array.isArray(profiles) ? profiles : [];
        this.setState(prev => {
            const stillExists = list.some(p => p.id === prev.selectedProfileId);
            const fallback = list.find(p => p.isDefault) || list[0];
            return {
                profiles: list,
                selectedProfileId: stillExists ? prev.selectedProfileId : (fallback ? fallback.id : '')
            };
        });
    }

    refreshProfiles () {
        loadAiProfiles()
            .then(list => {
                if (this.mounted) this.applyLoadedProfiles(list);
            })
            .catch(() => null);
    }

    syncSessionSnapshot (nextPatch) {
        this.setState(prev => {
            const merged = {...prev, ...nextPatch};
            const sessions = prev.sessions.map(s => (s.id === prev.activeSessionId ? {
                ...s,
                messages: merged.messages,
                proposal: merged.proposal,
                proposalState: merged.proposalState,
                rejected: merged.rejected,
                appliedPatchId: merged.appliedPatchId
            } : s));
            return {...nextPatch, sessions};
        });
    }

    handleProfileChange (e) {
        this.setState({selectedProfileId: e.target.value, error: ''});
    }

    handleInput (e) {
        this.setState({input: e.target.value});
    }

    handleKeyDown (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.handleSend();
        }
    }

    handleSend (text) {
        const content = (typeof text === 'string' ? text : this.state.input).trim();
        if (!content || this.state.streaming) return;

        const profileId = this.state.selectedProfileId;
        if (!profileId) {
            this.setState({error: '尚未配置 AI 模型，请先在「AI 模型设置」中保存一个模型配置'});
            return;
        }

        const now = new Date().toISOString();
        const userMsg = {id: nextMessageId(), role: 'user', content, createdAt: now};
        const aiId = nextMessageId();
        const historyForRequest = this.state.messages
            .filter(m => m.content !== WELCOME)
            .concat([userMsg])
            .map(m => ({
                id: m.id,
                role: m.role,
                content: m.content,
                createdAt: m.createdAt || now
            }));

        const nextMessages = this.state.messages.concat([
            userMsg,
            {id: aiId, role: 'assistant', content: '', createdAt: now, streaming: true}
        ]);

        this.syncSessionSnapshot({
            messages: nextMessages,
            input: '',
            streaming: true,
            proposal: null,
            proposalState: 'pending',
            rejected: {},
            error: '',
            notice: ''
        });

        const {chips, activeSessionId} = this.state;
        const contextOptions = {
            ui: Boolean(chips.screen || chips.widget),
            blocks: Boolean(chips.blocks),
            hardware: Boolean(chips.hardware),
            variables: Boolean(chips.variables)
        };

        const flushPromise = typeof flushBlocks === 'function' ?
            Promise.resolve(flushBlocks()).catch(() => null) :
            Promise.resolve();

        flushPromise.then(() => {
            if (!this.mounted) return;
            const snap = readContext();
            const stream = startAiChatStream({
                profileId,
                sessionId: activeSessionId,
                messages: historyForRequest,
                project: snap.project || null,
                context: contextOptions,
                onChunk: delta => {
                    if (!this.mounted || !delta) return;
                    this.setState(prev => ({
                        messages: prev.messages.map(m => (m.id === aiId ? {...m, content: m.content + delta} : m))
                    }));
                },
                onDone: payload => {
                    this.activeStream = null;
                    if (!this.mounted) return;
                    const status = payload && payload.status;
                    if (status === 'error') {
                        const errMsg = (payload.error && payload.error.message) || 'AI 请求失败';
                        this.syncSessionSnapshot({
                            streaming: false,
                            error: errMsg,
                            messages: this.state.messages.map(m => (
                                m.id === aiId ? {...m, streaming: false, content: m.content || `（请求失败：${errMsg}）`} : m
                            ))
                        });
                        return;
                    }
                    const stopped = status === 'aborted';
                    const finalContent = payload && payload.message && typeof payload.message.content === 'string' ?
                        payload.message.content :
                        null;
                    const latest = readContext();
                    const proposal = (!stopped && payload && payload.proposedPatch) ?
                        buildProposalFromPatch(payload.proposedPatch, latest.project, latest.revision) :
                        null;

                    this.syncSessionSnapshot({
                        streaming: false,
                        messages: this.state.messages.map(m => (m.id === aiId ? {
                            ...m,
                            content: finalContent === null ? m.content : finalContent,
                            streaming: false,
                            stopped
                        } : m)),
                        proposal,
                        proposalState: 'pending',
                        rejected: {}
                    });
                },
                onError: err => {
                    this.activeStream = null;
                    if (!this.mounted) return;
                    const errMsg = err && err.message ? err.message : String(err);
                    this.syncSessionSnapshot({
                        streaming: false,
                        error: errMsg,
                        messages: this.state.messages.map(m => (
                            m.id === aiId ? {...m, streaming: false, content: m.content || `（请求失败：${errMsg}）`} : m
                        ))
                    });
                }
            });
            this.activeStream = stream;
        });
    }

    handleStop () {
        if (this.activeStream) {
            this.activeStream.abort();
        }
    }

    handleApply () {
        const {proposal, rejected} = this.state;
        if (!proposal || !proposal.rawPatch) return;
        const accepted = proposal.items.filter(i => !rejected[i.id]);
        if (accepted.length === 0) {
            this.setState({notice: '请至少保留一项变更后再应用'});
            return;
        }
        const actionIds = accepted.map(i => i.id);
        let result;
        try {
            const options = {actionIds};
            if (typeof proposal.expectedRevision === 'number') {
                options.expectedRevision = proposal.expectedRevision;
            }
            result = dispatchPatch(proposal.rawPatch, options);
        } catch (e) {
            result = {applied: false, errors: [e && e.message ? e.message : String(e)]};
        }
        if (result && result.applied) {
            this.syncSessionSnapshot({
                proposalState: 'applied',
                appliedPatchId: result.patchId || proposal.id,
                error: '',
                notice: `已应用 ${result.appliedActionCount || accepted.length} 项项目变更`
            });
        } else {
            const errText = ((result && result.errors) || ['未知错误']).join('；');
            this.setState({error: `应用失败：${errText}`, notice: ''});
        }
    }

    handleUndo () {
        try {
            undo();
            this.syncSessionSnapshot({
                proposalState: 'undone',
                error: '',
                notice: '已撤销最近一次 AI 项目变更'
            });
        } catch (e) {
            this.setState({error: `撤销失败：${e && e.message ? e.message : String(e)}`});
        }
    }

    handleNewSession () {
        if (this.activeStream) {
            this.activeStream.abort();
            this.activeStream = null;
        }
        const nextIndex = this.state.sessions.length + 1;
        const session = createInitialSession(`s${nextIndex}`, `对话 ${nextIndex}`);
        this.setState(prev => ({
            sessions: prev.sessions.concat([session]),
            activeSessionId: session.id,
            messages: session.messages,
            streaming: false,
            proposal: null,
            proposalState: 'pending',
            rejected: {},
            appliedPatchId: null,
            error: '',
            notice: ''
        }));
    }

    handleSelectSession (e) {
        const id = e.currentTarget.getAttribute('data-id');
        if (!id || id === this.state.activeSessionId) return;
        if (this.activeStream) {
            this.activeStream.abort();
            this.activeStream = null;
        }
        const target = this.state.sessions.find(s => s.id === id);
        if (!target) return;
        this.setState({
            activeSessionId: target.id,
            messages: target.messages,
            streaming: false,
            proposal: target.proposal,
            proposalState: target.proposalState,
            rejected: target.rejected || {},
            appliedPatchId: target.appliedPatchId,
            error: '',
            notice: ''
        });
    }

    handleChipClick (e) {
        const id = e.currentTarget.getAttribute('data-id');
        this.setState(prev => ({chips: {...prev.chips, [id]: !prev.chips[id]}}));
    }

    handleItemToggle (e) {
        const id = e.currentTarget.getAttribute('data-id');
        this.setState(prev => ({rejected: {...prev.rejected, [id]: !prev.rejected[id]}}));
    }

    handleSuggestion (e) {
        this.handleSend(e.currentTarget.getAttribute('data-text'));
    }

    handleSendClick () {
        this.handleSend();
    }

    renderProposal () {
        const {proposal, proposalState, rejected} = this.state;
        if (!proposal) return null;
        const acceptedCount = proposal.items.filter(i => !rejected[i.id]).length;
        return (
            <div
                className={styles.proposal}
                data-testid="ai-proposal-card"
            >
                <div className={styles.proposalHeader}>
                    <strong>{proposal.title}</strong>
                    <span className={styles.proposalSummary}>{proposal.summary}</span>
                </div>
                {proposal.errors && proposal.errors.length > 0 ? (
                    <div
                        className={styles.notice}
                        data-testid="ai-proposal-errors"
                    >
                        {`预检提示：${proposal.errors.join('；')}`}
                    </div>
                ) : null}
                <ul className={styles.proposalList}>
                    {proposal.items.map(item => (
                        <li
                            key={item.id}
                            className={styles.proposalItem}
                        >
                            <label className={styles.proposalCheck}>
                                <input
                                    type="checkbox"
                                    checked={!rejected[item.id]}
                                    disabled={proposalState !== 'pending'}
                                    data-id={item.id}
                                    onChange={this.handleItemToggle}
                                    data-testid={`ai-proposal-item-${item.id}`}
                                />
                                <span className={classNames(styles.kind, styles[`kind_${item.kind}`])}>
                                    {item.kind === 'add' ? '新增' : (item.kind === 'remove' ? '删除' : '修改')}
                                </span>
                                <span>{item.summary}</span>
                                {item.requiresConfirmation ? (
                                    <span className={styles.warnTag}>{'需确认'}</span>
                                ) : null}
                            </label>
                        </li>
                    ))}
                </ul>
                <div className={styles.proposalActions}>
                    {proposalState === 'pending' ? (
                        <button
                            className={classNames(styles.btn, styles.btnPrimary)}
                            disabled={acceptedCount === 0}
                            onClick={this.handleApply}
                            data-testid="ai-apply-patch"
                        >{`应用选中变更（${acceptedCount}）`}</button>
                    ) : null}
                    {proposalState === 'applied' ? (
                        <button
                            className={classNames(styles.btn, styles.btnUndo)}
                            onClick={this.handleUndo}
                            data-testid="ai-undo-patch"
                        >{'撤销本次变更'}</button>
                    ) : null}
                    {proposalState === 'undone' ? (
                        <span className={styles.undoneTag}>{'已撤销'}</span>
                    ) : null}
                </div>
            </div>
        );
    }

    render () {
        const ctx = readContext();
        const {profiles, selectedProfileId, sessions, activeSessionId, messages, streaming, chips, error, notice} =
            this.state;
        return (
            <div
                className={styles.root}
                data-testid="ai-ai-chat-tab"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                <div className={styles.sidebar}>
                    <button
                        className={classNames(styles.btn, styles.btnPrimary, styles.newBtn)}
                        onClick={this.handleNewSession}
                        data-testid="ai-new-session"
                    >{'+ 新对话'}</button>
                    <div className={styles.sessionList}>
                        {sessions.map(s => (
                            <button
                                key={s.id}
                                data-id={s.id}
                                className={classNames(styles.sessionItem,
                                    s.id === activeSessionId && styles.sessionActive)}
                                onClick={this.handleSelectSession}
                                data-testid={`ai-session-${s.id}`}
                            >{s.title}</button>
                        ))}
                    </div>
                </div>
                <div className={styles.main}>
                    <div className={styles.header}>
                        <span className={styles.title}>{'AI 助手'}</span>
                        <select
                            className={styles.modelSelect}
                            value={selectedProfileId}
                            disabled={streaming}
                            onChange={this.handleProfileChange}
                            data-testid="ai-profile-select"
                        >
                            {profiles.length === 0 ? (
                                <option value="">{'未配置模型（请先前往 AI 设置）'}</option>
                            ) : profiles.map(p => (
                                <option
                                    key={p.id}
                                    value={p.id}
                                >{`${p.name || p.id} · ${p.model}`}</option>
                            ))}
                        </select>
                        <span className={styles.ctxMeta}>
                            {`项目：${ctx.projectName} · 页面：${ctx.pageName} · 选中 ${ctx.selectionCount}`}
                        </span>
                    </div>
                    <div className={styles.chips}>
                        {CONTEXT_CHIPS.map(c => (
                            <button
                                key={c.id}
                                data-id={c.id}
                                className={classNames(styles.chip, chips[c.id] && styles.chipActive)}
                                onClick={this.handleChipClick}
                                data-testid={`ai-chip-${c.id}`}
                            >{c.label}</button>
                        ))}
                    </div>
                    <div
                        className={styles.messages}
                        ref={this.listRef}
                        data-testid="ai-message-list"
                    >
                        {messages.map(m => (
                            <div
                                key={m.id}
                                className={classNames(styles.msg, m.role === 'user' ? styles.msgUser : styles.msgAi)}
                                data-role={m.role}
                            >
                                <div className={styles.msgRole}>{m.role === 'user' ? '你' : 'AI'}</div>
                                <div className={styles.msgContent}>
                                    {m.content}
                                    {m.streaming ? <span className={styles.cursor}>{'▍'}</span> : null}
                                    {m.stopped ? <span className={styles.stopped}>{'（已停止）'}</span> : null}
                                </div>
                            </div>
                        ))}
                        {this.renderProposal()}
                        {error ? (
                            <div
                                className={styles.errorBanner}
                                data-testid="ai-chat-error"
                            >{error}</div>
                        ) : null}
                        {notice ? (
                            <div
                                className={styles.notice}
                                data-testid="ai-notice"
                            >{notice}</div>
                        ) : null}
                    </div>
                    <div className={styles.footer}>
                        <div className={styles.suggestions}>
                            {SUGGESTIONS.map(s => (
                                <button
                                    key={s}
                                    className={styles.suggestion}
                                    disabled={streaming}
                                    data-text={s}
                                    onClick={this.handleSuggestion}
                                >{s}</button>
                            ))}
                        </div>
                        <div className={styles.composer}>
                            <textarea
                                className={styles.input}
                                rows={2}
                                placeholder="描述你的需求，例如：在主页面添加一个开始按钮（Enter 发送，Shift+Enter 换行）"
                                value={this.state.input}
                                onChange={this.handleInput}
                                onKeyDown={this.handleKeyDown}
                                data-testid="ai-chat-input"
                            />
                            {streaming ? (
                                <button
                                    className={classNames(styles.btn, styles.btnStop)}
                                    onClick={this.handleStop}
                                    data-testid="ai-stop-button"
                                >{'■ 停止'}</button>
                            ) : (
                                <button
                                    className={classNames(styles.btn, styles.btnPrimary)}
                                    onClick={this.handleSendClick}
                                    disabled={!this.state.input.trim()}
                                    data-testid="ai-send-button"
                                >{'发送'}</button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    }
}

AiChatTab.propTypes = {
    vm: PropTypes.shape({})
};

export default AiChatTab;

import PropTypes from 'prop-types';
import React from 'react';
import classNames from 'classnames';

import {dispatchPatch, getProjectState, undo} from '../core';
import {MOCK_PROPOSAL, MOCK_REPLY_TEXT, createStreamPlayer, nextMessageId, tokenize} from './chatMock';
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
    '我会生成变更预览，确认后才会修改项目。';

const readContext = () => {
    try {
        const s = getProjectState();
        const project = s && s.project;
        const pages = (project && project.ui && project.ui.pages) || [];
        const page = pages.find(p => p.id === s.activePageId) || pages[0];
        return {
            projectName: project && project.meta ? project.meta.name : '未命名项目',
            pageName: page ? page.name : '无页面',
            selectionCount: (s && s.selectedWidgetIds && s.selectedWidgetIds.length) || 0,
            canUndo: Boolean(s && s.canUndo)
        };
    } catch (e) {
        return {projectName: '未命名项目', pageName: '主页面', selectionCount: 0, canUndo: false};
    }
};

/**
 * AI 聊天标签页（P1 静态界面 + mock 流式演示）。
 * 默认导出，props 仅 {vm}。
 */
class AiChatTab extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            sessions: [{id: 's1', title: '新对话'}],
            activeSessionId: 's1',
            messages: [{id: nextMessageId(), role: 'assistant', content: WELCOME}],
            input: '',
            streaming: false,
            chips: {screen: true, widget: true, blocks: true, variables: true, hardware: true, errors: false},
            proposal: null,
            proposalState: 'pending',
            rejected: {},
            appliedPatchId: null,
            notice: ''
        };
        this.player = null;
        this.listRef = React.createRef();
        this.handleSend = this.handleSend.bind(this);
        this.handleStop = this.handleStop.bind(this);
        this.handleInput = this.handleInput.bind(this);
        this.handleKeyDown = this.handleKeyDown.bind(this);
        this.handleApply = this.handleApply.bind(this);
        this.handleUndo = this.handleUndo.bind(this);
        this.handleNewSession = this.handleNewSession.bind(this);
        this.handleSelectSession = this.handleSelectSession.bind(this);
        this.handleChipClick = this.handleChipClick.bind(this);
        this.handleItemToggle = this.handleItemToggle.bind(this);
        this.handleSuggestion = this.handleSuggestion.bind(this);
        this.handleSendClick = this.handleSendClick.bind(this);
    }

    componentDidUpdate () {
        const el = this.listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }

    componentWillUnmount () {
        if (this.player) this.player.stop();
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
        const userMsg = {id: nextMessageId(), role: 'user', content};
        const aiId = nextMessageId();
        this.setState(prev => ({
            messages: prev.messages.concat([userMsg, {id: aiId, role: 'assistant', content: '', streaming: true}]),
            input: '',
            streaming: true,
            proposal: null,
            notice: ''
        }));
        const player = createStreamPlayer({
            tokens: tokenize(MOCK_REPLY_TEXT),
            intervalMs: 45,
            onToken: token => {
                this.setState(prev => ({
                    messages: prev.messages.map(m => (m.id === aiId ? {...m, content: m.content + token} : m))
                }));
            },
            onDone: ({stopped}) => {
                this.player = null;
                this.setState(prev => ({
                    streaming: false,
                    messages: prev.messages.map(m => (m.id === aiId ? {...m, streaming: false, stopped} : m)),
                    proposal: stopped ? null : MOCK_PROPOSAL,
                    proposalState: 'pending',
                    rejected: {}
                }));
            }
        });
        this.player = player;
        player.start();
    }

    handleStop () {
        if (this.player) this.player.stop();
    }

    handleApply () {
        const {proposal, rejected} = this.state;
        if (!proposal) return;
        const accepted = proposal.items.filter(i => !rejected[i.id]);
        // P1 演示：通过 core 的 dispatchPatch 走统一撤销栈；真实补丁由 AI 服务的 proposedPatch 提供。
        let result = {applied: true, patchId: 'patch_ai_mock'};
        try {
            const page = getProjectState().project.ui.pages[0];
            if (page && accepted.some(i => i.id === 'a1')) {
                result = dispatchPatch({
                    title: `[AI] ${proposal.title}`,
                    source: 'ai',
                    actions: [{
                        type: 'ui.add_widget',
                        pageId: page.id,
                        widget: {
                            id: `widget_ai_${Date.now().toString(36)}`,
                            pageId: page.id,
                            name: '温度显示',
                            type: 'label',
                            x: 20,
                            y: 40,
                            width: 160,
                            height: 24,
                            zIndex: 10,
                            visible: true,
                            locked: false,
                            disabled: false,
                            style: {textColor: '#FFFFFF', fontSize: 14},
                            props: {text: '温度：25℃'},
                            bindings: [],
                            assetRefs: []
                        }
                    }]
                });
            }
        } catch (e) {
            result = {applied: false, errors: [e.message]};
        }
        if (result.applied) {
            this.setState({
                proposalState: 'applied',
                appliedPatchId: result.patchId,
                notice: `已应用 ${accepted.length} 项变更（演示）`
            });
        } else {
            this.setState({notice: `应用失败：${(result.errors || []).join('；')}`});
        }
    }

    handleUndo () {
        try {
            undo();
        } catch (e) {
            // 撤销失败时仅提示
        }
        this.setState({proposalState: 'undone', notice: '已撤销 AI 变更（演示）'});
    }

    handleNewSession () {
        if (this.player) this.player.stop();
        const id = `s${this.state.sessions.length + 1}`;
        this.setState(prev => ({
            sessions: prev.sessions.concat([{id, title: `新对话 ${prev.sessions.length + 1}`}]),
            activeSessionId: id,
            messages: [{id: nextMessageId(), role: 'assistant', content: WELCOME}],
            streaming: false,
            proposal: null,
            notice: ''
        }));
    }

    handleSendClick () {
        this.handleSend();
    }

    handleSelectSession (e) {
        this.setState({activeSessionId: e.currentTarget.getAttribute('data-id')});
    }

    handleChipClick (e) {
        this.toggleChip(e.currentTarget.getAttribute('data-id'));
    }

    handleItemToggle (e) {
        this.toggleItem(e.currentTarget.getAttribute('data-id'));
    }

    handleSuggestion (e) {
        this.handleSend(e.currentTarget.getAttribute('data-text'));
    }

    toggleChip (id) {
        this.setState(prev => ({chips: {...prev.chips, [id]: !prev.chips[id]}}));
    }

    toggleItem (id) {
        this.setState(prev => ({rejected: {...prev.rejected, [id]: !prev.rejected[id]}}));
    }

    renderMessage (m) {
        const isUser = m.role === 'user';
        return (
            <div
                key={m.id}
                className={classNames(styles.row, {[styles.rowUser]: isUser})}
                data-testid={`ai-message-${m.role}`}
            >
                {isUser ? null : <div className={styles.avatar}>{'AI'}</div>}
                <div className={classNames(styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant)}>
                    {m.content}
                    {m.streaming ? (
                        <span
                            className={styles.cursor}
                            data-testid="ai-stream-cursor"
                        />
                    ) : null}
                    {m.stopped ? <span className={styles.stoppedNote}>{'（已停止生成）'}</span> : null}
                </div>
            </div>
        );
    }

    renderProposal () {
        const {proposal, proposalState, rejected} = this.state;
        if (!proposal) return null;
        const statusText = {pending: '待确认', applied: '已应用', undone: '已撤销'}[proposalState];
        return (
            <div
                className={styles.proposal}
                data-testid="ai-change-preview"
            >
                <div className={styles.proposalHeader}>
                    <span>{'变更预览：'}{proposal.title}</span>
                    <span className={styles.proposalStatus}>{statusText}</span>
                </div>
                <ul className={styles.proposalList}>
                    {proposal.items.map(item => (
                        <li
                            key={item.id}
                            className={classNames(styles.proposalItem, {[styles.proposalRejected]: rejected[item.id]})}
                        >
                            <input
                                type="checkbox"
                                checked={!rejected[item.id]}
                                disabled={proposalState !== 'pending'}
                                data-id={item.id}
                                onChange={this.handleItemToggle}
                                data-testid={`ai-preview-item-${item.id}`}
                            />
                            <span className={styles.proposalKind}>{item.kind}</span>
                            <span>{item.summary}</span>
                        </li>
                    ))}
                </ul>
                <div className={styles.proposalActions}>
                    {proposalState === 'applied' ? (
                        <button
                            className={styles.btn}
                            onClick={this.handleUndo}
                            data-testid="ai-undo-changes"
                        >
                            {'撤销'}
                        </button>
                    ) : (
                        <button
                            className={classNames(styles.btn, styles.btnAccent)}
                            onClick={this.handleApply}
                            disabled={proposalState !== 'pending' ||
                                proposal.items.every(i => rejected[i.id])}
                            data-testid="ai-apply-changes"
                        >
                            {'应用'}
                        </button>
                    )}
                </div>
            </div>
        );
    }

    render () {
        const ctx = readContext();
        const {streaming} = this.state;
        return (
            <div
                className={styles.root}
                data-testid="ai-ai-chat-tab"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                <div className={styles.header}>
                    <span className={styles.title}>{'AI 聊天'}</span>
                    <span
                        className={styles.badge}
                        data-testid="ai-demo-badge"
                    >{'演示模式 · mock 回复'}</span>
                    <span className={styles.headerSpacer} />
                    <select
                        className={styles.headerSelect}
                        data-testid="ai-model-select"
                        defaultValue="mock"
                    >
                        <option value="mock">{'[模拟] 本地模型 · mock'}</option>
                    </select>
                </div>
                <div className={styles.body}>
                    <div className={styles.sidebar}>
                        <button
                            className={classNames(styles.btn, styles.btnPrimary)}
                            onClick={this.handleNewSession}
                            data-testid="ai-new-session"
                        >{'＋ 新对话'}</button>
                        <div className={styles.sidebarTitle}>{'会话（按项目保存）'}</div>
                        {this.state.sessions.map(s => (
                            <button
                                key={s.id}
                                className={classNames(styles.session, {
                                    [styles.sessionActive]: s.id === this.state.activeSessionId
                                })}
                                data-id={s.id}
                                onClick={this.handleSelectSession}
                                data-testid={`ai-session-${s.id}`}
                            >{s.title}</button>
                        ))}
                    </div>
                    <div className={styles.main}>
                        <div
                            className={styles.contextBar}
                            data-testid="ai-context-bar"
                        >
                            <span className={styles.contextLabel}>{'引用上下文：'}</span>
                            {CONTEXT_CHIPS.map(c => {
                                let label = c.label;
                                if (c.id === 'screen') label = `${c.label}：${ctx.pageName}`;
                                if (c.id === 'widget') label = `${c.label}（${ctx.selectionCount}）`;
                                const on = this.state.chips[c.id];
                                return (
                                    <button
                                        key={c.id}
                                        className={classNames(styles.chip, {[styles.chipOn]: on})}
                                        data-id={c.id}
                                        onClick={this.handleChipClick}
                                        aria-pressed={on}
                                        data-testid={`ai-context-chip-${c.id}`}
                                    >{label}</button>
                                );
                            })}
                        </div>
                        <div
                            className={styles.messages}
                            ref={this.listRef}
                            data-testid="ai-message-list"
                        >
                            {this.state.messages.map(m => this.renderMessage(m))}
                            {this.renderProposal()}
                            {this.state.notice ? (
                                <div
                                    className={styles.stoppedNote}
                                    data-testid="ai-notice"
                                >{this.state.notice}</div>
                            ) : null}
                        </div>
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

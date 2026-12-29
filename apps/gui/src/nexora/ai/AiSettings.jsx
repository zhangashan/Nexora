import PropTypes from 'prop-types';
import React from 'react';
import classNames from 'classnames';

import {host} from '../core';
import {
    PROTOCOLS,
    createMemorySecretStore,
    createProfileDraft,
    getProtocol,
    hasErrors,
    mockProbe,
    secretStoreFromHost,
    toStoredProfile,
    validateProfileDraft
} from './settingsModel';
import styles from './ai-settings.css';

// 可注入依赖：测试连接函数、密钥存储、配置读写。默认使用 core 的 host（当前为 mock HostClient）。
let injected = {};

/**
 * 注入依赖（用于预览、单测或接入真实 host）。
 * @param {{probe: Function, secretStore: object, profileStore: object}} deps 依赖
 */
export const configureAiSettings = deps => {
    injected = deps || {};
};

const hostAi = () => {
    try {
        return host && host.ai ? host.ai : null;
    } catch (e) {
        return null;
    }
};

const fallbackSecrets = createMemorySecretStore();

const getSecretStore = () => {
    if (injected.secretStore) return injected.secretStore;
    const ai = hostAi();
    return ai ? secretStoreFromHost(ai) : fallbackSecrets;
};

const getProbe = () => {
    if (injected.probe) return injected.probe;
    const ai = hostAi();
    if (ai && typeof ai.test === 'function') return profile => ai.test({profileId: profile.id});
    return mockProbe;
};

/**
 * AI 模型设置（OpenAI 兼容 / Anthropic / 本地 Ollama）。
 * 默认导出，props 仅 {vm}。明文 API Key 只经密钥存储接口写入，绝不进入 Profile / 项目 JSON。
 */
class AiSettings extends React.Component {
    static formatTestResult (r) {
        if (!r.ok) {
            const code = r.errorCode ? `（${r.errorCode}）` : '';
            return `连接失败${code}：${r.errorMessage || '未知错误'}`;
        }
        const parts = [`连接成功 · 延迟 ${r.latencyMs} ms`];
        if (r.resolvedModel) parts.push(`模型 ${r.resolvedModel}`);
        if (r.availableModels) parts.push(`可用模型：${r.availableModels.join('、')}`);
        return parts.join(' · ');
    }

    constructor (props) {
        super(props);
        const draft = createProfileDraft('ollama');
        draft.name = '本地 Ollama';
        draft.isDefault = true;
        this.state = {
            profiles: [toStoredProfile(draft, false)],
            selectedId: draft.id,
            draft,
            keyInput: '',
            showKey: false,
            hasKey: false,
            errors: {},
            testing: false,
            testResult: null,
            notice: '',
            simulated: false
        };
        this.handleSave = this.handleSave.bind(this);
        this.handleTest = this.handleTest.bind(this);
        this.handleDelete = this.handleDelete.bind(this);
        this.handleNew = this.handleNew.bind(this);
        this.handleSelectProfile = this.handleSelectProfile.bind(this);
        this.handleProtocolClick = this.handleProtocolClick.bind(this);
        this.handleKeyInput = this.handleKeyInput.bind(this);
        this.handleToggleKey = this.handleToggleKey.bind(this);
        this.handleAllowInsecure = this.handleAllowInsecure.bind(this);
        this.handleDefaultToggle = this.handleDefaultToggle.bind(this);
        try {
            this.state.simulated = Boolean(host && host.simulated);
        } catch (e) {
            // host 不可用时按非模拟处理
        }
    }

    componentDidMount () {
        this.mounted = true;
        const ai = hostAi();
        if (!injected.profileStore && ai && ai.profiles) {
            ai.profiles.list().then(list => {
                if (!this.mounted || !list || !list.length) return;
                const first = list.find(p => p.isDefault) || list[0];
                this.setState({profiles: list}, () => this.selectProfile(first.id));
            })
                .catch(() => null);
        }
    }

    componentWillUnmount () {
        this.mounted = false;
    }

    handleSelectProfile (e) {
        this.selectProfile(e.currentTarget.getAttribute('data-id'));
    }

    handleProtocolClick (e) {
        this.changeProtocol(e.currentTarget.getAttribute('data-id'));
    }

    handleKeyInput (e) {
        this.setState({keyInput: e.target.value});
    }

    handleToggleKey () {
        this.setState(prev => ({showKey: !prev.showKey}));
    }

    handleAllowInsecure (e) {
        this.updateDraft({allowInsecureHttp: e.target.checked});
    }

    handleDefaultToggle (e) {
        this.updateDraft({isDefault: e.target.checked});
    }

    selectProfile (id) {
        const p = this.state.profiles.find(x => x.id === id);
        if (!p) return;
        const draft = {...createProfileDraft(p.protocol), ...p, apiKey: ''};
        this.setState({selectedId: id, draft, keyInput: '', showKey: false, errors: {}, testResult: null, notice: ''});
        getSecretStore().hasKey(id)
            .then(hasKey => {
                if (this.mounted && this.state.selectedId === id) this.setState({hasKey});
            }, () => null);
    }

    updateDraft (patch) {
        this.setState(prev => ({draft: {...prev.draft, ...patch}, testResult: null}));
    }

    updateInference (patch) {
        this.setState(prev => ({
            draft: {...prev.draft, inference: {...prev.draft.inference, ...patch}},
            testResult: null
        }));
    }

    changeProtocol (protocol) {
        const p = getProtocol(protocol);
        this.setState(prev => ({
            draft: {...prev.draft, protocol: p.id, baseUrl: p.defaultBaseUrl, model: p.defaultModel},
            errors: {},
            testResult: null
        }));
    }

    handleNew () {
        const draft = createProfileDraft('openai_compatible');
        this.setState({
            selectedId: draft.id,
            draft,
            keyInput: '',
            hasKey: false,
            errors: {},
            testResult: null,
            notice: ''
        });
    }

    persistKey (profileId) {
        const key = this.state.keyInput.trim();
        if (!key) return Promise.resolve(this.state.hasKey);
        return getSecretStore().setKey(profileId, key)
            .then(() => {
                if (this.mounted) this.setState({keyInput: '', hasKey: true});
                return true;
            });
    }

    saveProfile (draft, hasKey) {
        const stored = toStoredProfile(draft, hasKey);
        const ai = hostAi();
        const saver = injected.profileStore ? injected.profileStore.save :
            (ai && ai.profiles ? p => ai.profiles.save({profile: p}) : () => Promise.resolve(stored));
        return Promise.resolve(saver(stored)).then(() => {
            if (!this.mounted) return stored;
            this.setState(prev => {
                const exists = prev.profiles.some(p => p.id === stored.id);
                let profiles = exists ? prev.profiles.map(p => (p.id === stored.id ? stored : p)) :
                    prev.profiles.concat([stored]);
                if (stored.isDefault) profiles = profiles.map(p => ({...p, isDefault: p.id === stored.id}));
                return {profiles, selectedId: stored.id};
            });
            return stored;
        });
    }

    handleSave () {
        const errors = validateProfileDraft(this.state.draft);
        this.setState({errors});
        if (hasErrors(errors)) return;
        const {draft} = this.state;
        this.persistKey(draft.id)
            .then(hasKey => this.saveProfile(draft, hasKey))
            .then(() => {
                if (this.mounted) this.setState({notice: '已保存。API Key 已写入安全存储，不会保存到项目文件。'});
            })
            .catch(e => {
                if (this.mounted) this.setState({notice: `保存失败：${e.message}`});
            });
    }

    handleTest () {
        const errors = validateProfileDraft(this.state.draft);
        this.setState({errors, testResult: null});
        if (hasErrors(errors)) return;
        const {draft} = this.state;
        this.setState({testing: true});
        // 先保存配置与密钥，使 host.ai.test 能按 profileId 找到配置
        this.persistKey(draft.id)
            .then(hasKey => this.saveProfile(draft, hasKey))
            .then(stored => getProbe()(stored))
            .then(result => {
                if (this.mounted) this.setState({testing: false, testResult: result});
            })
            .catch(e => {
                if (this.mounted) {
                    this.setState({
                        testing: false,
                        testResult: {ok: false, latencyMs: 0, errorMessage: e && e.message ? e.message : String(e)}
                    });
                }
            });
    }

    handleDelete () {
        const {selectedId} = this.state;
        const ai = hostAi();
        const remover = ai && ai.profiles ? () => ai.profiles.remove({profileId: selectedId}) : () => Promise.resolve();
        Promise.resolve(remover())
            .then(() => getSecretStore().deleteKey(selectedId))
            .then(() => {
                if (!this.mounted) return;
                const profiles = this.state.profiles.filter(p => p.id !== selectedId);
                this.setState({profiles, hasKey: false, notice: '已删除配置及其密钥'}, () => {
                    if (profiles.length) this.selectProfile(profiles[0].id);
                    else this.handleNew();
                });
            })
            .catch(e => {
                if (this.mounted) this.setState({notice: `删除失败：${e.message}`});
            });
    }

    renderField (name, label, props, hint) {
        const error = this.state.errors[name];
        return (
            <div className={styles.field}>
                <label className={styles.label}>{label}</label>
                <input
                    className={classNames(styles.control, {[styles.controlError]: error})}
                    data-testid={`ai-settings-${name}`}
                    {...props}
                />
                {error ? <div className={styles.error}>{error}</div> : null}
                {!error && hint ? <div className={styles.hint}>{hint}</div> : null}
            </div>
        );
    }

    render () {
        const {draft, testResult} = this.state;
        const inf = draft.inference || {};
        const isOllama = draft.protocol === 'ollama';
        return (
            <div
                className={styles.root}
                data-testid="ai-ai-settings"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                <div className={styles.header}>
                    <span className={styles.title}>{'AI 模型设置'}</span>
                    {this.state.simulated ? <span className={styles.badge}>{'模拟服务'}</span> : null}
                </div>
                <div className={styles.body}>
                    <div className={styles.list}>
                        <button
                            className={classNames(styles.btn, styles.btnBlue)}
                            onClick={this.handleNew}
                            data-testid="ai-settings-new"
                        >{'＋ 新建配置'}</button>
                        <div style={{height: '0.5rem'}} />
                        {this.state.profiles.map(p => (
                            <button
                                key={p.id}
                                className={classNames(styles.profile, {
                                    [styles.profileActive]: p.id === this.state.selectedId
                                })}
                                data-id={p.id}
                                onClick={this.handleSelectProfile}
                                data-testid={`ai-settings-profile-${p.id}`}
                            >
                                <span className={styles.profileName}>
                                    {p.name}
                                    {p.isDefault ? <span className={styles.defaultTag}>{'默认'}</span> : null}
                                </span>
                                <span className={styles.profileMeta}>
                                    {getProtocol(p.protocol).label}{' · '}{p.model}
                                </span>
                            </button>
                        ))}
                    </div>
                    <div className={styles.form}>
                        <div className={styles.protocolRow}>
                            {PROTOCOLS.map(p => (
                                <button
                                    key={p.id}
                                    className={classNames(styles.protocol, {
                                        [styles.protocolActive]: draft.protocol === p.id
                                    })}
                                    data-id={p.id}
                                    onClick={this.handleProtocolClick}
                                    data-testid={`ai-settings-protocol-${p.id}`}
                                >{p.label}</button>
                            ))}
                        </div>
                        {this.renderField('name', '配置名称', {
                            value: draft.name,
                            onChange: e => this.updateDraft({name: e.target.value})
                        })}
                        {this.renderField('baseUrl', 'Base URL', {
                            value: draft.baseUrl,
                            placeholder: getProtocol(draft.protocol).defaultBaseUrl,
                            onChange: e => this.updateDraft({baseUrl: e.target.value})
                        }, isOllama ? '本地 Ollama 默认 http://localhost:11434' : '远程地址必须使用 https://')}
                        <div className={styles.field}>
                            <label className={styles.label}>{'API Key'}</label>
                            <div className={styles.keyRow}>
                                <input
                                    className={styles.control}
                                    type={this.state.showKey ? 'text' : 'password'}
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={this.state.keyInput}
                                    placeholder={this.state.hasKey ? '已保存密钥（输入新值可替换）' :
                                        (isOllama ? '本地 Ollama 通常无需密钥' : '请输入 API Key')}
                                    onChange={this.handleKeyInput}
                                    data-testid="ai-settings-apikey"
                                />
                                <button
                                    className={styles.btn}
                                    onClick={this.handleToggleKey}
                                    data-testid="ai-settings-toggle-key"
                                >{this.state.showKey ? '隐藏' : '显示'}</button>
                            </div>
                            <div
                                className={styles.hint}
                                data-testid="ai-settings-key-status"
                            >
                                {this.state.hasKey ? '密钥状态：已保存' : '密钥状态：未保存'}
                                {' · 密钥只写入安全存储，不会写入项目文件'}
                            </div>
                        </div>
                        {this.renderField('model', '模型', {
                            value: draft.model,
                            placeholder: getProtocol(draft.protocol).defaultModel,
                            onChange: e => this.updateDraft({model: e.target.value})
                        })}
                        <div className={styles.row}>
                            {this.renderField('temperature', '温度（0 ~ 2）', {
                                type: 'number',
                                step: '0.1',
                                min: '0',
                                max: '2',
                                value: inf.temperature,
                                onChange: e => this.updateInference({temperature: e.target.value})
                            })}
                            {this.renderField('maxTokens', '最大输出 Token', {
                                type: 'number',
                                min: '1',
                                value: inf.maxTokens,
                                onChange: e => this.updateInference({maxTokens: e.target.value})
                            })}
                        </div>
                        <label className={styles.check}>
                            <input
                                type="checkbox"
                                checked={draft.allowInsecureHttp === true}
                                onChange={this.handleAllowInsecure}
                                data-testid="ai-settings-allow-insecure"
                            />
                            {'允许对非本机地址使用明文 http://（仅限受信任的内网，API Key 可能被明文传输）'}
                        </label>
                        <label className={styles.check}>
                            <input
                                type="checkbox"
                                checked={Boolean(draft.isDefault)}
                                onChange={this.handleDefaultToggle}
                                data-testid="ai-settings-default"
                            />
                            {'设为默认模型'}
                        </label>
                        <div className={styles.actions}>
                            <button
                                className={styles.btn}
                                onClick={this.handleTest}
                                disabled={this.state.testing}
                                data-testid="ai-settings-test"
                            >{this.state.testing ? '测试中…' : '测试连接'}</button>
                            <button
                                className={classNames(styles.btn, styles.btnDanger)}
                                onClick={this.handleDelete}
                                data-testid="ai-settings-delete"
                            >{'删除'}</button>
                            <span className={styles.spacer} />
                            <button
                                className={classNames(styles.btn, styles.btnPrimary)}
                                onClick={this.handleSave}
                                data-testid="ai-settings-save"
                            >{'保存'}</button>
                        </div>
                        {testResult ? (
                            <div
                                className={classNames(styles.result,
                                    testResult.ok ? styles.resultOk : styles.resultFail)}
                                data-testid="ai-settings-test-result"
                            >
                                {AiSettings.formatTestResult(testResult)}
                            </div>
                        ) : null}
                        {this.state.notice ? (
                            <div
                                className={styles.hint}
                                data-testid="ai-settings-notice"
                            >{this.state.notice}</div>
                        ) : null}
                        <div className={styles.security}>
                            {'安全说明：API Key 仅通过安全存储接口（host.ai.setKey）写入，读取接口不返回明文；'}
                            {'配置与项目 JSON 中只保存 secretRef。'}
                        </div>
                    </div>
                </div>
            </div>
        );
    }
}

AiSettings.propTypes = {
    vm: PropTypes.shape({})
};

export default AiSettings;

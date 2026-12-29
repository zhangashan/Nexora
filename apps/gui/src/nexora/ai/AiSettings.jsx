import PropTypes from 'prop-types';
import React from 'react';
import classNames from 'classnames';

import {bus, host} from '../core';
import {loadAiProfiles, removeAiProfile, saveAiProfile} from './aiClient';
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

// 可注入依赖：测试连接函数、密钥存储、配置读写。默认接入真实 host.ai（不可用时回退 localStorage）。
let injected = {};

/**
 * 注入依赖（用于预览、单测或接入自定义存储）。
 * @param {object} deps 依赖（probe、secretStore、profileStore）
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
        this.handleNameChange = this.handleFieldChange('name');
        this.handleBaseUrlChange = this.handleFieldChange('baseUrl');
        this.handleModelChange = this.handleFieldChange('model');
        this.handleTempChange = this.handleInferenceChange('temperature');
        this.handleMaxTokensChange = this.handleInferenceChange('maxTokens');
        try {
            this.state.simulated = Boolean(host && host.simulated);
        } catch (e) {
            // host 不可用时按非模拟处理
        }
    }

    componentDidMount () {
        this.mounted = true;
        const loader = injected.profileStore && typeof injected.profileStore.list === 'function' ?
            () => injected.profileStore.list() :
            loadAiProfiles;
        Promise.resolve(loader()).then(list => {
            if (!this.mounted || !list || !list.length) return;
            const first = list.find(p => p.isDefault) || list[0];
            this.setState({profiles: list}, () => this.selectProfile(first.id));
        })
            .catch(() => null);
    }

    componentWillUnmount () {
        this.mounted = false;
    }

    handleFieldChange (field) {
        return e => this.updateDraft({[field]: e.target.value});
    }

    handleInferenceChange (field) {
        return e => this.updateDraft({
            inference: {...this.state.draft.inference, [field]: Number(e.target.value)}
        });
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

    updateDraft (patch) {
        this.setState(prev => ({
            draft: {...prev.draft, ...patch},
            errors: {},
            notice: ''
        }));
    }

    selectProfile (id) {
        const found = this.state.profiles.find(p => p.id === id);
        if (!found) return;
        const draft = {...found, inference: {...(found.inference || {temperature: 0.2, maxTokens: 2048})}};
        this.setState({
            selectedId: id,
            draft,
            keyInput: '',
            hasKey: Boolean(found.hasApiKey),
            errors: {},
            testResult: null,
            notice: ''
        });
        getSecretStore().hasKey(id)
            .then(hasKey => {
                if (this.mounted && this.state.selectedId === id) {
                    this.setState({hasKey: Boolean(hasKey)});
                }
            })
            .catch(() => null);
    }

    changeProtocol (protocol) {
        const proto = getProtocol(protocol);
        this.updateDraft({
            protocol: proto.id,
            baseUrl: proto.defaultBaseUrl,
            model: proto.defaultModel
        });
    }

    handleNew () {
        const draft = createProfileDraft('openai_compatible');
        draft.name = `新配置 ${this.state.profiles.length + 1}`;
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
        const saver = injected.profileStore ? injected.profileStore.save : saveAiProfile;
        return Promise.resolve(saver(stored)).then(result => {
            const finalProfile = result || stored;
            if (!this.mounted) return finalProfile;
            this.setState(prev => {
                const exists = prev.profiles.some(p => p.id === finalProfile.id);
                let profiles = exists ?
                    prev.profiles.map(p => (p.id === finalProfile.id ? finalProfile : p)) :
                    prev.profiles.concat([finalProfile]);
                if (finalProfile.isDefault) {
                    profiles = profiles.map(p => ({...p, isDefault: p.id === finalProfile.id}));
                }
                if (bus && typeof bus.emit === 'function') {
                    bus.emit('ai.profiles.changed', profiles);
                }
                return {profiles, selectedId: finalProfile.id};
            });
            return finalProfile;
        });
    }

    handleSave () {
        const errors = validateProfileDraft(this.state.draft);
        this.setState({errors});
        if (hasErrors(errors)) return;
        this.persistKey(this.state.draft.id)
            .then(hasKey => this.saveProfile(this.state.draft, hasKey))
            .then(() => {
                if (this.mounted) this.setState({notice: '已保存配置（API Key 已单独安全存储）'});
            })
            .catch(err => {
                if (this.mounted) this.setState({notice: `保存失败：${err && err.message ? err.message : String(err)}`});
            });
    }

    handleTest () {
        const errors = validateProfileDraft(this.state.draft);
        this.setState({errors, testResult: null});
        if (hasErrors(errors)) return;
        this.setState({testing: true, notice: ''});
        this.persistKey(this.state.draft.id)
            .then(hasKey => this.saveProfile(this.state.draft, hasKey))
            .then(saved => getProbe()(saved))
            .then(testResult => {
                if (this.mounted) this.setState({testing: false, testResult});
            })
            .catch(err => {
                if (this.mounted) {
                    this.setState({
                        testing: false,
                        testResult: {ok: false, errorCode: 'NETWORK', errorMessage: err ? err.message : '测试失败'}
                    });
                }
            });
    }

    handleDelete () {
        const id = this.state.selectedId;
        const remover = injected.profileStore && typeof injected.profileStore.remove === 'function' ?
            injected.profileStore.remove :
            removeAiProfile;
        Promise.resolve(remover(id))
            .then(() => getSecretStore().deleteKey(id))
            .then(() => {
                if (!this.mounted) return;
                const remaining = this.state.profiles.filter(p => p.id !== id);
                if (bus && typeof bus.emit === 'function') {
                    bus.emit('ai.profiles.changed', remaining);
                }
                if (remaining.length > 0) {
                    this.setState({profiles: remaining, notice: '已删除配置'}, () => this.selectProfile(remaining[0].id));
                } else {
                    const draft = createProfileDraft('ollama');
                    draft.name = '本地 Ollama';
                    draft.isDefault = true;
                    this.setState({
                        profiles: [toStoredProfile(draft, false)],
                        selectedId: draft.id,
                        draft,
                        keyInput: '',
                        hasKey: false,
                        notice: '已删除配置'
                    });
                }
            })
            .catch(err => {
                if (this.mounted) this.setState({notice: `删除失败：${err && err.message ? err.message : String(err)}`});
            });
    }

    render () {
        const {profiles, selectedId, draft, keyInput, showKey, hasKey, errors, testing, testResult} = this.state;
        const needsKey = draft.protocol !== 'ollama';
        return (
            <div
                className={styles.root}
                data-testid="ai-ai-settings"
                data-has-vm={this.props.vm ? 'true' : 'false'}
            >
                <div className={styles.header}>
                    <span>{'AI 模型设置'}</span>
                    {this.state.simulated ? (
                        <span
                            className={styles.badge}
                            data-testid="ai-settings-sim-badge"
                        >{'模拟模式'}</span>
                    ) : null}
                </div>
                <div className={styles.body}>
                    <div className={styles.list}>
                        <button
                            className={classNames(styles.btn, styles.btnPrimary)}
                            onClick={this.handleNew}
                            data-testid="ai-settings-new"
                        >{'+ 新建配置'}</button>
                        {profiles.map(p => (
                            <button
                                key={p.id}
                                data-id={p.id}
                                className={classNames(styles.profileItem, p.id === selectedId && styles.profileActive)}
                                onClick={this.handleSelectProfile}
                                data-testid={`ai-profile-item-${p.id}`}
                            >
                                <span>{p.name || p.model || p.id}</span>
                                {p.isDefault ? <span className={styles.defaultTag}>{'默认'}</span> : null}
                            </button>
                        ))}
                    </div>
                    <div className={styles.form}>
                        <div className={styles.field}>
                            <label className={styles.label}>{'协议类型'}</label>
                            <div className={styles.protocols}>
                                {PROTOCOLS.map(p => (
                                    <button
                                        key={p.id}
                                        data-id={p.id}
                                        className={classNames(styles.protoBtn,
                                            draft.protocol === p.id && styles.protoActive)}
                                        onClick={this.handleProtocolClick}
                                        data-testid={`ai-proto-${p.id}`}
                                    >{p.label}</button>
                                ))}
                            </div>
                        </div>
                        <div className={styles.field}>
                            <label className={styles.label}>{'配置名称'}</label>
                            <input
                                className={styles.input}
                                value={draft.name}
                                onChange={this.handleNameChange}
                                data-testid="ai-settings-name"
                            />
                            {errors.name ? <div className={styles.error}>{errors.name}</div> : null}
                        </div>
                        <div className={styles.field}>
                            <label className={styles.label}>{'接口地址（Base URL）'}</label>
                            <input
                                className={styles.input}
                                value={draft.baseUrl}
                                onChange={this.handleBaseUrlChange}
                                data-testid="ai-settings-baseurl"
                            />
                            {errors.baseUrl ? <div className={styles.error}>{errors.baseUrl}</div> : null}
                        </div>
                        <div className={styles.field}>
                            <label className={styles.label}>{'模型名称'}</label>
                            <input
                                className={styles.input}
                                value={draft.model}
                                onChange={this.handleModelChange}
                                data-testid="ai-settings-model"
                            />
                            {errors.model ? <div className={styles.error}>{errors.model}</div> : null}
                        </div>
                        {needsKey ? (
                            <div className={styles.field}>
                                <label className={styles.label}>
                                    {'API Key'}
                                    {hasKey ? '（已安全保存，留空则保持不变）' : ''}
                                </label>
                                <div className={styles.keyRow}>
                                    <input
                                        className={styles.input}
                                        type={showKey ? 'text' : 'password'}
                                        placeholder={hasKey ? '••••••••（已配置）' : '输入 API Key'}
                                        value={keyInput}
                                        onChange={this.handleKeyInput}
                                        data-testid="ai-settings-apikey"
                                    />
                                    <button
                                        className={styles.btn}
                                        onClick={this.handleToggleKey}
                                        data-testid="ai-settings-toggle-key"
                                    >{showKey ? '隐藏' : '显示'}</button>
                                </div>
                            </div>
                        ) : null}
                        <div className={styles.row}>
                            <div className={styles.field}>
                                <label className={styles.label}>{'温度（Temperature）'}</label>
                                <input
                                    className={styles.input}
                                    type="number"
                                    step="0.1"
                                    min="0"
                                    max="2"
                                    value={draft.inference.temperature}
                                    onChange={this.handleTempChange}
                                    data-testid="ai-settings-temperature"
                                />
                                {errors.temperature ? <div className={styles.error}>{errors.temperature}</div> : null}
                            </div>
                            <div className={styles.field}>
                                <label className={styles.label}>{'最大输出 Token'}</label>
                                <input
                                    className={styles.input}
                                    type="number"
                                    min="1"
                                    max="128000"
                                    value={draft.inference.maxTokens}
                                    onChange={this.handleMaxTokensChange}
                                    data-testid="ai-settings-max-tokens"
                                />
                                {errors.maxTokens ? <div className={styles.error}>{errors.maxTokens}</div> : null}
                            </div>
                        </div>
                        <div className={styles.checks}>
                            <label className={styles.checkLabel}>
                                <input
                                    type="checkbox"
                                    checked={Boolean(draft.isDefault)}
                                    onChange={this.handleDefaultToggle}
                                    data-testid="ai-settings-default"
                                />
                                {'设为默认模型'}
                            </label>
                            <label className={styles.checkLabel}>
                                <input
                                    type="checkbox"
                                    checked={Boolean(draft.allowInsecureHttp)}
                                    onChange={this.handleAllowInsecure}
                                    data-testid="ai-settings-allow-http"
                                />
                                {'允许非本机 HTTP（仅内网调试）'}
                            </label>
                        </div>
                        <div className={styles.actions}>
                            <button
                                className={styles.btn}
                                onClick={this.handleTest}
                                disabled={testing}
                                data-testid="ai-settings-test"
                            >{testing ? '测试中…' : '测试连接'}</button>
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

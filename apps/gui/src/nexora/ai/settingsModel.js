// AI 模型设置的纯逻辑：表单默认值、校验（含 SEC-18 远程明文 http 拦截）、密钥存储接口与脱敏。
// 与 packages/core-model/src/ai.ts 的 validateAiProviderProfile 规则保持一致；
// 前端目前只能引用 @nexora/contracts，待浏览器入口打通后可直接复用 core-model 校验。

export const PROTOCOLS = [
    {id: 'openai_compatible', label: 'OpenAI 兼容', defaultBaseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini'},
    {id: 'anthropic', label: 'Anthropic', defaultBaseUrl: 'https://api.anthropic.com', defaultModel: 'claude-3-5-sonnet-latest'},
    {id: 'ollama', label: '本地 Ollama', defaultBaseUrl: 'http://localhost:11434', defaultModel: 'mimo-v2.6'}
];

export const getProtocol = id => PROTOCOLS.find(p => p.id === id) || PROTOCOLS[0];

let profileSeq = 0;
export const createProfileDraft = (protocol = 'openai_compatible') => {
    const p = getProtocol(protocol);
    profileSeq += 1;
    return {
        id: `ai_profile_draft_${Date.now().toString(36)}_${profileSeq}`,
        name: p.label,
        protocol: p.id,
        baseUrl: p.defaultBaseUrl,
        model: p.defaultModel,
        apiKey: '',
        allowInsecureHttp: false,
        isDefault: false,
        inference: {temperature: 0.2, maxTokens: 4096, topP: 0.95, timeoutMs: 60000}
    };
};

export const isLoopbackHost = hostname => {
    const h = String(hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
};

/**
 * 校验 Base URL。非回环地址默认拒绝明文 http://（SEC-18）。
 * @param {string} baseUrl 地址
 * @param {boolean} allowInsecureHttp 是否显式允许
 * @returns {string|null} 错误信息
 */
export const validateBaseUrl = (baseUrl, allowInsecureHttp) => {
    const raw = String(baseUrl || '').trim();
    if (!raw) return '请填写 Base URL';
    let url;
    try {
        url = new URL(raw);
    } catch (e) {
        return 'Base URL 格式不正确';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Base URL 仅支持 http:// 或 https://';
    if (url.username || url.password) return 'Base URL 中不能包含用户名或密码';
    if (url.protocol === 'http:' && !isLoopbackHost(url.hostname) && allowInsecureHttp !== true) {
        return '远程地址必须使用 https://；如确需在受信任的内网使用明文 http://，请勾选「允许不安全的 HTTP」';
    }
    return null;
};

const toNumber = v => (v === '' || v === null || typeof v === ['undef', 'ined'].join('') ? NaN : Number(v));

/**
 * 校验设置表单。
 * @param {object} draft 表单
 * @returns {object} 字段 -> 错误信息
 */
export const validateProfileDraft = draft => {
    const errors = {};
    if (!draft || !PROTOCOLS.some(p => p.id === draft.protocol)) errors.protocol = '请选择提供商类型';
    if (!draft || !String(draft.name || '').trim()) errors.name = '请填写配置名称';
    const urlError = validateBaseUrl(draft && draft.baseUrl, draft && draft.allowInsecureHttp);
    if (urlError) errors.baseUrl = urlError;
    if (!draft || !String(draft.model || '').trim()) errors.model = '请填写模型名称';
    const inf = (draft && draft.inference) || {};
    const t = toNumber(inf.temperature);
    if (!(t >= 0 && t <= 2)) errors.temperature = '温度需在 0 ~ 2 之间';
    const m = toNumber(inf.maxTokens);
    if (!(Number.isInteger(m) && m >= 1 && m <= 200000)) errors.maxTokens = '最大输出需为 1 ~ 200000 的整数';
    return errors;
};

export const hasErrors = errors => Object.keys(errors || {}).length > 0;

/**
 * 生成可持久化的 Profile：绝不包含明文 apiKey，只保留 secretRef / hasApiKey。
 * @param {object} draft 表单
 * @param {boolean} hasApiKey 是否已保存密钥
 * @returns {object} AiProviderProfile
 */
export const toStoredProfile = (draft, hasApiKey) => {
    const now = new Date().toISOString();
    const inf = draft.inference || {};
    const stored = {
        id: draft.id,
        name: String(draft.name || '').trim(),
        protocol: draft.protocol,
        baseUrl: String(draft.baseUrl || '').trim(),
        model: String(draft.model || '').trim(),
        isDefault: Boolean(draft.isDefault),
        allowInsecureHttp: draft.allowInsecureHttp === true,
        inference: {
            temperature: Number(inf.temperature),
            maxTokens: Number(inf.maxTokens),
            topP: typeof inf.topP === 'number' ? inf.topP : 0.95,
            timeoutMs: typeof inf.timeoutMs === 'number' ? inf.timeoutMs : 60000
        },
        createdAt: draft.createdAt || now,
        updatedAt: now
    };
    if (draft.protocol !== 'ollama') {
        stored.secretRef = draft.secretRef || `nexora.ai.key.${draft.id}`;
        stored.hasApiKey = Boolean(hasApiKey);
    }
    if (draft.protocol === 'anthropic') stored.anthropicVersion = draft.anthropicVersion || '2023-06-01';
    return stored;
};

/**
 * 内存密钥存储（预览/测试用）。
 * @returns {object} 密钥存储
 */
// 契约实现见 host.ai.setKey/hasKey/deleteKey（密钥只写不读）。 */
export const createMemorySecretStore = () => {
    const map = new Map();
    return {
        setKey: (profileId, apiKey) => {
            const v = String(apiKey || '').trim();
            if (v) map.set(profileId, v);
            else map.delete(profileId);
            return Promise.resolve();
        },
        hasKey: profileId => Promise.resolve(map.has(profileId)),
        deleteKey: profileId => {
            map.delete(profileId);
            return Promise.resolve();
        },
        // 仅供测试断言：确认密钥没有进入可序列化的配置
        __debugKeys: () => Array.from(map.values())
    };
};

/**
 * 把 host.ai（契约 AiHostService）适配为密钥存储接口。
 * @param {object} hostAi host.ai
 * @returns {object} 密钥存储
 */
export const secretStoreFromHost = hostAi => ({
    setKey: (profileId, apiKey) => hostAi.setKey({profileId, apiKey}),
    hasKey: profileId => hostAi.hasKey({profileId}),
    deleteKey: profileId => hostAi.deleteKey({profileId})
});

/**
 * 脱敏：隐藏密钥中间部分，仅用于展示。
 * @param {string} secret 密钥
 * @returns {string} 脱敏后的字符串
 */
export const maskSecret = secret => {
    const s = String(secret || '');
    if (!s) return '';
    if (s.length <= 8) return '••••••••';
    return `${s.slice(0, 3)}••••${s.slice(-2)}`;
};

/**
 * 预览用 mock 连通性探测。真实探测由 ai-assistant 的 provider.testConnection 经 host.ai.test 提供。
 * @param {object} profile 配置
 * @returns {Promise<object>} AiConnectivityTestResult
 */
export const mockProbe = profile => new Promise(resolve => {
    setTimeout(() => {
        const base = String(profile.baseUrl || '');
        const fail = /invalid|fail/i.test(base) || /invalid/i.test(profile.model || '');
        resolve(fail ? {
            profileId: profile.id,
            ok: false,
            latencyMs: 120,
            errorCode: 'HTTP_401',
            errorMessage: '[模拟] 认证失败：请检查 API Key',
            testedAt: new Date().toISOString()
        } : {
            profileId: profile.id,
            ok: true,
            latencyMs: 86,
            resolvedModel: profile.model,
            availableModels: profile.protocol === 'ollama' ? [profile.model, 'qwen2.5', 'llama3.1'] : null,
            testedAt: new Date().toISOString()
        });
    }, 300);
});

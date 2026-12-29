import {host, previewPatch} from '../core';

const STORAGE_KEY = 'nexora.ai.profiles.v1';

let overrideHost = null;

/**
 * 供单测注入自定义 AI host（传 null 恢复 core host）。
 * @param {object|null} customHost 自定义 HostClient
 * @returns {void}
 */
export const configureAiClientForTest = customHost => {
    overrideHost = customHost;
};

const getActiveHost = () => {
    if (overrideHost) return overrideHost;
    try {
        return host || null;
    } catch (e) {
        return null;
    }
};

const sanitizeProfile = profile => {
    if (!profile || typeof profile !== 'object') return profile;
    const copy = {...profile};
    delete copy.apiKey;
    return copy;
};

const readLocalProfiles = () => {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return [];
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(sanitizeProfile) : [];
    } catch (e) {
        return [];
    }
};

const writeLocalProfiles = profiles => {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        const clean = (profiles || []).map(sanitizeProfile);
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch (e) {
        // 隐私模式或配额不足时忽略本地缓存写入
    }
};

const hasHostAi = activeHost => Boolean(
    activeHost &&
    activeHost.ai &&
    activeHost.ai.profiles &&
    typeof activeHost.ai.profiles.list === 'function'
);

/**
 * 加载已保存的 AI 模型配置列表：优先读取真实 host.ai，不可用时回退到 localStorage。
 * @returns {Promise<Array<object>>} Profile 列表
 */
export const loadAiProfiles = async () => {
    const activeHost = getActiveHost();
    if (hasHostAi(activeHost)) {
        try {
            const list = await activeHost.ai.profiles.list();
            if (Array.isArray(list) && list.length > 0) {
                writeLocalProfiles(list);
                return list;
            }
            const local = readLocalProfiles();
            return local.length ? local : (list || []);
        } catch (e) {
            return readLocalProfiles();
        }
    }
    return readLocalProfiles();
};

/**
 * 保存 AI 模型配置（不含明文密钥），并同步写入 localStorage 兜底。
 * @param {object} profile 脱敏后的 Profile
 * @returns {Promise<object>} 保存后的 Profile
 */
export const saveAiProfile = async profile => {
    const clean = sanitizeProfile(profile);
    const activeHost = getActiveHost();
    let saved = clean;
    if (hasHostAi(activeHost) && typeof activeHost.ai.profiles.save === 'function') {
        try {
            saved = await activeHost.ai.profiles.save({profile: clean});
        } catch (e) {
            if (e && e.code !== 'HOST_UNAVAILABLE') throw e;
        }
    }
    const existing = readLocalProfiles();
    const exists = existing.some(p => p.id === saved.id);
    let next = exists ? existing.map(p => (p.id === saved.id ? saved : p)) : existing.concat([saved]);
    if (saved.isDefault) {
        next = next.map(p => ({...p, isDefault: p.id === saved.id}));
    }
    writeLocalProfiles(next);
    return saved;
};

/**
 * 删除 AI 模型配置并同步更新 localStorage 兜底。
 * @param {string} profileId Profile ID
 * @returns {Promise<void>} 删除完成
 */
export const removeAiProfile = async profileId => {
    const activeHost = getActiveHost();
    if (hasHostAi(activeHost) && typeof activeHost.ai.profiles.remove === 'function') {
        try {
            await activeHost.ai.profiles.remove({profileId});
        } catch (e) {
            if (e && e.code !== 'HOST_UNAVAILABLE') throw e;
        }
    }
    const next = readLocalProfiles().filter(p => p.id !== profileId);
    writeLocalProfiles(next);
};

const ACTION_KIND_MAP = {
    add: 'add',
    upsert: 'update',
    update: 'update',
    set: 'update',
    remove: 'remove',
    delete: 'remove'
};

const inferKind = actionType => {
    const name = String(actionType || '');
    const keys = Object.keys(ACTION_KIND_MAP);
    for (let i = 0; i < keys.length; i++) {
        if (name.includes(keys[i])) return ACTION_KIND_MAP[keys[i]];
    }
    return 'update';
};

const describeAction = (action, index) => {
    if (!action || typeof action !== 'object') return `变更 #${index + 1}`;
    const type = action.type || 'unknown';
    if (type === 'ui.add_widget' && action.widget) {
        return `新增控件「${action.widget.name || action.widget.id}」（${action.widget.type || 'widget'}）`;
    }
    if (type === 'ui.update_widget') {
        return `修改控件 ${action.widgetId || ''}`;
    }
    if (type === 'ui.remove_widget') {
        return `删除控件 ${action.widgetId || ''}`;
    }
    if (type === 'hardware.set_pin') {
        return `更新硬件引脚 ${action.pinId || ''} → ${action.gpio || ''}`;
    }
    if (type === 'logic.add_variable' && action.variable) {
        return `新增变量 ${action.variable.name || action.variable.id}`;
    }
    return `执行操作 ${type}`;
};

/**
 * 将后端返回的 proposedPatch 转换为前端可勾选预览的结构化变更对象。
 * @param {object} proposedPatch ProjectPatchV2
 * @param {object|null} project 当前项目对象
 * @param {number|null} [expectedRevision] 当前项目版本号
 * @returns {object|null} 变更预览对象
 */
export const buildProposalFromPatch = (proposedPatch, project, expectedRevision) => {
    if (!proposedPatch || !Array.isArray(proposedPatch.actions) || proposedPatch.actions.length === 0) {
        return null;
    }

    let preview = null;
    if (project && typeof previewPatch === 'function') {
        try {
            preview = previewPatch(project, proposedPatch);
        } catch (e) {
            preview = null;
        }
    }

    const items = (preview && Array.isArray(preview.diff) && preview.diff.length > 0) ?
        preview.diff.map(d => ({
            id: d.actionId,
            kind: d.kind,
            type: d.type,
            targetId: d.targetId,
            summary: d.summary,
            requiresConfirmation: Boolean(d.requiresConfirmation)
        })) :
        proposedPatch.actions.map((action, index) => ({
            id: `a${index}`,
            kind: inferKind(action.type),
            type: action.type || 'unknown',
            targetId: action.widgetId || (action.widget && action.widget.id) || action.pageId || `#${index}`,
            summary: describeAction(action, index),
            requiresConfirmation: action.type === 'user.upsert_custom_code_node'
        }));

    return {
        id: proposedPatch.id || `patch_ai_${Date.now().toString(36)}`,
        title: proposedPatch.title || 'AI 提议的项目变更',
        summary: proposedPatch.summary || `共 ${items.length} 项变更`,
        rawPatch: proposedPatch,
        expectedRevision: typeof expectedRevision === 'number' ? expectedRevision : null,
        previewOk: preview ? Boolean(preview.ok) : true,
        errors: preview && Array.isArray(preview.errors) ? preview.errors : [],
        items
    };
};

/**
 * 发起真实 AI 流式对话（经 host.ai.chat + ai.chunk / ai.done 事件）。
 * @param {object} params 参数
 * @returns {{abort: Function, cleanup: Function}} 控制句柄
 */
export const startAiChatStream = ({
    profileId,
    sessionId,
    messages,
    project,
    context,
    recentDiagnostics,
    onChunk,
    onDone,
    onError
}) => {
    const activeHost = getActiveHost();
    if (!activeHost || !activeHost.ai || typeof activeHost.ai.chat !== 'function' ||
        typeof activeHost.on !== 'function') {
        const err = new Error('未连接到 AI 后端服务，请先启动本地服务或在设置中配置模型');
        setTimeout(() => onError && onError(err), 0);
        return {abort: () => Promise.resolve(), cleanup: () => null};
    }

    let requestId = null;
    let finished = false;
    const bufferedChunks = [];
    let bufferedDone = null;

    let offChunk = () => null;
    let offDone = () => null;

    const cleanup = () => {
        offChunk();
        offDone();
        offChunk = () => null;
        offDone = () => null;
    };

    const deliverDone = payload => {
        if (finished) return;
        finished = true;
        cleanup();
        if (onDone) onDone(payload);
    };

    offChunk = activeHost.on('ai.chunk', payload => {
        if (!payload || finished) return;
        if (!requestId) {
            bufferedChunks.push(payload);
            return;
        }
        if (payload.requestId === requestId && onChunk) {
            onChunk(payload.delta || '');
        }
    });

    offDone = activeHost.on('ai.done', payload => {
        if (!payload || finished) return;
        if (!requestId) {
            bufferedDone = payload;
            return;
        }
        if (payload.requestId === requestId) {
            deliverDone(payload);
        }
    });

    Promise.resolve(activeHost.ai.chat({
        profileId,
        sessionId,
        messages,
        project,
        context,
        recentDiagnostics
    })).then(res => {
        requestId = res && res.requestId ? res.requestId : null;
        if (!requestId) {
            throw new Error('AI 后端未返回有效的 requestId');
        }
        bufferedChunks.forEach(item => {
            if (item.requestId === requestId && onChunk) onChunk(item.delta || '');
        });
        bufferedChunks.length = 0;
        if (bufferedDone && bufferedDone.requestId === requestId) {
            const donePayload = bufferedDone;
            bufferedDone = null;
            deliverDone(donePayload);
        }
    })
        .catch(err => {
            if (finished) return;
            finished = true;
            cleanup();
            if (onError) onError(err);
        });

    return {
        abort: () => {
            if (requestId && typeof activeHost.ai.abort === 'function') {
                return Promise.resolve(activeHost.ai.abort({requestId})).catch(() => null);
            }
            if (!finished) {
                finished = true;
                cleanup();
                if (onDone) onDone({requestId, status: 'aborted'});
            }
            return Promise.resolve();
        },
        cleanup
    };
};

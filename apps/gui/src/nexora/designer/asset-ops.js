// 资源管理纯逻辑与项目存储更新工具：对齐 @nexora/core-model AssetEntry schema。
import {dispatchPatch, getProjectState, setSelection} from '../core';
import {makeId} from './page-ops';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB

export const IMAGE_MIME_MAP = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/svg+xml': 'svg'
};

export const AUDIO_MIME_MAP = {
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/wave': 'wav',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3'
};

const EXT_INFO = {
    png: {kind: 'image', mimeType: 'image/png', ext: 'png'},
    jpg: {kind: 'image', mimeType: 'image/jpeg', ext: 'jpg'},
    jpeg: {kind: 'image', mimeType: 'image/jpeg', ext: 'jpg'},
    svg: {kind: 'image', mimeType: 'image/svg+xml', ext: 'svg'},
    wav: {kind: 'audio', mimeType: 'audio/wav', ext: 'wav'},
    mp3: {kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3'}
};

const getExtension = fileName => {
    const name = String(fileName || '').trim();
    const idx = name.lastIndexOf('.');
    return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
};

/**
 * 格式化字节数为人类可读大小。
 * @param {number} bytes 字节数
 * @returns {string} 格式化后的大小
 */
export const formatFileSize = bytes => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

/**
 * 校验待导入文件的格式与大小上限。
 * @param {object} file File 或 {name, type, size}
 * @returns {object} 校验结果
 */
export const validateAssetFile = file => {
    if (!file) return {ok: false, error: '未选择文件'};
    const mime = String(file.type || '').toLowerCase()
        .trim();
    const ext = getExtension(file.name);
    let info = null;
    if (mime && IMAGE_MIME_MAP[mime]) {
        info = {kind: 'image', mimeType: mime, ext: IMAGE_MIME_MAP[mime]};
    } else if (mime && AUDIO_MIME_MAP[mime]) {
        info = {
            kind: 'audio',
            mimeType: AUDIO_MIME_MAP[mime] === 'wav' ? 'audio/wav' : 'audio/mpeg',
            ext: AUDIO_MIME_MAP[mime]
        };
    } else if (ext && EXT_INFO[ext]) {
        info = EXT_INFO[ext];
    }
    if (!info) {
        return {
            ok: false,
            error: '不支持的文件格式，仅支持图片（PNG/JPG/SVG）和音频（WAV/MP3）'
        };
    }
    const size = Number(file.size);
    if (!isFinite(size) || size <= 0) {
        return {ok: false, error: '文件内容为空，无法导入'};
    }
    const limit = info.kind === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
    if (size > limit) {
        const label = info.kind === 'image' ? '图片' : '音频';
        return {
            ok: false,
            error: `${label}文件过大（${formatFileSize(size)}），上限为 ${formatFileSize(limit)}`
        };
    }
    return {ok: true, kind: info.kind, mimeType: info.mimeType, ext: info.ext};
};

/**
 * 拆分 Data URL 为 mimeType 与纯 base64 字符串。
 * @param {string} dataUrl Data URL
 * @returns {{mimeType: string, base64: string}|null} 解析结果
 */
export const parseDataUrl = dataUrl => {
    const m = /^data:([^;,]+);base64,(.+)$/i.exec(String(dataUrl || '').trim());
    if (!m) return null;
    return {mimeType: m[1].toLowerCase(), base64: m[2]};
};

/**
 * 从 AssetEntry 与 extraFiles 中解析可用于浏览器预览的 Data URL。
 * @param {object} entry AssetEntry
 * @param {object} extraFiles project.extraFiles
 * @returns {string} Data URL 或空字符串
 */
export const resolveAssetDataUrl = (entry, extraFiles) => {
    if (!entry) return '';
    if (typeof entry.dataUrl === 'string' && /^data:/i.test(entry.dataUrl.trim())) {
        return entry.dataUrl.trim();
    }
    if (entry.relativePath && extraFiles) {
        const key = `assets/${entry.relativePath}`;
        const b64 = extraFiles[key];
        if (typeof b64 === 'string' && b64) {
            return `data:${entry.mimeType || 'application/octet-stream'};base64,${b64}`;
        }
    }
    return '';
};

/**
 * 构造符合 AssetEntry schema 的资源条目。
 * @param {object} input 资源元信息
 * @returns {object} AssetEntry
 */
export const createAssetEntry = input => {
    const prefix = input.kind === 'audio' ? 'asset_aud' : 'asset_img';
    const id = input.id || makeId(prefix);
    const dir = input.kind === 'audio' ? 'audio' : 'images';
    const ext = input.ext || (input.kind === 'audio' ? 'wav' : 'png');
    const entry = {
        id,
        name: String(input.name || id).trim() || id,
        kind: input.kind,
        relativePath: `${dir}/${id}.${ext}`,
        mimeType: input.mimeType,
        sizeBytes: Math.max(0, Math.round(Number(input.sizeBytes) || 0))
    };
    if (typeof input.width === 'number' && input.width > 0) entry.width = Math.round(input.width);
    if (typeof input.height === 'number' && input.height > 0) entry.height = Math.round(input.height);
    if (input.dataUrl) entry.dataUrl = input.dataUrl;
    return entry;
};

/**
 * 构建选中图片资源时更新 image 控件引用的补丁动作。
 * @param {object} widget 控件
 * @param {string} assetId 资源 ID（空字符串表示解除资源引用）
 * @returns {Array} 补丁动作
 */
export const buildSelectImageAssetActions = (widget, assetId) => {
    if (!widget) return [];
    const nextId = assetId ? String(assetId) : null;
    const nextProps = Object.assign({}, widget.props, {assetId: nextId});
    const nextRefs = nextId ? [nextId] : [];
    return [{
        type: 'ui.update_widget',
        widgetId: widget.id,
        patch: {props: nextProps, assetRefs: nextRefs}
    }];
};

/**
 * 扫描所有页面中引用了指定资源的控件，生成清理引用的补丁动作。
 * @param {object} project 项目模型
 * @param {string} assetId 待删除资源 ID
 * @returns {Array} 补丁动作列表
 */
export const buildRemoveAssetWidgetActions = (project, assetId) => {
    if (!project || !project.ui || !assetId) return [];
    const entries = (project.assets && project.assets.entries) || [];
    const target = entries.find(e => e.id === assetId) || null;
    const targetDataUrl = target ? resolveAssetDataUrl(target, project.extraFiles) : '';
    const actions = [];
    (project.ui.pages || []).forEach(page => {
        (page.widgets || []).forEach(w => {
            const props = w.props || {};
            const refs = w.assetRefs || [];
            const hasPropId = props.assetId === assetId;
            const hasPropSrc = props.src === assetId || (targetDataUrl && props.src === targetDataUrl);
            const hasRef = refs.indexOf(assetId) >= 0;
            if (!hasPropId && !hasPropSrc && !hasRef) return;
            const nextProps = Object.assign({}, props);
            if (hasPropId) nextProps.assetId = null;
            if (hasPropSrc) nextProps.src = '';
            const nextRefs = refs.filter(id => id !== assetId);
            actions.push({
                type: 'ui.update_widget',
                widgetId: w.id,
                patch: {props: nextProps, assetRefs: nextRefs}
            });
        });
    });
    return actions;
};

const notifyProjectUpdate = () => {
    const sel = getProjectState().selectedWidgetIds || [];
    setSelection(sel.slice());
};

/**
 * 导入资源条目到项目模型（保留撤销记录并同步持久化 extraFiles）。
 * @param {object} entry AssetEntry
 * @param {string} [base64Data] 原始 base64 内容
 * @returns {object} 操作结果
 */
export const addAssetToProject = (entry, base64Data) => {
    const res = dispatchPatch([]);
    if (!res.applied) return {ok: false, error: res.errors.join('；') || '导入失败'};
    const project = getProjectState().project;
    const list = (project.assets && project.assets.entries) ? project.assets.entries.slice() : [];
    list.push(entry);
    project.assets = Object.assign({}, project.assets, {entries: list});
    if (base64Data && entry.relativePath) {
        project.extraFiles = Object.assign({}, project.extraFiles, {
            [`assets/${entry.relativePath}`]: base64Data
        });
    }
    notifyProjectUpdate();
    return {ok: true, entry};
};

/**
 * 重命名资源条目（校验非空，保留撤销记录）。
 * @param {string} assetId 资源 ID
 * @param {string} nextName 新名称
 * @returns {object} 操作结果
 */
export const renameAssetInProject = (assetId, nextName) => {
    const trimmed = String(nextName || '').trim();
    if (!trimmed) return {ok: false, error: '资源名称不能为空'};
    const current = getProjectState().project;
    const entries = (current.assets && current.assets.entries) || [];
    const existing = entries.find(e => e.id === assetId);
    if (!existing) return {ok: false, error: '找不到指定资源'};
    if (existing.name === trimmed) return {ok: true};

    const res = dispatchPatch([]);
    if (!res.applied) return {ok: false, error: res.errors.join('；') || '重命名失败'};
    const project = getProjectState().project;
    project.assets = Object.assign({}, project.assets, {
        entries: ((project.assets && project.assets.entries) || []).map(e => (
            e.id === assetId ? Object.assign({}, e, {name: trimmed}) : e
        ))
    });
    notifyProjectUpdate();
    return {ok: true};
};

/**
 * 删除资源条目，并在同一次补丁中清理所有页面控件对该资源的引用。
 * @param {string} assetId 资源 ID
 * @returns {object} 操作结果
 */
export const removeAssetFromProject = assetId => {
    const current = getProjectState().project;
    const entries = (current.assets && current.assets.entries) || [];
    const target = entries.find(e => e.id === assetId);
    if (!target) return {ok: false, cleanedWidgets: 0, error: '找不到指定资源'};

    const cleanupActions = buildRemoveAssetWidgetActions(current, assetId);
    const res = dispatchPatch(cleanupActions);
    if (!res.applied) return {ok: false, cleanedWidgets: 0, error: res.errors.join('；') || '删除失败'};

    const project = getProjectState().project;
    project.assets = Object.assign({}, project.assets, {
        entries: ((project.assets && project.assets.entries) || []).filter(e => e.id !== assetId)
    });
    if (project.extraFiles && target.relativePath) {
        const nextExtra = Object.assign({}, project.extraFiles);
        delete nextExtra[`assets/${target.relativePath}`];
        project.extraFiles = nextExtra;
    }
    notifyProjectUpdate();
    return {ok: true, cleanedWidgets: cleanupActions.length};
};

// Nexora 前端公共 API。契约见 packages/contracts/src/gui.ts。
import {useEffect, useReducer} from 'react';
import {
    createBlankProject, deriveEvents, PatchHistory, previewPatch, selectActions, TAB_INDEX, touchesBlocks
} from '@nexora/contracts';
import {host} from './host';

export {host, TAB_INDEX, previewPatch};

const createChannel = () => {
    const map = new Map();
    return {
        on: (event, fn) => {
            if (!map.has(event)) map.set(event, new Set());
            map.get(event).add(fn);
            return () => map.get(event).delete(fn);
        },
        emit: (event, payload) => Array.from(map.get(event) || []).forEach(fn => fn(payload))
    };
};
export const bus = createChannel();

const entryPage = p => (p.ui.pages.find(x => x.isEntryPage) || p.ui.pages[0] || {id: null}).id;
const initial = createBlankProject();
let state = {
    project: initial,
    dirty: false,
    revision: 0,
    canUndo: false,
    canRedo: false,
    activePageId: entryPage(initial),
    selectedWidgetIds: [],
    fileName: null
};
const history = new PatchHistory();
let patchIsLatest = false;
// 最近一次变更是否来自补丁栈，供积木页默认撤销路由判断
export const isPatchLatest = () => patchIsLatest;
let seq = 0;
const listeners = new Set();
const setState = patch => {
    state = {...state, ...patch, canUndo: history.canUndo, canRedo: history.canRedo};
    if (!state.project.ui.pages.some(x => x.id === state.activePageId)) state.activePageId = entryPage(state.project);
    listeners.forEach(fn => fn());
};

export const getProjectState = () => state;
export const subscribeProject = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
const useExternal = (subscribe, read) => {
    const force = useReducer(n => n + 1, 0)[1];
    const value = read();
    useEffect(() => {
        const off = subscribe(() => force());
        if (read() !== value) force();
        return off;
    }, [subscribe]);
    return value;
};
export const useProject = selector => selector(useExternal(subscribeProject, getProjectState));
export const setActivePage = activePageId => setState({activePageId, selectedWidgetIds: []});
export const setSelection = selectedWidgetIds => setState({selectedWidgetIds});

const services = {};
export const provideService = (key, impl) => {
    services[key] = impl;
    return () => {
        if (services[key] === impl) delete services[key];
    };
};
export const getService = key => services[key] || null;

// 积木同步钩子，由 core/vm-sync.js 安装
let vmSync = {pull: p => p, push: () => {}};
export const installVmSync = sync => {
    vmSync = sync;
};

const withBlocks = (project, vmProject) => ({
    ...project,
    logic: {
        ...project.logic,
        blocks: {format: 'scratch3', vmProject},
        events: deriveEvents(vmProject, project.logic.ir)
    }
});
// 写入积木快照，不进撤销栈
export const setBlocksSnapshot = (vmProject, markDirty) => {
    if (markDirty) patchIsLatest = false;
    setState({
        project: withBlocks(state.project, vmProject),
        dirty: state.dirty || Boolean(markDirty),
        revision: state.revision + (markDirty ? 1 : 0)
    });
};

const commit = (project, patchId, syncVm) => {
    const prev = state.project;
    setState({project, dirty: true, revision: state.revision + 1});
    if (syncVm) vmSync.push(prev, project);
    bus.emit('project.changed', {revision: state.revision, patchId});
};
// 一次调用 = 一条撤销记录。options: {actionIds, expectedRevision}
export const dispatchPatch = (input, options) => {
    const opts = options || {};
    seq += 1;
    const patchId = (input && input.id) || `patch_local_${seq}`;
    const reject = (errors, diagnostics) => ({
        applied: false, patchId, errors, diagnostics: diagnostics || [], appliedActionCount: 0
    });
    if (typeof opts.expectedRevision === 'number' && opts.expectedRevision !== state.revision) {
        return reject(['项目已发生变化，请重新预览']);
    }
    let actions;
    try {
        actions = selectActions(input, opts).map(x => x.action);
    } catch (e) {
        return reject([e.message]);
    }
    const syncVm = touchesBlocks(actions);
    const before = syncVm ? vmSync.pull(state.project) : state.project;
    const res = previewPatch(before, actions);
    if (!res.ok) return reject(res.errors, res.diagnostics);
    history.push({project: before, patchId, syncVm});
    patchIsLatest = true;
    commit(res.project, patchId, syncVm);
    return {applied: true, patchId, errors: [], diagnostics: res.diagnostics, appliedActionCount: actions.length};
};

export const renameProject = name => {
    const clean = String(name || '').trim();
    if (!clean || clean === state.project.meta.name) return;
    history.push({project: state.project, patchId: 'rename', syncVm: false});
    patchIsLatest = true;
    commit({...state.project, meta: {...state.project.meta, name: clean}}, 'rename', false);
};

// 载入新项目并清空历史
export const loadProjectState = (project, fileName) => {
    history.clear();
    patchIsLatest = false;
    setState({
        project,
        dirty: false,
        revision: state.revision + 1,
        activePageId: entryPage(project),
        selectedWidgetIds: [],
        fileName: fileName || null
    });
    bus.emit('project.loaded', {projectId: project.meta.id});
};
export const markSaved = (revision, fileName) => setState({
    dirty: state.revision !== revision,
    fileName: fileName || state.fileName
});

const step = dir => {
    const next = dir === 'undo' ? history.peekUndo() : history.peekRedo();
    if (!next) return false;
    const current = next.syncVm ? vmSync.pull(state.project) : state.project;
    const entry = history[dir](current);
    // 非积木类撤销保留当前积木
    const target = entry.syncVm ? entry.project : withBlocks(entry.project, state.project.logic.blocks.vmProject);
    commit(target, dir, entry.syncVm);
    return true;
};
export const undoPatch = () => step('undo');
export const redoPatch = () => step('redo');

let currentView = 'blocks';
let previousView = 'blocks';
const undoHandlers = {};
export const registerUndo = (view, handler) => {
    undoHandlers[view] = handler;
    return () => {
        if (undoHandlers[view] === handler) delete undoHandlers[view];
    };
};
// undo/redo：当前视图注册了处理器则交给它，否则走补丁栈
export const undo = () => (undoHandlers[currentView] ? undoHandlers[currentView].undo() : undoPatch());
export const redo = () => (undoHandlers[currentView] ? undoHandlers[currentView].redo() : redoPatch());
export const hasUndoHandler = () => Boolean(undoHandlers[currentView]);

export const navigateTo = to => {
    const target = typeof to === 'string' ? {view: to} : to;
    if (target.view !== 'console' && target.view !== currentView) {
        if (currentView !== 'code') previousView = currentView;
        currentView = target.view;
    }
    if (target.pageId) setActivePage(target.pageId);
    if (target.widgetId) setSelection([target.widgetId]);
    bus.emit('nav.changed', {target});
};
export const getCurrentView = () => currentView;
export const toggleCodeMode = () => navigateTo(currentView === 'code' ? previousView : 'code');

const CLOSED = {open: false, params: {}};
const modals = {};
const setModal = (name, open, params) => {
    modals[name] = open ? {open, params: params || {}} : CLOSED;
    bus.emit('modal.changed', {name, open, params: modals[name].params});
};
const subscribeModal = fn => bus.on('modal.changed', fn);
export const openModal = (name, params) => setModal(name, true, params);
export const closeModal = name => setModal(name, false);
export const useModal = name => useExternal(subscribeModal, () => modals[name] || CLOSED);

// 由 core/project-io.js 安装
let io = {flushBlocks: () => Promise.resolve()};
export const installIo = impl => {
    io = impl;
};
// 编译、AI 请求、切换模式前调用，确保积木快照最新
export const flushBlocks = () => io.flushBlocks();
export {t, useT} from './i18n';

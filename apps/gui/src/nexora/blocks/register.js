// 在 VM 创建后、加载项目前调用。负责人：Nexora-图形化与代码互通工程师
// 本文件是唯一接触 scratch-vm 内部接口的地方（锁定 5.0.300）。
import {bus, dispatchPatch as coreDispatchPatch, getProjectState, provideService, subscribeProject} from '../core';
import {createSimRuntime} from '../sim/runtime';
import {WIDGET_EVENT_OPCODE, createExtensions} from './extensions';
import {getBlocksLocale, setBlocksLocale} from './i18n';
import {listVariables, menuSignature} from './provider';
import {syncVariablesToVm, syncVmVariablesToProject} from './variables';

const registry = new WeakMap();

const defaultProvider = {
    getProject: () => getProjectState().project,
    subscribe: subscribeProject
};

// 触发控件事件帽子积木，返回启动的线程数。
const startWidgetHats = (vm, widgetId, eventType) => {
    if (!widgetId || !eventType) return 0;
    const type = eventType === 'onCheckedChanged' ? 'onValueChanged' : eventType;
    const threads = vm.runtime.startHats(WIDGET_EVENT_OPCODE, {WIDGET: String(widgetId), EVENT: String(type)});
    return threads ? threads.length : 0;
};

const startAnyHats = (vm, opcode, matchFields) => {
    if (!opcode) return 0;
    const threads = vm.runtime.startHats(opcode, matchFields || {});
    return threads ? threads.length : 0;
};

const projectIdOf = project => (project && project.meta && project.meta.id) || '';

const scalarVarSig = vm => {
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    if (!stage) return '';
    return Object.keys(stage.variables)
        .filter(id => stage.variables[id] && stage.variables[id].type === '')
        .sort()
        .map(id => `${id}:${stage.variables[id].name}`)
        .join('|');
};

// options（可选，测试或定制时注入）：{provider, bus, exposeSim, locale, dispatchPatch}
export const registerNexoraBlocks = (vm, options) => {
    if (registry.has(vm)) return vm;
    const opts = options || {};
    const manager = vm && vm.extensionManager;
    if (!manager || typeof manager._registerInternalExtension !== 'function' || !manager._loadedExtensions) {
        throw new Error('registerNexoraBlocks: unsupported scratch-vm extension manager');
    }
    if (opts.locale) setBlocksLocale(opts.locale);
    const provider = opts.provider || defaultProvider;
    const patchFn = typeof opts.dispatchPatch === 'function' ?
        opts.dispatchPatch : (opts.provider ? null : coreDispatchPatch);
    const getProject = () => provider.getProject();
    const trigger = (id, type) => startWidgetHats(vm, id, type);
    const triggerHat = (opcode, matchFields) => startAnyHats(vm, opcode, matchFields);
    const sim = createSimRuntime({vm, getProject, bus: opts.bus || bus, trigger, triggerHat});

    const ids = [];
    createExtensions({vm, getProject, sim}).forEach(ext => {
        const id = ext.getInfo().id;
        if (manager.isExtensionLoaded(id)) return;
        manager._loadedExtensions.set(id, manager._registerInternalExtension(ext));
        ids.push(id);
    });

    // 只允许已注册的 Nexora 扩展，拒绝未知扩展和外部 URL。
    manager.loadExtensionURL = url => (ids.indexOf(url) >= 0 ?
        Promise.resolve() :
        Promise.reject(new Error(`Extension not allowed: ${url}`)));
    manager.loadExtensionIdSync = url => {
        if (ids.indexOf(url) < 0) throw new Error(`Extension not allowed: ${url}`);
    };

    const refresh = () => manager.refreshBlocks();

    let syncing = false;
    let loadingProject = false;
    let lastProjectId = projectIdOf(getProject());
    let knownModelVarIds = new Set(listVariables(getProject()).map(v => v.id));
    let knownVmVarIds = new Set(knownModelVarIds);
    let vmVarSig = scalarVarSig(vm);

    const recordSyncedIds = project => {
        const modelIds = listVariables(project).map(v => v.id);
        knownModelVarIds = new Set(modelIds);
        const stage = vm.runtime.getTargetForStage();
        if (stage) {
            knownVmVarIds = new Set(
                Object.keys(stage.variables).filter(id => stage.variables[id] && stage.variables[id].type === '')
            );
        } else {
            knownVmVarIds = new Set(modelIds);
        }
        vmVarSig = scalarVarSig(vm);
    };

    const onLoaded = () => {
        loadingProject = true;
        syncing = true;
        try {
            const project = getProject();
            lastProjectId = projectIdOf(project);
            const changed = syncVariablesToVm(vm, project);
            recordSyncedIds(project);
            if (changed) vm.refreshWorkspace();
        } finally {
            syncing = false;
            loadingProject = false;
        }
    };

    // VM 侧变量变更（新建/重命名/删除）同步回项目模型并刷新下拉菜单。
    const syncFromVm = () => {
        if (syncing || loadingProject) return;
        const sig = scalarVarSig(vm);
        if (sig === vmVarSig) return;
        vmVarSig = sig;
        const project = getProject();
        if (projectIdOf(project) !== lastProjectId) return;
        syncing = true;
        try {
            if (patchFn) {
                syncVmVariablesToProject(vm, project, patchFn, knownVmVarIds);
            }
            recordSyncedIds(getProject());
        } finally {
            syncing = false;
        }
        refresh();
    };

    vm.on('targetsUpdate', syncFromVm);
    vm.on('PROJECT_CHANGED', syncFromVm);
    vm.runtime.on('PROJECT_LOADED', onLoaded);
    onLoaded();

    let signature = menuSignature(getProject());
    const unsubscribe = provider.subscribe ? provider.subscribe(() => {
        const project = getProject();
        const pid = projectIdOf(project);
        const projectSwitched = pid !== lastProjectId;
        const next = menuSignature(project);
        if (!projectSwitched && next === signature) return;
        signature = next;

        syncing = true;
        try {
            const currentModelIds = new Set(listVariables(project).map(v => v.id));
            const removedIds = [];
            knownModelVarIds.forEach(id => {
                if (!currentModelIds.has(id)) removedIds.push(id);
            });
            lastProjectId = pid;
            syncVariablesToVm(vm, project, projectSwitched ? {removeExtra: true} : {removedIds});
            recordSyncedIds(project);
        } finally {
            syncing = false;
        }
        refresh().then(() => vm.refreshWorkspace());
    }) : null;
    const unexpose = opts.exposeSim === false ? null : provideService('sim', sim);

    registry.set(vm, {
        ids,
        sim,
        trigger,
        triggerHat,
        refresh,
        syncFromVm,
        setLocale: locale => {
            const before = getBlocksLocale();
            return setBlocksLocale(locale) === before ? Promise.resolve() : refresh();
        },
        dispose: () => {
            if (unsubscribe) unsubscribe();
            if (unexpose) unexpose();
            vm.runtime.removeListener('PROJECT_LOADED', onLoaded);
            vm.removeListener('targetsUpdate', syncFromVm);
            vm.removeListener('PROJECT_CHANGED', syncFromVm);
            sim.dispose();
        }
    });
    return vm;
};

export const getNexoraBlocks = vm => registry.get(vm) || null;

export const triggerWidgetEvent = (vm, widgetId, eventType) => startWidgetHats(vm, widgetId, eventType);

// 容器挂载前已注册的扩展分类，需要补做积木定义。
export const getRegisteredCategories = vm => (vm.runtime._blockInfo || []).slice();

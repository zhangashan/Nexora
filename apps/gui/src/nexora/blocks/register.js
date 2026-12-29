// 在 VM 创建后、加载项目前调用。负责人：Nexora-图形化与代码互通工程师
// 本文件是唯一接触 scratch-vm 内部接口的地方（锁定 5.0.300）。
import {bus, getProjectState, provideService, subscribeProject} from '../core';
import {createSimRuntime} from '../sim/runtime';
import {WIDGET_EVENT_OPCODE, createExtensions} from './extensions';
import {getBlocksLocale, setBlocksLocale} from './i18n';
import {menuSignature} from './provider';
import {syncVariablesToVm} from './variables';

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

// options（可选，测试或定制时注入）：{provider, bus, exposeSim, locale}
export const registerNexoraBlocks = (vm, options) => {
    if (registry.has(vm)) return vm;
    const opts = options || {};
    const manager = vm && vm.extensionManager;
    if (!manager || typeof manager._registerInternalExtension !== 'function' || !manager._loadedExtensions) {
        throw new Error('registerNexoraBlocks: unsupported scratch-vm extension manager');
    }
    if (opts.locale) setBlocksLocale(opts.locale);
    const provider = opts.provider || defaultProvider;
    const getProject = () => provider.getProject();
    const trigger = (id, type) => startWidgetHats(vm, id, type);
    const sim = createSimRuntime({vm, getProject, bus: opts.bus || bus, trigger});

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
    const onLoaded = () => {
        if (syncVariablesToVm(vm, getProject())) vm.refreshWorkspace();
    };
    // 原生「新建变量」后刷新工具箱里变量下拉的默认值。
    let vmVarSig = '';
    const onTargets = () => {
        const stage = vm.runtime.getTargetForStage();
        const sig = stage ? Object.keys(stage.variables).join('|') : '';
        if (sig === vmVarSig) return;
        vmVarSig = sig;
        refresh();
    };
    vm.on('targetsUpdate', onTargets);
    vm.runtime.on('PROJECT_LOADED', onLoaded);
    onLoaded();

    let signature = menuSignature(getProject());
    const unsubscribe = provider.subscribe ? provider.subscribe(() => {
        const next = menuSignature(getProject());
        if (next === signature) return;
        signature = next;
        syncVariablesToVm(vm, getProject());
        refresh().then(() => vm.refreshWorkspace());
    }) : null;
    const unexpose = opts.exposeSim === false ? null : provideService('sim', sim);

    registry.set(vm, {
        ids,
        sim,
        trigger,
        refresh,
        setLocale: locale => {
            const before = getBlocksLocale();
            return setBlocksLocale(locale) === before ? Promise.resolve() : refresh();
        },
        dispose: () => {
            if (unsubscribe) unsubscribe();
            if (unexpose) unexpose();
            vm.runtime.removeListener('PROJECT_LOADED', onLoaded);
            vm.removeListener('targetsUpdate', onTargets);
            sim.dispose();
        }
    });
    return vm;
};

export const getNexoraBlocks = vm => registry.get(vm) || null;

export const triggerWidgetEvent = (vm, widgetId, eventType) => startWidgetHats(vm, widgetId, eventType);

// 容器挂载前已注册的扩展分类，需要补做积木定义。
export const getRegisteredCategories = vm => (vm.runtime._blockInfo || []).slice();

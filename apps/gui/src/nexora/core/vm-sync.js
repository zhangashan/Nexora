import {createBlankVmProject, deriveEvents} from '@nexora/contracts';
import {getProjectState, getService, installVmSync, setBlocksSnapshot} from './index';

let vm = null;
let loading = false;
let timer = null;
let pending = false;
// 载入时 VM 不认识的扩展：保留原快照，避免保存时丢失
let unregistered = [];

const clone = v => JSON.parse(JSON.stringify(v));
const stored = () => getProjectState().project.logic.blocks.vmProject;

const snapshot = () => {
    if (!vm || !vm.runtime.getTargetForStage()) return stored();
    if (unregistered.length) return stored();
    const data = JSON.parse(vm.toJSON());
    data.meta = {...data.meta, agent: 'Nexora'};
    // 运行时变量值不写回初始值
    const vars = data.targets[0].variables || {};
    getProjectState().project.logic.variables.forEach(v => {
        const init = typeof v.initialValue === 'boolean' ? Number(v.initialValue) : v.initialValue;
        if (vars[v.id]) vars[v.id] = [v.name, init];
    });
    return data;
};

const flush = () => {
    clearTimeout(timer);
    if (pending && !loading) {
        pending = false;
        setBlocksSnapshot(snapshot(), true);
    }
};

export const flushBlocks = async () => {
    const bridge = getService('vmBridge');
    if (bridge && bridge.flush) {
        const data = await bridge.flush();
        if (data) {
            clearTimeout(timer);
            pending = false;
            setBlocksSnapshot(data, false);
        }
        return;
    }
    flush();
};

const prepare = vmProject => {
    const data = clone(vmProject);
    const blank = createBlankVmProject().targets[0];
    const stage = data.targets[0];
    data.targets = [stage];
    stage.costumes = blank.costumes;
    stage.currentCostume = 0;
    stage.sounds = [];
    stage.blocks = stage.blocks || {};
    // 变量以模型为准
    const vars = getProjectState().project.logic.variables;
    stage.variables = stage.variables || {};
    vars.forEach(v => {
        const value = typeof v.initialValue === 'boolean' ? Number(v.initialValue) : v.initialValue;
        stage.variables[v.id] = [v.name, value];
    });
    unregistered = (data.extensions || []).filter(id => !vm.extensionManager.isExtensionLoaded(id));
    data.extensions = (data.extensions || []).filter(id => unregistered.indexOf(id) < 0);
    return data;
};

// 返回 VM 未注册的扩展列表
export const loadBlocks = async vmProject => {
    if (!vm) return [];
    clearTimeout(timer);
    pending = false;
    loading = true;
    try {
        const bridge = getService('vmBridge');
        if (bridge && bridge.load) {
            unregistered = [];
            await bridge.load(clone(vmProject));
        } else {
            await vm.loadProject(JSON.stringify(prepare(vmProject)));
        }
        const stage = vm.runtime.getTargetForStage();
        if (stage && !vm.editingTarget) vm.setEditingTarget(stage.id);
    } finally {
        setTimeout(() => {
            loading = false;
        }, 0);
    }
    return unregistered;
};

// 启动时把当前项目载入 VM（不依赖上游的项目拉取状态机）
let initialLoad = null;
export const ensureBlocksLoaded = () => {
    if (!vm) return Promise.resolve([]);
    if (vm.runtime.getTargetForStage()) return Promise.resolve(unregistered);
    if (!initialLoad) {
        const done = () => {
            initialLoad = null;
        };
        initialLoad = loadBlocks(stored());
        initialLoad.then(done, done);
    }
    return initialLoad;
};

const onChanged = () => {
    if (loading || getService('vmBridge')) return;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(flush, 300);
};

export const attachVm = instance => {
    if (vm === instance) return;
    if (vm) vm.removeListener('PROJECT_CHANGED', onChanged);
    vm = instance;
    vm.on('PROJECT_CHANGED', onChanged);
};

installVmSync({
    pull: project => {
        flush();
        const data = snapshot();
        return {
            ...project,
            logic: {
                ...project.logic,
                blocks: {format: 'scratch3', vmProject: data},
                events: deriveEvents(data, project.logic.ir)
            }
        };
    },
    push: (prev, next) => {
        const data = next.logic.blocks.vmProject;
        setBlocksSnapshot(data, false);
        loadBlocks(data).catch(() => {});
    }
});

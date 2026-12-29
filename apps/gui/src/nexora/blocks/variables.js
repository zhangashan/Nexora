// 变量桥（P2 双向同步）：ProjectVariable.id 直接作为 VM 舞台变量 ID。
import {toSafeCSymbol} from '@nexora/core-model';
import {listVariables} from './provider';

export const toVmValue = v => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

export const fromVmValue = (def, v) => {
    if (!def) return v;
    if (def.type === 'bool') return v === true || v === 'true' || (Number(v) || 0) !== 0;
    if (def.type === 'int32' || def.type === 'float32') return Number(v) || 0;
    return String(v);
};

// 为变量名生成不冲突的合法 C 符号（妥善处理中文等非 ASCII 名称）。
export const makeUniqueCSymbol = (name, existingSymbols) => {
    const used = new Set(existingSymbols || []);
    const raw = String(name || '').trim();
    let base = toSafeCSymbol(raw, 'nx_var');
    if (base === 'nx_var_0' && raw && /[^A-Za-z0-9_]/.test(raw)) {
        // 对纯中文/非 ASCII 名称生成稳定短哈希，避免多个中文变量碰撞到 nx_var_0
        let h = 2166136261;
        for (let i = 0; i < raw.length; i += 1) {
            h ^= raw.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        base = `nx_var_${(h >>> 0).toString(36).slice(0, 6)}`;
    }
    if (!used.has(base)) return base;
    let idx = 1;
    while (used.has(`${base}_${idx}`)) idx += 1;
    return `${base}_${idx}`;
};

export const inferVariableType = value => {
    if (typeof value === 'boolean') return 'bool';
    if (typeof value === 'number' && Number.isFinite(value)) return 'float32';
    if (typeof value === 'string' && value.trim() !== '' && !Number.isFinite(Number(value))) return 'string';
    return 'float32';
};

export const buildProjectVariableFromVm = (vmVar, existingVariables) => {
    const type = inferVariableType(vmVar.value);
    let initialValue = 0;
    if (type === 'bool') initialValue = Boolean(vmVar.value);
    else if (type === 'string') initialValue = String(vmVar.value);
    else initialValue = Number(vmVar.value) || 0;

    const existingSymbols = (existingVariables || []).map(v => v.cSymbol).filter(Boolean);
    return {
        id: vmVar.id,
        name: vmVar.name,
        cSymbol: makeUniqueCSymbol(vmVar.name, existingSymbols),
        type,
        scope: 'global',
        initialValue,
        persistent: false,
        debugWatch: true
    };
};

// 以模型为准补齐/改名/删除 VM 侧标量变量。返回是否有变化。
export const syncVariablesToVm = (vm, project, options) => {
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    if (!stage) return false;
    const opts = options || {};
    const defs = listVariables(project);
    const modelIds = new Set(defs.map(d => d.id));
    let changed = false;

    defs.forEach(def => {
        const existing = stage.lookupVariableById(def.id);
        if (!existing) {
            stage.createVariable(def.id, def.name, '');
            const created = stage.lookupVariableById(def.id);
            if (created) created.value = toVmValue(def.initialValue);
            changed = true;
        } else if (existing.name !== def.name) {
            stage.renameVariable(def.id, def.name);
            changed = true;
        }
    });

    if (opts.removeExtra || opts.removedIds) {
        const removeSet = opts.removedIds ? new Set(opts.removedIds) : null;
        Object.keys(stage.variables).forEach(id => {
            const v = stage.variables[id];
            if (!v || v.type !== '') return;
            if (!modelIds.has(id) && (opts.removeExtra || (removeSet && removeSet.has(id)))) {
                stage.deleteVariable(id);
                changed = true;
            }
        });
    }
    return changed;
};

// 把 VM 舞台中新建、重命名、删除的标量变量同步回 project.logic.variables。
export const syncVmVariablesToProject = (vm, project, dispatchPatch, knownVmVarIds) => {
    if (!dispatchPatch || !project || !project.logic) return false;
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    if (!stage) return false;

    const modelVars = listVariables(project);
    const modelById = new Map(modelVars.map(v => [v.id, v]));
    const vmScalars = Object.keys(stage.variables)
        .map(id => stage.variables[id])
        .filter(v => v && v.type === '');
    const vmById = new Map(vmScalars.map(v => [v.id, v]));

    const actions = [];
    const workingVars = modelVars.slice();

    // 1. 新增或重命名
    vmScalars.forEach(vmVar => {
        const existing = modelById.get(vmVar.id);
        if (!existing) {
            const created = buildProjectVariableFromVm(vmVar, workingVars);
            workingVars.push(created);
            actions.push({type: 'logic.add_variable', variable: created});
        } else if (existing.name !== vmVar.name) {
            actions.push({
                type: 'logic.update_variable',
                variableId: existing.id,
                patch: {name: vmVar.name}
            });
        }
    });

    // 2. 删除：仅删除此前已知已同步到 VM 的变量，避免项目切换窗口误删
    if (knownVmVarIds) {
        modelVars.forEach(modelVar => {
            if (knownVmVarIds.has(modelVar.id) && !vmById.has(modelVar.id)) {
                actions.push({type: 'logic.remove_variable', variableId: modelVar.id});
            }
        });
    }

    if (!actions.length) return false;
    const res = dispatchPatch({title: '同步积木变量', source: 'user', actions});
    return Boolean(res && res.applied);
};

// 把仅存在于 VM 的标量变量也列入下拉（兜底）。
export const withVmVariables = (vm, project) => {
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    if (!stage || !project || !project.logic) return project;
    const known = listVariables(project);
    const extra = Object.keys(stage.variables)
        .map(id => stage.variables[id])
        .filter(v => v.type === '' && !known.some(d => d.id === v.id))
        .map(v => ({id: v.id, name: v.name}));
    if (!extra.length) return project;
    return Object.assign({}, project, {logic: Object.assign({}, project.logic, {variables: known.concat(extra)})});
};

export const readVariable = (vm, project, id) => {
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    const v = stage && stage.lookupVariableById(id);
    const def = listVariables(project).find(d => d.id === id);
    if (v) return v.value;
    return def ? toVmValue(def.initialValue) : 0;
};

export const writeVariable = (vm, project, id, value) => {
    const stage = vm && vm.runtime && vm.runtime.getTargetForStage();
    if (!stage) return false;
    if (!stage.lookupVariableById(id)) syncVariablesToVm(vm, project);
    return Boolean(vm.setVariableValue(stage.id, id, toVmValue(value)));
};

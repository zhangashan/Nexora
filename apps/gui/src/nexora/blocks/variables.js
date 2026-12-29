// 变量桥（P1 最小实现）：ProjectVariable.id 直接作为 VM 舞台变量 ID。
import {listVariables} from './provider';

export const toVmValue = v => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

export const fromVmValue = (def, v) => {
    if (!def) return v;
    if (def.type === 'bool') return v === true || v === 'true' || (Number(v) || 0) !== 0;
    if (def.type === 'int32' || def.type === 'float32') return Number(v) || 0;
    return String(v);
};

// 以模型为准补齐/改名 VM 侧变量；不删除 VM 中多出的变量。返回是否有变化。
export const syncVariablesToVm = (vm, project) => {
    const stage = vm.runtime.getTargetForStage();
    if (!stage) return false;
    let changed = false;
    listVariables(project).forEach(def => {
        const existing = stage.lookupVariableById(def.id);
        if (!existing) {
            stage.createVariable(def.id, def.name, '');
            stage.lookupVariableById(def.id).value = toVmValue(def.initialValue);
            changed = true;
        } else if (existing.name !== def.name) {
            stage.renameVariable(def.id, def.name);
            changed = true;
        }
    });
    return changed;
};

// P1 尚未接管「新建变量」：把仅存在于 VM 的标量变量也列入下拉。
export const withVmVariables = (vm, project) => {
    const stage = vm.runtime.getTargetForStage();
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
    const stage = vm.runtime.getTargetForStage();
    const v = stage && stage.lookupVariableById(id);
    const def = listVariables(project).find(d => d.id === id);
    if (v) return v.value;
    return def ? toVmValue(def.initialValue) : 0;
};

export const writeVariable = (vm, project, id, value) => {
    const stage = vm.runtime.getTargetForStage();
    if (!stage) return false;
    if (!stage.lookupVariableById(id)) syncVariablesToVm(vm, project);
    return Boolean(vm.setVariableValue(stage.id, id, toVmValue(value)));
};

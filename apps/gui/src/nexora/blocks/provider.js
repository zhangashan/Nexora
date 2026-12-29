// 动态下拉的数据来源。默认读取 core 的 ProjectStore，也可注入自定义 provider。
// provider 形状：{getProject(): NexoraProjectV2, subscribe?(fn): unsubscribe}
export const EMPTY_VALUE = '__none__';

export const listWidgets = project => {
    const pages = (project && project.ui && project.ui.pages) || [];
    const out = [];
    pages.forEach(page => (page.widgets || []).forEach(w => out.push({widget: w, page})));
    return out;
};

export const findWidget = (project, id) => {
    const hit = listWidgets(project).find(x => x.widget.id === id);
    return hit ? hit.widget : null;
};

export const listVariables = project => (project && project.logic && project.logic.variables) || [];

const hw = (project, key) => (project && project.hardware && project.hardware[key]) || [];

const inFilter = (arg, value) => !arg.filter || arg.filter.indexOf(value) >= 0;

// 返回 [{text, value}]，value 为稳定 ID。
export const collectItems = (project, arg) => {
    switch (arg.kind) {
    case 'widget': {
        const multi = ((project && project.ui && project.ui.pages) || []).length > 1;
        return listWidgets(project)
            .filter(x => inFilter(arg, x.widget.type))
            .map(x => ({text: multi ? `${x.page.name} / ${x.widget.name}` : x.widget.name, value: x.widget.id}));
    }
    case 'page':
        return ((project && project.ui && project.ui.pages) || []).map(p => ({text: p.name, value: p.id}));
    case 'pin':
        return hw(project, 'pins')
            .filter(p => p.ownerKind !== 'display' && p.ownerKind !== 'bus' && inFilter(arg, p.mode))
            .map(p => ({text: `GPIO${p.gpio} ${p.label || ''}`.trim(), value: p.id}));
    case 'peripheral':
        return hw(project, 'peripherals')
            .filter(p => inFilter(arg, String(p.kind)))
            .map(p => ({text: p.name, value: p.id}));
    case 'bus':
        return hw(project, 'buses').filter(b => inFilter(arg, b.kind))
            .map(b => ({text: b.name, value: b.id}));
    case 'variable':
        return listVariables(project).map(v => ({text: v.name, value: v.id}));
    case 'asset':
        return ((project && project.assets && project.assets.entries) || [])
            .map(a => ({text: a.name || a.id, value: a.id}));
    default:
        return [];
    }
};

// 用于判断菜单内容是否变化。
export const menuSignature = project => JSON.stringify([
    listWidgets(project).map(x => [x.page.id, x.page.name, x.widget.id, x.widget.name, x.widget.type]),
    ((project && project.ui && project.ui.pages) || []).map(p => [p.id, p.name]),
    hw(project, 'pins').map(p => [p.id, p.gpio, p.label, p.mode, p.ownerKind]),
    hw(project, 'peripherals').map(p => [p.id, p.name, p.kind]),
    hw(project, 'buses').map(b => [b.id, b.name, b.kind]),
    listVariables(project).map(v => [v.id, v.name, v.type]),
    ((project && project.assets && project.assets.entries) || []).map(a => [a.id, a.name, a.kind])
]);

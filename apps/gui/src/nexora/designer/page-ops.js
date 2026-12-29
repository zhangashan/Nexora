// 屏幕设计器的纯逻辑：生成符合契约的补丁动作（ModelActionV2），不直接修改项目状态。

export const P1_WIDGET_TYPES = ['label', 'button', 'rect', 'bar'];

const WIDGET_DEFAULTS = {
    label: {
        name: '文本',
        width: 120,
        height: 28,
        style: {textColor: '#F8FAFC', fontSize: 16, textAlign: 'left'},
        props: {text: '文本标签'}
    },
    button: {
        name: '按钮',
        width: 120,
        height: 44,
        style: {
            backgroundColor: '#4C97FF',
            textColor: '#FFFFFF',
            fontSize: 16,
            fontWeight: 'bold',
            borderRadius: 8,
            textAlign: 'center'
        },
        props: {text: '按钮'}
    },
    rect: {
        name: '矩形',
        width: 100,
        height: 60,
        style: {backgroundColor: '#1E293B', borderColor: '#475569', borderWidth: 1, borderRadius: 6},
        props: {}
    },
    bar: {
        name: '进度条',
        width: 160,
        height: 12,
        style: {backgroundColor: '#22C55E', borderRadius: 6},
        props: {value: 50, min: 0, max: 100}
    }
};

let counter = 0;
export const makeId = prefix => {
    counter += 1;
    const rand = Math.random().toString(36)
        .slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rand}`.toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
};

const clone = v => JSON.parse(JSON.stringify(v));

export const sortedPages = project => (project && project.ui ? project.ui.pages : [])
    .slice()
    .sort((a, b) => (a.order || 0) - (b.order || 0));

export const findPage = (project, pageId) =>
    (project && project.ui ? project.ui.pages.find(p => p.id === pageId) : null) || null;

export const findWidget = (page, widgetId) =>
    (page ? page.widgets.find(w => w.id === widgetId) : null) || null;

const nextOrder = project => project.ui.pages.reduce((m, p) => Math.max(m, p.order || 0), -1) + 1;

const uniqueName = (project, base) => {
    const names = new Set(project.ui.pages.map(p => p.name));
    if (!names.has(base)) return base;
    let i = 2;
    while (names.has(`${base} ${i}`)) i += 1;
    return `${base} ${i}`;
};

export const screenSize = project => {
    const d = project && project.hardware && project.hardware.display;
    return {width: (d && d.width) || 240, height: (d && d.height) || 320};
};

export const buildAddPageActions = (project, name) => {
    const size = screenSize(project);
    const page = {
        id: makeId('page'),
        name: uniqueName(project, name || '页面'),
        width: size.width,
        height: size.height,
        backgroundColor: (project.ui.theme && project.ui.theme.backgroundColor) || '#0F172A',
        layoutMode: 'fixed',
        isEntryPage: project.ui.pages.length === 0,
        order: nextOrder(project),
        widgets: []
    };
    return {actions: [{type: 'ui.add_page', page}], pageId: page.id};
};

export const buildDuplicatePageActions = (project, pageId) => {
    const src = findPage(project, pageId);
    if (!src) return null;
    const page = clone(src);
    page.id = makeId('page');
    page.name = uniqueName(project, `${src.name} 副本`);
    page.isEntryPage = false;
    page.order = nextOrder(project);
    page.widgets = page.widgets.map(w => {
        const id = makeId('widget');
        return Object.assign(w, {
            id,
            pageId: page.id,
            bindings: (w.bindings || []).map(b => Object.assign({}, b, {widgetId: id}))
        });
    });
    return {actions: [{type: 'ui.add_page', page}], pageId: page.id};
};

export const buildDeletePageActions = (project, pageId) => {
    if (!findPage(project, pageId) || project.ui.pages.length <= 1) return null;
    const ordered = sortedPages(project);
    const idx = ordered.findIndex(p => p.id === pageId);
    const neighbor = ordered[idx + 1] || ordered[idx - 1];
    return {actions: [{type: 'ui.remove_page', pageId}], pageId: neighbor ? neighbor.id : null};
};

const isLightColor = hex => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return true;
    const n = parseInt(m[1], 16);
    const lum = (0.299 * (n >> 16)) + (0.587 * ((n >> 8) & 255)) + (0.114 * (n & 255));
    return lum > 150;
};

export const createWidget = (type, page) => {
    const def = WIDGET_DEFAULTS[type];
    if (!def) throw new Error(`不支持的控件类型 ${type}`);
    // 依次向下排布，避免新控件互相遮挡；放不下时回到顶部继续
    const widgets = page.widgets || [];
    const gap = 12;
    let y = 16;
    if (widgets.length) {
        const bottom = widgets.reduce((m, w) => Math.max(m, (w.y || 0) + (w.height || 0)), 0);
        y = bottom + gap;
        if (y + def.height > page.height - 8) y = 16 + ((widgets.length % 5) * 8);
    }
    const x = Math.max(0, Math.round((page.width - def.width) / 2));
    y = Math.max(0, Math.min(page.height - def.height, y));
    const zIndex = (page.widgets || []).reduce((m, w) => Math.max(m, w.zIndex || 0), 0) + 1;
    const widget = {
        id: makeId('widget'),
        pageId: page.id,
        name: def.name,
        type,
        x,
        y,
        width: def.width,
        height: def.height,
        zIndex,
        visible: true,
        locked: false,
        disabled: false,
        style: clone(def.style),
        props: clone(def.props),
        bindings: [],
        assetRefs: []
    };
    // 浅色页面背景上，文本默认使用深色字，避免看不见
    if (type === 'label' && isLightColor(page.backgroundColor)) widget.style.textColor = '#1E293B';
    return widget;
};

export const buildAddWidgetActions = (page, type) => {
    const widget = createWidget(type, page);
    return {actions: [{type: 'ui.add_widget', pageId: page.id, widget}], widgetId: widget.id};
};

export const clampPosition = (widget, x, y, page) => ({
    x: Math.round(Math.max(0, Math.min(page.width - widget.width, x))),
    y: Math.round(Math.max(0, Math.min(page.height - widget.height, y)))
});

export const buildMoveWidgetActions = (widget, x, y, page) => {
    const pos = clampPosition(widget, x, y, page);
    if (pos.x === widget.x && pos.y === widget.y) return [];
    return [{type: 'ui.update_widget', widgetId: widget.id, patch: pos}];
};

/**
 * 将属性面板的字段修改拆分为 style / props / 几何补丁。
 * @param {object} widget 控件
 * @param {string} field 字段名
 * @param {*} value 新值
 * @returns {Array} 补丁动作
 */
export const buildUpdateWidgetActions = (widget, field, value) => {
    const geometry = ['x', 'y', 'width', 'height'];
    const styleFields = ['backgroundColor', 'textColor', 'fontSize', 'borderRadius', 'borderColor', 'borderWidth'];
    const propFields = ['text', 'value', 'min', 'max'];
    if (field === 'name') {
        return [{type: 'ui.update_widget', widgetId: widget.id, patch: {name: String(value)}}];
    }
    if (geometry.indexOf(field) >= 0) {
        const n = Number(value);
        if (!isFinite(n)) return [];
        const v = (field === 'width' || field === 'height') ? Math.max(1, Math.round(n)) : Math.round(n);
        return [{type: 'ui.update_widget', widgetId: widget.id, patch: {[field]: v}}];
    }
    if (styleFields.indexOf(field) >= 0) {
        const v = (field === 'fontSize' || field === 'borderRadius' || field === 'borderWidth') ? Number(value) : value;
        if (typeof v === 'number' && !isFinite(v)) return [];
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {style: Object.assign({}, widget.style, {[field]: v})}
        }];
    }
    if (propFields.indexOf(field) >= 0) {
        let v = value;
        if (field !== 'text') {
            v = Number(value);
            if (!isFinite(v)) return [];
        }
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {props: Object.assign({}, widget.props, {[field]: v})}
        }];
    }
    return [];
};

export const buildRemoveWidgetActions = widgetId => [{type: 'ui.remove_widget', widgetId}];

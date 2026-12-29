// 屏幕设计器的纯逻辑：生成符合契约的补丁动作（ModelActionV2），不直接修改项目状态。

export const P1_WIDGET_TYPES = ['label', 'button', 'rect', 'bar'];

export const COMMON_WIDGET_TYPES = [
    'label',
    'button',
    'rect',
    'bar',
    'led',
    'slider',
    'switch',
    'gauge',
    'image',
    'chart'
];

export const WIDGET_DEFAULTS = {
    label: {
        name: '文本',
        width: 120,
        height: 28,
        style: {textColor: '#F8FAFC', fontSize: 16, textAlign: 'left', backgroundColor: ''},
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
        props: {text: '按钮', navigatePageId: ''}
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
        props: {value: 50, min: 0, max: 100, trackColor: '#334155'}
    },
    led: {
        name: '指示灯',
        width: 24,
        height: 24,
        style: {backgroundColor: '#22C55E', borderRadius: 999},
        props: {on: true, onColor: '#22C55E', offColor: '#475569'}
    },
    slider: {
        name: '滑块',
        width: 160,
        height: 24,
        style: {backgroundColor: '#334155', textColor: '#4C97FF', borderRadius: 12},
        props: {value: 50, min: 0, max: 100, step: 1}
    },
    switch: {
        name: '开关',
        width: 56,
        height: 30,
        style: {backgroundColor: '#22C55E', borderRadius: 15},
        props: {checked: false}
    },
    gauge: {
        name: '仪表盘',
        width: 120,
        height: 120,
        style: {
            backgroundColor: '#1E293B',
            textColor: '#38BDF8',
            borderColor: '#334155',
            borderWidth: 2,
            borderRadius: 60
        },
        props: {value: 45, min: 0, max: 100, startAngle: 135, endAngle: 405, unit: 'RPM'}
    },
    image: {
        name: '图片',
        width: 80,
        height: 80,
        style: {backgroundColor: '#1E293B', borderColor: '#475569', borderWidth: 1, borderRadius: 6},
        props: {src: '', assetId: null, fit: 'contain', alt: '图片'}
    },
    chart: {
        name: '图表',
        width: 180,
        height: 96,
        style: {
            backgroundColor: '#0F172A',
            textColor: '#38BDF8',
            borderColor: '#334155',
            borderWidth: 1,
            borderRadius: 6
        },
        props: {chartType: 'line', value: 50, min: 0, max: 100, pointCount: 12, data: '20,38,32,55,48,72,65,80'}
    }
};

export const BINDABLE_PROPERTIES = {
    label: ['text', 'textColor', 'backgroundColor'],
    button: ['text', 'backgroundColor', 'textColor'],
    rect: ['backgroundColor'],
    bar: ['value', 'backgroundColor'],
    led: ['on', 'backgroundColor'],
    slider: ['value'],
    switch: ['checked'],
    gauge: ['value'],
    arc: ['value'],
    image: ['src'],
    chart: ['value']
};

export const getBindableProperties = type => BINDABLE_PROPERTIES[type] || ['text', 'value'];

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
        const nextProps = Object.assign({}, w.props);
        if (nextProps.navigatePageId === src.id) {
            nextProps.navigatePageId = page.id;
        }
        return Object.assign(w, {
            id,
            pageId: page.id,
            props: nextProps,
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
    const actions = [{type: 'ui.remove_page', pageId}];
    // 清理其他页面上指向被删除页面的按钮切页配置，避免悬空引用
    ordered.forEach(p => {
        if (p.id === pageId) return;
        (p.widgets || []).forEach(w => {
            if (w.props && w.props.navigatePageId === pageId) {
                actions.push({
                    type: 'ui.update_widget',
                    widgetId: w.id,
                    patch: {props: Object.assign({}, w.props, {navigatePageId: ''})}
                });
            }
        });
    });
    return {actions, pageId: neighbor ? neighbor.id : null};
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
    const pageW = (page && page.width) || 240;
    const pageH = (page && page.height) || 320;
    // 适配小屏幕（如 128×64 OLED），避免新控件默认尺寸超出画布
    let width = Math.min(def.width, Math.max(8, pageW - 8));
    let height = Math.min(def.height, Math.max(8, pageH - 8));
    if (type === 'gauge' || type === 'led') {
        const side = Math.min(width, height);
        width = side;
        height = side;
    }
    // 依次向下排布，避免新控件互相遮挡；放不下时回到顶部继续
    const widgets = page.widgets || [];
    const gap = 12;
    let y = 16;
    if (widgets.length) {
        const bottom = widgets.reduce((m, w) => Math.max(m, (w.y || 0) + (w.height || 0)), 0);
        y = bottom + gap;
        if (y + height > pageH - 8) y = Math.min(Math.max(0, pageH - height), 8 + ((widgets.length % 5) * 8));
    }
    const x = Math.max(0, Math.round((pageW - width) / 2));
    y = Math.max(0, Math.min(Math.max(0, pageH - height), y));
    const zIndex = widgets.reduce((m, w) => Math.max(m, w.zIndex || 0), 0) + 1;
    const widget = {
        id: makeId('widget'),
        pageId: page.id,
        name: def.name,
        type,
        x,
        y,
        width,
        height,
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

export const clampPosition = (widget, x, y, page) => {
    const maxX = Math.max(0, ((page && page.width) || 240) - (widget.width || 0));
    const maxY = Math.max(0, ((page && page.height) || 320) - (widget.height || 0));
    return {
        x: Math.round(Math.max(0, Math.min(maxX, x))),
        y: Math.round(Math.max(0, Math.min(maxY, y)))
    };
};

export const buildMoveWidgetActions = (widget, x, y, page) => {
    const pos = clampPosition(widget, x, y, page);
    if (pos.x === widget.x && pos.y === widget.y) return [];
    return [{type: 'ui.update_widget', widgetId: widget.id, patch: pos}];
};

const GEOMETRY_FIELDS = ['x', 'y', 'width', 'height'];
const NUMERIC_STYLE_FIELDS = ['fontSize', 'borderRadius', 'borderWidth', 'padding'];
const STRING_STYLE_FIELDS = ['backgroundColor', 'textColor', 'borderColor', 'textAlign'];
const NUMBER_PROP_FIELDS = ['value', 'min', 'max', 'step', 'startAngle', 'endAngle', 'pointCount'];
const BOOLEAN_PROP_FIELDS = ['on', 'checked'];
const STRING_PROP_FIELDS = [
    'text',
    'navigatePageId',
    'unit',
    'src',
    'alt',
    'fit',
    'onColor',
    'offColor',
    'trackColor',
    'chartType',
    'data'
];

/**
 * 将属性面板的字段修改拆分为 style / props / 几何补丁。
 * @param {object} widget 控件
 * @param {string} field 字段名
 * @param {*} value 新值
 * @returns {Array} 补丁动作
 */
export const buildUpdateWidgetActions = (widget, field, value) => {
    if (field === 'name') {
        return [{type: 'ui.update_widget', widgetId: widget.id, patch: {name: String(value)}}];
    }
    if (GEOMETRY_FIELDS.indexOf(field) >= 0) {
        const n = Number(value);
        if (!isFinite(n)) return [];
        const v = (field === 'width' || field === 'height') ? Math.max(1, Math.round(n)) : Math.round(n);
        return [{type: 'ui.update_widget', widgetId: widget.id, patch: {[field]: v}}];
    }
    if (NUMERIC_STYLE_FIELDS.indexOf(field) >= 0) {
        const n = Number(value);
        if (!isFinite(n)) return [];
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {style: Object.assign({}, widget.style, {[field]: n})}
        }];
    }
    if (STRING_STYLE_FIELDS.indexOf(field) >= 0) {
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {style: Object.assign({}, widget.style, {[field]: String(value)})}
        }];
    }
    if (BOOLEAN_PROP_FIELDS.indexOf(field) >= 0) {
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {props: Object.assign({}, widget.props, {[field]: Boolean(value)})}
        }];
    }
    if (STRING_PROP_FIELDS.indexOf(field) >= 0) {
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {props: Object.assign({}, widget.props, {[field]: value === null ? '' : String(value)})}
        }];
    }
    if (NUMBER_PROP_FIELDS.indexOf(field) >= 0) {
        const n = Number(value);
        if (!isFinite(n)) return [];
        return [{
            type: 'ui.update_widget',
            widgetId: widget.id,
            patch: {props: Object.assign({}, widget.props, {[field]: n})}
        }];
    }
    return [];
};

/**
 * 构建变量绑定或解绑补丁动作。
 * @param {object} widget 控件
 * @param {string} property 属性名（不带 props. 前缀）
 * @param {object|null} binding 绑定配置；null 表示解除绑定
 * @returns {Array} 补丁动作
 */
export const buildSetBindingActions = (widget, property, binding) => {
    if (!widget || !property) return [];
    if (!binding) {
        return [{
            type: 'ui.set_binding',
            widgetId: widget.id,
            property,
            binding: null
        }];
    }
    const next = {
        widgetId: widget.id,
        property,
        variableId: binding.variableId,
        direction: binding.direction || 'read'
    };
    if (binding.format) next.format = String(binding.format);
    if (binding.transform) next.transform = binding.transform;
    if (typeof binding.fallback !== 'undefined') next.fallback = binding.fallback;
    return [{
        type: 'ui.set_binding',
        widgetId: widget.id,
        property,
        binding: next
    }];
};

export const buildRemoveWidgetActions = widgetId => [{type: 'ui.remove_widget', widgetId}];

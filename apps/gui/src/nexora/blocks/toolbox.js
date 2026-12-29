// 工具箱编排：去掉 Scratch 角色类分类，按固定顺序排列 Nexora 分类与保留的原生分类。
import snapshot from './catalog';

const GAP = '<sep gap="36"/>';

export const REMOVED_CATEGORIES = ['motion', 'looks', 'sound', 'sensing'];

const innerXml = xml => {
    const start = xml.indexOf('>');
    const end = xml.lastIndexOf('</category>');
    return start >= 0 && end > start ? xml.slice(start + 1, end) : '';
};

// native: {events, control, operators, variables, myBlocks}，值为分类 XML。
// categoriesXML: runtime.getBlocksXML() 的结果 [{id, xml}]。
export const composeToolbox = (native, categoriesXML, afterFirst) => {
    const byId = {};
    (categoriesXML || []).forEach(c => {
        byId[c.id] = c.xml;
    });
    const parts = [];
    const order = ['events', 'screen', 'display', 'pins', 'sensors', 'devices', 'timer', 'serial', 'bus',
        'network', 'control', 'operators', 'variables', 'functions'];
    const nativeOf = {events: 'events',
        control: 'control',
        operators: 'operators',
        variables: 'variables',
        functions: 'myBlocks'};
    order.forEach(id => {
        const cat = snapshot.categories.find(c => c.id === id);
        const ext = cat ? byId[cat.extensionId] : null;
        const body = ext ? innerXml(ext) : '';
        if (nativeOf[id]) {
            const base = native[nativeOf[id]];
            if (!base) return;
            parts.push(body ? base.replace(afterFirst[id] || '</category>', m => (
                afterFirst[id] ? `${m}${body}` : `${body}${m}`)) : base);
        } else if (body) {
            parts.push(ext.replace('</category>', `${GAP}</category>`));
        }
    });
    return `<xml style="display: none">\n${parts.join(`\n${GAP}\n`)}\n</xml>`;
};

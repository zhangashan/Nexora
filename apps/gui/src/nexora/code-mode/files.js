// 代码模式占位页的文件列表：逻辑 / user/ / generated/。
const C_TYPES = {bool: 'bool',
    int32: 'int32_t',
    float32: 'float',
    string: 'const char *',
    color: 'uint32_t',
    enum: 'int32_t'};

const cComment = s => String(s).replace(/\*\//g, '* /')
    .replace(/[\r\n]+/g, ' ');

const cInit = v => {
    if (v.type === 'bool') return v.initialValue ? 'true' : 'false';
    if (v.type === 'string') return JSON.stringify(String(v.initialValue));
    if (v.type === 'float32') {
        const n = Number(v.initialValue) || 0;
        return `${n}${Number.isInteger(n) ? '.0' : ''}f`;
    }
    if (v.type === 'color') return `0x${String(v.initialValue).replace('#', '')}`;
    if (v.type === 'enum') return String(Math.max(0, (v.enumValues || []).indexOf(v.initialValue)));
    return String(Number(v.initialValue) || 0);
};

export const buildLogicPreview = project => {
    const logic = project.logic || {};
    const out = [
        '/* Nexora logic preview (placeholder, not for compilation) */',
        '#include <stdbool.h>',
        '#include <stdint.h>',
        ''
    ];
    (logic.variables || []).forEach(v => {
        out.push(`${C_TYPES[v.type] || 'float'} ${v.cSymbol} = ${cInit(v)}; /* ${cComment(v.name)} */`);
    });
    if ((logic.variables || []).length) out.push('');
    const events = logic.events || [];
    if (!events.length) out.push('/* no event scripts */');
    events.forEach((e, i) => {
        out.push(`/* ${cComment(e.eventType)}${e.sourceId ? ` @ ${cComment(e.sourceId)}` : ''} */`);
        out.push(`void nx_script_${i + 1}(void)`);
        out.push('{');
        out.push('    /* generated in a later phase */');
        out.push('}');
        out.push('');
    });
    return out.join('\n').trim();
};

const strip = (path, prefix) => (path.indexOf(prefix) === 0 ? path.slice(prefix.length) : path);

export const buildFileGroups = project => [
    {id: 'logic', files: [{id: 'logic/nx_logic.c', name: 'nx_logic.c', content: buildLogicPreview(project)}]},
    {
        id: 'user',
        files: ((project.user && project.user.customNodes) || []).map(n => ({
            id: `user/${strip(n.filePath, 'user/')}`,
            name: strip(n.filePath, 'user/'),
            content: typeof n.content === 'string' ? n.content : null
        }))
    },
    {
        id: 'generated',
        files: ((project.generated && project.generated.files) || []).map(f => ({
            id: `generated/${strip(f.path, 'generated/')}`,
            name: strip(f.path, 'generated/'),
            content: null
        }))
    }
];

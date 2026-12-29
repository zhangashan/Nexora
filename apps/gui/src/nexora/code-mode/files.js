// 代码模式文件树：logic（可编辑并双向同步回积木） / user/（可编辑） / generated/（由 @nexora/codegen-espidf 真实生成，只读）。

const C_TYPES = {
    bool: 'bool',
    int32: 'int32_t',
    float32: 'float',
    string: 'const char *',
    color: 'uint32_t',
    enum: 'int32_t'
};

const cComment = s => String(s)
    .replace(/\*\//g, '* /')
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
    const logic = (project && project.logic) || {};
    const out = [
        '/* Nexora ESP-IDF logic preview */',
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
        out.push('    /* awaiting @nexora/codegen-espidf generation */');
        out.push('}');
        out.push('');
    });
    return out.join('\n').trim();
};

const strip = (p, prefix) => (p && p.indexOf(prefix) === 0 ? p.slice(prefix.length) : (p || ''));

const normalizeUserRelPath = raw => {
    const slash = String(raw || '').replace(/\\/g, '/');
    return strip(slash.replace(/^\/+/, ''), 'user/');
};

const sortGeneratedFiles = files => files.slice().sort((a, b) => {
    const priority = p => {
        if (p.endsWith('main/app_main.c')) return 0;
        if (p.endsWith('nexora_logic.c')) return 1;
        if (p.endsWith('nexora_ui.c')) return 2;
        if (p.endsWith('nexora_bsp.c')) return 3;
        if (p.endsWith('CMakeLists.txt')) return 4;
        if (p.endsWith('sdkconfig.defaults')) return 5;
        return 10;
    };
    const diff = priority(a.name) - priority(b.name);
    return diff === 0 ? a.name.localeCompare(b.name) : diff;
});

const DEFAULT_USER_MAIN = [
    '#include "user_hooks.h"',
    '#include "esp_log.h"',
    '',
    'static const char *TAG = "nexora_user";',
    '',
    'void nexora_user_on_boot(void) {',
    '    ESP_LOGI(TAG, "User boot hook ready");',
    '}',
    ''
].join('\n');

export const buildFileGroups = (project, generatedFiles, userDrafts, logicDraft) => {
    const hasGenArg = Array.isArray(generatedFiles);
    const hasDrafts = Boolean(userDrafts);
    const drafts = userDrafts || {};
    const customNodes = (project && project.user && project.user.customNodes) || [];

    const userFiles = customNodes
        .map(node => {
            const rel = normalizeUserRelPath(node.filePath);
            if (!rel) return null;
            const id = `user/${rel}`;
            const savedContent = typeof node.content === 'string' ? node.content : null;
            const content = Object.prototype.hasOwnProperty.call(drafts, id) ? drafts[id] : savedContent;
            if (!hasGenArg && !hasDrafts) {
                return {id, name: rel, content};
            }
            return {
                id,
                nodeId: node.id,
                relPath: rel,
                name: rel,
                editable: true,
                syncable: false,
                content: content === null ? '' : content,
                savedContent: savedContent === null ? '' : savedContent
            };
        })
        .filter(Boolean);

    if (hasGenArg && userFiles.length === 0) {
        const id = 'user/src/user_main.c';
        userFiles.push({
            id,
            nodeId: 'user_main_c',
            relPath: 'src/user_main.c',
            name: 'src/user_main.c',
            editable: true,
            syncable: false,
            content: Object.prototype.hasOwnProperty.call(drafts, id) ? drafts[id] : DEFAULT_USER_MAIN,
            savedContent: DEFAULT_USER_MAIN
        });
    }

    const genSource = hasGenArg ?
        generatedFiles :
        ((project && project.generated && project.generated.files) || []);
    const genFiles = sortGeneratedFiles(genSource.map(f => {
        const rel = strip(String(f.path || '').replace(/\\/g, '/'), 'generated/');
        return {
            id: `generated/${rel}`,
            relPath: rel,
            name: rel,
            editable: false,
            syncable: false,
            content: typeof f.content === 'string' ? f.content : null
        };
    }));

    const realLogic = genFiles.find(f => f.name.endsWith('nexora_logic.c') && typeof f.content === 'string');
    const logicSavedContent = realLogic ? realLogic.content : buildLogicPreview(project);
    const logicContent = typeof logicDraft === 'string' ? logicDraft : logicSavedContent;

    return [
        {
            id: 'logic',
            files: [{
                id: 'logic/nx_logic.c',
                name: 'nx_logic.c',
                editable: hasGenArg,
                syncable: true,
                content: logicContent,
                savedContent: logicSavedContent
            }]
        },
        {id: 'user', files: userFiles},
        {id: 'generated', files: genFiles}
    ];
};

export const pickInitialFile = groups => {
    const gen = groups.find(g => g.id === 'generated');
    if (gen && gen.files.length > 0) return gen.files[0];
    const logic = groups.find(g => g.id === 'logic');
    if (logic && logic.files.length > 0) return logic.files[0];
    const first = groups.find(g => g.files.length > 0);
    return first ? first.files[0] : null;
};

import {createBlankProject, decodeNexora, encodeNexora, NEXORA_LIMITS} from '@nexora/contracts';
import {host, hasNativeProject} from './host';
import {getProjectState, installIo, loadProjectState, markSaved} from './index';
import {flushBlocks, loadBlocks} from './vm-sync';

let handleId = null;
const setHandle = id => {
    handleId = id;
};

const safeName = name => `${String(name).replace(/[\\/:*?"<>|]/g, '_') || 'project'}.nexora`;

const apply = async (project, fileName, handle) => {
    const prev = getProjectState();
    loadProjectState(project, fileName);
    try {
        const missing = await loadBlocks(project.logic.blocks.vmProject);
        handleId = handle || null;
        return {ok: true, fileName, missingExtensions: missing};
    } catch (e) {
        loadProjectState(prev.project, prev.fileName);
        await loadBlocks(prev.project.logic.blocks.vmProject);
        throw new Error('积木数据无法载入');
    }
};

export const newProject = () => apply(createBlankProject(), null, null);

export const openProjectBytes = (bytes, fileName) => apply(decodeNexora(bytes).project, fileName, null);

const pickFile = () => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.nexora';
    input.setAttribute('data-testid', 'shell-file-input');
    input.style.display = 'none';
    const done = file => {
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(file);
    };
    input.addEventListener('change', () => done(input.files[0] || null));
    input.addEventListener('cancel', () => done(null));
    document.body.appendChild(input);
    input.click();
});

export const openProject = async recentId => {
    if (hasNativeProject) {
        const res = await host.project.open(recentId ? {recentId} : {});
        return res ? apply(res.project, res.handle.displayName, res.handle.handleId) : null;
    }
    const file = await pickFile();
    if (!file) return null;
    if (file.size > NEXORA_LIMITS.maxArchiveBytes) throw new Error('项目文件过大');
    return openProjectBytes(new Uint8Array(await file.arrayBuffer()), file.name);
};

export const listRecentProjects = () => (hasNativeProject ? host.project.listRecent() : Promise.resolve([]));

export const saveProject = async saveAs => {
    await flushBlocks();
    const {project, revision} = getProjectState();
    const data = {...project, meta: {...project.meta, updatedAt: new Date().toISOString()}};
    let fileName;
    if (hasNativeProject) {
        const handle = saveAs || !handleId ?
            await host.project.saveAs({project: data}) :
            await host.project.save({handleId, project: data});
        if (!handle) return null;
        setHandle(handle.handleId);
        fileName = handle.displayName;
    } else {
        fileName = safeName(data.meta.name);
        const url = URL.createObjectURL(new Blob([encodeNexora(data)], {type: 'application/zip'}));
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    markSaved(revision, fileName);
    return {ok: true, fileName};
};

installIo({flushBlocks});

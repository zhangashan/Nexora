/* eslint-env jest */
import {createBlankProject} from '@nexora/contracts';
import {dispatchPatch, getProjectState, loadProjectState, navigateTo, previewPatch, redo, undo} from './index';

const hat = (id, opcode, inputs) => ({
    rootId: id,
    blocks: {[id]: {opcode, next: null, parent: null, inputs: inputs || {}, fields: {}, shadow: false, topLevel: true}}
});
const patch = {
    id: 'patch_ai_1',
    title: 'AI',
    source: 'ai',
    actions: [
        {type: 'ui.update_page', pageId: 'page_main', patch: {name: 'AI 页面'}},
        {type: 'logic.insert_script', script: hat('b1', 'nxtimer_every', {MS: [1, [4, '500']]})}
    ]
};

beforeEach(() => {
    loadProjectState(createBlankProject());
    navigateTo('ai');
});

test('一次 AI 应用是一条撤销记录', () => {
    const res = dispatchPatch(patch);
    expect(res.applied).toBe(true);
    expect(res.patchId).toBe('patch_ai_1');
    expect(getProjectState().project.logic.events[0].intervalMs).toBe(500);
    expect(getProjectState().canUndo).toBe(true);
    undo();
    expect(getProjectState().project.ui.pages[0].name).toBe('页面1');
    expect(getProjectState().project.logic.events.length).toBe(0);
    expect(getProjectState().canUndo).toBe(false);
    redo();
    expect(getProjectState().project.ui.pages[0].name).toBe('AI 页面');
    expect(getProjectState().canRedo).toBe(false);
});

test('预览不改项目，可局部应用', () => {
    const before = getProjectState();
    const pre = previewPatch(before.project, patch);
    expect(pre.ok).toBe(true);
    expect(getProjectState()).toBe(before);
    const res = dispatchPatch(patch, {actionIds: [pre.diff[1].actionId], expectedRevision: before.revision});
    expect(res.appliedActionCount).toBe(1);
    expect(getProjectState().project.ui.pages[0].name).toBe('页面1');
    expect(dispatchPatch(patch, {expectedRevision: before.revision}).applied).toBe(false);
});

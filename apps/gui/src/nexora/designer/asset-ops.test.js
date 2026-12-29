/* eslint-env jest */
import {createBlankProject} from '@nexora/contracts';
import {dispatchPatch, getProjectState, loadProjectState, undo} from '../core';
import {
    MAX_AUDIO_BYTES,
    MAX_IMAGE_BYTES,
    addAssetToProject,
    buildSelectImageAssetActions,
    createAssetEntry,
    removeAssetFromProject,
    renameAssetInProject,
    resolveAssetDataUrl,
    validateAssetFile
} from './asset-ops';
import {buildAddPageActions, buildAddWidgetActions} from './page-ops';

describe('designer/asset-ops', () => {
    beforeEach(() => {
        loadProjectState(createBlankProject());
    });

    test('validateAssetFile 支持 PNG/JPG/SVG 图片与 WAV/MP3 音频，拒绝非法格式和超大文件', () => {
        expect(validateAssetFile({name: 'a.png', type: 'image/png', size: 1024})).toMatchObject({
            ok: true, kind: 'image', mimeType: 'image/png', ext: 'png'
        });
        expect(validateAssetFile({name: 'b.jpeg', type: 'image/jpeg', size: 2048})).toMatchObject({
            ok: true, kind: 'image', mimeType: 'image/jpeg', ext: 'jpg'
        });
        expect(validateAssetFile({name: 'c.svg', type: 'image/svg+xml', size: 512})).toMatchObject({
            ok: true, kind: 'image', mimeType: 'image/svg+xml', ext: 'svg'
        });
        expect(validateAssetFile({name: 'beep.wav', type: 'audio/wav', size: 4096})).toMatchObject({
            ok: true, kind: 'audio', mimeType: 'audio/wav', ext: 'wav'
        });
        expect(validateAssetFile({name: 'bgm.mp3', type: 'audio/mpeg', size: 8192})).toMatchObject({
            ok: true, kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3'
        });

        const badType = validateAssetFile({name: 'doc.pdf', type: 'application/pdf', size: 100});
        expect(badType.ok).toBe(false);
        expect(badType.error).toContain('不支持的文件格式');

        const tooBigImg = validateAssetFile({name: 'huge.png', type: 'image/png', size: MAX_IMAGE_BYTES + 1});
        expect(tooBigImg.ok).toBe(false);
        expect(tooBigImg.error).toContain('过大');

        const tooBigAudio = validateAssetFile({name: 'huge.mp3', type: 'audio/mpeg', size: MAX_AUDIO_BYTES + 1});
        expect(tooBigAudio.ok).toBe(false);
        expect(tooBigAudio.error).toContain('过大');

        const empty = validateAssetFile({name: 'zero.png', type: 'image/png', size: 0});
        expect(empty.ok).toBe(false);
    });

    test('支持导入、重命名（校验非空）、跨页面清理引用删除及撤销', () => {
        const entry = createAssetEntry({
            id: 'asset_img_logo',
            name: 'logo.png',
            kind: 'image',
            mimeType: 'image/png',
            ext: 'png',
            sizeBytes: 120,
            width: 64,
            height: 64,
            dataUrl: 'data:image/png;base64,AAAA'
        });
        expect(addAssetToProject(entry, 'AAAA').ok).toBe(true);
        expect(getProjectState().project.assets.entries.length).toBe(1);
        expect(resolveAssetDataUrl(entry, getProjectState().project.extraFiles)).toBe('data:image/png;base64,AAAA');

        // 重命名：空名称拒绝，合法名称生效
        expect(renameAssetInProject('asset_img_logo', '   ').ok).toBe(false);
        expect(renameAssetInProject('asset_img_logo', '主界面Logo').ok).toBe(true);
        expect(getProjectState().project.assets.entries[0].name).toBe('主界面Logo');

        // 在两个页面各添加一个引用该资源的 image 控件
        const addPage2 = buildAddPageActions(getProjectState().project, '第二页');
        dispatchPatch(addPage2.actions);
        const p1 = getProjectState().project.ui.pages[0];
        const p2 = getProjectState().project.ui.pages[1];
        const w1 = buildAddWidgetActions(p1, 'image');
        const w2 = buildAddWidgetActions(p2, 'image');
        dispatchPatch(w1.actions.concat(w2.actions));
        const widget1 = getProjectState().project.ui.pages[0].widgets[0];
        const widget2 = getProjectState().project.ui.pages[1].widgets[0];
        dispatchPatch(
            buildSelectImageAssetActions(widget1, 'asset_img_logo')
                .concat(buildSelectImageAssetActions(widget2, 'asset_img_logo'))
        );

        // 删除资源并自动清理跨页面引用
        const del = removeAssetFromProject('asset_img_logo');
        expect(del.ok).toBe(true);
        expect(del.cleanedWidgets).toBe(2);
        expect(getProjectState().project.assets.entries.length).toBe(0);
        expect(getProjectState().project.ui.pages[0].widgets[0].props.assetId).toBeNull();
        expect(getProjectState().project.ui.pages[0].widgets[0].assetRefs).toEqual([]);
        expect(getProjectState().project.ui.pages[1].widgets[0].props.assetId).toBeNull();

        // 撤销应恢复资源与控件引用
        undo();
        expect(getProjectState().project.assets.entries.length).toBe(1);
        expect(getProjectState().project.ui.pages[0].widgets[0].props.assetId).toBe('asset_img_logo');
    });
});

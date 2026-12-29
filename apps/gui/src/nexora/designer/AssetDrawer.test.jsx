/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {createBlankProject} from '@nexora/contracts';
import {getProjectState, loadProjectState} from '../core';
import AssetDrawer from './AssetDrawer.jsx';
import {addAssetToProject, createAssetEntry} from './asset-ops';

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

describe('designer/AssetDrawer', () => {
    let origFileReader;

    beforeEach(() => {
        loadProjectState(createBlankProject());
        origFileReader = window.FileReader;
    });

    afterEach(() => {
        window.FileReader = origFileReader;
    });

    test('支持导入 PNG 图片与 WAV 音频，展示缩略图/试听与元信息，拒绝非法文件', async () => {
        window.FileReader = class {
            readAsDataURL (file) {
                const mime = file.type || 'image/png';
                this.result = `data:${mime};base64,QUFB`;
                if (this.onload) this.onload();
            }
        };

        const wrapper = mount(
            <AssetDrawer
                entries={getProjectState().project.assets.entries}
                extraFiles={getProjectState().project.extraFiles}
            />
        );
        expect(wrapper.find('[data-testid="designer-asset-empty"]').length).toBe(1);

        // 非法格式应提示错误且不写入
        const input = wrapper.find('[data-testid="designer-asset-file-input"]');
        input.simulate('change', {
            target: {files: [{name: 'bad.exe', type: 'application/x-msdownload', size: 128}]}
        });
        await flush();
        wrapper.update();
        expect(wrapper.find('[data-testid="designer-asset-error"]').text()).toContain('不支持的文件格式');
        expect(getProjectState().project.assets.entries.length).toBe(0);

        // 导入合法 PNG 和 WAV
        input.simulate('change', {
            target: {
                files: [
                    {name: 'icon.png', type: 'image/png', size: 2048},
                    {name: 'click.wav', type: 'audio/wav', size: 4096}
                ]
            }
        });
        await flush();
        wrapper.setProps({
            entries: getProjectState().project.assets.entries,
            extraFiles: getProjectState().project.extraFiles
        });
        expect(getProjectState().project.assets.entries.length).toBe(2);

        const [imgItem, audItem] = getProjectState().project.assets.entries;
        expect(wrapper.find(`[data-testid="designer-asset-thumb-${imgItem.id}"]`).length).toBe(1);
        expect(wrapper.find(`[data-testid="designer-asset-audio-${audItem.id}"]`).length).toBe(1);
        expect(wrapper.find(`[data-testid="designer-asset-meta-${imgItem.id}"]`).text()).toContain('2.0 KB');

        // 筛选仅显示音频
        wrapper.find('[data-testid="designer-asset-filter-audio"]').simulate('click');
        expect(wrapper.find(`[data-testid="designer-asset-item-${imgItem.id}"]`).length).toBe(0);
        expect(wrapper.find(`[data-testid="designer-asset-item-${audItem.id}"]`).length).toBe(1);
        wrapper.unmount();
    });

    test('支持列表内重命名与删除资源', () => {
        const entry = createAssetEntry({
            id: 'asset_img_1',
            name: 'bg.png',
            kind: 'image',
            mimeType: 'image/png',
            ext: 'png',
            sizeBytes: 1024,
            width: 240,
            height: 320,
            dataUrl: 'data:image/png;base64,AAAA'
        });
        addAssetToProject(entry, 'AAAA');

        const wrapper = mount(
            <AssetDrawer
                entries={getProjectState().project.assets.entries}
                extraFiles={getProjectState().project.extraFiles}
            />
        );
        expect(wrapper.find('[data-testid="designer-asset-meta-asset_img_1"]').text()).toContain('240×320');

        const renameInput = wrapper.find('[data-testid="designer-asset-rename-asset_img_1"]');
        renameInput.simulate('change', {target: {value: '新背景图'}});
        renameInput.simulate('blur');
        expect(getProjectState().project.assets.entries[0].name).toBe('新背景图');

        wrapper.find('[data-testid="designer-asset-delete-asset_img_1"]').simulate('click');
        expect(getProjectState().project.assets.entries.length).toBe(0);
        wrapper.unmount();
    });
});

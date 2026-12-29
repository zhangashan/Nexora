/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {createBlankProject} from '@nexora/contracts';
import {getProjectState, loadProjectState} from '../core';
import ScreenDesigner from './ScreenDesigner.jsx';
import {addAssetToProject, createAssetEntry} from './asset-ops';
import {COMMON_WIDGET_TYPES} from './page-ops';

const makeProjectWithVars = () => {
    const p = createBlankProject();
    p.logic.variables = [
        {
            id: 'var_speed',
            name: '电机转速',
            cSymbol: 'g_speed',
            type: 'int32',
            scope: 'global',
            initialValue: 1200,
            persistent: false,
            debugWatch: true
        },
        {
            id: 'var_run',
            name: '运行状态',
            cSymbol: 'g_run',
            type: 'bool',
            scope: 'global',
            initialValue: false,
            persistent: false,
            debugWatch: true
        }
    ];
    return p;
};

describe('designer/ScreenDesigner', () => {
    beforeEach(() => {
        loadProjectState(createBlankProject());
    });

    test('工具栏提供 10 类常用控件按钮并可全部添加到画布', () => {
        const wrapper = mount(<ScreenDesigner />);
        COMMON_WIDGET_TYPES.forEach(type => {
            const btn = wrapper.find(`[data-testid="designer-add-${type}"]`);
            expect(btn.length).toBe(1);
            btn.simulate('click');
        });
        const page = getProjectState().project.ui.pages[0];
        expect(page.widgets.map(w => w.type)).toEqual(COMMON_WIDGET_TYPES);
        wrapper.unmount();
    });

    test('无项目变量时变量绑定区块显示友好空状态提示', () => {
        const wrapper = mount(<ScreenDesigner />);
        wrapper.find('[data-testid="designer-add-label"]').simulate('click');
        expect(wrapper.find('[data-testid="designer-binding-empty"]').length).toBe(1);
        wrapper.unmount();
    });

    test('属性面板支持添加变量绑定、修改 format 与解绑', () => {
        loadProjectState(makeProjectWithVars());
        const wrapper = mount(<ScreenDesigner />);
        wrapper.find('[data-testid="designer-add-label"]').simulate('click');

        wrapper.find('[data-testid="designer-binding-new-prop"]').simulate('change', {target: {value: 'text'}});
        wrapper.find('[data-testid="designer-binding-new-var"]').simulate('change', {target: {value: 'var_speed'}});
        wrapper.find('[data-testid="designer-binding-new-dir"]').simulate('change', {target: {value: 'read'}});
        wrapper.find('[data-testid="designer-binding-new-format"]').simulate('change', {
            target: {value: '{value} RPM'}
        });
        wrapper.find('[data-testid="designer-binding-add"]').simulate('click');

        let widget = getProjectState().project.ui.pages[0].widgets[0];
        expect(widget.bindings.length).toBe(1);
        expect(widget.bindings[0]).toMatchObject({
            property: 'text',
            variableId: 'var_speed',
            direction: 'read',
            format: '{value} RPM'
        });

        // 修改方向与 format
        wrapper.find('[data-testid="designer-binding-dir-text"]').simulate('change', {target: {value: 'two_way'}});
        const fmtInput = wrapper.find('[data-testid="designer-binding-format-text"]');
        fmtInput.simulate('change', {target: {value: '%.0f RPM'}});
        fmtInput.simulate('blur');

        widget = getProjectState().project.ui.pages[0].widgets[0];
        expect(widget.bindings[0].direction).toBe('two_way');
        expect(widget.bindings[0].format).toBe('%.0f RPM');

        // 解绑
        wrapper.find('[data-testid="designer-binding-remove-text"]').simulate('click');
        widget = getProjectState().project.ui.pages[0].widgets[0];
        expect(widget.bindings.length).toBe(0);
        wrapper.unmount();
    });

    test('按钮属性面板支持配置点击切换页面', () => {
        const wrapper = mount(<ScreenDesigner />);
        // 先新增第二页
        wrapper.find('[data-testid="designer-page-add"]').simulate('click');
        const pages = getProjectState().project.ui.pages;
        expect(pages.length).toBe(2);
        const targetPageId = pages[0].id;

        wrapper.find('[data-testid="designer-add-button"]').simulate('click');
        wrapper.find('[data-testid="designer-prop-navigate-page"]').simulate('change', {
            target: {value: targetPageId}
        });

        const currentPage = getProjectState().project.ui.pages[1];
        expect(currentPage.widgets[0].props.navigatePageId).toBe(targetPageId);
        wrapper.unmount();
    });

    test('支持展开资源抽屉并在属性面板为图片控件选择已导入图片资源', () => {
        const entry = createAssetEntry({
            id: 'asset_img_hero',
            name: 'hero.png',
            kind: 'image',
            mimeType: 'image/png',
            ext: 'png',
            sizeBytes: 512,
            dataUrl: 'data:image/png;base64,AAAA'
        });
        addAssetToProject(entry, 'AAAA');

        const wrapper = mount(<ScreenDesigner />);
        expect(wrapper.find('[data-testid="designer-asset-drawer"]').length).toBe(0);
        wrapper.find('[data-testid="designer-assets-toggle"]').simulate('click');
        expect(wrapper.find('[data-testid="designer-asset-drawer"]').length).toBe(1);

        wrapper.find('[data-testid="designer-add-image"]').simulate('click');
        wrapper.find('[data-testid="designer-prop-asset-id"]').simulate('change', {
            target: {value: 'asset_img_hero'}
        });

        const imgWidget = getProjectState().project.ui.pages[0].widgets[0];
        expect(imgWidget.props.assetId).toBe('asset_img_hero');
        expect(imgWidget.assetRefs).toEqual(['asset_img_hero']);
        expect(wrapper.find('[data-testid="designer-canvas-area"] img').prop('src')).toBe('data:image/png;base64,AAAA');
        wrapper.unmount();
    });
});

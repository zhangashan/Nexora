/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import ScreenRenderer, {formatBindingValue, resolveProp} from './ScreenRenderer.jsx';
import {createBlankProject} from '@nexora/contracts';
import {loadProjectState} from '../core';
import {addAssetToProject, createAssetEntry, removeAssetFromProject} from '../designer/asset-ops';
import {COMMON_WIDGET_TYPES, createWidget} from '../designer/page-ops';

describe('screen-render/ScreenRenderer', () => {
    test('formatBindingValue 支持 {value} 与 printf 风格且不抛异常', () => {
        expect(formatBindingValue(42, '{value}%')).toBe('42%');
        expect(formatBindingValue(3.14159, '%.1f')).toBe('3.1');
        expect(formatBindingValue(12.8, '%d RPM')).toBe('13 RPM');
        expect(formatBindingValue('OK', '状态:%s')).toBe('状态:OK');
        expect(formatBindingValue(10, '')).toBe(10);
    });

    test('resolveProp 尊重绑定 direction 与优先级（绑定 > widgetOverrides > props）', () => {
        const widget = {
            id: 'w1',
            type: 'label',
            props: {text: '初始'},
            bindings: [{
                widgetId: 'w1',
                property: 'text',
                variableId: 'v1',
                direction: 'read',
                format: '{value}℃'
            }]
        };
        expect(resolveProp(widget, 'text', {v1: 25}, {w1: {text: '覆盖'}})).toBe('25℃');

        const writeOnly = Object.assign({}, widget, {
            bindings: [{widgetId: 'w1', property: 'text', variableId: 'v1', direction: 'write'}]
        });
        expect(resolveProp(writeOnly, 'text', {v1: 99}, {w1: {text: '覆盖'}})).toBe('覆盖');
        expect(resolveProp(writeOnly, 'text', {v1: 99}, null)).toBe('初始');
    });

    test('完整渲染全部 10 类常用控件', () => {
        const page = {id: 'page_main', width: 240, height: 320, backgroundColor: '#0F172A', widgets: []};
        COMMON_WIDGET_TYPES.forEach((type, i) => {
            const w = createWidget(type, page);
            w.id = `w_${type}_${i}`;
            page.widgets.push(w);
        });
        const wrapper = mount(
            <ScreenRenderer
                mode="design"
                page={page}
                scale={1}
            />
        );
        COMMON_WIDGET_TYPES.forEach((type, i) => {
            const node = wrapper.find(`[data-testid="screen-render-widget-w_${type}_${i}"]`);
            expect(node.length).toBe(1);
            expect(node.prop('data-widget-type')).toBe(type);
        });
        expect(wrapper.find('[data-led-on="true"]').length).toBe(1);
        expect(wrapper.find('[data-switch-checked="false"]').length).toBe(1);
        expect(wrapper.find('[data-gauge-ratio]').length).toBe(1);
        expect(wrapper.find('[data-image-placeholder="true"]').length).toBe(1);
        expect(wrapper.find('[data-chart-type="line"]').length).toBe(1);
        wrapper.unmount();
    });

    test('图片控件在提供有效 URL 时渲染 img，否则渲染占位图', () => {
        const page = {
            id: 'page_img',
            width: 240,
            height: 320,
            backgroundColor: '#0F172A',
            widgets: [{
                id: 'w_img',
                type: 'image',
                x: 10,
                y: 10,
                width: 80,
                height: 80,
                zIndex: 1,
                visible: true,
                props: {src: 'https://example.com/logo.png', alt: 'Logo', fit: 'cover'},
                style: {},
                bindings: []
            }]
        };
        const wrapper = mount(
            <ScreenRenderer
                mode="design"
                page={page}
            />
        );
        expect(wrapper.find('[data-image-placeholder="false"]').length).toBe(1);
        expect(wrapper.find('img').prop('src')).toBe('https://example.com/logo.png');
        wrapper.unmount();
    });

    test('运行态支持按钮、开关、滑块交互并忽略禁用控件', () => {
        const onWidgetEvent = jest.fn();
        const page = {
            id: 'page_run',
            width: 240,
            height: 320,
            backgroundColor: '#0F172A',
            widgets: [
                {
                    id: 'w_btn',
                    type: 'button',
                    x: 10,
                    y: 10,
                    width: 100,
                    height: 40,
                    zIndex: 1,
                    visible: true,
                    disabled: false,
                    props: {text: '下一页', navigatePageId: 'page_2'},
                    style: {},
                    bindings: []
                },
                {
                    id: 'w_sw',
                    type: 'switch',
                    x: 10,
                    y: 60,
                    width: 56,
                    height: 30,
                    zIndex: 2,
                    visible: true,
                    disabled: false,
                    props: {checked: false},
                    style: {},
                    bindings: []
                },
                {
                    id: 'w_slider',
                    type: 'slider',
                    x: 10,
                    y: 100,
                    width: 140,
                    height: 24,
                    zIndex: 3,
                    visible: true,
                    disabled: false,
                    props: {value: 20, min: 0, max: 100, step: 5},
                    style: {},
                    bindings: []
                },
                {
                    id: 'w_disabled',
                    type: 'button',
                    x: 10,
                    y: 150,
                    width: 100,
                    height: 40,
                    zIndex: 4,
                    visible: true,
                    disabled: true,
                    props: {text: '禁用'},
                    style: {},
                    bindings: []
                }
            ]
        };
        const wrapper = mount(
            <ScreenRenderer
                mode="run"
                page={page}
                onWidgetEvent={onWidgetEvent}
            />
        );
        // 外层使用实际控件边界定位，避免全屏遮挡
        const btnWrap = wrapper.find('[data-testid="screen-render-widget-w_btn"]');
        expect(btnWrap.prop('style').left).toBe(10);
        expect(btnWrap.prop('style').width).toBe(100);

        btnWrap.simulate('click');
        expect(onWidgetEvent).toHaveBeenCalledWith('w_btn', 'onClick', void 0, {navigatePageId: 'page_2'});

        wrapper.find('[data-testid="screen-render-widget-w_sw"]').simulate('click');
        expect(onWidgetEvent).toHaveBeenCalledWith('w_sw', 'onCheckedChanged', true);

        wrapper.find('[data-testid="screen-render-slider-w_slider"]').simulate('change', {target: {value: '75'}});
        expect(onWidgetEvent).toHaveBeenCalledWith('w_slider', 'onValueChanged', 75);

        const callsBefore = onWidgetEvent.mock.calls.length;
        wrapper.find('[data-testid="screen-render-widget-w_disabled"]').simulate('click');
        expect(onWidgetEvent.mock.calls.length).toBe(callsBefore);

        wrapper.unmount();
    });

    test('支持从 ProjectStore 自动解析已导入图片资源（舞台不传 assets 也能渲染）及加载失败回退占位', () => {
        loadProjectState(createBlankProject());
        const entry = createAssetEntry({
            id: 'asset_img_stage',
            name: 'stage.png',
            kind: 'image',
            mimeType: 'image/png',
            ext: 'png',
            sizeBytes: 256
        });
        addAssetToProject(entry, 'QUJD');

        const page = {
            id: 'page_stage_img',
            width: 240,
            height: 320,
            backgroundColor: '#0F172A',
            widgets: [{
                id: 'w_img_store',
                type: 'image',
                x: 10,
                y: 10,
                width: 80,
                height: 80,
                zIndex: 1,
                visible: true,
                props: {assetId: 'asset_img_stage', src: '', alt: '舞台图', fit: 'contain'},
                style: {},
                bindings: [],
                assetRefs: ['asset_img_stage']
            }]
        };

        // 不传 assets/extraFiles，模拟 NexoraStage 调用
        const wrapper = mount(
            <ScreenRenderer
                mode="run"
                page={page}
            />
        );
        expect(wrapper.find('[data-image-placeholder="false"]').length).toBe(1);
        expect(wrapper.find('img').prop('src')).toBe('data:image/png;base64,QUJD');

        // 模拟图片加载失败自动回退占位图
        wrapper.find('img').simulate('error');
        expect(wrapper.find('[data-image-placeholder="true"]').length).toBe(1);

        // 删除资源后重新渲染也回退占位图
        removeAssetFromProject('asset_img_stage');
        wrapper.setProps({page: Object.assign({}, page)});
        expect(wrapper.find('[data-image-placeholder="true"]').length).toBe(1);
        wrapper.unmount();
    });
});

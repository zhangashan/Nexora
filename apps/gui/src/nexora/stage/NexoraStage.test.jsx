/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {createBlankProject} from '@nexora/contracts';
import {getProjectState, loadProjectState, setActivePage} from '../core';
import NexoraStageMount, {resolveStageValues} from './NexoraStage.jsx';

const makeTwoPageProject = () => {
    const p = createBlankProject();
    p.logic.variables = [
        {
            id: 'var_led',
            name: '指示灯状态',
            cSymbol: 'g_led',
            type: 'bool',
            scope: 'global',
            initialValue: true,
            persistent: false,
            debugWatch: true
        }
    ];
    p.ui.pages[0].widgets = [
        {
            id: 'w_btn_go',
            pageId: 'page_main',
            name: '前往第二页',
            type: 'button',
            x: 20,
            y: 20,
            width: 120,
            height: 40,
            zIndex: 1,
            visible: true,
            locked: false,
            disabled: false,
            style: {},
            props: {text: '下一页', navigatePageId: 'page_second'},
            bindings: [],
            assetRefs: []
        },
        {
            id: 'w_led',
            pageId: 'page_main',
            name: '状态灯',
            type: 'led',
            x: 20,
            y: 80,
            width: 24,
            height: 24,
            zIndex: 2,
            visible: true,
            locked: false,
            disabled: false,
            style: {},
            props: {on: false, onColor: '#22C55E', offColor: '#475569'},
            bindings: [{widgetId: 'w_led', property: 'on', variableId: 'var_led', direction: 'read'}],
            assetRefs: []
        }
    ];
    p.ui.pages.push({
        id: 'page_second',
        name: '设置页',
        width: 240,
        height: 320,
        backgroundColor: '#1E293B',
        layoutMode: 'fixed',
        isEntryPage: false,
        order: 1,
        widgets: [{
            id: 'w_lbl_second',
            pageId: 'page_second',
            name: '标题',
            type: 'label',
            x: 10,
            y: 10,
            width: 120,
            height: 28,
            zIndex: 1,
            visible: true,
            locked: false,
            disabled: false,
            style: {},
            props: {text: '欢迎来到第二页'},
            bindings: [],
            assetRefs: []
        }]
    });
    return p;
};

describe('stage/NexoraStage', () => {
    beforeEach(() => {
        loadProjectState(makeTwoPageProject());
    });

    test('默认导出声明 acceptsRuntimeProps = true', () => {
        expect(NexoraStageMount.acceptsRuntimeProps).toBe(true);
    });

    test('resolveStageValues 空闲态回退初始值并兼容 VM 0/1 布尔转换', () => {
        const project = getProjectState().project;
        expect(resolveStageValues(project, null, null)).toEqual({var_led: true});

        const fakeVm = {
            runtime: {
                getTargetForStage: () => ({
                    variables: {var_led: {value: 0}}
                })
            }
        };
        expect(resolveStageValues(project, fakeVm, null)).toEqual({var_led: false});
        expect(resolveStageValues(project, fakeVm, {var_led: true})).toEqual({var_led: true});
    });

    test('运行态应用 widgetOverrides，点击切页按钮仅切换模拟页且停止后恢复', () => {
        const onWidgetEvent = jest.fn();
        setActivePage('page_main');
        const wrapper = mount(
            <NexoraStageMount
                values={{var_led: false}}
                widgetOverrides={{w_btn_go: {text: '运行中按钮'}}}
                onWidgetEvent={onWidgetEvent}
            />
        );
        expect(wrapper.find('[data-testid="stage-nexora-stage"]').prop('data-page-id')).toBe('page_main');
        expect(wrapper.text()).toContain('运行中按钮');
        expect(wrapper.find('[data-led-on="false"]').length).toBe(1);

        // 点击带 navigatePageId 的按钮：舞台切换到 page_second，设计器 activePageId 不变
        wrapper.find('[data-testid="screen-render-widget-w_btn_go"]').simulate('click');
        expect(wrapper.find('[data-testid="stage-nexora-stage"]').prop('data-page-id')).toBe('page_second');
        expect(wrapper.text()).toContain('欢迎来到第二页');
        expect(getProjectState().activePageId).toBe('page_main');
        expect(onWidgetEvent).toHaveBeenCalledWith('w_btn_go', 'onClick', void 0);

        // 停止模拟（onWidgetEvent 置空）后恢复设计器当前页
        wrapper.setProps({values: null, widgetOverrides: null, onWidgetEvent: null});
        expect(wrapper.find('[data-testid="stage-nexora-stage"]').prop('data-page-id')).toBe('page_main');
        wrapper.unmount();
    });
});

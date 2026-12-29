/* eslint-env jest */
import {createBlankProject, previewPatch} from '@nexora/contracts';
import {
    COMMON_WIDGET_TYPES,
    P1_WIDGET_TYPES,
    buildAddPageActions,
    buildAddWidgetActions,
    buildDeletePageActions,
    buildDuplicatePageActions,
    buildSetBindingActions,
    buildUpdateWidgetActions,
    createWidget
} from './page-ops';

describe('designer/page-ops', () => {
    test('提供 10 类常用控件并保留 P1_WIDGET_TYPES 兼容导出', () => {
        expect(P1_WIDGET_TYPES).toEqual(['label', 'button', 'rect', 'bar']);
        expect(COMMON_WIDGET_TYPES).toEqual([
            'label', 'button', 'rect', 'bar', 'led',
            'slider', 'switch', 'gauge', 'image', 'chart'
        ]);
        expect(COMMON_WIDGET_TYPES.length).toBe(10);

        const page = {id: 'page_main', width: 240, height: 320, backgroundColor: '#0F172A', widgets: []};
        COMMON_WIDGET_TYPES.forEach(type => {
            const w = createWidget(type, page);
            expect(w.type).toBe(type);
            expect(w.x).toBeGreaterThanOrEqual(0);
            expect(w.y).toBeGreaterThanOrEqual(0);
            expect(w.x + w.width).toBeLessThanOrEqual(page.width);
            expect(w.y + w.height).toBeLessThanOrEqual(page.height);
        });
    });

    test('小尺寸 OLED (128x64) 创建控件自动适配画布尺寸不越界', () => {
        const oledPage = {id: 'page_oled', width: 128, height: 64, backgroundColor: '#000000', widgets: []};
        COMMON_WIDGET_TYPES.forEach(type => {
            const w = createWidget(type, oledPage);
            expect(w.width).toBeLessThanOrEqual(oledPage.width);
            expect(w.height).toBeLessThanOrEqual(oledPage.height);
            expect(w.x + w.width).toBeLessThanOrEqual(oledPage.width);
            expect(w.y + w.height).toBeLessThanOrEqual(oledPage.height);
        });
    });

    test('buildUpdateWidgetActions 正确区分 boolean / string / number / style 字段', () => {
        const page = {id: 'page_main', width: 240, height: 320, backgroundColor: '#0F172A', widgets: []};
        const led = createWidget('led', page);
        const ledPatch = buildUpdateWidgetActions(led, 'on', false);
        expect(ledPatch[0].patch.props.on).toBe(false);
        expect(typeof ledPatch[0].patch.props.on).toBe('boolean');

        const sw = createWidget('switch', page);
        const swPatch = buildUpdateWidgetActions(sw, 'checked', true);
        expect(swPatch[0].patch.props.checked).toBe(true);

        const btn = createWidget('button', page);
        const navPatch = buildUpdateWidgetActions(btn, 'navigatePageId', 'page_2');
        expect(navPatch[0].patch.props.navigatePageId).toBe('page_2');

        const gauge = createWidget('gauge', page);
        const unitPatch = buildUpdateWidgetActions(gauge, 'unit', '°C');
        expect(unitPatch[0].patch.props.unit).toBe('°C');
        const anglePatch = buildUpdateWidgetActions(gauge, 'startAngle', '120');
        expect(anglePatch[0].patch.props.startAngle).toBe(120);

        const img = createWidget('image', page);
        const srcPatch = buildUpdateWidgetActions(img, 'src', 'https://example.com/a.png');
        expect(srcPatch[0].patch.props.src).toBe('https://example.com/a.png');
    });

    test('buildSetBindingActions 生成合法的 ui.set_binding 与解绑动作', () => {
        const widget = {id: 'widget_1', type: 'label'};
        const bindActions = buildSetBindingActions(widget, 'text', {
            variableId: 'var_temp',
            direction: 'two_way',
            format: '{value}°C'
        });
        expect(bindActions).toEqual([{
            type: 'ui.set_binding',
            widgetId: 'widget_1',
            property: 'text',
            binding: {
                widgetId: 'widget_1',
                property: 'text',
                variableId: 'var_temp',
                direction: 'two_way',
                format: '{value}°C'
            }
        }]);

        const unbindActions = buildSetBindingActions(widget, 'text', null);
        expect(unbindActions).toEqual([{
            type: 'ui.set_binding',
            widgetId: 'widget_1',
            property: 'text',
            binding: null
        }]);
    });

    test('删除页面时清理其他页面按钮的悬空切页引用', () => {
        let project = createBlankProject();
        const add2 = buildAddPageActions(project, '详情页');
        project = previewPatch(project, add2.actions).project;

        const addBtn = buildAddWidgetActions(project.ui.pages[0], 'button');
        project = previewPatch(project, addBtn.actions).project;
        const btn = project.ui.pages[0].widgets[0];
        project = previewPatch(project, buildUpdateWidgetActions(btn, 'navigatePageId', add2.pageId)).project;
        expect(project.ui.pages[0].widgets[0].props.navigatePageId).toBe(add2.pageId);

        const del = buildDeletePageActions(project, add2.pageId);
        expect(del.actions.length).toBe(2);
        const after = previewPatch(project, del.actions).project;
        expect(after.ui.pages.length).toBe(1);
        expect(after.ui.pages[0].widgets[0].props.navigatePageId).toBe('');
    });

    test('复制页面时自引用切页按钮指向新副本页面', () => {
        let project = createBlankProject();
        const page1 = project.ui.pages[0];
        const addBtn = buildAddWidgetActions(page1, 'button');
        project = previewPatch(project, addBtn.actions).project;
        const btn = project.ui.pages[0].widgets[0];
        project = previewPatch(project, buildUpdateWidgetActions(btn, 'navigatePageId', page1.id)).project;

        const dup = buildDuplicatePageActions(project, page1.id);
        const after = previewPatch(project, dup.actions).project;
        const copiedPage = after.ui.pages.find(p => p.id === dup.pageId);
        expect(copiedPage.widgets[0].props.navigatePageId).toBe(dup.pageId);
    });
});

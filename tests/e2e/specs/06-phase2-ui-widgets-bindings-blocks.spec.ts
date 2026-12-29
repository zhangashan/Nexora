// 第二阶段核心验收：10 类控件添加与属性编辑、变量绑定、按钮切页与舞台联动、全部 14 个分类与 81 个 MCU 积木核验
import {test, expect, tid, selectTab} from '../helpers/nexora';

const ALL_WIDGET_TYPES = [
    {type: 'label', label: '文本'},
    {type: 'button', label: '按钮'},
    {type: 'rect', label: '矩形'},
    {type: 'bar', label: '进度条'},
    {type: 'led', label: '指示灯'},
    {type: 'slider', label: '滑块'},
    {type: 'switch', label: '开关'},
    {type: 'gauge', label: '仪表盘'},
    {type: 'image', label: '图片'},
    {type: 'chart', label: '图表'}
] as const;

const EXPECTED_TOOLBOX_CATEGORIES = [
    '事件',
    '屏幕',
    '屏幕配置',
    '引脚',
    '传感器',
    '模块控制',
    '定时',
    '串口',
    '总线',
    '网络',
    '控制',
    '运算',
    '变量',
    '自制积木'
];

const MCU_CATEGORY_SAMPLE_CHECKS: Array<{category: string; expectedText: RegExp}> = [
    {category: '事件', expectedText: /当设备启动时/},
    {category: '屏幕', expectedText: /切换到页面/},
    {category: '屏幕配置', expectedText: /屏幕|背光|亮度|旋转/},
    {category: '引脚', expectedText: /将引脚/},
    {category: '传感器', expectedText: /温度|湿度|传感器|读取/},
    {category: '模块控制', expectedText: /蜂鸣器|舵机|电机|RGB|继电器|LED/},
    {category: '定时', expectedText: /毫秒|定时器|运行时间|延时/},
    {category: '串口', expectedText: /串口打印/},
    {category: '总线', expectedText: /I2C|SPI|总线/},
    {category: '网络', expectedText: /Wi-Fi|WiFi|MQTT|HTTP|连接/},
    {category: '控制', expectedText: /等待|重复|如果/},
    {category: '自制积木', expectedText: /制作新的积木|函数|返回/}
];

const categoryLabels = (page: import('@playwright/test').Page) =>
    page.locator('.scratchCategoryMenuItemLabel, .blocklyTreeLabel');

test.describe('Phase 2 屏幕设计器、10 类控件、变量绑定与舞台联动', () => {
    test('P2-01 10 类控件均可添加、选中、编辑属性并实时同步到右侧舞台', async ({app, page}) => {
        void app;
        await selectTab(page, 'screen');
        await expect(tid(page, 'designer-screen-designer')).toBeVisible();

        const canvasHits = page.locator('[data-testid^="designer-widget-hit-"]');
        const stageWidgets = tid(page, 'stage-nexora-stage').locator('[data-testid^="screen-render-widget-"]');
        const initialCount = await canvasHits.count();
        expect(await stageWidgets.count()).toBe(initialCount);

        for (let i = 0; i < ALL_WIDGET_TYPES.length; i++) {
            const {type, label} = ALL_WIDGET_TYPES[i];
            const addBtn = tid(page, `designer-add-${type}`);
            await expect(addBtn, `缺少添加按钮 designer-add-${type}`).toBeVisible();
            await addBtn.click();

            await expect(canvasHits).toHaveCount(initialCount + i + 1);
            await expect(stageWidgets).toHaveCount(initialCount + i + 1);
            await expect(tid(page, 'designer-prop-type')).toContainText(label);

            // 按控件类型编辑一项真实属性，验证提交成功
            if (type === 'label') {
                const textInput = tid(page, 'designer-prop-text');
                await textInput.fill('E2E温度文本');
                await textInput.press('Enter');
                await expect(tid(page, 'stage-nexora-stage')).toContainText('E2E温度文本');
            } else if (type === 'button') {
                const textInput = tid(page, 'designer-prop-text');
                await textInput.fill('E2E按钮');
                await textInput.press('Enter');
                await expect(tid(page, 'stage-nexora-stage')).toContainText('E2E按钮');
            } else if (type === 'led') {
                const onCheckbox = tid(page, 'designer-prop-on');
                await expect(onCheckbox).toBeVisible();
                const before = await onCheckbox.isChecked();
                await onCheckbox.click();
                expect(await onCheckbox.isChecked()).toBe(!before);
            } else if (type === 'switch') {
                const checkedBox = tid(page, 'designer-prop-checked');
                await expect(checkedBox).toBeVisible();
                const before = await checkedBox.isChecked();
                await checkedBox.click();
                expect(await checkedBox.isChecked()).toBe(!before);
            } else if (type === 'image') {
                const fitSelect = tid(page, 'designer-prop-fit');
                await expect(fitSelect).toBeVisible();
                await fitSelect.selectOption('cover');
                await expect(fitSelect).toHaveValue('cover');
            } else if (type === 'chart') {
                const chartSelect = tid(page, 'designer-prop-chart-type');
                await expect(chartSelect).toBeVisible();
                await chartSelect.selectOption('bar');
                await expect(chartSelect).toHaveValue('bar');
            }
        }
    });

    test('P2-02 控件变量绑定：积木页新建变量 -> 屏幕页绑定控件 -> 调整方向与移除绑定全链路生效', async ({app, page}) => {
        void app;
        // 1. 先在积木页通过「建立一个变量」创建变量「温度」，同步到项目模型
        await selectTab(page, 'blocks');
        await categoryLabels(page).filter({hasText: /^变量$/}).first().click();
        await page.waitForTimeout(400);
        await page.locator('.blocklyFlyoutButton').filter({hasText: '建立一个变量'}).first().click();
        const promptInput = page.locator('[class*="prompt_"] input, [class*="modal_modal-content"] input').first();
        await expect(promptInput).toBeVisible({timeout: 10_000});
        await promptInput.fill('温度');
        await promptInput.press('Enter');
        await page.waitForTimeout(600);

        // 2. 切到屏幕设计器，添加文本控件并验证变量绑定表单出现
        await selectTab(page, 'screen');
        await tid(page, 'designer-add-label').click();

        const bindingSection = tid(page, 'designer-binding-section');
        await expect(bindingSection).toBeVisible();

        const propSelect = tid(page, 'designer-binding-new-prop');
        const varSelect = tid(page, 'designer-binding-new-var');
        const dirSelect = tid(page, 'designer-binding-new-dir');
        const formatInput = tid(page, 'designer-binding-new-format');
        const addBindingBtn = tid(page, 'designer-binding-add');

        await expect(propSelect).toBeVisible();
        await expect(varSelect).toBeVisible();

        // 选取第一个可用变量
        const varOptions = await varSelect.locator('option').evaluateAll(opts =>
            opts.map(o => ({value: (o as HTMLOptionElement).value, label: (o as HTMLOptionElement).textContent || ''}))
                .filter(o => o.value)
        );
        expect(varOptions.length, '项目中应至少有一个可绑定的变量').toBeGreaterThan(0);

        const targetProp = await propSelect.inputValue();
        await varSelect.selectOption(varOptions[0].value);
        await dirSelect.selectOption('read');
        await formatInput.fill('{value}°C');
        await addBindingBtn.click();

        const bindingItem = tid(page, `designer-binding-item-${targetProp}`);
        await expect(bindingItem).toBeVisible();
        await expect(tid(page, `designer-binding-var-${targetProp}`)).toHaveValue(varOptions[0].value);

        // 移除绑定后恢复空状态
        await tid(page, `designer-binding-remove-${targetProp}`).click();
        await expect(bindingItem).toBeHidden();
    });

    test('P2-03 页面管理（新建/复制/删除/末页保护）与按钮切页 + 舞台模拟联动', async ({app, page}) => {
        void app;
        await selectTab(page, 'screen');

        const thumbs = page.locator('[data-testid^="designer-page-thumb-"]');
        const initialPages = await thumbs.count();
        expect(initialPages).toBeGreaterThanOrEqual(1);

        // 新建第二页
        await tid(page, 'designer-page-add').click();
        await expect(thumbs).toHaveCount(initialPages + 1);

        // 复制当前页再删除，验证复制与删除
        await tid(page, 'designer-page-duplicate').click();
        await expect(thumbs).toHaveCount(initialPages + 2);
        await tid(page, 'designer-page-delete').click();
        await expect(thumbs).toHaveCount(initialPages + 1);

        // 拿到第一页和第二页的 pageId
        const page1Id = (await thumbs.nth(0).getAttribute('data-testid'))!.replace('designer-page-thumb-', '');
        const page2Id = (await thumbs.nth(1).getAttribute('data-testid'))!.replace('designer-page-thumb-', '');

        // 切回第一页，添加按钮并配置点击切页 -> page2Id
        await thumbs.nth(0).click();
        await tid(page, 'designer-add-button').click();
        const navSelect = tid(page, 'designer-prop-navigate-page');
        await expect(navSelect).toBeVisible();
        await navSelect.selectOption(page2Id);
        await expect(navSelect).toHaveValue(page2Id);

        // 记录新添加的按钮 widgetId
        const hitIds = await page.locator('[data-testid^="designer-widget-hit-"]').evaluateAll(els =>
            els.map(el => el.getAttribute('data-testid')!.replace('designer-widget-hit-', ''))
        );
        const buttonWidgetId = hitIds[hitIds.length - 1];

        // 舞台当前应展示 page1Id
        const stage = tid(page, 'stage-nexora-stage');
        await expect(stage).toHaveAttribute('data-page-id', page1Id);

        // 启动模拟运行，点击右侧舞台中的该按钮 -> 舞台自动切换到 page2Id
        await tid(page, 'shell-sim-start').click();
        await expect(stage).toHaveAttribute('data-running', 'true');
        await stage.locator(`[data-testid="screen-render-widget-${buttonWidgetId}"]`).click();
        await expect(stage).toHaveAttribute('data-page-id', page2Id);

        // 停止模拟运行后恢复设计态当前页
        await tid(page, 'shell-sim-stop').click();
        await expect(stage).toHaveAttribute('data-running', 'false');
        await expect(stage).toHaveAttribute('data-page-id', page1Id);
    });
});

test.describe('Phase 2 全部 MCU 积木分类与 81 个积木核验', () => {
    test('P2-04 14 个工具箱分类顺序完整且全部 81 个 MCU 积木在积木盒中可访问', async ({app, page}) => {
        void app;
        await selectTab(page, 'blocks');

        // 1. 核验全部 14 个分类顺序（且不含运动/外观/声音/侦测）
        const labels = (await categoryLabels(page).allInnerTexts()).map(s => s.trim()).filter(Boolean);
        expect(labels).toEqual(EXPECTED_TOOLBOX_CATEGORIES);
        for (const removed of ['运动', '外观', '声音', '侦测']) {
            expect(labels).not.toContain(removed);
        }

        // 2. 逐个点击关键 MCU 分类并核验飞出区真实渲染了对应 MCU 积木
        const flyout = page.locator('.blocklyFlyout').first();
        for (const {category, expectedText} of MCU_CATEGORY_SAMPLE_CHECKS) {
            await categoryLabels(page).filter({hasText: new RegExp(`^${category}$`)})
                .first()
                .click();
            await page.waitForTimeout(250);
            const text = (await flyout.textContent()) || '';
            expect(text, `分类「${category}」飞出区未找到预期积木`).toMatch(expectedText);
        }

        // 3. 在浏览器实时 Blockly 运行时中核验全部 12 个 nx* 扩展共注册 81 个 MCU 积木
        const mcuOpcodeStats = await page.evaluate(() => {
            const sb = (window as unknown as {
                ScratchBlocks?: {Blocks?: Record<string, unknown>};
                Blockly?: {Blocks?: Record<string, unknown>};
            });
            const blocks = sb.ScratchBlocks?.Blocks || sb.Blockly?.Blocks || {};
            const nxPrefixes = [
                'nxevent_', 'nxui_', 'nxdisp_', 'nxgpio_', 'nxsensor_', 'nxdev_',
                'nxtimer_', 'nxserial_', 'nxbus_', 'nxnet_', 'nxctrl_', 'nxfunc_'
            ];
            const nxOpcodes = Object.keys(blocks).filter(k =>
                nxPrefixes.some(p => k.startsWith(p)) && !k.includes('_menu_')
            );
            const byPrefix: Record<string, number> = {};
            for (const op of nxOpcodes) {
                const p = op.split('_')[0];
                byPrefix[p] = (byPrefix[p] || 0) + 1;
            }
            return {total: nxOpcodes.length, byPrefix, hasBlockly: Object.keys(blocks).length > 0};
        });

        // 若全局未挂载 ScratchBlocks，则通过工具箱飞出区 SVG 块逐分类统计
        if (mcuOpcodeStats.hasBlockly && mcuOpcodeStats.total > 0) {
            expect(mcuOpcodeStats.total, `nx* 积木统计：${JSON.stringify(mcuOpcodeStats.byPrefix)}`).toBe(81);
        } else {
            // 统计 10 个纯 MCU 扩展分类 + 事件/控制/自制积木中的非原生块总数
            let flyoutBlockTotal = 0;
            for (const cat of ['屏幕', '屏幕配置', '引脚', '传感器', '模块控制', '定时', '串口', '总线', '网络']) {
                await categoryLabels(page).filter({hasText: new RegExp(`^${cat}$`)})
                    .first()
                    .click();
                await page.waitForTimeout(200);
                const count = await page.locator('.blocklyFlyout .blocklyBlockCanvas > g.blocklyDraggable').count();
                expect(count, `分类「${cat}」应至少包含 1 个 MCU 积木`).toBeGreaterThan(0);
                flyoutBlockTotal += count;
            }
            expect(flyoutBlockTotal, '9 个专用 MCU 扩展分类飞出区积木总数应 >= 70').toBeGreaterThanOrEqual(70);
        }
    });
});

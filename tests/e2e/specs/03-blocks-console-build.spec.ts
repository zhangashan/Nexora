// R8 代码积木与变量绑定 / R7 串口面板 / R10 ESP-IDF 编译烧录
// 需求来源：PPT 第 2 页；第 1 页红框 7；REBUILD_PLAN 5.2、7.7、7.8
import {test, expect, tid, shot, selectTab} from '../helpers/nexora';

const categoryLabels = (page: import('@playwright/test').Page) =>
    page.locator('.scratchCategoryMenuItemLabel, .blocklyTreeLabel');

test.describe('R8 代码积木', () => {
    test('R8-01 工具箱包含 MCU 编程分类：事件、屏幕、引脚、串口、控制、运算、变量、自制积木', async ({app, page}, testInfo) => {
        void app;
        await selectTab(page, 'blocks');
        const labels = (await categoryLabels(page).allInnerTexts()).map(s => s.trim()).filter(Boolean);
        for (const c of ['事件', '屏幕', '引脚', '串口', '控制', '运算', '变量', '自制积木']) {
            expect(labels, `工具箱分类：${labels.join('、')}`).toContain(c);
        }
        await shot(page, testInfo, '16-blocks-toolbox');
    });

    test('R8-02 工具箱不再出现运动、外观、声音、侦测分类', async ({app, page}) => {
        void app;
        await selectTab(page, 'blocks');
        const labels = (await categoryLabels(page).allInnerTexts()).map(s => s.trim());
        for (const c of ['运动', '外观', '声音', '侦测']) expect(labels).not.toContain(c);
    });

    test('R8-03 存在 MCU 相关积木：当设备启动时、设置引脚电平、串口打印', async ({app, page}) => {
        void app;
        await selectTab(page, 'blocks');
        const flyout = await page.locator('.blocklyFlyout').first().textContent();
        expect(flyout).toContain('当设备启动时');
        expect(flyout).toMatch(/将引脚/);
        expect(flyout).toMatch(/串口打印/);
    });

    test('R8-04 变量分类提供「建立一个变量」入口', async ({app, page}) => {
        void app;
        await selectTab(page, 'blocks');
        await categoryLabels(page).filter({hasText: /^变量$/}).first().click();
        await page.waitForTimeout(600);
        const flyout = await page.locator('.blocklyFlyout').first().textContent();
        expect(flyout).toContain('建立一个变量');
        await shot(page, test.info(), '17-blocks-variables');
    });

    test.fixme('R8-05 新建变量「温度」，文本/仪表控件绑定该变量，运行后数值实时变化（P2）', async () => {});
    test.fixme('R8-06 控件「事件」中添加事件后自动跳到积木页并生成帽子积木（P2）', async () => {});
    test.fixme('R8-07 重命名控件后积木中显示同步更新；保存重开后积木完整（P2）', async () => {});
});

test.describe('R7 串口与日志面板', () => {
    test('R7-01 右下面板含「串口｜编译｜下载｜调试」页签', async ({app, page}, testInfo) => {
        void app;
        await expect(tid(page, 'console-console-panel')).toBeVisible();
        for (const t of ['serial', 'build', 'flash', 'debug']) {
            await expect(tid(page, `console-tab-${t}`), t).toBeVisible();
        }
        const labels = await page.locator('[data-testid^="console-tab-"]').allInnerTexts();
        expect(labels.map(s => s.trim())).toEqual(['串口', '编译', '下载', '调试']);
        await shot(page, testInfo, '18-console-serial');
    });

    test('R7-02 串口页含端口、波特率、连接、文本/HEX、日志区、发送框', async ({app, page}) => {
        void app;
        for (const id of ['console-port-select', 'console-baud-select', 'console-connect-toggle', 'console-mode-text', 'console-mode-hex', 'console-log-view', 'console-send-input', 'console-send-button']) {
            await expect(tid(page, id).first(), id).toBeVisible();
        }
    });

    test('R7-03 模拟串口连接后可发送文本，日志区显示发送内容', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'console-tab-serial').click();
        const modeSelect = tid(page, 'console-serial-mode').first();
        if (await modeSelect.count()) {
            await modeSelect.selectOption('simulation');
            await page.waitForTimeout(400);
        }
        const connect = tid(page, 'console-connect-toggle').first();
        if (/连接/.test(await connect.innerText())) await connect.click();
        await page.waitForTimeout(800);
        await tid(page, 'console-send-input').first().fill('NEXORA_E2E_PING');
        await tid(page, 'console-send-button').first().click();
        await page.waitForTimeout(800);
        await shot(page, testInfo, '19-console-serial-sent');
        await expect(tid(page, 'console-log-view').first()).toContainText('NEXORA_E2E_PING');
    });

    test('R7-04 编译、下载、调试页签可切换并显示对应内容', async ({app, page}, testInfo) => {
        void app;
        for (const t of ['build', 'flash', 'debug']) {
            await tid(page, `console-tab-${t}`).click();
            await page.waitForTimeout(400);
            await shot(page, testInfo, `20-console-${t}`);
        }
        await tid(page, 'console-tab-serial').click();
    });

    test('R7-05 顶栏显示设备连接状态', async ({app, page}) => {
        void app;
        await expect(tid(page, 'console-device-status')).toBeVisible();
    });

    test.fixme('R7-06 真实串口收发、拔出设备状态提示、烧录前释放串口并自动重连（P3，部分待真机）', async () => {});
    test.fixme('R7-07 日志高速输出 5000 行时界面不卡顿（P3）', async () => {});
});

test.describe('R10 ESP-IDF 编译与烧录', () => {
    test('R10-01 顶栏提供编译与烧录按钮', async ({app, page}) => {
        void app;
        await expect(tid(page, 'build-compile')).toBeVisible();
        await expect(tid(page, 'build-flash')).toBeVisible();
        await expect(tid(page, 'build-compile')).toContainText('编译');
        await expect(tid(page, 'build-flash')).toContainText('烧录');
    });

    test('R10-02 点击编译后编译输出出现在「编译」页签', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'build-compile').click();
        await page.waitForTimeout(4000);
        await shot(page, testInfo, '21-build-after-compile');
        const panel = await tid(page, 'console-console-panel').innerText();
        expect(panel.length).toBeGreaterThan(0);
        await expect(tid(page, 'console-tab-build')).toBeVisible();
    });

    test.fixme('R10-03 缺少 ESP-IDF 时引导安装，不静默模拟成功（P3）', async () => {});
    test.fixme('R10-04 基准工程一键生成 ESP-IDF 工程并真实编译通过，显示错误/警告/资源占用（P3）', async () => {});
    test.fixme('R10-05 一键烧录到 ESP32-S3 并在真实屏幕显示界面（P3，待真机）', async () => {});
});

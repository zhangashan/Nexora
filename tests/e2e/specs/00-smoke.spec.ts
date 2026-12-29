// 冒烟测试：应用可访问、Nexora 品牌、默认中文、主布局骨架、无致命控制台错误
// 对应用例：SMK-01 ~ SMK-05（docs/acceptance/TEST_PLAN.md）
import {test, expect, tid, shot} from '../helpers/nexora';

test.describe('冒烟', () => {
    test('SMK-01 首页可访问并渲染 Nexora 顶栏', async ({app, page}, testInfo) => {
        void app;
        await expect(tid(page, 'shell-topbar')).toBeVisible();
        await expect(tid(page, 'brand-brand-logo')).toBeVisible();
        await shot(page, testInfo, '01-main-blocks');
    });

    test('SMK-02 页面标题为 Nexora，默认语言为简体中文', async ({app, page}) => {
        void app;
        await expect(page).toHaveTitle(/Nexora/);
        const lang = await page.evaluate(() => document.documentElement.lang);
        expect(lang.toLowerCase()).toMatch(/^zh/);
        const text = await page.locator('body').innerText();
        expect(text).toContain('代码');
        expect(text).toContain('屏幕');
    });

    test('SMK-03 主布局：左侧编辑区标签、右侧舞台、右下控制台同时可见', async ({app, page}) => {
        void app;
        for (const id of ['shell-tab-ai', 'shell-tab-blocks', 'shell-tab-screen', 'shell-stage', 'stage-nexora-stage', 'console-console-panel']) {
            await expect(tid(page, id).first(), id).toBeVisible();
        }
        const stage = await tid(page, 'shell-stage').boundingBox();
        const console_ = await tid(page, 'console-console-panel').boundingBox();
        const tabs = await tid(page, 'shell-tab-blocks').boundingBox();
        expect(stage && console_ && tabs).toBeTruthy();
        // 舞台与控制台在右侧，标签栏在左侧
        expect(stage!.x).toBeGreaterThan(tabs!.x);
        expect(console_!.y).toBeGreaterThan(stage!.y);
    });

    test('SMK-04 默认打开「代码」积木页，积木工作区已挂载', async ({app, page}) => {
        void app;
        await expect(page.locator('[data-testid="shell-tab-blocks"]')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('.blocklySvg').first()).toBeVisible();
    });

    test('SMK-05 加载过程无未捕获页面异常', async ({app, page, consoleErrors}) => {
        void app;
        await page.waitForTimeout(1000);
        const fatal = consoleErrors.filter(e => e.startsWith('PAGEERROR'));
        expect(fatal, fatal.join('\n')).toEqual([]);
    });
});

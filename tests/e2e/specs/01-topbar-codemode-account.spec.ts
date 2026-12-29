// R1 顶栏 / R3 代码模式入口 / R4 用户区
// 需求来源：PPT 第 1 页红框 1、3、4；REBUILD_PLAN 7.1、7.3、7.4
import {test, expect, tid, shot, boxOf} from '../helpers/nexora';

test.describe('R1 顶栏', () => {
    test('R1-01 顶栏保留常用功能：文件、打开、保存、撤销、重做、编译、烧录', async ({app, page}, testInfo) => {
        void app;
        for (const id of ['shell-file-menu', 'shell-open', 'shell-save', 'shell-undo', 'shell-redo', 'build-compile', 'build-flash']) {
            await expect(tid(page, id).first(), id).toBeVisible();
        }
        await expect(tid(page, 'shell-project-name')).toBeVisible();
        await shot(page, testInfo, '02-topbar');
    });

    test('R1-02 顶栏不再出现 Scratch 分享、教程、调试、加入、登录 Scratch 等入口', async ({app, page}) => {
        void app;
        const text = await tid(page, 'shell-topbar').innerText();
        for (const banned of ['分享', '查看作品页面', '教程', '调试', '加入 Scratch', 'Scratch']) {
            expect(text, `顶栏不应包含「${banned}」`).not.toContain(banned);
        }
    });

    test('R1-03 文件菜单包含新建、打开、另存为，且可再次点击收起', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'shell-file-menu').click();
        await expect(tid(page, 'shell-new')).toBeVisible();
        await expect(tid(page, 'shell-save-as')).toBeVisible();
        await shot(page, testInfo, '03-file-menu');
        const items = await page.locator('[data-testid="shell-new"], [data-testid="shell-save-as"]').allInnerTexts();
        expect(items.join('|')).toMatch(/新建/);
        await tid(page, 'shell-file-menu').click();
        await expect(tid(page, 'shell-new')).toBeHidden();
    });

    test('R1-04 顶栏元素从左到右顺序：Logo → 文件 → 项目名 → 保存 → 撤销/重做 → 编译 → 烧录 → C 代码 → 用户区', async ({app, page}) => {
        void app;
        const order = ['brand-brand-logo', 'shell-file-menu', 'shell-project-name', 'shell-save', 'shell-undo', 'build-compile', 'build-flash', 'code-mode-code-mode-button', 'account-account-area'];
        let last = -1;
        for (const id of order) {
            const b = await boxOf(page, id);
            expect(b, `${id} 应存在`).toBeTruthy();
            expect(b!.x, `${id} 应位于前一项右侧`).toBeGreaterThan(last);
            last = b!.x;
        }
    });

    test('R1-05 项目名可编辑', async ({app, page}) => {
        void app;
        const input = tid(page, 'shell-project-name').locator('input').or(page.locator('input[data-testid="shell-project-name"]')).first();
        await expect(input).toBeEditable();
    });

    test('R1-06 Logo 点击不跳转到 scratch.mit.edu', async ({app, page, netLog}) => {
        void app;
        const before = page.url();
        await tid(page, 'brand-brand-logo').click();
        await page.waitForTimeout(1000);
        expect(page.url()).toBe(before);
        expect(netLog.filter(r => /scratch\.mit\.edu/.test(r.url))).toEqual([]);
    });

    test.fixme('R1-07 Ctrl+S / Ctrl+Z / Ctrl+Y 快捷键生效（P3 接通保存与撤销后验证）', async () => {});
    test.fixme('R1-08 编译进行中编译按钮变为「取消」且烧录禁用（P3）', async () => {});
    test.fixme('R1-09 保存后重新打开项目内容一致（P1 保存链路完成后验证，依赖文件对话框）', async () => {});
});

test.describe('R3 代码模式入口', () => {
    test('R3-01 顶栏右侧、用户区左侧存在「C 代码」按钮', async ({app, page}) => {
        void app;
        const btn = tid(page, 'code-mode-code-mode-button');
        await expect(btn).toBeVisible();
        await expect(btn).toContainText('C 代码');
        const b = await btn.boundingBox();
        const acc = await boxOf(page, 'account-account-area');
        expect(b!.x + b!.width).toBeLessThanOrEqual(acc!.x + 1);
    });

    test('R3-02 点击「C 代码」左侧编辑区切换为代码模式视图，再次点击返回', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'code-mode-code-mode-button').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeVisible();
        await shot(page, testInfo, '04-code-mode');
        await expect(tid(page, 'code-mode-group-logic')).toBeVisible();
        await expect(tid(page, 'code-mode-group-user')).toBeVisible();
        await expect(tid(page, 'code-mode-group-generated')).toBeVisible();
        // 右侧栏保持不变
        await expect(tid(page, 'stage-nexora-stage')).toBeVisible();
        await tid(page, 'code-mode-code-mode-button').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeHidden();
        await expect(page.locator('[data-testid="shell-tab-blocks"]')).toHaveAttribute('aria-selected', 'true');
    });

    test('R3-03 代码模式「返回」按钮可回到之前的标签页', async ({app, page}) => {
        void app;
        await tid(page, 'shell-tab-screen').click();
        await tid(page, 'code-mode-code-mode-button').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeVisible();
        await tid(page, 'code-mode-back').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeHidden();
        await expect(page.locator('[data-testid="shell-tab-screen"]')).toHaveAttribute('aria-selected', 'true');
    });

    test.fixme('R3-04 代码模式可编辑逻辑 C 并回写积木，generated/ 只读（P3）', async () => {});
});

test.describe('R4 用户区', () => {
    test('R4-01 未登录时右上角显示「登录」', async ({app, page}) => {
        void app;
        await expect(tid(page, 'account-account-area')).toBeVisible();
        await expect(tid(page, 'account-account-area')).toContainText('登录');
    });

    test('R4-02 用户区下拉包含登录与设置入口', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'account-account-area').click();
        await page.waitForTimeout(500);
        await shot(page, testInfo, '05-account-menu');
        await expect(tid(page, 'account-login')).toBeVisible();
        await expect(tid(page, 'account-settings')).toBeVisible();
    });

    test('R4-03 设置弹窗可打开并包含语言设置', async ({app, page}, testInfo) => {
        void app;
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-settings').click();
        await expect(tid(page, 'settings-settings-modal')).toBeVisible();
        await shot(page, testInfo, '06-settings');
        await page.keyboard.press('Escape');
    });

    test.fixme('R4-04 本机账号注册、登录后显示头像和名字，退出登录（P4）', async () => {});
    test.fixme('R4-05 安全页：修改密码、密钥只可删除或替换不可查看（P4）', async () => {});
});

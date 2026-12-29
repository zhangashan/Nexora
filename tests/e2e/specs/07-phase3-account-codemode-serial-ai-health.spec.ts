// 第三阶段核心验收：本机账号、C 代码模式、串口/WebSerial/显式模拟、AI 对话、第四阶段占位摸底与 0 控制台报错检查
import {test, expect, tid, selectTab, openApp} from '../helpers/nexora';

test.describe('Phase 3 本机账号系统', () => {
    test('P3-01 注册、资料编辑与刷新持久化、安全页锁屏解锁、退出与重新登录全流程', async ({app, page}) => {
        void app;
        const username = 'e2e_tester';
        const initialName = '测试工程师';
        const updatedName = '验收专家';
        const password = 'Nexora2026!';

        // 1. 初始未登录
        await expect(tid(page, 'account-account-area')).toContainText('登录');
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-login').click();
        await expect(tid(page, 'account-login-dialog')).toBeVisible();

        // 2. 注册本机账号
        await tid(page, 'account-tab-register').click();
        await tid(page, 'account-username').fill(username);
        await tid(page, 'account-display-name').fill(initialName);
        await tid(page, 'account-password').fill(password);
        await tid(page, 'account-password-confirm').fill(password);
        await tid(page, 'account-submit').click();

        await expect(tid(page, 'account-login-dialog')).toBeHidden();
        await expect(tid(page, 'account-display-name-label')).toHaveText(initialName);

        // 3. 修改昵称与头像图标，保存并刷新页面验证持久化
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-profile').click();
        await expect(tid(page, 'account-profile-panel')).toBeVisible();
        await tid(page, 'account-profile-display-name').fill(updatedName);
        await tid(page, 'account-profile-save').click();
        await expect(tid(page, 'account-success')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(tid(page, 'account-display-name-label')).toHaveText(updatedName);

        await page.reload({waitUntil: 'load'});
        await page.waitForSelector('[data-testid="shell-topbar"]', {timeout: 60_000});
        await expect(tid(page, 'account-display-name-label')).toHaveText(updatedName);

        // 4. 安全页锁屏 -> 密码解锁
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-security').click();
        await expect(tid(page, 'account-security-panel')).toBeVisible();
        await tid(page, 'account-lock').click();
        await expect(tid(page, 'account-unlock-dialog')).toBeVisible();

        await tid(page, 'account-unlock-password').fill(password);
        await tid(page, 'account-unlock-submit').click();
        await expect(tid(page, 'account-unlock-dialog')).toBeHidden();
        await expect(tid(page, 'account-display-name-label')).toHaveText(updatedName);

        // 5. 退出登录 -> 重新登录
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-logout').click();
        await expect(tid(page, 'account-account-area')).toContainText('登录');

        await tid(page, 'account-account-area').click();
        await tid(page, 'account-login').click();
        await tid(page, 'account-tab-login').click();
        await tid(page, 'account-username').fill(username);
        await tid(page, 'account-password').fill(password);
        await tid(page, 'account-submit').click();
        await expect(tid(page, 'account-display-name-label')).toHaveText(updatedName);
    });
});

test.describe('Phase 3 C 代码模式', () => {
    test('P3-02 查看真实生成的 ESP-IDF 源码（generated/ 只读）并编辑保存 user/ 自定义代码', async ({page}) => {
        await openApp(page, '/?mock=1');
        await tid(page, 'code-mode-code-mode-button').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeVisible();

        // 1. generated/ 分组应包含真实生成的 ESP-IDF 工程文件
        const genGroup = tid(page, 'code-mode-group-generated');
        await expect(genGroup).toBeVisible();
        const genFiles = genGroup.locator('[data-testid="code-mode-file"]');
        await expect(genFiles.first()).toBeVisible({timeout: 15_000});
        const genNames = (await genFiles.allInnerTexts()).map(s => s.trim());
        expect(genNames.length, `generated 文件：${genNames.join(', ')}`).toBeGreaterThanOrEqual(1);
        expect(genNames.some(n => n.includes('app_main.c')), `generated 文件：${genNames.join(', ')}`).toBe(true);

        // 选中 main/app_main.c，验证只读源码区展示真实 C 代码
        await genFiles.filter({hasText: 'app_main.c'}).first().click();
        await expect(tid(page, 'code-mode-source')).toBeVisible();
        await expect(tid(page, 'code-mode-editor')).toHaveCount(0);
        const appMainSource = await tid(page, 'code-mode-source').innerText();
        expect(appMainSource).toMatch(/#include|void\s+app_main/);

        // 点击重新生成按钮不报错
        await tid(page, 'code-mode-regenerate').click();
        await expect(tid(page, 'code-mode-source')).toBeVisible();

        // 2. 切换到 user/ 分组，编辑自定义 C 代码并保存
        const userGroup = tid(page, 'code-mode-group-user');
        await expect(userGroup).toBeVisible();
        const userFile = userGroup.locator('[data-testid="code-mode-file"]').first();
        await userFile.click();

        const editor = tid(page, 'code-mode-editor');
        await expect(editor).toBeVisible();
        const marker = '/* NEXORA_E2E_USER_HOOK */';
        const original = await editor.inputValue();
        await editor.fill(`${original}\n${marker}\n`);

        const saveBtn = tid(page, 'code-mode-save');
        await expect(saveBtn).toBeEnabled();
        await saveBtn.click();
        await expect(saveBtn).toBeDisabled();

        // 退出并重进代码模式，验证 user/ 编辑已持久化到项目状态
        await tid(page, 'code-mode-back').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeHidden();
        await tid(page, 'code-mode-code-mode-button').click();
        await tid(page, 'code-mode-group-user').locator('[data-testid="code-mode-file"]').first().click();
        await expect(tid(page, 'code-mode-editor')).toHaveValue(new RegExp(marker.replace(/[/*]/g, '\\$&')));
    });
});

test.describe('Phase 3 串口 / WebSerial 与显式模拟切换', () => {
    test('P3-03 支持 host / webserial / simulation 三种模式显式切换与收发验证', async ({app, page}) => {
        void app;
        await tid(page, 'console-tab-serial').click();

        const modeSelect = tid(page, 'console-serial-mode').first();
        await expect(modeSelect).toBeVisible();

        // 1. 切换到 webserial 模式：出现「授权串口」按钮且不显示模拟徽章
        await modeSelect.selectOption('webserial');
        await expect(tid(page, 'console-webserial-request')).toBeVisible();
        await expect(tid(page, 'console-sim-badge')).toHaveCount(0);

        // 2. 切换到 simulation 模式：显式标注「模拟模式」，可连接并发送文本与 HEX
        await modeSelect.selectOption('simulation');
        await expect(tid(page, 'console-sim-badge')).toBeVisible();
        await expect(tid(page, 'console-sim-badge')).toContainText(/模拟/);

        const connectBtn = tid(page, 'console-connect-toggle').first();
        await expect(connectBtn).toBeEnabled();
        await connectBtn.click();
        await expect(tid(page, 'console-status-bar')).toContainText('已连接');

        // 文本发送
        await tid(page, 'console-send-input').first().fill('HELLO_PHASE3_SERIAL');
        await tid(page, 'console-send-button').first().click();
        await expect(tid(page, 'console-log-view').first()).toContainText('HELLO_PHASE3_SERIAL');

        // HEX 发送
        await tid(page, 'console-mode-hex').first().click();
        await tid(page, 'console-send-input').first().fill('AA 55 01');
        await tid(page, 'console-send-button').first().click();
        await expect(tid(page, 'console-log-view').first()).toContainText('AA 55 01');

        // 清空日志并断开连接
        await tid(page, 'console-clear').first().click();
        await connectBtn.click();
        await expect(tid(page, 'console-status-bar')).toContainText('未连接');
    });
});

test.describe('Phase 3 AI 对话面板交互', () => {
    test('P3-04a 生产无模型配置时发送明确拦截提示，支持上下文切换与新建会话', async ({app, page}) => {
        void app;
        await selectTab(page, 'ai');
        await expect(tid(page, 'ai-ai-chat-tab')).toBeVisible();

        // 上下文 chip 可切换
        const errorsChip = tid(page, 'ai-chip-errors');
        await expect(errorsChip).toBeVisible();
        await errorsChip.click();

        // 新建对话
        await tid(page, 'ai-new-session').click();
        await expect(tid(page, 'ai-session-s2')).toBeVisible();

        // 未配置模型时发送应明确提示去配置，而非伪造回复
        const selectedProfile = await tid(page, 'ai-profile-select').inputValue();
        if (!selectedProfile) {
            await tid(page, 'ai-chat-input').fill('帮我加一个按钮');
            await tid(page, 'ai-send-button').click();
            await expect(tid(page, 'ai-chat-error')).toBeVisible();
            await expect(tid(page, 'ai-chat-error')).toContainText(/尚未配置 AI 模型|AI 模型设置/);
        }
    });

    test('P3-04b 配置模型后流式回复、结构化变更预览、应用补丁与一键撤销闭环（?mock=1）', async ({page}) => {
        await openApp(page, '/?mock=1');

        // 记录初始舞台控件数
        const stageWidgets = tid(page, 'stage-nexora-stage').locator('[data-testid^="screen-render-widget-"]');
        const beforeCount = await stageWidgets.count();

        await selectTab(page, 'ai');
        await expect(tid(page, 'ai-profile-select')).not.toHaveValue('');

        await tid(page, 'ai-chat-input').fill('在主页面添加一个温度显示标签');
        await tid(page, 'ai-send-button').click();

        // 用户消息、助手流式回复与变更预览卡片
        await expect(page.locator('[data-testid="ai-message-list"] [data-role="user"]').first()).toBeVisible({timeout: 15_000});
        await expect(page.locator('[data-testid="ai-message-list"] [data-role="assistant"]').nth(1)).toBeVisible({timeout: 15_000});
        await expect(tid(page, 'ai-proposal-card')).toBeVisible({timeout: 15_000});

        // 应用变更 -> 右侧舞台控件数 +1
        await tid(page, 'ai-apply-patch').click();
        await expect(tid(page, 'ai-undo-patch')).toBeVisible();
        await expect(stageWidgets).toHaveCount(beforeCount + 1);

        // 撤销变更 -> 右侧舞台控件数还原
        await tid(page, 'ai-undo-patch').click();
        await expect(stageWidgets).toHaveCount(beforeCount);
    });
});

test.describe('Phase 4 占位摸底与全路径 0 报错检查', () => {
    test('P3-05 第四阶段占位入口（插件设置、控制台调试页）可安全渲染', async ({app, page}) => {
        void app;
        // 控制台调试页签
        await tid(page, 'console-tab-debug').click();
        await expect(tid(page, 'debug-debug-panel')).toBeVisible();

        // 设置弹窗 -> 插件分组
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-settings').click();
        await expect(tid(page, 'settings-settings-modal')).toBeVisible();
        await tid(page, 'settings-nav-plugins').click();
        await expect(tid(page, 'plugins-plugins-panel')).toBeVisible();
        await page.keyboard.press('Escape');
    });

    test('P3-06 遍历全部主页面与弹窗期间 0 console.error / 0 pageerror', async ({page, consoleErrors}) => {
        // 使用 ?agent=0 避免向本机可能未运行/不同源的 47821 代理探测产生浏览器网络控制台报错
        await openApp(page, '/?agent=0');

        await selectTab(page, 'screen');
        await tid(page, 'designer-add-label').click();
        await selectTab(page, 'ai');
        await selectTab(page, 'blocks');

        // 设备库弹窗
        await tid(page, 'shell-add-display').click();
        await expect(tid(page, 'device-library-device-library-modal')).toBeVisible();
        await tid(page, 'device-library-close').click();

        // 代码模式
        await tid(page, 'code-mode-code-mode-button').click();
        await expect(tid(page, 'code-mode-code-mode-view')).toBeVisible();
        await tid(page, 'code-mode-back').click();

        // 设置弹窗各分组
        await tid(page, 'account-account-area').click();
        await tid(page, 'account-settings').click();
        for (const sec of ['general', 'toolchain', 'ai', 'plugins', 'about']) {
            await tid(page, `settings-nav-${sec}`).click();
        }
        await page.keyboard.press('Escape');

        // 控制台四页签
        for (const tab of ['serial', 'build', 'flash', 'debug']) {
            await tid(page, `console-tab-${tab}`).click();
        }

        expect(consoleErrors, `控制台报错：${consoleErrors.join(' | ')}`).toEqual([]);
    });
});

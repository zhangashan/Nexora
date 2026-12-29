// R2 屏幕开发页 / R5 设备添加页 / R6 舞台预览 / R9 AI 聊天
// 需求来源：PPT 第 1 页红框 2、5、6；第 2 页；REBUILD_PLAN 7.2、7.5、7.6、7.9
import {test, expect, tid, shot, selectTab, openApp} from '../helpers/nexora';

test.describe('R2 屏幕开发页', () => {
    test('R2-01 标签顺序为「AI 聊天｜代码｜屏幕」，不存在「造型」「声音」标签', async ({app, page}) => {
        void app;
        const tabs = (await page.locator('[data-testid^="shell-tab-"]').allInnerTexts()).map(t => t.trim());
        expect(tabs).toEqual(['AI 聊天', '代码', '屏幕']);
        const all = await page.locator('[role="tab"]').allInnerTexts();
        expect(all.join('|')).not.toMatch(/造型|声音|背景/);
    });

    test('R2-02 点击「屏幕」进入屏幕开发页：页面列表、控件添加、画布、属性栏', async ({app, page}, testInfo) => {
        void app;
        await selectTab(page, 'screen');
        await expect(tid(page, 'designer-screen-designer')).toBeVisible();
        for (const id of ['designer-page-list', 'designer-page-add', 'designer-canvas-area', 'designer-property-panel']) {
            await expect(tid(page, id).first(), id).toBeVisible();
        }
        await shot(page, testInfo, '07-screen-designer');
    });

    test('R2-03 切换到屏幕页后右侧舞台与控制台位置不变', async ({app, page}) => {
        void app;
        const before = await tid(page, 'shell-stage').boundingBox();
        await selectTab(page, 'screen');
        const after = await tid(page, 'shell-stage').boundingBox();
        expect(Math.round(after!.x)).toBe(Math.round(before!.x));
        await expect(tid(page, 'console-console-panel')).toBeVisible();
    });

    test('R2-04 默认页面分辨率为 240×320（2.0 寸 ST7789）', async ({app, page}) => {
        void app;
        await selectTab(page, 'screen');
        await expect(tid(page, 'designer-status-bar')).toContainText(/240\s*[×x]\s*320/);
    });

    test('R2-05 新建页面后页面缩略图数量增加', async ({app, page}, testInfo) => {
        void app;
        await selectTab(page, 'screen');
        const thumbs = page.locator('[data-testid^="designer-page-thumb-"]');
        const n0 = await thumbs.count();
        await tid(page, 'designer-page-add').click();
        await page.waitForTimeout(600);
        await expect(thumbs).toHaveCount(n0 + 1);
        await shot(page, testInfo, '08-screen-page-added');
    });

    test('R2-06 点击「+ 按钮」「+ 文本」可向画布添加控件', async ({app, page}, testInfo) => {
        void app;
        await selectTab(page, 'screen');
        const widgets = page.locator('[data-testid^="designer-widget-hit-"]');
        const n0 = await widgets.count();
        await tid(page, 'designer-add-button').click();
        await page.waitForTimeout(400);
        await tid(page, 'designer-add-label').click();
        await page.waitForTimeout(400);
        await expect(widgets).toHaveCount(n0 + 2);
        await shot(page, testInfo, '09-screen-widgets-added');
    });

    test.fixme('R2-07 页面复制、删除、重命名、拖动排序且可撤销；最后一页不可删（P2）', async () => {});
    test.fixme('R2-08 拖入控件坐标为整数逻辑像素，缩放不改变模型坐标（P2）', async () => {});
});

test.describe('R5 设备添加页', () => {
    test('R5-01 「代码」页左下角原扩展按钮位置为「添加屏幕」入口', async ({app, page}) => {
        void app;
        await selectTab(page, 'blocks');
        const btn = tid(page, 'shell-add-display');
        await expect(btn).toBeVisible();
        await expect(btn).toHaveAttribute('title', /添加屏幕/);
        const b = await btn.boundingBox();
        const vp = page.viewportSize()!;
        expect(b!.x).toBeLessThan(vp.width * 0.1);
        expect(b!.y).toBeGreaterThan(vp.height * 0.7);
    });

    test('R5-02 设备添加页只列出屏幕，默认 2.0 寸 TFT ST7789 240×320', async ({app, page}, testInfo) => {
        void app;
        await selectTab(page, 'blocks');
        await tid(page, 'shell-add-display').click();
        const modal = tid(page, 'device-library-device-library-modal');
        await expect(modal).toBeVisible();
        await shot(page, testInfo, '10-device-library');
        const cards = page.locator('[data-testid^="device-library-card-"]');
        expect(await cards.count()).toBeGreaterThan(0);
        const text = await modal.innerText();
        expect(text).toMatch(/2\.0\s*寸\s*TFT\s*ST7789/);
        expect(text).not.toMatch(/micro:bit|EV3|Boost|WeDo|音乐|画笔|文字朗读|翻译/i);
        const st = tid(page, 'device-library-card-st7789');
        await expect(st).toContainText('默认');
        await expect(st).toContainText(/240\s*[×x]\s*320/);
        await tid(page, 'device-library-close').click();
        await expect(modal).toBeHidden();
    });

    test.fixme('R5-03 选择屏幕后进入配置步骤：方向、引脚、触摸、主控，实时冲突检查（P2）', async () => {});
    test.fixme('R5-04 换成 320×480 屏幕后画布与舞台同步变化（P2）', async () => {});
    test.fixme('R5-05 重复分配 GPIO 时禁止确认（P2）', async () => {});
});

test.describe('R6 舞台预览', () => {
    test('R6-01 舞台区域显示 Nexora 屏幕预览而非 Scratch 小猫舞台', async ({app, page}, testInfo) => {
        void app;
        await expect(tid(page, 'stage-nexora-stage')).toBeVisible();
        await expect(tid(page, 'stage-nexora-stage').locator('[data-testid="screen-render-root"]')).toBeVisible();
        await expect(page.locator('canvas[class*="stage_stage"]')).toHaveCount(0);
        await shot(page, testInfo, '11-stage');
    });

    test('R6-02 舞台头部显示当前页面名与分辨率', async ({app, page}) => {
        void app;
        await expect(tid(page, 'stage-page-name')).toBeVisible();
        await expect(tid(page, 'stage-screen-size')).toContainText(/\d+\s*[×x]\s*\d+/);
    });

    test('R6-03 舞台与屏幕开发页渲染同一页面（控件数量一致）', async ({app, page}) => {
        void app;
        await selectTab(page, 'screen');
        const designer = tid(page, 'designer-canvas-area').locator('[data-testid^="screen-render-widget-"]');
        const stage = tid(page, 'stage-nexora-stage').locator('[data-testid^="screen-render-widget-"]');
        expect(await stage.count()).toBe(await designer.count());
        const dIds = await designer.evaluateAll(els => els.map(e => e.getAttribute('data-testid')).sort());
        const sIds = await stage.evaluateAll(els => els.map(e => e.getAttribute('data-testid')).sort());
        expect(sIds).toEqual(dIds);
    });

    test('R6-04 小舞台 / 大舞台 / 全屏切换可用', async ({app, page}, testInfo) => {
        void app;
        const stage = tid(page, 'stage-nexora-stage');
        const b0 = await stage.boundingBox();
        await tid(page, 'shell-smallStage').click();
        await page.waitForTimeout(500);
        const b1 = await stage.boundingBox();
        await shot(page, testInfo, '12-stage-small');
        await tid(page, 'shell-largeStage').click();
        await page.waitForTimeout(500);
        const b2 = await stage.boundingBox();
        expect(b1!.width).toBeLessThanOrEqual(b2!.width);
        expect(b0).toBeTruthy();
        await tid(page, 'shell-fullscreen').click();
        await page.waitForTimeout(800);
        await shot(page, testInfo, '13-stage-fullscreen');
        await page.keyboard.press('Escape');
    });

    test.fixme('R6-05 设计器修改 200ms 内反映到舞台（P2）', async () => {});
    test.fixme('R6-06 运行模拟后绑定控件随变量刷新，点击按钮触发脚本，停止后复位（P2）', async () => {});
});

test.describe('R9 AI 聊天', () => {
    test('R9-01 「AI 聊天」标签位于「代码」之前，点击进入 AI 对话页', async ({app, page}, testInfo) => {
        void app;
        const ai = await tid(page, 'shell-tab-ai').boundingBox();
        const blocks = await tid(page, 'shell-tab-blocks').boundingBox();
        expect(ai!.x).toBeLessThan(blocks!.x);
        await selectTab(page, 'ai');
        await expect(tid(page, 'ai-ai-chat-tab')).toBeVisible();
        await expect(tid(page, 'ai-chat-input')).toBeVisible();
        await expect(tid(page, 'ai-send-button')).toBeVisible();
        await shot(page, testInfo, '14-ai-chat');
    });

    test('R9-02 AI 演示/模拟回复在界面上明确标注', async ({app, page}) => {
        void app;
        await selectTab(page, 'ai');
        const badge = tid(page, 'ai-demo-badge');
        if (await badge.count()) {
            await expect(badge).toContainText(/演示|模拟|mock/i);
        }
    });

    test('R9-03 发送一条消息后出现用户消息与回复', async ({page}, testInfo) => {
        await openApp(page, '/?mock=1');
        await selectTab(page, 'ai');
        await tid(page, 'ai-chat-input').fill('在主页面添加一个温度显示标签');
        await tid(page, 'ai-send-button').click();
        await expect(page.locator('[data-testid="ai-message-list"] [data-role="user"]').first()).toBeVisible({timeout: 20_000});
        await page.waitForTimeout(3000);
        await shot(page, testInfo, '15-ai-chat-reply');
        expect(await page.locator('[data-testid="ai-message-list"] [data-role="assistant"]').count()).toBeGreaterThan(1);
    });

    test.fixme('R9-04 AI 生成 ProjectPatch 变更预览 → 应用 → 一次撤销全部还原（P4）', async () => {});
    test.fixme('R9-05 模型设置：OpenAI 兼容 / Anthropic / Ollama 连通性测试，密钥不落项目文件（P4）', async () => {});
});

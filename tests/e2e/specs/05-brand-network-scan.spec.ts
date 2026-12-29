// 运行时扫描：页面可见文本中的 Scratch 品牌残留、小猫资源请求、外部网络请求
// 结果写入 tests/e2e/results/runtime-scan-<viewport>.json，供 docs/acceptance 报告引用
import {test, expect, tid, shot, selectTab, writeJson, viewportName, isExternal} from '../helpers/nexora';

const CAT_ASSET_HINTS = [
    'bcf454acf82e4504149f7ffe07081dbc', // 默认小猫造型 md5
    'cd21514d0531fdffb22204e0ec5ed84a', // 默认空白背景 md5
    'cat_logo', 'scratch-logo', 'scratch_logo'
];

test.describe('运行时品牌与网络扫描', () => {
    test('SCAN-01 遍历主要界面，可见文本不出现 Scratch 名称', async ({app, page}, testInfo) => {
        void app;
        const findings: {view: string; matches: string[]}[] = [];
        const check = async (view: string) => {
            const text = await page.locator('body').innerText();
            const title = await page.title();
            const attrs = await page.evaluate(() => [...document.querySelectorAll('[alt],[title],[aria-label],[placeholder]')]
                .flatMap(e => ['alt', 'title', 'aria-label', 'placeholder'].map(a => e.getAttribute(a) || '')).join('\n'));
            const hits = [...new Set((text + '\n' + title + '\n' + attrs).split('\n').filter(l => /scratch/i.test(l)).map(l => l.trim().slice(0, 160)))];
            findings.push({view, matches: hits});
        };
        await check('代码页');
        await selectTab(page, 'screen'); await check('屏幕页');
        await selectTab(page, 'ai'); await check('AI 聊天页');
        await selectTab(page, 'blocks');
        await tid(page, 'code-mode-code-mode-button').click(); await page.waitForTimeout(600); await check('C 代码模式');
        await tid(page, 'code-mode-code-mode-button').click(); await page.waitForTimeout(600);
        await tid(page, 'shell-add-display').click(); await page.waitForTimeout(600); await check('设备添加页');
        await tid(page, 'device-library-close').click().catch(() => {});
        await tid(page, 'account-account-area').click(); await page.waitForTimeout(400);
        await tid(page, 'account-settings').click().catch(() => {}); await page.waitForTimeout(600); await check('设置弹窗');
        await page.keyboard.press('Escape');
        writeJson('runtime-brand-' + viewportName(testInfo) + '.json', findings);
        const bad = findings.filter(f => f.matches.length);
        expect(bad, JSON.stringify(bad, null, 1)).toEqual([]);
    });

    test('SCAN-02 页面不加载 Scratch 小猫 / Logo 资源，DOM 中无小猫图像', async ({app, page, netLog}, testInfo) => {
        void app;
        await selectTab(page, 'screen');
        await selectTab(page, 'blocks');
        const catReqs = netLog.filter(r => CAT_ASSET_HINTS.some(h => r.url.includes(h)));
        const domHits = await page.evaluate(hints => {
            const urls = [...document.querySelectorAll('img, image, [style*="url("]')]
                .map(e => (e.getAttribute('src') || e.getAttribute('href') || e.getAttribute('xlink:href') || (e as HTMLElement).style.backgroundImage || ''));
            return urls.filter(u => hints.some(h => u.includes(h)) || /(^|[/_-])cat([_-][ab])?\.(svg|png)/i.test(u));
        }, CAT_ASSET_HINTS);
        writeJson('runtime-cat-' + viewportName(testInfo) + '.json', {catReqs, domHits});
        expect({catReqs: catReqs.map(r => r.url), domHits}).toEqual({catReqs: [], domHits: []});
    });

    test('SCAN-03 启动与主要操作期间不发起非 localhost 外部网络请求', async ({app, page, netLog}, testInfo) => {
        void app;
        await selectTab(page, 'screen');
        await selectTab(page, 'ai');
        await selectTab(page, 'blocks');
        await tid(page, 'shell-add-display').click();
        await page.waitForTimeout(800);
        await tid(page, 'device-library-close').click().catch(() => {});
        await tid(page, 'brand-brand-logo').click().catch(() => {});
        await page.waitForTimeout(1500);
        await shot(page, testInfo, '22-after-network-scan');
        const external = netLog.filter(r => r.external || isExternal(r.url));
        const hosts = [...new Set(external.map(r => { try { return new URL(r.url).host; } catch { return r.url; } }))];
        writeJson('runtime-network-' + viewportName(testInfo) + '.json', {
            totalRequests: netLog.length,
            externalCount: external.length,
            externalHosts: hosts,
            external,
            localSample: netLog.filter(r => !r.external).map(r => r.url).slice(0, 50)
        });
        expect(external.map(r => r.url), '外部主机：' + hosts.join(', ')).toEqual([]);
    });
});

// E2E 公共辅助：打开应用、按 data-testid 定位、固定目录截图、外部请求记录
// 负责人：Nexora-测试与集成验收工程师
import {test as base, expect, type Page, type TestInfo} from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SCREENSHOT_ROOT = path.resolve(here, '../screenshots');
export const RESULTS_ROOT = path.resolve(here, '../results');

export const tid = (page: Page, id: string) => page.locator(`[data-testid="${id}"]`);

export interface NetRecord {
    url: string;
    method: string;
    resourceType: string;
    external: boolean;
    failed?: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isExternal (url: string): boolean {
    try {
        const u = new URL(url);
        if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return false;
        if (u.protocol === 'ws:' || u.protocol === 'wss:') return !LOCAL_HOSTS.has(u.hostname);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
        return !LOCAL_HOSTS.has(u.hostname);
    } catch {
        return false;
    }
}

type Fixtures = {
    netLog: NetRecord[];
    consoleErrors: string[];
    app: Page;
};

export const test = base.extend<Fixtures>({
    netLog: async ({page}, use) => {
        const log: NetRecord[] = [];
        page.on('request', req => {
            log.push({url: req.url(), method: req.method(), resourceType: req.resourceType(), external: isExternal(req.url())});
        });
        page.on('requestfailed', req => {
            const hit = log.find(r => r.url === req.url() && !r.failed);
            if (hit) hit.failed = req.failure()?.errorText || 'failed';
        });
        await use(log);
    },
    consoleErrors: async ({page}, use) => {
        const errs: string[] = [];
        page.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
        page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 300)));
        await use(errs);
    },
    app: async ({page, netLog, consoleErrors}, use) => {
        void netLog; void consoleErrors;
        await openApp(page);
        await use(page);
    }
});

export {expect};

export async function openApp (page: Page, url = '/') {
    await page.goto(url, {waitUntil: 'load', timeout: 120_000});
    await page.waitForSelector('[data-testid="shell-topbar"]', {timeout: 120_000});
    // 等待 VM、积木工具箱与项目加载完成
    await page.waitForSelector('.blocklyToolboxDiv', {timeout: 60_000}).catch(() => {});
    await page.waitForTimeout(2500);
}

export function viewportName (testInfo: TestInfo): string {
    const vp = testInfo.project.use.viewport;
    return vp ? `${vp.width}x${vp.height}` : testInfo.project.name;
}

/** 截图保存到 tests/e2e/screenshots/<宽>x<高>/<名称>.png */
export async function shot (page: Page, testInfo: TestInfo, name: string, opts: {fullPage?: boolean} = {}) {
    const dir = path.join(SCREENSHOT_ROOT, viewportName(testInfo));
    fs.mkdirSync(dir, {recursive: true});
    const file = path.join(dir, `${name}.png`);
    await page.screenshot({path: file, fullPage: !!opts.fullPage});
    await testInfo.attach(name, {path: file, contentType: 'image/png'});
    return file;
}

export async function visibleTestIds (page: Page): Promise<string[]> {
    return page.evaluate(() => [...document.querySelectorAll('[data-testid]')]
        .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
        .map(e => e.getAttribute('data-testid') || ''));
}

export async function boxOf (page: Page, id: string) {
    const l = tid(page, id).first();
    if (!(await l.count())) return null;
    return l.boundingBox();
}

/** 关闭可能打开的文件菜单（点击菜单按钮切换） */
export async function closeFileMenuIfOpen (page: Page) {
    if (await tid(page, 'shell-new').isVisible().catch(() => false)) {
        await tid(page, 'shell-file-menu').click();
        await page.waitForTimeout(300);
    }
}

export async function selectTab (page: Page, tab: 'ai' | 'blocks' | 'screen') {
    await closeFileMenuIfOpen(page);
    await tid(page, `shell-tab-${tab}`).click();
    await page.waitForTimeout(800);
}

export function writeJson (rel: string, data: unknown) {
    const file = path.join(RESULTS_ROOT, rel);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    return file;
}

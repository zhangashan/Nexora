// Nexora Scratch 版 Playwright E2E 配置
// 负责人：Nexora-测试与集成验收工程师
// 运行：cd tests/e2e && npm test   （或在仓库根目录 npx --prefix tests/e2e playwright test -c tests/e2e/playwright.config.ts）
// 目标服务：已运行的 dev server http://localhost:8602（本配置不会启动、重启或停止它）
import {defineConfig} from '@playwright/test';
import fs from 'node:fs';

const chromePath = process.env.NEXORA_CHROME || '/usr/bin/google-chrome';

export default defineConfig({
    testDir: './specs',
    outputDir: './test-results',
    timeout: 90_000,
    expect: {timeout: 15_000},
    fullyParallel: false,
    workers: 1,
    retries: 0,
    forbidOnly: !!process.env.CI,
    reporter: [
        ['list'],
        ['json', {outputFile: './results/e2e-results.json'}],
        ['html', {outputFolder: './playwright-report', open: 'never'}]
    ],
    use: {
        baseURL: process.env.NEXORA_BASE_URL || 'http://localhost:8602',
        headless: true,
        locale: 'zh-CN',
        browserName: 'chromium',
        launchOptions: {
            executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
            args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader']
        },
        screenshot: 'off',
        trace: 'retain-on-failure',
        acceptDownloads: true
    },
    projects: [
        {name: '1440x900', use: {viewport: {width: 1440, height: 900}}},
        {name: '1280x720', use: {viewport: {width: 1280, height: 720}}}
    ]
});

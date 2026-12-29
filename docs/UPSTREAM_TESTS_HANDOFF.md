# 需测试工程师改写的上游测试

以下测试文件保留未删，在 `apps/gui/package.json` 的 `jest.testPathIgnorePatterns` 中跳过。改写后从该列表移除。

| 路径（apps/gui 下） | 原因 |
| --- | --- |
| `test/unit/util/detect-locale.test.js` | 默认语言固定为 zh-cn，不再跟随浏览器语言 |
| `test/unit/components/menu-bar.test.jsx` | 上游菜单栏已替换为 `nexora/shell/TopBar.jsx` |
| `test/unit/util/vm-manager-hoc.test.jsx` | 已移除 AudioEngine，断言 `attachAudioEngine` 被调用 |
| `test/integration/*.test.js`（16 个） | 基于 selenium，依赖已移除的角色、造型、声音、教程、菜单等界面 |
| `test/smoke/browser.test.js` | 基于 selenium 的上游冒烟测试 |

`@nexora/*` 别名与 ESM 转换已写入 `apps/gui/package.json`，`npm run test:unit` 同时运行 `src/nexora/**/*.test.*`。

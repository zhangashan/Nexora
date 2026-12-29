# apps/desktop

**负责人：Nexora-桌面打包与工具链工程师**（桌面壳原负责人：Nexora-架构与项目模型工程师）

## 开发与本地运行

- 开发：先在根目录 `pnpm dev`，再 `pnpm --filter @nexora/desktop dev`（加载 http://localhost:8602 ）。
- 生产：先 `pnpm build`，再 `pnpm --filter @nexora/desktop start`（通过 `app://nexora/` 加载 `apps/gui/build`）。
- 冒烟：`NEXORA_SMOKE=1 xvfb-run -a pnpm --filter @nexora/desktop start`。
- `legacy/security.ts` 为旧版参考代码，不参与编译。
- `pnpm build:desktop`（根目录）只调用 `node build.mjs`，用 esbuild 把主进程与 preload 打包到 `lib/*.cjs`，**不会**生成安装包。

打包后的界面资源目录：主进程通过 `src/packaging-config.ts` 的 `resolveGuiRoot` 解析。未打包时读取 `apps/gui/build`；打包后读取 `process.resourcesPath/gui-build`（若不存在则回退到旧的 `resources/gui`）。可用环境变量 `NEXORA_GUI_ROOT` 覆盖。

## Windows 打包（NSIS 安装包 + 便携包）

配置文件：`apps/desktop/electron-builder.json`。

| 配置 | 值 |
| --- | --- |
| appId / productName | `io.nexora.desktop` / `Nexora` |
| 输出目录 | `apps/desktop/release` |
| asar | 开启；`serialport`、`@serialport/**`、`node-gyp-build`、`debug`、`ms` 与所有 `*.node` 解包到 `app.asar.unpacked` |
| 目标 | Windows x64：`nsis`（可选安装目录、桌面与开始菜单快捷方式、中文/英文界面）与 `portable` |
| 图标 | `assets/icon.ico`（16/32/48/64/128/256），源图 `assets/icon.png`；可用 `python apps/desktop/tools/make-icons.py` 重新生成 |
| 额外资源 | `apps/gui/build` → `resources/gui-build`；`scripts/windows` → `resources/scripts/windows`；`toolchain.lock.json` → `resources/toolchain.lock.json` |

产物名称：

- 安装包：`Nexora-<version>-win-x64-setup.exe`
- 便携包：`Nexora-<version>-win-x64-portable.exe`

### 打包步骤（在 Windows x64 上执行）

```powershell
# 1. 仓库根目录：安装依赖并构建 GUI 静态资源
pnpm install
pnpm build

# 2. 安装 electron-builder（未写入仓库锁文件，可全局安装）
npm install -g electron-builder

# 3. 生成安装包与便携包
pnpm --filter @nexora/desktop dist:win
# 或分别生成：
pnpm --filter @nexora/desktop dist:win:nsis
pnpm --filter @nexora/desktop dist:win:portable
# 只生成未打包目录 release\win-unpacked，便于检查内容
pnpm --filter @nexora/desktop pack:win:dir
```

`tools/run-electron-builder.mjs` 会先检查 `apps/gui/build/index.html`、`lib/main.cjs` 与 `assets/icon.ico` 是否存在，再依次查找本地 `node_modules/.bin`、PATH 中的 `electron-builder`，最后回退到 `npx --yes electron-builder@26`。也可以用 `NEXORA_ELECTRON_BUILDER` 指定可执行文件路径。

在 Linux 上交叉打包 Windows 目标需要 wine（用于写入图标与生成 NSIS）。发布前应在 Windows 上实际打包、安装并运行验证。

### serialport 原生模块说明

- `serialport@13` 的原生部分在 `@serialport/bindings-cpp`，它通过 `node-gyp-build` 加载 `prebuilds/<platform>-<arch>/` 下的预编译 `.node`，其中已包含 `win32-x64`，并且是 N-API 模块，不依赖 Electron ABI，因此配置中设置 `npmRebuild: false`，避免打包时重新编译。
- 原生 `.node` 文件不能从 asar 内部加载，所以 `asarUnpack` 会把 `serialport`、`@serialport/**`、`node-gyp-build` 和 `**/*.node` 解包。打包后请确认 `resources/app.asar.unpacked/node_modules/@serialport/bindings-cpp/prebuilds/win32-x64/` 存在。
- 若在 Windows 上遇到 `No native build was found`，在 `apps/desktop` 执行 `npx electron-rebuild -f -w @serialport/bindings-cpp` 后重新打包（需要 Visual Studio Build Tools）。
- 主进程 bundle 把 `serialport` 标记为 external，运行时从 `node_modules` 加载；工作区包 `@nexora/*` 已被 esbuild 打进 `lib/main.cjs`，打包时排除在外。
- pnpm 使用符号链接布局，electron-builder 会解析这些链接；若遇到依赖收集问题，可用 `npx asar list release/win-unpacked/resources/app.asar` 检查内容。

## Windows 工具链与真机验收脚本

脚本位于仓库 `scripts/windows/`，打包后位于 `resources/scripts/windows/`：

```powershell
# 检测 ESP-IDF v5.5.7 / esptool，输出 JSON
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -Pretty
# 检测并写入 %USERPROFILE%\.nexora\toolchain.json
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -WriteConfig

# 一键引导安装（-DryRun 演练；-Mode installer|git；-Mirror cn|official）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-espidf.ps1 -DryRun

# 真机验收（ESP32-S3 + 2.0 寸 ST7789）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -DryRun -BuildDir <项目>\generated\firmware\build
```

详细步骤、接线表、验收表与故障排查见 `docs/hardware-verification.md`。

## 测试

桌面端测试使用仓库根目录的 vitest：`pnpm test`；类型检查：`pnpm typecheck`。`test/packaging.test.ts` 校验 electron-builder 配置、图标文件、打包路径解析以及 Windows 脚本与验收文档。

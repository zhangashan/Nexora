# 安全整改复验结论与 19 项闭环状态表

- 复验时间：2026-12-28 20:12 – 20:16（America/Chicago，UTC-6）
- 复验对象：`/workspace/nexora-embedded/repo`（HEAD `08131f3`，安全修复以未提交的工作区改动形式存在：39 个修改文件 + 4 个新增文件）
- 复验方式：只读复验。未修改代码仓任何源码、配置或测试，未执行 `git commit`。复验前后 `git status`、`git diff` 及未跟踪文件哈希一致。临时探针与 C 二进制均位于 `/tmp`，已清理。
- **总体复验结论：全部闭环通过（19/19 已闭环）**。6 项回归命令全部通过，未发现需打回的缺陷。另有 3 项非阻断的残余加固建议，见下文「残余观察」。

## 复验：6 项全仓回归与复扫命令实测结果

| # | 命令 | 退出码 | 耗时 | 实测结果 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `pnpm audit` | 0 | 0.59 s | `No known vulnerabilities found`；`--json` 统计 info/low/moderate/high/critical 全为 0。由原审计的 54 条降为 **0 条**。`pnpm audit --prod` 同样为 0 条。实际安装版本：`electron@45.8.2`（要求 ≥ 42.11.16）、`vitest@4.1.12`、`minimatch@11.0.30`；`extract-zip@2.0.1` 已不再是依赖，改为 `@electron-internal/extract-zip@1.0.11`。根 `package.json` 通过 `pnpm.overrides` 固定 `tinypool >= 2.1.2`、`minimatch >= 11.0.8`。`node_modules/.pnpm` 中仍留有旧版本目录（electron 35.7.5、extract-zip 2.0.1、tinypool 1.1.1、vitest 3.2.7、minimatch 9.0.9），但 lockfile 与依赖链接均未引用它们，实际链接的是 `electron@45.8.2`。 |
| 2 | `pnpm typecheck` | 0 | 14.83 s | 15/15 个项目输出 `Done`，零错误 |
| 3 | `pnpm test` | 0 | 5.80 s | **39/39 个文件、241/241 个用例通过**，0 失败。新增安全单测全部执行并通过：`sec18Security.test.ts` 54 个、`local-agent.test.ts` 中 SEC-08/09/10 共 7 个、`plugin-package-manager.test.ts` 中 SEC-12 共 5 个、`storage-and-template.test.ts` 中 SEC-04 共 2 个、`jtag-gdb-mi.test.ts` 中安全审计修复共 5 个 |
| 4 | `pnpm --filter @nexora/desktop test` | 0 | 1.98 s | **3/3 个文件、29/29 个用例通过**；其中 `desktop-security.test.ts` 17/17 通过（SEC-06 5 个、SEC-07 4 个、SEC-11 4 个、SEC-19 4 个） |
| 5 | `pnpm --filter @nexora/desktop build` | 0 | 5.21 s | 0 错误，**0 条 >500 kB chunk 告警**。最大 JS chunk 为 `index-BFEqDGPO.js` 108.09 kB（gzip 35.41 kB），最大 CSS 为 41.02 kB。`dist-electron` 已产出 `security.js`，其中包含 sandbox、will-navigate 与 setWindowOpenHandler |
| 6 | `gcc -std=c11 -Wall -Wextra -Werror -Wshadow -Wconversion -fsanitize=address,undefined ...` | 编译 0 / 运行 0 | 编译 0.34 s / 运行 0.01 s | 编译 **0 警告、0 错误**（原审计为 12 条转换告警）。运行 **5/5 通过**（原 4 个用例，新增 `test_asset_cache_rejects_unsafe_input`），ASan/UBSan 无任何报告。`/tmp/test_nexora_debug_agent_asan` 已删除，并确认不存在 |

参与编译的 C 文件：`src/nexora_widget_registry.c`、`src/nexora_asset_cache.c`、`src/nexora_debug_agent.c`、`test/test_nexora_debug_agent.c`。

## 复验：SEC-01 ~ SEC-19 逐项闭环状态

| 编号 | 原级别 | 修复定位文件 | 验证方式 | 闭环状态与证据 |
| :--- | :--- | :--- | :--- | :--- |
| SEC-01 | 高危 | `apps/desktop/package.json`、`pnpm-lock.yaml` | `pnpm audit` + 依赖树核查 | **已闭环**：electron 由 35.7.5 升级到 45.8.2，audit 中 electron 相关公告为 0 |
| SEC-02 | 中危 | `package.json`（vitest、overrides） | `pnpm audit` + `pnpm list` | **已闭环**：vitest 4.1.12，tinypool 与 minimatch 经 overrides 固定到修复版本，相关公告为 0 |
| SEC-03 | 低危 | electron 传递依赖 | `pnpm audit` + lockfile 核查 | **已闭环**：electron 45 改用 `@electron-internal/extract-zip@1.0.11`，lockfile 中已无 `extract-zip@2.0.1` 依赖，audit 为 0 |
| SEC-04 | 中危 | `packages/core-model/src/storage.ts`（`assertSafePageId`、`resolvePageFilePath`、`resolveSafeChildPath`） | 源码核查 + 2 个 SEC-04 单测 + /tmp 探针 | **已闭环**：保存前先校验全部页面 ID，要求匹配 `^[a-zA-Z0-9_-]{1,128}$` 且 `isValidObjectId(id,"page")`，再做目录边界检查；加载时同时校验索引中的 id 与 file，并要求文件位于 `ui/pages/` 内。探针结果：`../../../nexsec_traversal_poc`、`/tmp/abs`、`page_main/../../x` 均被拒绝，项目目录之外没有生成文件。符号链接残余见下文 |
| SEC-05 | 中危 | `nexora_asset_cache.c:50-80`、`nexora_asset_cache.h`（`NEXORA_ASSET_MAX_BYTES` = 4 MiB）、`packages/live-debug/src/protocol.ts`（`validateAssetBegin`） | 源码核查 + C 单测 + TS 单测 + ASan/UBSan | **已闭环**：拒绝 `total_bytes == 0` 与 `> 4 MiB`；用 64 位计算容量，并要求 `capacity - chunk_size < total_bytes <= capacity`；`chunk_size == 0` 在入口即被拒绝。`0xFFFFFFFF` 返回 `OUT_OF_MEMORY` 且不分配内存。TS 侧编码与解码使用同样的上限 |
| SEC-06 | 低危 | `apps/desktop/electron/security.ts`、`main.ts`（`installDesktopCsp`、`attachNavigationGuards`）、`index.html` | 源码核查 + 构建产物 + desktop-security 5 个单测 | **已闭环**：响应头 CSP 含 `object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'none'`，`index.html` 含 meta CSP；`will-navigate` 在生产环境只允许 `file:`/`app:`；`setWindowOpenHandler` 一律 deny；已显式设置 `sandbox: true` |
| SEC-07 | 低危 | `main.ts` IPC handler、`preload.ts` `on()`、`security.ts` | 源码核查 + desktop-security 4 个单测 + 探针 | **已闭环**：project/toolchain/codegen/debug 的路径参数均经 `assertSafeIpcPath` 校验（拒绝非字符串、空值、NUL 与控制字符）；preload 的 `on()` 对不在白名单中的事件通道抛错；invoke 通道使用白名单。残余见下文 |
| SEC-08 | 低危 | `packages/local-agent/src/server.ts`（`assertLoopbackBindHost`、`isHostHeaderAllowed`） | 源码核查 + 单测 | **已闭环**：构造与启动时非回环 host 直接抛错；Host 头缺失、非回环或端口不符时返回 403 `HOST_NOT_ALLOWED` |
| SEC-09 | 低危 | `packages/local-agent/src/server.ts` catch 分支 | 源码核查 + 单测 | **已闭环**：未知异常与 5xx（501 除外）的 `LocalAgentError` 统一返回 `Internal server error`，不再回显内部路径 |
| SEC-10 | 低危 | `server.ts`（`maxSseClients` 默认 16、`allowQueryToken` 默认 false、/health 最小化）、`types.ts` | 源码核查 + 单测 | **已闭环**：SSE 超限返回 429；默认拒绝查询参数 Token；未鉴权的 /health 只返回 `{ok,status}`；Token 比较仍使用 `timingSafeEqual`；请求体上限仍为 1 MiB |
| SEC-11 | 低危 | `apps/desktop/src/services/pluginManagerService.ts`、`PluginManagerPanel.vue` | 源码核查 + desktop-security 4 个单测 | **已闭环**：`shell:exec`、`fs:write`、`network:access` 被列为高危，默认拒绝；UI 通过 `window.confirm` 逐次确认，确认回调只批准本次确认的高危集合，并在 `finally` 中清除；从 localStorage 恢复时重新走安装校验，高危插件在没有确认的情况下会被拒绝 |
| SEC-12 | 低危 | `packages/core-model/src/pluginPackageManager.ts`（`assertAllowedRemotePluginUrl`、`verifySha256`、`fetchRemote`） | 源码核查 + 5 个 SEC-12 单测 + 探针 | **已闭环**：默认强制校验 SHA-256，缺失时返回 `CHECKSUM_MISSING`，只有显式 `allowUnverifiedSha256` 才放行，摘要不匹配时始终拒绝；URL 只允许 https 或回环 http；重定向改为手动跟随，每一跳都重新校验。探针结果：`http://plugins.example.com` 与 `file://` 被拒绝；302 跳转到 `http://169.254.169.254` 被拒绝。残余见下文 |
| SEC-13 | 低危 | `gdbMiParser.ts`（`MAX_MI_NESTING_DEPTH = 128`）、`gdbMiSession.ts` `handleLine` | 源码核查 + 单测 + 探针 | **已闭环**：tuple 与 list 进入时检查深度。探针结果：深度 128 正常解析，129、5000、50000 均抛出 `GdbMiParseError MAX_DEPTH_EXCEEDED`；`handleLine` 用 try/catch 包裹解析，记录诊断并 reject 对应的 pending 请求 |
| SEC-14 | 低危 | `gdbMiSession.ts`（`quoteGdbMiString`、`validateGdbBreakpointId`）、`openocd.ts`（`validateOpenOcdConfig`） | 源码核查 + 2 个单测 | **已闭环**：elfPath、断点位置与条件统一转义 `\` 和 `"`，并拒绝控制字符；断点位置整体加引号；断点 id 限定为正整数；OpenOCD 的 serial 使用字符白名单，extraCommands 使用命令白名单，extraArgs 只允许指定选项，并禁止 Tcl 特殊字符 |
| SEC-15 | 低危 | `nexora_asset_cache.c:108` | 源码核查 + C 单测 + ASan/UBSan | **已闭环**：`data == NULL && data_len > 0` 时返回 `BAD_PAYLOAD`；`data_len == 0` 且 data 为 NULL 时仍可正常处理；ASan/UBSan 无报告 |
| SEC-16 | 建议 | `nexora_debug_protocol.h:136-139`、`nexora_debug_agent.c:500-508` | 严格告警编译 | **已闭环**：CRC 表达式已显式转换为 `uint16_t`，`-Werror -Wshadow -Wconversion` 编译 0 警告 |
| SEC-17 | 建议 | `gdbMiParser.ts`（`setMiProperty` 使用 `Object.defineProperty`） | 源码核查 + 单测 + 探针 | **已闭环**：探针输入 `__proto__`、`constructor`、`prototype` 后，结果对象的原型仍是 `Object.prototype`，`__proto__` 成为自有属性，全局对象未被污染 |
| SEC-18 | 建议 | `packages/core-model/src/ai.ts`（`getAiBaseUrlValidationError`）、`providers/security.ts`（`withProviderSecurity`）、`secrets.ts`（`redactUpstreamErrorText`）、`stream.ts` | 源码核查 + 54 个 sec18 单测 + 探针 | **已闭环**：远程地址默认必须使用 https，回环地址（localhost、127.0.0.1、::1）可使用 http，只有显式设置 `allowInsecureHttp: true` 才允许远程 http；三个 provider 适配器都经 `withProviderSecurity` 包装，请求前校验配置；HTTP 错误、流内错误与网络异常都会脱敏已知 Key、敏感自定义头、Bearer 与 `sk-*`。探针结果：`http://localhost.evil.com` 被拒绝 |
| SEC-19 | 建议 | `apps/desktop/src/services/localAgentService.ts`、`main.ts` `secrets:*`、`preload.ts` `secrets` | 源码核查 + desktop-security 4 个单测 | **已闭环**：Token 不再写入 localStorage，读取时会清除旧的 token 字段；Electron 下经 `safeStorage` 加密保存（加密不可用时拒绝保存），浏览器下只保存在 sessionStorage 或内存中 |

**统计：已闭环 19/19，未闭环 0。**

## 复验：残余观察（非阻断，不影响闭环结论）

1. **SEC-04 符号链接**：`resolveSafeChildPath` 只做词法规范化，没有调用 `realpath`。探针中，若 `ui/pages/page_main.json` 本身是指向项目外 `victim.json` 的符号链接，`saveProjectToDir` 会顺着链接覆盖外部文件；`loadProjectFromDir` 也会读出外部文件内容。若 `ui/pages` 目录本身是符号链接，结果相同。触发前提是攻击者已经能在项目目录中放置符号链接。建议后续在写入和读取前用 `realpath` 复核真实路径仍位于项目目录内。
2. **SEC-12 注册表域名与内网 https**：修复建议中的「限定允许的注册表域名」没有实现，任意 https 主机都可访问。探针中，`https://192.168.1.10`、`https://10.0.0.5`、`https://169.254.169.254` 均被允许，302 跳转到 `https://10.0.0.8` 也会被跟随。目前桌面端 UI 尚未接入远程安装，且清单必须通过 SHA-256 校验，因此风险有限。
3. **SEC-07 目录白名单与来源校验**：`validateIpcPath` 支持 `allowedRoots`，但 `main.ts` 调用时没有传入，因此任意绝对路径仍可使用（相对路径会按 cwd 解析）。`event.senderFrame` 来源也没有校验。原修复建议对目录白名单的表述是「如产品允许」，本地 IDE 本身需要访问用户选择的任意工程目录，所以不作为打回项。

---

# 以下为原始安全审计报告（正文保持不变）

# Nexora 嵌入式可视化开发平台 — 防御性代码安全审计报告

- 审计对象：\`/workspace/nexora-embedded/repo\`（分支 \`main\`，HEAD \`08131f3\`，共 3 个提交，工作区干净）
- 审计时间：2026-12-28 19:52 – 20:10（America/Chicago，UTC-6），即 2026-12-29 上午（UTC+8）
- 审计方式：只读审计。未修改任何仓库业务源码，未执行 \`git commit\`。临时脚本与二进制位于 \`/tmp/nexsec/\`，审计结束后已清理二进制。
- 审计环境：Node v24.24.0、pnpm 10.34.10、gcc 14.2.0 (Debian)、vitest 3.2.7
- 工具可用性：本机**未安装** \`gitleaks\`、\`trufflehog\`、\`semgrep\`、\`cppcheck\`，因此密钥扫描改用 \`rg\` + \`git log --all -p\`，SAST 改用 \`rg\` 规则检索 + 逐文件人工审查；C11 使用 gcc + ASan/UBSan。

---

## 1. 审计摘要

| 维度 | 结论 | 关键结果 |
| :--- | :--- | :--- |
| SCA 依赖与供应链 | **不通过（需升级）** | \`pnpm audit\`：54 条公告（严重 2 / 高 14 / 中 29 / 低 9）。\`electron@35.7.5\` 占 45 条（高 12）；\`tinypool@1.1.1\`（vitest 传递依赖）2 条严重；\`extract-zip@2.0.1\` 2 条高危且无修复版本。\`pnpm audit --prod\` 为 0，因为 \`electron\` 被声明为 devDependency，但它是桌面端运行时，不能据此认为生产无风险。许可证全部为 MIT/BSD/Apache-2.0/ISC/BlueOak 等宽松许可，无传染性许可证风险。 |
| 密钥扫描（工作区 + 全 Git 历史） | **通过** | 3 个提交全历史与工作区（含被 gitignore 的 \`dist/\`、\`dist-electron/\`）中仅发现测试用假密钥（如 \`sk-test-openai\`、\`loopback-key\`），无真实 API Key、Token、私钥。无已删除文件。 |
| SAST / 高危边界人工审查 | **有条件通过** | 命令注入：未发现（所有 \`spawn\` 均 \`shell:false\` 且参数数组化）。XSS：3 处 \`v-html\` 均为静态图标或先 HTML 转义的 Markdown，未发现可利用点。发现 1 项中危路径穿越（页面 ID 拼接文件名）、Electron 缺少 CSP/导航限制、本地 Agent 若干加固缺口、插件审批被桌面端写死放行、GDB/MI 命令拼接未转义。 |
| C11 固件组件 | **有条件通过** | 以任务要求的 \`-Werror -Wshadow -Wconversion\` 编译**失败**（12 条转换告警，属整数提升写法，非安全缺陷）；去掉 \`-Werror\` 后 ASan/UBSan 构建成功，原有 4/4 单测通过。发现 \`ASSET_TRANSFER_BEGIN\` 的 \`total_bytes\` 无上限导致约 4 GiB 分配（内存耗尽 DoS），以及直接 API 在 \`data == NULL && data_len > 0\` 时空指针读。 |
| Fuzzing | **有条件通过** | C11：12,000 组帧级畸形输入 + 6,000 组 asset cache 直接调用，ASan/UBSan 无越界、无泄漏（排除 harness 自身错误与 NULL 误用后）。TS：二进制协议 4,000 组 × 10 个入口、GDB/MI 5,000 组、C 解析器 5,000 组，无死循环、无 ReDoS（单次最大约 9 ms）。GDB/MI 在嵌套深度 ≥ 5,000 时抛出 \`RangeError: Maximum call stack size exceeded\`，调用点未捕获。 |

**发现统计**：高危 1、中危 3、低危 11、建议 4，共 19 条。

---

## 2. 安全发现清单

### SEC-01 【高危】Electron 35.7.5 存在大量已知漏洞（含上下文隔离绕过）
- 位置：\`apps/desktop/package.json\`（\`devDependencies.electron: ^35.2.1\`），实际安装 \`35.7.5\`（\`pnpm-lock.yaml\`）；依赖路径 \`apps__desktop>electron\`
- 工具输出（\`pnpm audit --json\`）：electron 共 45 条（高 12 / 中 24 / 低 9）。代表性条目：
  - GHSA-h7rp-cf8h-j98x / CVE-2026-70601（高）：Context isolation bypass via Function.prototype.bind hijack，修复版本 \`>=39.8.9\`
  - GHSA-9qh4-3jw8-366w / CVE-2026-102676（高）：\`<webview>\` 可在 Worker 中启用 Node 集成，修复 \`>=41.10.6\`
  - GHSA-jr5w-w6x2-84p9 / CVE-2026-115570（高）：eMudhra 中间证书缓解，修复 \`>=42.11.16\`
  - GHSA-3c8v-cfp5-9885 / CVE-2026-34776（中）：second-instance IPC 越界读（macOS/Linux）
- 根因与风险：Electron 35 已停止维护。多数条目需要渲染进程先被攻陷或特定 API，但 Nexora 主进程暴露了文件读写、编译、烧录 IPC，一旦渲染进程被利用，后果会被放大。
- 修复方案：将 \`electron\` 升级到仍受支持且 \`>= 42.11.16\` 的版本（以升级时官方公告为准），同步更新 lockfile，回归 \`pnpm --filter @nexora/desktop build\` 与桌面端测试；建议把 \`electron\` 从 devDependencies 调整为能体现其运行时属性的声明，或在 CI 中固定执行包含 devDependencies 的 \`pnpm audit\`。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-02 【中危】测试工具链传递依赖存在严重级公告
- 位置：\`package.json\` → \`vitest@^3.1.3\`（安装 3.2.7）→ \`tinypool@1.1.1\`、\`@vitest/mocker@3.2.7\`；\`apps/desktop>vue-tsc>@vue/language-core>minimatch@9.0.9\`
- 工具输出：
  - \`tinypool\` GHSA-5gmw-xhrv-c9v3 / CVE-2026-104848、GHSA-85c8-ppgw-ccpr / CVE-2026-104849（**严重**，原型污染 gadget 导致 RCE），修复 \`>=2.1.2\`
  - \`vitest\` / \`@vitest/mocker\` GHSA-82fw-gwwq-j7x9 / CVE-2026-84373（中，路径穿越/任意文件读）、GHSA-qxg6-89mg-rqv8 / CVE-2026-112949（中），修复 \`>=4.1.11\` / \`>=4.1.12\`
  - \`minimatch\` GHSA-g3hv-75wg-m249、GHSA-c859-jr93-m5j4（中）
- 根因与风险：均为开发/测试期依赖，不进入桌面端产物；风险主要在开发机或 CI 运行测试时。
- 修复方案：升级 \`vitest\` 至已修复版本（4.1.12 及以上），或通过 \`pnpm.overrides\` 固定 \`tinypool >= 2.1.2\`、\`minimatch\` 修复版本；升级后重跑全量测试。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-03 【低危】extract-zip 符号链接路径穿越，无修复版本
- 位置：\`apps__desktop>electron>extract-zip@2.0.1\`
- 工具输出：GHSA-jmr9-qjv8-65gv / CVE-2026-56876、GHSA-7pqw-9j4j-h8q3 / CVE-2026-19693（高），\`patched_versions: <0.0.0\`
- 风险：仅在安装 Electron 二进制、解压下载包时触发；若下载源被替换为恶意压缩包，可能写出目标目录。
- 修复方案：升级 Electron（其安装脚本依赖可能随之更新），并校验 Electron 下载完整性（镜像源使用官方或可信镜像）；关注上游修复。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-04 【中危】保存项目时页面 ID 直接拼入文件名，可写出项目目录之外
- 位置：\`packages/core-model/src/storage.ts:132\`
  \`\`\`ts
  writes.push(writeJsonUtf8(path.join(rootDir, "ui", "pages", \`\${page.id}.json\`), page));
  \`\`\`
- 根因：\`path.join\` 会规范化 \`..\`，而 \`saveProjectToDir\` 不校验 \`page.id\` 格式。\`validateProjectModel\` 虽会把非法 ID 标为 \`ID_INVALID_FORMAT\`（\`packages/core-model/src/validation.ts:42-56\`），但保存路径不调用它。对比之下，同文件 \`node.filePath\` 使用了 \`resolveSafeChildPath\`（\`storage.ts:58-67, 140\`），读取页面文件也使用了它（\`storage.ts:228\`）。
- 复现（临时目录，未改仓库）：将演示工程 \`ui.pages[0].id\` 改为 \`"../../../nexsec_traversal_poc"\`，\`validateProjectModel\` 返回 \`valid=false\`（\`ID_INVALID_FORMAT\`），但 \`saveProjectToDir(p, "/tmp/nexsec/pt/proj")\` 仍写出了 \`/tmp/nexsec/pt/nexsec_traversal_poc.json\`（项目目录之外）。使用 \`"../../..."\` 时文件落在项目根目录内（\`/tmp/nexsec/pt/proj/nexsec_traversal_poc.json\`）。
- 实际风险：入口为 Electron IPC \`project:save\`（\`apps/desktop/electron/main.ts:112-115\`）及加载被篡改的工程文件后再保存。可在任意可写目录创建/覆盖 \`*.json\` 文件，内容为页面 JSON（部分可控）。
- 修复方案：在 \`saveProjectToDir\` 写页面前用 \`isValidObjectId(page.id, "page")\` 校验，非法则拒绝；或改用 \`resolveSafeChildPath(path.join(rootDir, "ui", "pages"), \`\${page.id}.json\`)\`。补充回归测试。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-05 【中危】C11 资源传输 BEGIN 的 total_bytes 无上限，可触发约 4 GiB 内存分配
- 位置：\`firmware/components/nexora_debug_agent/src/nexora_asset_cache.c:59-64\`
  \`\`\`c
  size_t alloc_size = total_bytes > 0u ? (size_t)total_bytes : 1u;
  uint8_t *buf = (uint8_t *)malloc(alloc_size);
  ...
  memset(buf, 0, alloc_size);
  \`\`\`
  调用入口：\`src/nexora_debug_agent.c:334-341\`（\`total_bytes\` 直接取自串口帧的 uint32）
- 根因：只校验 \`total_chunks <= 512\`（第 53 行），没有限制 \`total_bytes\`，也没有校验 \`total_bytes\` 与 \`total_chunks * chunk_size\` 的一致性。
- 复现：ASan 探针 \`nexora_asset_cache_begin(&c2, "big", 0, 0xFFFFFFFFu, 1, 1, 0)\` 返回 \`err=0\`（分配成功）。在首次 fuzz 中，随机 32 位 \`total_bytes\` 使进程 RSS 在 5 秒内升至约 928 MB 并超过 60 秒未结束，随后将 fuzz 输入上限收敛到 64 KiB 才完成。
- 实际风险：任何能向调试串口发送合法 CRC 帧的一方，可用一帧 BEGIN 让设备申请并清零最多约 4 GiB，嵌入式设备会立即内存耗尽重启（DoS）。
- 修复方案：定义 \`NEXORA_ASSET_MAX_BYTES\`（按目标 Flash/PSRAM 预算），超过即返回 \`NEXORA_ERR_OUT_OF_MEMORY\`；同时校验 \`total_bytes <= (uint32_t)total_chunks * chunk_size\` 且不小于合理下限；TS 侧 \`decodeAssetBegin\` 做同样上限校验以保持一致。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-06 【低危】Electron 未配置 CSP，且未限制导航与新窗口
- 位置：\`apps/desktop/electron/main.ts:334-345\`（\`webPreferences\` 仅设置 \`preload\`、\`contextIsolation: true\`、\`nodeIntegration: false\`）；\`apps/desktop/index.html\` 无 CSP \`meta\`
- 根因：没有 \`Content-Security-Policy\`，没有 \`will-navigate\` 拦截，没有 \`setWindowOpenHandler\`。\`sandbox\` 未显式声明（Electron ≥ 20 默认开启沙箱，preload 仅使用 \`contextBridge\`/\`ipcRenderer\`，当前不构成问题）。
- 风险：当前未发现可利用 XSS（见第 3 节），属于纵深防御缺失；一旦未来引入 XSS，缺少 CSP 会放大影响。
- 修复方案：在 \`index.html\` 或通过 \`session.webRequest.onHeadersReceived\` 设置严格 CSP（如 \`default-src 'self'; script-src 'self'; object-src 'none'\`）；注册 \`will-navigate\` 阻止跳转到非本地页面；\`setWindowOpenHandler\` 一律 \`deny\`，外链经校验协议（仅 \`https:\`）后用 \`shell.openExternal\`；显式写 \`sandbox: true\`。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-07 【低危】主进程 IPC 未校验参数类型与路径，preload 事件订阅白名单未生效
- 位置：
  - \`apps/desktop/electron/main.ts:107-108, 112-113, 119-121, 134-135, 152-153, 184-186\`：\`dirPath\`/\`projectDir\`/\`targetDir\` 直接传给文件读写、代码生成与构建，无类型检查、无范围限制。
  - \`apps/desktop/electron/preload.ts:61-66\`：\`on()\` 中的白名单判断分支为空（只有注释），任何通道名都可被订阅。
- 风险：渲染进程可让主进程在任意路径创建工程目录结构或触发构建。属于本地桌面 IDE 的预期能力，但缺少参数校验会在渲染进程被攻陷时放大影响。事件订阅未限制的实际影响较低（只能接收主进程发出的事件）。
- 修复方案：主进程对各 handler 的 payload 做运行时类型校验；如产品允许，限制工程目录在用户选定目录集合内（由对话框返回的路径登记为白名单）；\`on()\` 对不在 \`EVENT_CHANNELS\` 中的通道直接抛错或不订阅；校验 \`event.senderFrame\` 来源。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-08 【低危】本地 Agent 监听地址未强制回环，且未校验 Host 头
- 位置：\`packages/local-agent/src/server.ts:133\`（\`this.host = options.host ?? DEFAULT_HOST\`）、\`172\`（\`server.listen(this.configuredPort, this.host, ...)\`）
- 根因：默认 \`127.0.0.1\`，但调用方可传 \`0.0.0.0\` 暴露到局域网；请求处理不检查 \`Host\` 头（DNS rebinding 防护缺失）。
- 风险：当前仓库中 \`LocalAgentServer\` 只在测试中实例化，桌面端只打包了浏览器客户端（\`apps/desktop/src/shims/localAgentBrowser.ts\`），暂无生产启动入口。业务接口需要 Token，因此 DNS rebinding 单独不足以调用构建/烧录。属于加固缺口。
- 修复方案：启动时若 \`host\` 不是 \`127.0.0.1\`/\`::1\`/\`localhost\` 则拒绝（或要求显式 \`allowNonLoopback\`）；校验 \`Host\` 头属于回环地址加监听端口。
- 责任 bot：**Nexora-架构与项目模型工程师**（\`@nexora/local-agent\` 桥接服务；如父任务另有分工请据实调整）

### SEC-09 【低危】本地 Agent 错误响应回显内部异常信息（含路径）
- 位置：\`packages/local-agent/src/server.ts:462-467\`
- 复现：配置 \`buildProject\` 适配器抛出 \`ENOENT: no such file or directory, open '/home/user/secret-project/generated/firmware'\`，\`POST /build\` 返回：
  \`500 {"ok":false,"error":{"code":"INTERNAL_ERROR","message":"ENOENT: no such file or directory, open '/home/user/secret-project/generated/firmware'"}}\`
- 风险：向调用方泄露本机路径等内部信息。需要有效 Token 才能触发。
- 修复方案：500 响应统一返回通用消息，详细错误只写服务端日志（日志中脱敏路径与 Token）。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-10 【低危】本地 Agent：SSE 连接数无上限、SSE 接受 URL 查询参数 Token、/health 默认免鉴权
- 位置：\`packages/local-agent/src/server.ts:333-339, 471-491\`（SSE 无上限）、\`253-258\`（\`allowQueryToken\`）、\`139, 316-320\`（\`requireAuthOnHealth\` 默认 false）
- 复现：打开 300 个带 Token 的 \`/events\` 连接后，\`/health\` 显示 \`sseClients: 301\`（含 1 个查询参数 Token 连接）；\`GET /events?token=t0ken-abc\` 返回 \`200 text/event-stream\`；无 Token 访问 \`/health\` 返回 200，包含版本、能力列表与 SSE 客户端数。
- 风险：持有 Token 的客户端可耗尽连接与内存；URL 中的 Token 可能进入日志或历史记录；健康检查泄露少量服务信息。
- 修复方案：设置最大 SSE 连接数（例如 16），超限返回 429；SSE 仅接受 Header Token（浏览器 EventSource 无法带 Header 时，改用 fetch 流式读取，现有客户端 \`client.ts:124-128\` 已使用 Header）；生产环境默认 \`requireAuthOnHealth: true\` 或精简健康响应。
- 已确认无问题的点：Token 比较使用 \`crypto.timingSafeEqual\`（\`server.ts:27-34\`，长度不同时提前返回，仅泄露长度，可忽略）；CORS 字符串规则为精确匹配，实测 \`Origin: http://localhost:5173.evil.example\` 与 \`http://evil.example\` 均返回 403；请求体上限默认 1 MiB（\`server.ts:21, 71-79\`），实测 2 MiB 请求被中断。注意 \`allowedOrigins\` 支持正则，调用方若传入未锚定的正则可能被绕过，建议仅允许字符串精确匹配。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-11 【低危】桌面端插件管理器把权限审批写死为放行，并允许 shell:exec
- 位置：\`apps/desktop/src/services/pluginManagerService.ts:35-52\`，其中 \`"shell:exec"\` 在 \`allowedPermissions\` 中（第 45 行），\`approvePermissions: () => true\`（第 52 行）；另 \`bootstrapPluginManager\` 从 \`localStorage\` 恢复清单并直接 \`installFromManifest\`（第 67-77 行）
- 根因：\`PluginPackageManager\` 本身支持审批回调（\`packages/core-model/src/pluginPackageManager.ts:579-594\`），但桌面端接入时自动批准全部权限，且白名单包含高危权限 \`shell:exec\`、\`fs:write\`。
- 风险：当前插件仅为声明式清单/贡献项，未发现加载并执行插件代码的逻辑，因此暂不能直接执行命令；一旦后续支持插件代码执行，审批形同虚设。\`localStorage\` 可被渲染进程修改，恢复时同样自动批准。
- 修复方案：接入真实用户确认 UI；默认白名单移除 \`shell:exec\`，高危权限需逐项确认；记录已批准权限并在恢复时复核。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-12 【低危】远程插件索引的 SHA-256 校验可选，且可请求任意 URL
- 位置：\`packages/core-model/src/pluginPackageManager.ts:701\`（\`fetchFn(indexUrl)\`）、\`746-747\`（索引内联 \`manifest\` 时完全不做校验）、\`749-775\`（仅当 \`versionEntry.sha256\` 存在时校验）
- 风险：远程注册表或中间人可提供未校验的清单；\`manifestUrl\` 可为任意地址（服务端请求伪造面）。桌面端 UI 目前只支持粘贴 JSON 清单安装（\`PluginManagerPanel.vue:52-63\`），尚未接入远程安装。
- 修复方案：远程安装强制要求 sha256（或签名）校验；限制 \`indexUrl\`/\`manifestUrl\` 为 \`https:\` 且属于允许的注册表域名；禁止跳转到内网地址。
- 责任 bot：**Nexora-架构与项目模型工程师**

### SEC-13 【低危】GDB/MI 深层嵌套输出导致栈溢出异常，调用点未捕获
- 位置：\`packages/live-debug/src/jtag/gdbMiParser.ts:150-236\`（\`readValue\`/\`readTuple\`/\`readList\` 递归，无深度限制）；调用点 \`packages/live-debug/src/jtag/gdbMiSession.ts:711-712\`（\`handleLine\` 直接调用 \`parseLine\`，无 try/catch），由 \`attachStream\` 的 \`onLine\` 回调触发（第 685 行）
- 复现：\`parseLine("^done,v=" + "{a=".repeat(d) ...)\`，深度 100、1000 正常；深度 5000、10000、20000、50000 抛出 \`RangeError: Maximum call stack size exceeded\`（tuple 与 list 两种形式均如此）。随机 5,000 组输入无异常。
- 风险：异常从流回调中抛出，可能成为未捕获异常并影响调试会话或主进程。GDB 输出由本机 GDB 产生，攻击面有限。
- 修复方案：解析器增加最大嵌套深度（如 128），超限返回 \`unknown\` 记录；\`handleLine\` 用 try/catch 包裹解析，异常时记录诊断并忽略该行。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-14 【低危】GDB/MI 命令拼接未转义文件路径、ELF 路径与条件表达式
- 位置：
  - \`packages/live-debug/src/jtag/gdbMiSession.ts:536-537\`：\`location = \${file}:\${line}\` 直接拼入 \`-break-insert\`，未加引号、未过滤换行
  - \`gdbMiSession.ts:489\`：\`-file-exec-and-symbols "\${config.elfPath}"\`，未转义引号、反斜杠与换行
  - \`gdbMiSession.ts:534\`：条件只转义了 \` " \`，未处理反斜杠与换行
  - \`gdbMiSession.ts:547\`：\`-break-delete \${id}\` 未校验 id 为数字
  - \`packages/live-debug/src/jtag/openocd.ts:120-131\`：\`adapterSerial\`、\`extraCommands\`、\`extraArgs\` 直接进入 OpenOCD 参数（\`spawn\` 无 shell，不构成 shell 注入，但可注入 OpenOCD 命令/参数）
- 风险：路径或条件中若含换行或引号，可向 GDB 注入额外 MI/控制台命令（GDB 控制台可执行 \`shell\`）。当前桌面端 JTAG 面板使用内存仿真（\`apps/desktop/src/services/jtagDebugService.ts:68-79\`），尚未接入真实进程；参数通常来自本机用户。
- 修复方案：统一的 MI 字符串转义函数（转义 \`\\\`、\`"\`，拒绝 \`\\r\`/\`\\n\`）；断点位置加引号；断点 id 校验 \`^\\d+(\\.\\d+)*$\`；OpenOCD 的 serial/extra 参数做字符白名单。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-15 【低危】C11 asset cache 直接 API 在 data 为 NULL 且长度非零时空指针读取
- 位置：\`firmware/components/nexora_debug_agent/src/nexora_asset_cache.c:86-96\`，第 96 行 \`nexora_crc16_ccitt(data, data_len)\` 之前未检查 \`data == NULL\`
- 复现：fuzz 直接调用 \`nexora_asset_cache_write_chunk(..., NULL, dl>0)\` 时 UBSan 报 \`runtime error: load of null pointer\`，ASan 报 SEGV。
- 风险：协议入口 \`nexora_debug_agent.c:359-363\` 传入的是 \`payload + off\`，不会为 NULL，因此串口输入无法触发；仅固件集成方直接调用该 API 时可能崩溃。
- 修复方案：在参数检查中加入 \`(!data && data_len > 0u)\` 时返回 \`NEXORA_ERR_BAD_PAYLOAD\`。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-16 【建议】C11 代码无法通过 -Wconversion -Werror
- 位置：\`firmware/components/nexora_debug_agent/include/nexora_debug_protocol.h:136, 139\`；\`src/nexora_debug_agent.c:500, 502, 506, 508\`
- 输出：\`-Werror=conversion\` 7 条、\`-Werror=sign-conversion\` 5 条，均为 CRC 计算中的整数提升。逐行检查未发现会改变结果的截断，不作为安全缺陷。
- 修复方案：对提升后的表达式显式转换为 \`uint16_t\`，使严格告警构建可通过，便于后续纳入 CI。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-17 【建议】GDB/MI 解析结果对象的原型可被 \`__proto__\` 键改变
- 位置：\`packages/live-debug/src/jtag/gdbMiParser.ts:183, 246\`（\`obj[key] = val\`）
- 复现：\`parseLine('^done,__proto__={polluted="yes"},constructor={x="y"}')\` 后，结果对象的原型不再是 \`Object.prototype\`；\`Object.prototype\` 本身未被污染（\`({}).polluted === undefined\`）。
- 修复方案：用 \`Object.create(null)\` 或 \`Map\` 保存结果，或跳过 \`__proto__\`/\`constructor\`/\`prototype\` 键。
- 责任 bot：**Nexora-设备通信与在线调试工程师**

### SEC-18 【建议】AI baseUrl 仅校验 http/https 前缀；错误详情未脱敏
- 位置：\`packages/core-model/src/ai.ts:189-190\`（\`/^https?:\\/\\/.+/i\`）；\`packages/ai-assistant/src/stream.ts:170-191\`（\`readHttpErrorDetail\` 原样返回服务端错误文本，最多 300 字符）
- 风险：自定义 baseUrl 是产品功能（支持本地 Ollama），因此允许内网地址本身合理；但允许 \`http:\` 明文传输 API Key。若服务端错误体回显了请求凭据，错误会进入 UI 流事件（\`apps/desktop/electron/main.ts:317-324\`）。会话持久化时有 \`redactSecretsInText\`（\`packages/ai-assistant/src/sessionStore.ts:66-69\`），但错误事件本身未经过脱敏。
- 修复方案：非回环地址要求 \`https:\`；对错误事件文本调用 \`redactSecretsInText\`，并传入当前已知密钥。
- 已确认无问题的点：API Key 在 Electron 中通过 \`safeStorage\` 加密保存，加密不可用时拒绝保存（\`main.ts:248-257\`）；profile 落盘前删除 \`apiKey\` 等字段（\`ai.ts:226-232\`）；AI 补丁路径校验拒绝绝对路径、\`..\`、\`generated/\` 与 \`project.json\`，并限制为 C/C++ 扩展名（\`packages/ai-assistant/src/patchEngine.ts:98-127\`）。
- 责任 bot：**Nexora-AI对话开发工程师**

### SEC-19 【建议】本地 Agent Token 明文保存在 localStorage
- 位置：\`apps/desktop/src/services/localAgentService.ts:37-45\`
- 风险：渲染进程中的脚本可读取该 Token。当前未发现 XSS，风险较低。
- 修复方案：Electron 下改由主进程用 \`safeStorage\` 保存；Web 版至少使用 \`sessionStorage\` 并提示风险。
- 责任 bot：**Nexora-架构与项目模型工程师**

---

## 3. 未发现问题的审查项（基于实际检索）

| 审查项 | 结果 | 依据 |
| :--- | :--- | :--- |
| 命令注入 | 未发现 | \`packages/toolchain-service/src/runner.ts:27-30\` \`spawn(command, args, { shell: false })\`；\`packages/live-debug/src/jtag/openocd.ts:40-44\` \`spawn(command, args, ...)\` 未启用 shell；esptool 参数为数组（\`flasher.ts:79-88\`）。渲染进程的 \`child_process\` 被 shim 禁用（\`apps/desktop/src/shims/nodeChildProcess.ts\`）。 |
| Electron 基础隔离 | 合格 | \`main.ts:342-343\` \`contextIsolation: true\`、\`nodeIntegration: false\`；\`webSecurity\` 未关闭（默认开启）；preload \`invoke\` 有通道白名单（\`preload.ts:4-31, 50-58\`）。 |
| 用户代码路径穿越 | 已防护 | \`storage.ts:58-67, 140\` \`resolveSafeChildPath\`；\`codegen-espidf/src/generator.ts:191-196\` 删除旧文件前做边界检查；生成文件路径均为常量（各 emitter 的 \`relativePath\`）。 |
| XSS / 危险 DOM | 未发现可利用点 | \`v-html\` 仅 3 处：\`NxIcon.vue:33\`（静态图标表 \`NEXORA_ICONS\`）、\`AiChatPanel.vue:398, 404\`（\`renderInlineMarkdownToHtml\` 先 \`escapeHtml\`，\`markdown.ts:11-18, 89-95\`）。未发现 \`innerHTML\`、\`eval\`、\`new Function\`。 |
| AI 密钥存储 | 合格 | 见 SEC-18。 |
| 密钥泄露 | 未发现真实密钥 | 见第 4 节。 |

---

## 4. 各项测试的执行记录

### 4.1 SCA
- \`pnpm audit --json\`：退出码 1；\`metadata.vulnerabilities = {"info":0,"low":9,"moderate":29,"high":14,"critical":2}\`，公告 54 条。
- 按包统计：electron 45（高 12 / 中 24 / 低 9），extract-zip 2（高），tinypool 2（严重），vitest 1（中），@vitest/mocker 2（中），minimatch 2（中）。
- \`pnpm audit --prod\`：\`No known vulnerabilities found\`（原因：运行时 Electron 位于 devDependencies）。
- \`pnpm licenses list\`：MIT 141、ISC 7、BSD-3-Clause 4、BSD-2-Clause 3、Apache-2.0 3、BlueOak-1.0.0 1、BSD 1、(MIT OR CC0-1.0) 1。无 GPL/AGPL。

### 4.2 密钥扫描
- \`git rev-list --all\` = 3；\`git log --all --diff-filter=D\` 无删除文件。
- 模式：\`sk-\`、\`ghp_\`、\`gho_\`、\`github_pat_\`、\`AIza\`、\`AKIA\`、\`BEGIN ... PRIVATE KEY\`、\`Bearer \`、\`xox*\`、\`glpat-\`，以及通用 \`password|secret|token|api_key = "..."\`。
- 命中全部为测试假值，例如 \`packages/ai-assistant/test/configAndSecrets.test.ts:38,59,130\`、\`packages/ai-assistant/test/providers.test.ts:95,193\`、\`tests/integration/08-ai-config-and-patch-loop.test.ts:76,99,135\`、\`packages/local-agent/test/local-agent.test.ts:97\`（\`wrong-token\`），以及回环回归的 \`loopback-key\`（\`packages/ai-assistant/src/liveRegression.ts:441-442\`）。历史中没有出现后来被删除的密钥。

### 4.3 C11 编译与 sanitizer
- \`gcc -std=c11 -Wall -Wextra -Werror -Wshadow -Wconversion -fsanitize=address,undefined ...\`：失败，12 条转换告警（见 SEC-16）。
- 去掉 \`-Werror\` 后构建 \`test_nexora_debug_agent.c\`：4/4 通过，ASan/UBSan 无报告。

### 4.4 Fuzzing
- C11 harness \`/tmp/nexsec/fuzz_agent.c\`（ASan + UBSan，\`detect_leaks=1\`）：
  - 帧解析器/agent：12,000 组，覆盖纯随机字节流（随机分包）、截断帧、声明超长 length、错误 CRC、结构化 UI/资源负载（含超长声明字符串长度、非法 chunk index、超大 total_bytes）；成功解码帧 4,044。
  - widget 注册表：随机注册/注销/查找（含 NULL）。
  - asset cache 直接 API：6,000 组（total_bytes ≤ 1 MiB）。
  - 结果：\`C fuzz done: agent iterations=12000 frames_ok=4044 direct_cache_iterations=6000\`，退出码 0，无 ASan/UBSan 报告，无泄漏。
  - 过程记录：第一次运行的崩溃位于 harness 自身缓冲区（\`/tmp/nexsec/fuzz_agent.c:110\`），已修正，不计入项目问题；NULL data 崩溃计入 SEC-15；未限制的大块分配计入 SEC-05。
- TS harness \`/tmp/nexsec/fuzz_ts.ts\`（vitest 加载，确定性 PRNG）：
  - \`DebugFrameStreamParser.feed\` 4,000 组：0 异常，单次最大 2.1 ms；\`decodeDebugFrame\` 4,000 组：0 异常。
  - 各 payload 解码器各 4,000 组：抛出的均为边界检查错误（如 \`二进制负载越界\`）或 JSON 解析错误；服务层 \`handleAsyncFrame\` 有 try/catch（\`liveDebugService.ts:541-542\`）。
  - 不完整帧堆积探针：声明长度 4096 后继续送入 200,000 字节，统计 \`resyncDrops: 200008\`，缓冲区未无限增长。
  - \`GdbMiParser.parseOutput\` 5,000 组：0 异常，最大 0.68 ms；深层嵌套见 SEC-13。
  - \`parseCCodeToIr\` 5,000 组（含随机字节、深括号、长括号表达式、反斜杠）：0 异常，最大 1.39 ms；50,000 规模的长行 0.4 ms、深括号 9.3 ms、多行 8.6 ms，无 ReDoS 迹象。

---

## 5. 修复分派汇总

| 编号 | 级别 | 文件 | 责任 bot |
| :--- | :--- | :--- | :--- |
| SEC-01 | 高危 | \`apps/desktop/package.json\` / \`pnpm-lock.yaml\`（electron 35.7.5） | Nexora-架构与项目模型工程师 |
| SEC-02 | 中危 | \`package.json\`（vitest → tinypool 等） | Nexora-架构与项目模型工程师 |
| SEC-04 | 中危 | \`packages/core-model/src/storage.ts:132\` | Nexora-架构与项目模型工程师 |
| SEC-05 | 中危 | \`firmware/components/nexora_debug_agent/src/nexora_asset_cache.c:59-64\` | Nexora-设备通信与在线调试工程师 |
| SEC-03 | 低危 | electron > extract-zip 2.0.1 | Nexora-架构与项目模型工程师 |
| SEC-06 | 低危 | \`apps/desktop/electron/main.ts:334-345\`、\`apps/desktop/index.html\` | Nexora-架构与项目模型工程师 |
| SEC-07 | 低危 | \`apps/desktop/electron/main.ts:107-186\`、\`apps/desktop/electron/preload.ts:61-66\` | Nexora-架构与项目模型工程师 |
| SEC-08 | 低危 | \`packages/local-agent/src/server.ts:133,172\` | Nexora-架构与项目模型工程师 |
| SEC-09 | 低危 | \`packages/local-agent/src/server.ts:462-467\` | Nexora-架构与项目模型工程师 |
| SEC-10 | 低危 | \`packages/local-agent/src/server.ts:139,253-258,333-339,471-491\` | Nexora-架构与项目模型工程师 |
| SEC-11 | 低危 | \`apps/desktop/src/services/pluginManagerService.ts:45,52\` | Nexora-架构与项目模型工程师 |
| SEC-12 | 低危 | \`packages/core-model/src/pluginPackageManager.ts:701,746-775\` | Nexora-架构与项目模型工程师 |
| SEC-13 | 低危 | \`packages/live-debug/src/jtag/gdbMiParser.ts:150-236\`、\`gdbMiSession.ts:712\` | Nexora-设备通信与在线调试工程师 |
| SEC-14 | 低危 | \`packages/live-debug/src/jtag/gdbMiSession.ts:489,534-537,547\`、\`openocd.ts:120-131\` | Nexora-设备通信与在线调试工程师 |
| SEC-15 | 低危 | \`firmware/components/nexora_debug_agent/src/nexora_asset_cache.c:96\` | Nexora-设备通信与在线调试工程师 |
| SEC-16 | 建议 | \`nexora_debug_protocol.h:136,139\`、\`nexora_debug_agent.c:500-508\` | Nexora-设备通信与在线调试工程师 |
| SEC-17 | 建议 | \`packages/live-debug/src/jtag/gdbMiParser.ts:183,246\` | Nexora-设备通信与在线调试工程师 |
| SEC-18 | 建议 | \`packages/core-model/src/ai.ts:189\`、\`packages/ai-assistant/src/stream.ts:170-191\` | Nexora-AI对话开发工程师 |
| SEC-19 | 建议 | \`apps/desktop/src/services/localAgentService.ts:37-45\` | Nexora-架构与项目模型工程师 |

本次审计未向任何开发 bot 发送消息，分派由上层决定。

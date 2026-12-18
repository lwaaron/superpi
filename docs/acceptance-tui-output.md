# 命令行窗口：更新提示与工具输出预览的验收标准（0.71.0）

> 本文是**标准**，先于代码存在。它定义用户 2026-12-18 两条截图指令做完是什么、怎么独立复算。
> 唯一账本：`docs/parity.md`；唯一门禁层：`test/gate-inventory.json` + `npm test`。

## 0. 需求原文与边界

用户 2026-12-18 在命令行窗口（pi TUI）截图批注两条：

1. 图 1：`Update Available` 通知框第三行 `Changelog: https://pi.dev/changelog` —— **去掉**。
2. 图 2 红框：bash 工具结果的绿色背景输出预览（`... (4 earlier lines, ctrl+o to expand)` + 4 行匹配 + `结论：需要修复（--apply）。`，共 6 行）—— **最多保留两行，中间过程默认不显示**。

范围只限**命令行窗口**（`src/superpi-cli.mjs` 启动的 pi TUI）；DSH 侧栏面板的渲染不在本次改动内。

## 1. 事实基线（pi 1.5.2 源码实测，不是推断）

| 事实 | 依据（符号名） |
| --- | --- |
| 图 1 的通知框由 pi 的 `InteractiveMode.showNewVersionNotification()` 画：`Update Available` + `New version … is available. Run SuperPi update` + **无条件**追加的 `Changelog: https://pi.dev/changelog`（第三块是 `ThemedText(changelogLine)`，不受任何设置控制） | `dist/modes/interactive/interactive-mode.js` |
| pi **没有**「只隐藏 Changelog 行、保留通知」的官方扩展点：通知直接 `chatContainer.addChild(...)`，不经过任何扩展 hook；`registerMarkdownTransformer` 的 `changelog` surface 只覆盖 release note markdown，不覆盖这一行 | `dist/modes/interactive/interactive-mode.js`、`docs/extensions.md`（`registerMarkdownTransformer`） |
| pi 官方环境变量 `PI_SKIP_VERSION_CHECK`（非空即生效）让 `checkForNewPiVersion()` 直接返回 `undefined` → `showNewVersionNotification()` 整块不执行 | `dist/utils/version-check.js`、`docs/environment-variables.md` |
| 仓库约束：**禁止改 pi 任何文件**（`AGENTS.md` §5）；pi 1.5.2 已二次开发、不再从上游升级（`docs/parity.md` 第 3 行）。通知里的 `New version 1.10.0 is available. Run SuperPi update` 与「不再从上游升级」直接矛盾，是错误指引 | `AGENTS.md` §5、`docs/parity.md` |
| 折叠态 shell 结果（`bash` / `powershell` 共用）由 pi 内置 `createShellRenderers()` 渲染：`BASH_PREVIEW_LINES = 5` 个视觉行 + 1 行折叠提示 = 6 行；展开态（`ctrl+o`）显示全部 | `dist/core/tools/renderers/bash.js` |
| pi 官方扩展点 `pi.registerToolRenderer(resolver)` 决定任意工具的调用与结果怎么画（`resolver(toolName, next)`；`next()` 返回内置渲染器，可包装或替换） | `docs/extensions.md`、`dist/core/extensions/runner.js` `resolveToolRenderers` |
| 官方公开导出里有实现预览所需的全部工具：`truncateToVisualLines`、`keyHint`（`@earendil-works/pi-coding-agent`）；`Container` / `Spacer` / `Text` / `getCapabilities` / `getImageDimensions` / `imageFallback` / `stripTerminalSequences`（`@earendil-works/pi-tui`） | `dist/index.d.ts`、`pi-tui/dist/index.d.ts` |
| RPC 子进程（面板用）通过 `rpcExtensionArgs()` 显式 `--extension` 列表加载除 `editor` 外的 `.ts` 扩展；TUI 通过 pi 的目录发现加载 `<agentDir>/extensions/` 下全部 `.ts` | `src/runtime-extensions.mjs` `rpcExtensionArgs`、pi `core/extensions/loader.js` `discoverAndLoadExtensions` |

## 2. 规则与判据（S1–S10）

| 编号 | 规则 | 可机械复核（判据） | 它要拦住的失效形态 | 通过标准 |
| --- | --- | --- | --- | --- |
| S1 | 命令行窗口不再显示 `Changelog: https://pi.dev/changelog`，也不再显示整块上游 `Update Available` 通知：`src/superpi-cli.mjs` 在加载 pi CLI 之前把 `PI_SKIP_VERSION_CHECK` 置为 `'1'`（用户已显式给非空值时保留原值） | 真进程：`SUPERPI_CLI_PATH` 指向打桩 CLI，子进程打印 `process.env.PI_SKIP_VERSION_CHECK`；并断言赋值语句位于 pi 入口 import 之前 | 只处理显示层；或直接改 pi 的 `interactive-mode.js`（违反「禁止改 pi」） | 缺席时注入 `'1'`；显式 `'1'`/`'yes'` 保留；`superpi-cli.mjs` 内赋值早于 `import(pi cli)` |
| S2 | 不修改 pi 任何文件：`interactive-mode.js` 里 `showNewVersionNotification` 与 `https://pi.dev/changelog` 原样仍在 | 读磁盘源码断言两处仍存在；`git status` 不含 `node_modules` 改动 | 顺手「补丁式」删掉那一行 | 断言为真；仓库无 pi 文件改动 |
| S3 | 折叠态（`expanded=false`）shell 结果（`bash` / `powershell`）的输出预览**总视觉行数 ≤ 2**（含折叠提示行） | 用真 `truncateToVisualLines` + 真 `Text` 渲染：长输出渲染结果非空行恰为 2 行 | 只减常量但 hint 另算一行（3 行）；或按逻辑行截断导致窄宽度折行溢出 | 9 行 → 2 行；3 行 → 2 行；2 行 → 2 行（无 hint）；1 行 → 1 行 |
| S4 | 超过 2 行时第一行是折叠提示 `... (N earlier lines, ctrl+o to expand)`（N = 总视觉行数 − 1），第二行是**最后一个视觉行**；不超过 2 行时不出现提示行 | 同上，对文案与行数逐条断言（`N` 数值精确） | 保留的是前几行（中间过程还在）；提示数字算错；提示行缺失导致不知道可展开 | 9 行输出提示 `(8 earlier lines`，最后一行原文在；2 行输出无 `earlier lines` |
| S5 | 展开态（`expanded=true`）不截断：显示全部输出行 | 同一输出在 `expanded:true` 下渲染出全部 9 行 | 把展开态也截成 2 行（能力退化） | 全部行出现 |
| S6 | 保留 pi 原 shell 渲染的其余行为：每行输出带 `toolOutput` 主题色；折叠预览前保留 `Spacer(1)`；`Took x.xs` / `Elapsed x.xs` 计时；截断告警 `[Full output: …]` / `[Truncated: …]`；`result.details.fullOutputPath` 尾部回显先剥离再预览；图片回退文本（无图能力或 `showImages=false`）；`\r` 移除、ANSI 序列剥离、二进制控制字符清理 | 真渲染断言：颜色 token、计时行、两类告警、尾部剥离行为、回退文本 | 为改两行把计时/告警/清理丢了（能力变弱） | 逐项断言通过 |
| S7 | 只覆盖 `bash` / `powershell` 两个工具名；其它工具（`read`/`write`/`edit`/`grep`/`find`/`ls` 及未知工具）经 `resolver` 原样返回 `next()` 的结果（同一引用）；`renderCall` 仍用 `next()` 给的（`$ cmd` / `PS> cmd` 与计时起点不变） | 假 `next()` 断言引用相等；`bash`/`powershell` 返回对象保留 `renderCall` 且只替换 `renderResult` | 顺手改了 read/write 的 10 行预览或替换了调用行；下一任扩展被吞掉 | 非 shell 工具引用完全相同；shell 的 `renderCall === base.renderCall` |
| S8 | `superpi-tui-output.ts` 是 TUI-only 扩展：登记进 `EXTENSION_FILES` 并标 `tuiOnly: true`（`editor` 同样标）；`rpcExtensionArgs()` 按 `tuiOnly` 排除（不再硬编码 `label !== 'editor'`）；`engineering-bench` 的扩展参数清单同样按 `tuiOnly` 过滤 | 单元：`rpcExtensionArgs` 返回的 `--extension` 不含 `superpi-editor.ts` 与 `superpi-tui-output.ts`，仍含其它 `.ts`；`engineering-bench` 源码无 `label !== 'editor'` 硬编码 | 面板 RPC 子进程白白加载 TUI 扩展；或将来再加 TUI 扩展又漏一处 | 断言通过 |
| S9 | 新扩展工厂在 pi 没有 `registerToolRenderer` 时静默跳过、绝不抛（不让 pi 起不来）；不 import 内部私有路径，只用官方公开导出 | 假 `pi = {}` 调用不抛；`grep` 源码只出现 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-tui` 两个包名 | 扩展加载失败导致 pi 起不来；依赖内部 chunk 路径 | 断言通过 |
| S10 | 纯净利：既有门禁不降；`tui-chrome` 新门禁登记进 `test/gate-inventory.json` 与 `SUITE_GATES`；`npm test` 退出码 0、全部注册门禁实测 ≥ 登记；版本三处一致（`package.json` / `package-lock.json` / `CONTRACT_VERSION`）；新文件三处登记（`EXTENSION_FILES`、`SELF_FILES`、门禁） | `npm test` + `node test/gate-inventory.mjs --print` | 门禁漏登记、版本不一致、文件漏装 | 全绿 |

## 3. 全量测试用例（T01–T44，落在 `test/tui-chrome.mjs`）

### 3.1 需求 1：上游版本检查关闭（T01–T11）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| T01 | `superpi-cli.mjs` 在 import pi 入口之前设置 `PI_SKIP_VERSION_CHECK` | 源码顺序：赋值位置 < `import(pathToFileURL(runtime.cliPath).href)` |
| T02 | 真子进程：父环境无 `PI_SKIP_VERSION_CHECK`，`SUPERPI_CLI_PATH` 指向打印 env 的打桩 CLI | 桩收到的值为 `'1'` |
| T03 | 真子进程：父环境已设 `PI_SKIP_VERSION_CHECK='yes'` | 桩收到 `'yes'`（显式值保留） |
| T04 | 真子进程：父环境设为空串 | 桩收到 `'1'`（空串等同未设） |
| T05 | 真子进程：`--help` 等元数据参数路径也不抛、桩仍收到 `'1'` | 退出码 0，stdout 含桩输出 |
| T06 | 真子进程：参数原样透传（含 `--` 之后的参数）不受影响 | 桩收到的 `process.argv` 一致 |
| T07 | 未修改 pi：`interactive-mode.js` 仍含 `showNewVersionNotification` 与 `https://pi.dev/changelog` | 两处字符串存在 |
| T08 | `superpi-cli.mjs` 源文件不含对 `node_modules` 内 pi 文件的写操作 | 仅 `PI_SKIP_VERSION_CHECK` 一个环境变量改动（无 `writeFile`/`patch`） |
| T09 | `PI_SKIP_VERSION_CHECK` 是 pi 官方文档列出的变量 | pi `docs/environment-variables.md` 含该名 |
| T10 | `src/superpi-cli.mjs` 已登记在 `SELF_FILES`（非运行时热更，改动需重装扩展/重启会话） | `index.js` 的 `SELF_FILES` 含该项 |
| T11 | 未引入新依赖 | 新扩展的 `import` 只含两个公开包 + pi-tui |

### 3.2 需求 2：扩展装载与注册（T12–T21）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| T12 | `extensions/superpi-tui-output.ts` 可被 jiti 加载，`default` 是函数并导出 `renderShellResult` / `ShellOutputPreview` / `shellPreviewRows` / `MAX_SHELL_PREVIEW_ROWS` | 导出齐全 |
| T13 | 工厂调用 `pi.registerToolRenderer` 一次并传入函数 | 记录到 1 个 resolver |
| T14 | pi 无 `registerToolRenderer` 时静默跳过不抛 | 不抛 |
| T15 | resolver 对 `bash` 返回 `{...base, renderResult: 自定义}`，`renderCall` 保持 `=== base.renderCall` | 引用断言 |
| T16 | resolver 对 `powershell` 同样替换 `renderResult` | 引用断言 |
| T17 | resolver 对其它工具（`read` / `write` / `grep` / `find` / `ls` / `edit` / `mcp__x__y` / 未知名）返回 `next()` 的同一对象 | 引用 `===` |
| T18 | `next()` 返回 `undefined` 时不炸并原样返回 | `=== undefined` |
| T19 | `next()` 只调一次（不重复解析链条） | 计数 1 |
| T20 | 新文件在 `EXTENSION_FILES` 末尾登记且 `tuiOnly: true`；`editor` 也 `tuiOnly: true` | 清单断言 |
| T21 | `src/runtime-extensions.mjs` 的 `rpcExtensionArgs()` 结果不含 editor 与 tui-output，仍含 `superpi-context-guard.ts` 等 | 真调用（临时目录）断言 |

### 3.3 需求 2：预览行数与渲染（T22–T41）

夹具：真 pi-tui `Text` + 公开 `truncateToVisualLines`、已 `initTheme('dark')`、假主题（记录 `fg` token，返回带标记文本）、宽度 80（除折行用例外）。

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| T22 | 9 行输出折叠：非空行恰 2 行 | 行数 = 2 |
| T23 | T22 第 1 行含 `... (8 earlier lines,` 与 `to expand` | 文案/N 精确 |
| T24 | T22 第 2 行是最后一行原文 `结论：需要修复（--apply）。` | 精确相等（去 ANSI） |
| T25 | 3 行输出折叠：提示 `(2 earlier lines` + 最后一行，共 2 行 | 精确 |
| T26 | 2 行输出折叠：原样 2 行、无 `earlier lines` | 精确 |
| T27 | 1 行输出折叠：原样 1 行、无提示 | 精确 |
| T28 | 空输出（无 content text）：不产生预览、不抛 | 无提示、无异常 |
| T29 | 展开态 9 行：9 行全部出现、无 `earlier lines` | 精确 |
| T30 | 窄宽度（20 列）单行 100 字符：视觉行 > 2 → 仍 ≤ 2 行（提示 + 最后视觉行） | 非空行 ≤ 2 且含 `earlier lines` |
| T31 | 每行输出都以 `toolOutput` 主题色渲染 | 假主题记录该 token ≥ 输出行数 |
| T32 | 折叠预览前有 1 个空行（`Spacer(1)`） | 首行为空串、第二行起为预览 |
| T33 | 计时：`durationMs: 700` → 出现 `Took 0.7s`；`isPartial:true` + `state.startedAt` → `Elapsed` 且结束后清 interval、终态 `Took` | 逐项断言 |
| T34 | `durationMs: 61000` → `1m 1s`（与 pi `formatToolDuration` 口径一致） | 精确 |
| T35 | 截断告警：`details.truncation` + `fullOutputPath` → 同时出现 `[Full output: …]` 与 `Truncated: showing … of … lines` | 字串断言 |
| T36 | 尾部回显剥离：输出以 `\n\n[Full output: <path>]` 结尾时，预览只取正文（最后一行正文成为最后视觉行），告警行仍单独显示 | 预览最后行不含 `Full output` |
| T37 | 错误结果（`isError:true`）：计时照常结算，不因 isError 丢输出/丢告警 | 断言 |
| T38 | 图片回退：`content` 含 image block 且 `showImages=false` → 文本里出现与 pi `imageFallback()` 一致的占位行 | 用 pi-tui 同函数生成期望 |
| T39 | 文本清理：含 ANSI 转义与 `\r`、二进制控制字符的文本 → 渲染结果不含 ESC 与控制字符，`\r` 被去掉 | 断言 |
| T40 | 真 `ToolExecutionComponent('bash')` 集成：折叠态渲染总内容行 ≤ 3（含 `$ cmd` 调用行 + 2 预览行），含提示与最后一行；`setExpanded(true)` 后全部 9 行出现 | 真组件断言 |
| T41 | `ShellOutputPreview` 换宽度后缓存失效（同实例 `render(80)` 再 `render(20)` 结果随宽度重算） | 两次结果不同且各自合法 |

### 3.4 装载与门禁一致性（T42–T44）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| T42 | pi 真扩展加载器（`discoverAndLoadExtensions`）从临时 agentDir 加载全部扩展：零 error，新扩展被发现且挂上 `toolRenderers` | 断言 |
| T43 | 新文件登记进 `SELF_FILES`（`extensions/superpi-tui-output.ts`，`runtime:false`） | `index.js` 断言 |
| T44 | 新门禁登记 `gate-inventory.json`（`tui-chrome` 下限）并进入 `SUITE_GATES`（位于 `tui-editor` 之后、`version` 之前） | 读表断言 |

## 4. 端到端验收步骤（E2E-01–E2E-06）

| 编号 | 步骤 | 通过判据 |
| --- | --- | --- |
| E2E-01 | 在仓库目录运行 `npm run superpi:editor`（同步扩展）后用 `一键启动.bat -NoWeb`（或 `node src/superpi-cli.mjs`）打开命令行窗口 | 启动日志/窗口无 `Update Available`、无 `Changelog: https://pi.dev/changelog` |
| E2E-02 | 在窗口里让 agent 跑一条输出超过 5 行的命令（如 `1..9` 逐行打印） | 绿色结果块折叠态：折叠提示 1 行（`... (N earlier lines, ctrl+o to expand)`）+ 最后 1 行，共 2 行；中间过程不显示 |
| E2E-03 | 按 `ctrl+o` 展开该工具行 | 全部 9 行出现，计时 `Took x.xs` 与截断告警若存在仍显示 |
| E2E-04 | 再按 `ctrl+o` 收起 | 回到 2 行预览 |
| E2E-05 | 跑一条 1–2 行输出的命令 | 原样显示（无 `earlier lines` 提示） |
| E2E-06 | 跑 `read` / `write` / `grep` 各一次 | 显示与改动前一致（仍为原预览行数），不受本次改动影响 |

> 备注：E2E-01 的「整块通知消失」是官方环境变量 `PI_SKIP_VERSION_CHECK` 的定义行为；
> 用户要求的 `Changelog:` 行随之消失，且消除「Run SuperPi update」这条与固定基线冲突的错误指引。
> 若将来需要「保留通知只去掉一行」，必须由上游提供隐藏该行的扩展点，不得改 pi 文件。

## 5. 非目标

- 不改 pi / pi-tui 的 `node_modules` 任何文件（不 wrap、不替换 bundle）。
- 不改 `read` / `write` / `edit` / `grep` / `find` / `ls` 的预览行数（截图红框只针对 shell 输出块；其它工具与改动前逐字节一致）。
- 不改任何颜色 token（工具栏绿底等外观由 pi 主题与 `ToolExecutionComponent` 继续负责）。
- 不改 DSH 面板（`client.js`）的任何渲染。

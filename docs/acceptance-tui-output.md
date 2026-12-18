# 命令行窗口：更新提示与工具预览的验收标准（0.71.0 起，0.72.0 扩展至全部工具预览块）

> 本文是**标准**，先于代码存在。它定义用户 2026-12-18 两条截图指令做完是什么、怎么独立复算。
> 唯一账本：`docs/parity.md`；唯一门禁层：`test/gate-inventory.json` + `npm test`。

## 0. 需求原文与边界

用户 2026-12-18 在命令行窗口（pi TUI）截图批注两条：

1. 图 1：`Update Available` 通知框第三行 `Changelog: https://pi.dev/changelog` —— **去掉**。
2. 图 2 红框：bash 工具结果的绿色背景输出预览（`... (4 earlier lines, ctrl+o to expand)` + 4 行匹配 + `结论：需要修复（--apply）。`，共 6 行）—— **最多保留两行，中间过程默认不显示**。

范围只限**命令行窗口**（`src/superpi-cli.mjs` 启动的 pi TUI）；DSH 侧栏面板的渲染不在本次改动内。

**0.72.0 修订（真机复核后）**：用户重开窗口后反馈「好像没啥变动」。真机核对结论：
`PI_SKIP_VERSION_CHECK` 已生效（无 `Update Available` 块）、bash 输出已从 6 行缩成 2 行
（`... (8 earlier lines, ctrl+o to expand)` + `结论：需要修复（--apply）。`），但同一张截图里
`write` 工具的绿色背景预览块仍是 10 行文件内容 + `... (167 more lines, 177 total, ctrl+o to expand)` ——
0.71.0 只覆盖了 `bash` / `powershell`。规则修正为：**所有带折叠预览的内置工具块（`write` /
`grep` / `find` / `ls` 加上已有的 `bash` / `powershell`）在折叠态都受同一个「预览区最多 2 个视觉行」
上限**，见 §2.1。

## 1. 事实基线（pi 1.5.2 源码实测，不是推断）

| 事实 | 依据（符号名） |
| --- | --- |
| 图 1 的通知框由 pi 的 `InteractiveMode.showNewVersionNotification()` 画：`Update Available` + `New version … is available. Run SuperPi update` + **无条件**追加的 `Changelog: https://pi.dev/changelog`（第三块是 `ThemedText(changelogLine)`，不受任何设置控制） | `dist/modes/interactive/interactive-mode.js` |
| pi **没有**「只隐藏 Changelog 行、保留通知」的官方扩展点：通知直接 `chatContainer.addChild(...)`，不经过任何扩展 hook；`registerMarkdownTransformer` 的 `changelog` surface 只覆盖 release note markdown，不覆盖这一行 | `dist/modes/interactive/interactive-mode.js`、`docs/extensions.md`（`registerMarkdownTransformer`） |
| pi 官方环境变量 `PI_SKIP_VERSION_CHECK`（非空即生效）让 `checkForNewPiVersion()` 直接返回 `undefined` → `showNewVersionNotification()` 整块不执行 | `dist/utils/version-check.js`、`docs/environment-variables.md` |
| 仓库约束：**禁止改 pi 任何文件**（`AGENTS.md` §5）；pi 1.5.2 已二次开发、不再从上游升级（`docs/parity.md` 第 3 行）。通知里的 `New version 1.10.0 is available. Run SuperPi update` 与「不再从上游升级」直接矛盾，是错误指引 | `AGENTS.md` §5、`docs/parity.md` |
| 折叠态 shell 结果（`bash` / `powershell` 共用）由 pi 内置 `createShellRenderers()` 渲染：`BASH_PREVIEW_LINES = 5` 个视觉行 + 1 行折叠提示 = 6 行；展开态（`ctrl+o`）显示全部 | `dist/core/tools/renderers/bash.js` |
| `write` 的折叠预览在 `renderCall` 里：文件内容前 10 行 + `... (N more lines, T total, ctrl+o to expand)`，任意总行数 >10 都会占满 10 行；`grep` 15 行、`find` 20 行、`ls` 20 行的结果预览在 `renderResult` + 尾部告警 `[Truncated: …]`；`read` 折叠态结果为空串（只有调用标题行） | `dist/core/tools/renderers/write.js`、`grep.js`、`find.js`、`ls.js`、`read.js` |
| pi 官方扩展点 `pi.registerToolRenderer(resolver)` 决定任意工具的调用与结果怎么画（`resolver(toolName, next)`；`next()` 返回内置渲染器，可包装或替换） | `docs/extensions.md`、`dist/core/extensions/runner.js` `resolveToolRenderers` |
| 官方公开导出里有实现预览所需的全部工具：`truncateToVisualLines`、`keyHint`（`@earendil-works/pi-coding-agent`）；`Container` / `Spacer` / `Text` / `getCapabilities` / `getImageDimensions` / `imageFallback` / `stripTerminalSequences`（`@earendil-works/pi-tui`） | `dist/index.d.ts`、`pi-tui/dist/index.d.ts` |
| RPC 子进程（面板用）通过 `rpcExtensionArgs()` 显式 `--extension` 列表加载除 `editor` 外的 `.ts` 扩展；TUI 通过 pi 的目录发现加载 `<agentDir>/extensions/` 下全部 `.ts` | `src/runtime-extensions.mjs` `rpcExtensionArgs`、pi `core/extensions/loader.js` `discoverAndLoadExtensions` |

## 2. 规则与判据（S1–S10）

| 编号 | 规则 | 可机械复核（判据） | 它要拦住的失效形态 | 通过标准 |
| --- | --- | --- | --- | --- |
| S1 | 命令行窗口不再显示 `Changelog: https://pi.dev/changelog`，也不再显示整块上游 `Update Available` 通知：`src/superpi-cli.mjs` 在加载 pi CLI 之前把 `PI_SKIP_VERSION_CHECK` 置为 `'1'`（用户已显式给非空值时保留原值） | 真进程：`SUPERPI_CLI_PATH` 指向打桩 CLI，子进程打印 `process.env.PI_SKIP_VERSION_CHECK`；并断言赋值语句位于 pi 入口 import 之前 | 只处理显示层；或直接改 pi 的 `interactive-mode.js`（违反「禁止改 pi」） | 缺席时注入 `'1'`；显式 `'1'`/`'yes'` 保留；`superpi-cli.mjs` 内赋值早于 `import(pi cli)` |
| S2 | 不修改 pi 任何文件：`interactive-mode.js` 里 `showNewVersionNotification` 与 `https://pi.dev/changelog` 原样仍在 | 读磁盘源码断言两处仍存在；`git status` 不含 `node_modules` 改动 | 顺手「补丁式」删掉那一行 | 断言为真；仓库无 pi 文件改动 |
| S3 | 折叠态（`expanded=false`）**工具预览区**（不含调用标题行、告警行、计时行）**总视觉行数 ≤ 2**（含折叠提示行）：`bash`/`powershell` 取末尾（结论），`write`/`grep`/`find`/`ls` 取开头（第 1 个内容视觉行） | 真 `truncateToVisualLines` + 真 `Text` + 真 `ToolExecutionComponent` 渲染：长输出渲染预览行恰为 2 行 | 只减常量但 hint 另算一行（3 行）；只改 shell 不改 write/grep/find/ls；按逻辑行截断导致窄宽度折行溢出 | shell 9 行 → 2 行；write 177 行 → 2 行；grep/find/ls 多行 → 2 行；2 行输出 → 2 行（无 hint）；1 行 → 1 行 |
| S4 | 超过 2 行时提示行为每个工具的原生文案：shell `... (N earlier lines, ctrl+o to expand)`（N = 总视觉行 − 1）；write `... (N more lines, T total, ctrl+o to expand)`（N = 总逻辑行 − 1，T = 总逻辑行）；grep/find/ls `... (N more lines, ctrl+o to expand)`（N = 总逻辑行 − 1）；不超过 2 行时不出现提示行；单行超长折行时直接显示 2 个视觉行、不出 `(0 more lines)` | 同上，对文案与 N/T 数值逐条断言；hint 按终端宽度 `truncateToWidth` | 保留前 5/10 行（中间过程还在）；提示数字算错；提示行缺失；窄终端提示行自身折成两行突破上限 | 9 行 bash 提示 `(8 earlier lines` + 最后一行；177 行 write 提示 `(176 more lines, 177 total` + 首行；20 行 grep 提示 `(19 more lines` + 首行 |
| S5 | 展开态（`expanded=true`）不截断：显示全部输出行 | 同一输出在 `expanded:true` 下渲染出全部行 | 把展开态也截成 2 行（能力退化） | 全部行出现 |
| S6 | 保留 pi 原渲染的其余行为：shell 的 `toolOutput` 颜色 / `Spacer(1)` / `Took x.xs`·`Elapsed x.xs` / `[Full output: …]`·`[Truncated: …]` / `fullOutputPath` 尾剥离 / 图片回退 / `\r`·ANSI·二进制清理；write 的语法高亮与调用标题；grep/find/ls 的 `[Truncated: …]` 告警（含 `matchLimitReached` / `resultLimitReached` / `entryLimitReached`）与 `toolOutput` 颜色 | 真渲染断言：颜色 token、计时行、两类告警、尾部剥离、回退文本、告警保留 | 为改两行把计时/告警/清理/高亮丢了（能力变弱） | 逐项断言通过 |
| S7 | 只包装有折叠预览的工具：`bash`/`powershell` 换 `renderResult`；`write` 换 `renderCall`（`renderResult` 保留 pi 错误输出）；`grep`/`find`/`ls` 换 `renderResult`；`read`（折叠态本就为空）/`edit`（自绘 diff，`ctrl+o` 不改变它）/`mcp__*`/未知工具原样返回 `next()` 的同一引用；`bash` 的 `renderCall`、`write` 的 `renderResult` 保持 `=== base` | 假 `next()` 断言引用相等；真 `ToolExecutionComponent` 集成 | 顺手改了 read/edit 或替换了调用行；下一任扩展被吞掉 | 引用断言全过；write/grep/find/ls 折叠 2 行、展开全部 |
| S8 | `superpi-tui-output.ts` 是 TUI-only 扩展：登记进 `EXTENSION_FILES` 并标 `tuiOnly: true`（`editor` 同样标）；`rpcExtensionArgs()` 按 `tuiOnly` 排除（不再硬编码 `label !== 'editor'`）；`engineering-bench` 的扩展参数清单同样按 `tuiOnly` 过滤 | 单元：`rpcExtensionArgs` 返回的 `--extension` 不含 `superpi-editor.ts` 与 `superpi-tui-output.ts`，仍含其它 `.ts`；`engineering-bench` 源码无 `label !== 'editor'` 硬编码 | 面板 RPC 子进程白白加载 TUI 扩展；或将来再加 TUI 扩展又漏一处 | 断言通过 |
| S9 | 新扩展工厂在 pi 没有 `registerToolRenderer` 时静默跳过、绝不抛（不让 pi 起不来）；不 import 内部私有路径，只用官方公开导出 | 假 `pi = {}` 调用不抛；`grep` 源码只出现 `@earendil-works/pi-coding-agent` 与 `@earendil-works/pi-tui` 两个包名 | 扩展加载失败导致 pi 起不来；依赖内部 chunk 路径 | 断言通过 |
| S10 | 纯净利：既有门禁不降；`tui-chrome` 新门禁登记进 `test/gate-inventory.json` 与 `SUITE_GATES`；`npm test` 退出码 0、全部注册门禁实测 ≥ 登记；版本三处一致（`package.json` / `package-lock.json` / `CONTRACT_VERSION`）；新文件三处登记（`EXTENSION_FILES`、`SELF_FILES`、门禁） | `npm test` + `node test/gate-inventory.mjs --print` | 门禁漏登记、版本不一致、文件漏装 | 全绿 |
| S11 | 0.72.0 的结构：`PreviewCap` 作为官方 renderer 的**外包装组件**（`render(width)` 调内层原文再按 `previewClip` 裁剪行，`invalidate()` 透传），`write`（`renderCall`）、`grep`/`find`/`ls`（`renderResult`）经 `wrapWriteRenderCall` / `wrapListRenderResult` 接入；内层仍调 pi 原 renderer（保留高亮/告警/缓存/展开态），外包装只做「行裁剪 + 自己的折叠提示」；`capWriteCallRows` / `capListResultRows` 为纯函数可单测 | `test/tui-chrome.mjs` T45–T60：resolver 返回的 write/grep/find/ls 渲染器与 base 不同且调用 base；纯函数逐行断言；真组件集成 | 重写整套 write/grep 渲染器（丢失高亮/告警/分叉）；或只改 `BASH_PREVIEW_LINES` 常量（做不到，pi 不可改） | 断言全过 |

## 3. 全量测试用例（T01–T62，落在 `test/tui-chrome.mjs`）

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
| T12 | `extensions/superpi-tui-output.ts` 可被 jiti 加载，`default` 是函数并导出 `renderShellResult` / `ShellOutputPreview` / `shellPreviewRows` / `MAX_PREVIEW_ROWS` / `PreviewCap` / `writeContentLineCount` / `capWriteCallRows` / `capListResultRows` | 导出齐全 |
| T13 | 工厂调用 `pi.registerToolRenderer` 一次并传入函数 | 记录到 1 个 resolver |
| T14 | pi 无 `registerToolRenderer` 时静默跳过不抛 | 不抛 |
| T15 | resolver 对 `bash` 返回 `{...base, renderResult: 自定义}`，`renderCall` 保持 `=== base.renderCall` | 引用断言 |
| T16 | resolver 对 `powershell` 同样替换 `renderResult` | 引用断言 |
| T17 | resolver 对 `write` 返回 `{...base, renderCall: 包装, renderResult: base.renderResult}`；对 `grep` / `find` / `ls` 返回 `{...base, renderResult: 包装, renderCall: base.renderCall}`；对 `read` / `edit` / `mcp__x__y` / 未知名原样返回 `next()` 的同一对象 | 引用断言 |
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

### 3.5 0.72.0 修订：write / grep / find / ls 的预览上限（T45–T62）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| T45 | write 折叠预览：30 行文件 → 调用行 `write <path>` + 空行 + 首行 + 提示 `... (29 more lines, 30 total, ctrl+o to expand)`；不出现中间行（第 2~30 行） | 真 `ToolExecutionComponent('write')` 渲染行断言 |
| T46 | write 3 行 → 首行 + `... (2 more lines, 3 total, ...)`；2 行 → 两行原样、无 hint；1 行 → 原样；`expanded=true` 时 30 行全部出现 | 同上 + resolver 展开断言 |
| T47 | write 行数口径 `writeContentLineCount`：CRLF、末尾空行剥除（与 pi `trimTrailingEmptyLines` 一致）、空串/非字符串 → 0 | 纯函数断言 |
| T48 | write 单行超长（折成多视觉行）：不产生 `(0 more lines)`，最多 2 个视觉行 | 纯函数 + 窄宽度断言 |
| T49 | grep：20 行结果折叠 → 首行 + `... (19 more lines, ctrl+o to expand)`；展开 20 行全出 | 真 `ToolExecutionComponent('grep')` |
| T50 | find：多行结果折叠 → 首行 + `(N-1 more lines, ...)`；ls 同 | 真组件或纯函数+resolver |
| T51 | grep/find/ls 告警保留：`matchLimitReached` / `resultLimitReached` / `entryLimitReached` / `truncation` → `[Truncated: …]` 行仍显示（折叠态也不被裁掉） | 真组件断言（grep + find 或 ls） |
| T52 | 列表结果 2 行以内原样显示无 hint；空结果不产生预览不抛 | 纯函数 / 真组件 |
| T53 | 列表结果单行长行折行 → 不出 `(0 more lines)`，最多 2 个视觉行 | 纯函数 + 窄宽度断言 |
| T54 | 列表提示行按宽度 `truncateToWidth`（窄终端提示不折成两行） | 窄宽度行数断言 |
| T55 | `capWriteCallRows` / `capListResultRows` 纯函数：不改变 ≤2 行的行；同步 `write` 的提示 N = 总逻辑行 − 1、total = 总逻辑行 | 纯函数逐行断言 |
| T56 | `PreviewCap` 换宽度缓存失效、`invalidate()` 透传；同一宽度二次 render 返回缓存数组 | 引用/内容断言 |
| T57 | 顶层 `wrapWriteRenderCall` / `wrapListRenderResult` 复用 `context.lastComponent` 的 `PreviewCap` 并把它包住的内层组件继续交给 pi renderer（二次渲染仍是同一内层实例，高亮/缓存不丢） | 真实 renderer 二次调用断言 |
| T58 | 展开态 `expanded:true`：write / grep / find / ls 的裁剪解除（`cap.clip === null`），内层输出原样 | 断言 |
| T59 | 只包装目标工具：`read` / `edit` / `mcp__*` / 未知工具 resolver 引用与 `next()` 完全一致 | 引用断言 |
| T60 | 全量门禁：`tui-chrome` 规模更新登记、`npm test` 退出码 0、版本三处一致 0.72.0 | `npm test` + `gate-inventory` |
| T61 | `superpi-tui-output.ts` 仍只用两个官方公开入口 + 同目录 editor（无内部路径） | 导入清单断言（既有 T11 自动覆盖） |
| T62 | pi 真扩展加载器仍零错误加载新版本扩展（T42 自动覆盖） | 既有断言 |

## 4. 端到端验收步骤（E2E-01–E2E-09）

| 编号 | 步骤 | 通过判据 |
| --- | --- | --- |
| E2E-01 | 在仓库目录运行 `npm run superpi:editor`（同步扩展）后用 `一键启动.bat -NoWeb`（或 `node src/superpi-cli.mjs`）打开命令行窗口 | 启动日志/窗口无 `Update Available`、无 `Changelog: https://pi.dev/changelog` |
| E2E-02 | 在窗口里让 agent 跑一条输出超过 5 行的命令（如 `1..9` 逐行打印） | 绿色结果块折叠态：折叠提示 1 行（`... (N earlier lines, ctrl+o to expand)`）+ 最后 1 行，共 2 行；中间过程不显示 |
| E2E-03 | 按 `ctrl+o` 展开该工具行 | 全部 9 行出现，计时 `Took x.xs` 与截断告警若存在仍显示 |
| E2E-04 | 再按 `ctrl+o` 收起 | 回到 2 行预览 |
| E2E-05 | 跑一条 1–2 行输出的命令 | 原样显示（无 `earlier lines` 提示） |
| E2E-06 | 跑 `read` / `edit` 各一次 | 显示与改动前一致（`read` 折叠态仍只有标题行；`edit` 自绘 diff 不动），不受本次改动影响 |
| E2E-07 | 让 agent 写一个 ≥10 行的文件（`write` 工具） | 绿色块折叠态：`write <path>` 调用行 + 空行 + 文件首行 + `... (N more lines, T total, ctrl+o to expand)`（N = T − 1）；不出现第 2 行起的内容 |
| E2E-08 | 按 `ctrl+o` 展开 write 行 | 文件内容全部出现；再按收起回到首行 + 提示 |
| E2E-09 | 让 agent 跑一次多行结果的 `grep` / `ls` | 绿色块折叠态：调用行 + 结果首行 + `... (N more lines, ctrl+o to expand)`；告警 `[Truncated: …]` 若存在仍显示；展开后全部出现 |

> 备注：E2E-01 的「整块通知消失」是官方环境变量 `PI_SKIP_VERSION_CHECK` 的定义行为；
> 用户要求的 `Changelog:` 行随之消失，且消除「Run SuperPi update」这条与固定基线冲突的错误指引。
> 若将来需要「保留通知只去掉一行」，必须由上游提供隐藏该行的扩展点，不得改 pi 文件。

## 5. 非目标

- 不改 pi / pi-tui 的 `node_modules` 任何文件（不 wrap、不替换 bundle）。
- 不改 `read` / `edit` 的折叠显示（`read` 折叠态本就为空；`edit` 是自绘 diff 结果，`ctrl+o` 语义与其它工具不同，本次不碰）。
- 不改任何颜色 token（工具栏绿底等外观由 pi 主题与 `ToolExecutionComponent` 继续负责）。
- 不改 DSH 面板（`client.js`）的任何渲染。

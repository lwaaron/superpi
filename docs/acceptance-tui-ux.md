# 命令行窗口：身份、工具块三态折叠、状态图标、footer 入口与项目列表的验收标准（0.73.0 起，0.74.0 追加项目列表选中项）

> 本文是**标准**，先于代码存在。它定义用户 2026-12-18 各条指令做完是什么、怎么独立复算。
> 唯一账本：`docs/parity.md`；唯一门禁规模真源：`test/gate-inventory.json` + `npm test`。
> 前一轮的外观约定见 `docs/acceptance-tui-output.md`（其规则在本文继续成立，仅把折叠上限扩成三态）。

## 0. 需求原文与边界

用户 2026-12-18 在命令行窗口（pi TUI）截图并提出四条：

1. **身份**（图 1）：agent 回答「我是 pi，一个运行在 SuperPi 里的编码 agent」——**让这个 Agent 的回答的身份都应该是 SuperPi，而不是 Pi**。
2. **绿色工具块**（图 1 红框）：**绿色背景的都最多显示两行必要数据，其它折叠，点击之后展开，再点击展开全部，再点击回到初始化两行**。
   图里红框包含两类绿色块：`bash` 的输出结果块（`... (N earlier lines, ctrl+o to expand)` + 最后一行）与 `$ node -e "` 多行命令的调用块。
3. **输入框状态图标**（图 2 红框）：输入框左上角的对号**错位了**，**美化一下**，**颜色和右侧的文案「本轮已结束」保持一致**。
4. **footer 入口**：点击右下角的 `home` 应**跳转到项目列表页面**，而不是新启会话；在 `home` 左侧增加一个 **`New session`** 按钮，点击之后**在当前目录下新起一个会话窗口**。
5. **项目选择列表**（同一会话追加）：在项目选择列表**第一个位置**增加一项：`选择新的文件夹 / Select a new folder as the project`；用户切换项目时**按向上键**即可选择新的文件夹，用户输入**新文件夹绝对路径**，确定后**进入该文件夹项目的新会话窗口**。
6. **项目列表默认选中项与圆点标记**（0.74.0 追加）：点击**左下角项目文件路径**（含 `⇄` 图标）弹出的项目列表，**选中的应该是当前项目的选项**；点击**右下角 `home`** 弹出的项目列表，**选中的应该是第一项** `选择新的文件夹 / Select a new folder as the project`；**第一项左侧也要有一个空心圆圈 `○ `**，**实心圆 `● ` 代表当前项目**，空心圆 `○ ` 代表其它可选项目（与选择新的文件夹项同一标记）。

范围只限**命令行窗口**（`src/superpi-cli.mjs` 启动的 pi TUI）与 pi 各进程共享的系统提示；DSH 侧栏面板的渲染不在本次改动内。

## 1. 事实基线（pi 1.5.2 源码实测）

| 事实 | 依据（符号名） |
| --- | --- |
| pi 系统提示 preamble 写死 `You are a coding assistant running inside pi, a coding agent harness.`，另有 `docs` 段落提到 Pi 文档；这是模型自称 pi 的直接来源 | `dist/core/system-prompt.js` `buildSystemPromptSections()` |
| 扩展在 `before_agent_start` 里可修改 `event.systemPromptOptions.sections`（自定义 section 排在 `cwd` 之后，即提示末尾）；直接改 `systemPrompt` 会触发 `forceSystemPrompt` 整份重放（每轮一次缓存 miss） | `dist/core/agent-session.js`、`dist/core/extensions/types.d.ts`、`extensions/superpi-rules.ts` |
| 工具的 `renderCall` / `renderResult` 返回 pi-tui 组件；`ToolExecutionComponent` 给每块区域套 `MouseRegion`，`MouseRegion.handleMouse` **先派发给子组件**，子组件返回 `{handled:true}` 时才吞掉点击，否则调用 pi 的默认回调 `setExpanded(!expanded)` | `dist/modes/interactive/components/tool-execution.js`、`pi-tui/dist/components/mouse-region.js`、`pi-tui/dist/tui.js` `dispatchMouseEvent` |
| 同一次工具执行的 `renderCall` 与 `renderResult` 共享 `context.state`（`rendererState`）与 `context.invalidate()`（重新走 `updateDisplay()` 重绘整行并请求渲染） | `tool-execution.js` `getRenderContext()` / `invalidate()` / `updateDisplay()` |
| 折叠/展开由渲染器收到的 `options.expanded` 与 `context.expanded` 两个布尔值表达；`ctrl+o` 全局切换 `toolOutputExpanded` → `setExpanded` | `tool-execution.js`、`interactive-mode.js` |
| `bash` / `powershell` 的 `renderCall` 把整条命令放进一个 `Text`（多行命令会占多行）；`write` 的 `renderCall` 展开态显示全部内容；`read` 的 `renderResult` 折叠态返回空串、展开态显示全部（`maxLines = expanded ? lines.length : 10`）；`edit` 自绘 `Box`（标题 + 空行 + diff），`renderShell: "self"` | `dist/core/tools/renderers/{bash,write,read,edit}.js` |
| 输入框上边框由本仓库 `extensions/superpi-editor.ts` 的 `topBorder()` 绘制；`statusIcon('success')` 返回 `✔`（U+2714，`\p{Emoji}=true`，Windows 终端会按表情字体渲染成紫色双宽字形，而 `visibleWidth` 记 1 列 → 图标偏离框线、颜色不受 SGR 控制） | Unicode 属性实测、`extensions/superpi-editor.ts` |
| footer 由 `SuperPiFooter` 接管并绘制第 1 行：项目名 + `⇄` + 右对齐的 `EDITOR_ACTIONS`（当前仅 `settings` `home`）；`home` 当前提交 `/new` | `extensions/superpi-editor.ts` |
| `src/superpi-cli.mjs` 拥有 `pluginRoot` 与真实启动环境；启动脚本 `tools/launch-both.ps1` 负责选终端（便携 Windows Terminal / wt / conhost）并新开真实控制台窗口 | `src/superpi-cli.mjs`、`tools/launch-both.ps1` |
| **缺陷事实**：pi CLI 参数表只有 `--continue` / `--resume`，**没有 `--new`**；`tools/launch-both.ps1` 的 `-Resume new` 传 `--new`，实测 `Error: Unknown option: --new`（exit 1）——「新会话窗口」必须修正为不传真值续接参数 | `dist/cli/args.js` `parseArgs()`、`node src/superpi-cli.mjs --new --help` |
| 扩展清单 `EXTENSION_FILES` 决定安装与 RPC `--extension` 列表；`tuiOnly: true` 的扩展不进入 RPC 子进程 | `src/runtime-extensions.mjs` |
| `ctx.ui.select` → pi 的 `ExtensionSelectorComponent`：`selectedIndex = 0` 初始选中首项，构造参数**没有**初始下标/默认项选项，`↑` 用 `Math.max(0, i-1)` 不循环；`ctx.ui.input` 回车返回字符串、Esc 返回 `undefined`；`ctx.ui.notify(message, level)` 可提示错误 | `dist/modes/interactive/components/extension-selector.js`、`extension-input.js`、`interactive-mode.js` |
| `ctx.ui.custom(factory, options?)` 是 pi 公开的自定义对话框入口：`factory(tui, theme, keybindings, done)` 返回实现 `render(width)` / `handleInput(data)` 的组件，`done(result)` 结束并把 Promise resolve 为 `result`；对话框期间由 pi 接管焦点与渲染 | `dist/core/extensions/types.d.ts` `ExtensionUIContext.custom`、`dist/modes/interactive/interactive-mode.js` `showExtensionCustom()` |
| pi-tui 公开导出 `Container` / `Spacer` / `Text`（`@earendil-works/pi-tui`），pi-coding-agent 公开导出 `ExtensionSelectorComponent` / `DynamicBorder` / `keyHint` / `rawKeyHint`；`ExtensionSelectorComponent.selectedIndex` 在类型声明中是 `private`，不得从外部改写其私有状态 | `@earendil-works/pi-tui/dist/index.d.ts`、`@earendil-works/pi-coding-agent/dist/index.d.ts`、`extension-selector.d.ts` |
| 项目列表的入口在 footer 命中区：左下角项目名与 `⇄` 图标两个命中区都是 `kind: 'project'`；右下角 `home` 是 `kind: 'home'`；`dispatchFooterEntry` 目前把 `project`/`switch`/`home` 一视同仁调用 `runProjectSwitch`（无参数） | `extensions/superpi-editor.ts` `SuperPiFooter.projectRow()` / `handleMouse()`、`dispatchFooterEntry()` |

## 2. 规则与判据

| 编号 | 规则 | 可机械复核（判据） | 它要拦住的失效形态 | 通过标准 |
| --- | --- | --- | --- | --- |
| S1 | **SuperPi 身份**：新增 `extensions/superpi-identity.ts`，在 `before_agent_start` 把 `superpi_identity` section 写入 `systemPromptOptions.sections`（不返回 `systemPrompt`，保持增量缓存）。文本明确：对外身份是 SuperPi（唯一产品名/自称），涉及身份的回答一律自称 SuperPi，禁止自称 pi / pi coding agent；上下文里 preamble / 文档路径 / `.pi` 目录中的 pi 只是内部运行时名，不改变对外身份。 | 真 `.ts` 扩展经 jiti 加载；假 pi 触发事件后 `sections.superpi_identity` 存在且包含 SuperPi 与禁止自称 pi 的指令；返回值不带 `systemPrompt`；连续两轮幂等；`systemPromptOptions` 缺失或异常不抛。 | 只写进 `AGENTS.md`（模型把它当项目说明，不覆盖 preamble）；返回 `systemPrompt` 导致每轮整份重放缓存失效；只在面板或只在命令行生效。 | 断言全过；扩展不标 `tuiOnly`，RPC `--extension` 与 TUI 安装清单都包含它。 |
| S2 | **三态折叠（全部绿色内置工具块）**：按一次工具执行（`renderCall` + `renderResult` 共享 `context.state.superpiPreviewStage`）维护 `0 折叠 / 1 展开 / 2 全部`。折叠态预览区 ≤ **2** 个视觉行（沿用 0.72.0：shell 取末尾、write/grep/find/ls 取开头，提示行占预算）；展开态预览区 ≤ **5** 个视觉行（含提示行，仍给出 `... (N …, ctrl+o to expand)`）；全部态不裁剪。范围覆盖 `bash`/`powershell`/`write`/`read`/`grep`/`find`/`ls`/`edit` 的 call 与 result 两槽位。 | 真 `ToolExecutionComponent` 集成（9 行 shell 输出）：折叠非空预览 ≤2；点击后 ≤5 且多于 2；再点击全部 9 行；再点击回到 2 行。纯函数断言各 stage 行数、N 值精确。 | 只改结果不改多行命令调用块；展开态直接等于全部（9 行输出第一次点击就全部出现，第二次点击无变化）；中间态丢失提示行或 N 算错；把 `read`/`edit` 漏在规则之外。 | 所有目标工具三态渲染断言通过。 |
| S3 | **点击循环**：在工具块任意区域左键 `click`：`0 → 1 → 2 → 0`，每次推进后调用 `context.invalidate()` 让整块立即重绘；`press`、`move`、右键不触发循环（右键在 Windows 是 pi 的粘贴手势）；`ctrl+o`（`expanded=true`）仍显示全部内容且把本地 stage 归零；全局展开态下点击交回 pi 的默认行为（收起），不吞点击。 | 真 `ToolExecutionComponent.handleMouse({type:'click', button:'left', ...})` 在调用行与结果行分别点击验证循环；右键/移动返回未消费；`setExpanded(true)` 后全部行出现；`setExpanded(false)` 回到折叠两行。 | 点击直接走 pi 默认的布尔切换（永远只有两态）；press 触发两次导致跳过状态；点击被外层吞掉没反应；全局 `ctrl+o` 能力退化。 | 断言全过。 |
| S4 | **各工具的三态行规则**：① `bash`/`powershell` 调用块：保留第 1 个视觉行（`$ cmd` 标题行），其后命令续行按预览预算裁剪（stage0 1 行数据 + 提示；stage1 ≤5；stage2 全部）；② shell 结果：stage0 `... (N earlier lines, …)` + 最后 1 行；stage1 提示 + 最后 4 行；stage2 全部；③ `write` 调用：标题行 + 空行 + 首行 + `... (N more lines, T total, …)`；stage1 标题 + 前 4 行 + 提示（N=T−4）；stage2 全部；④ `grep`/`find`/`ls`：同 write 取开头，保留 `[Truncated: …]` 告警；⑤ `read`：stage0 保持 pi 折叠态（只有标题行；compact 资源带 `(ctrl+o to expand)` 提示），stage1 标题 + 预览 ≤5 行，stage2 全部；⑥ `edit`：标题行 + 空行 + diff 预览按同一预算裁剪（stage0 1 行 diff + 提示，stage1 ≤5 行，stage2 全部）。 | 纯函数 + 真组件渲染；提示数字 N/T 逐条精确；告警、计时、`toolOutput`/语法高亮颜色保留。 | 数字按「剩余行」胡算；把告警/计时裁掉；`write`/`edit` 空行被算进内容预算导致只剩空行。 | 断言全过。 |
| S5 | **保留既有能力**：shell 的颜色/`Spacer(1)`/`Took`·`Elapsed`/截断告警/`fullOutputPath` 尾剥离/图片回退/ANSI 与控制字符清理；write 语法高亮；grep/find/ls 告警；`PreviewCap` 缓存与 `invalidate` 透传；`read`/`edit` 的内层组件实例继续复用。 | 既有 T22–T58 断言（按三态更新期望）全部继续通过；新增 read/edit 包装的复用断言。 | 为做三态把 0.71/0.72 已有能力改弱。 | 既有断言零删除（只按新行为更新期望值）。 |
| S6 | **状态图标**：`statusIcon('success'/'warning')` 返回 `✓`（U+2713）、`statusIcon('error')` 返回 `✕`（U+2715）——都是单列宽、非 Emoji 字符（`\p{Emoji}=false`、`visibleWidth=1`），不再用 `✔`/`✖`。图标与右侧文案共用 `STATUS_RGB[phase]` 的同一个 SGR 颜色序列，紧邻相同时只出现一次重置；上边框整行 `visibleWidth === 渲染宽度`，窄终端仍保留 `✓ 本轮已结束`。运行帧月相与 `○` 不变。 | 字符属性断言；`statusIcon` 返回值断言；真 `editor.render(width)` 上边框断言：含 `sgrFg(STATUS_RGB.success)+'✓'+ reset + ' '+ 同色文案`、行宽等于 width（宽/窄两档），且不含 Emoji 字符。 | 只换颜色没换字形（emoji 字体覆盖 SGR）；用双宽字符导致框线错位；把面板端的图标也顺手改了（越界）。 | 断言全过。 |
| S7 | **footer 入口顺序与命中**：`EDITOR_ACTIONS = [settings, New session, home]`（`New session` 位于 `home` 左侧、文案大小写严格 `New session`；`home` 仍全小写）。三个入口都在 footer 第一行右对齐、是命中区（首字符与末字符都能点）、悬停变亮、空隙不触发动作。 | `EDITOR_ACTIONS` 顺序断言；真 `SuperPiFooter.render(96)` 文本顺序 `settings` < `New session` < `home` 且 `trimEnd().endsWith('home')`；`handleMouse` 点首/末字符与空隙断言。 | 加了入口没登记命中区（0.9.9 的历史事故）；顺序放错；`New session` 被写成 `new session`/`New Session`。 | 断言全过。 |
| S8 | **home → 项目列表**：点 `home` 不再提交 `/new`，而是走 `switchProjectVia` 的项目列表选择（0.74.0 起是 `ctx.ui.custom` 的自定义选择器，标题含「项目」）；**入口区分默认选中项**：`project`/`switch`（左下角项目路径与 `⇄`）传 `initial: 'current'`，`home` 传 `initial: 'first'`；运行中点击不打断会话；移除 `HOME_COMMAND` 死代码。 | `dispatchFooterEntry('home', ctx, deps)` 断言调用 `runProjectSwitch('first')` 且不调用 `submit('/new')`；`project`/`switch` 传 `'current'`；`switchProjectVia` 用假 `SessionManager` + 假 `ui.custom`（运行真实 `ProjectPickerComponent` 并喂按键）选目标项目 → `ctx.switchSession` 被调用；选择当前项目/取消时不切换。 | home 仍提交 `/new` 新启会话；三个入口不分入口、默认选中项一致；顺手把项目切换图标功能弄坏。 | 断言全过。 |
| S9 | **New session → 当前目录新会话窗口**：`src/superpi-cli.mjs` 在加载 pi 前把 `SUPERPI_PLUGIN_ROOT` 设为自身 `pluginRoot`（显式非空值保留）。点 `New session` 时取 `ctx.sessionManager.getCwd()`，拼出 `pwsh -NoProfile -ExecutionPolicy Bypass -File <root>/tools/launch-both.ps1 -NoWeb -Resume new -WorkDir <cwd>`，以 `stdio: 'ignore', windowsHide: true` 异步启动（不设 `detached`——Windows 下 `detached` + 隐藏宿主实测不执行）并 `unref()`；不阻塞、不修改/中断当前会话。缺 `SUPERPI_PLUGIN_ROOT` 或启动异常时 `ui.notify` 报错不抛。`tools/launch-both.ps1` 的 `-Resume new` 不再传 `--new`（pi 无此参数），改为不带续接参数（真正开新会话）。 | 真子进程验证 `superpi-cli.mjs` 给桩 CLI 注入 `SUPERPI_PLUGIN_ROOT`（且显式值保留）；纯函数 `buildNewSessionLaunch()` 逐参数断言；`launchNewSessionWindow()` 注入假 spawn 断言 command/args/cwd/options 及 `unref`；缺 root 返回错误；`launch-both.ps1` 源文件不含 `'--new'` 且 new 分支为空参；真 `pi --help` 参数表仍无 `--new`。 | 继续传 `--new` 导致新窗口直接报 `Unknown option` 退出；硬编码本机路径；同步阻塞 UI；Windows 下 spawn 隐藏成无窗口导致 pi 静默退出。 | 断言全过。 |
| S10 | **结构纯净**：新扩展 `superpi-identity.ts` 登记进 `EXTENSION_FILES`（不标 `tuiOnly`）与 `SELF_FILES`（`runtime:false`）；`superpi-tui-output.ts` 维持 `tuiOnly: true` 且仍只 import 官方公开入口与同目录 editor；`superpi-editor.ts` 不 import 内部 dist 路径；不改 pi / node_modules 任何文件。 | 清单断言、`rpcExtensionArgs` 断言、pi 真扩展加载器零 error、`interactive-mode.js` 通知代码仍在、导入清单断言。 | 身份扩展只装在 TUI 导致面板仍自称 pi；漏装 SELF_FILES；偷改 pi 文件。 | 断言全过。 |
| S11 | **门禁与账本**：新增 `test/tui-identity.mjs` 并登记 `gate-inventory.json` 与 `SUITE_GATES`；`tui-chrome` / `tui-editor` 规模只升不降；版本四处一致 `0.74.0`（`package.json` / `package-lock.json` / `CONTRACT_VERSION` / `INTEGRITY_VERSION`）；`npm test` 退出码 0。 | `npm test` + `node test/gate-inventory.mjs --print`。 | 漏登记、版本漂移、门禁假绿。 | 全绿。 |
| S12 | **项目选择：新文件夹选项第一项**：项目列表 `labels[0]` 固定为 `PROJECT_MARK_OTHER + NEW_FOLDER_PROJECT_LABEL = '○ 选择新的文件夹 / Select a new folder as the project'`（精确中英文、` / ` 与左侧空心圆）；其后是已有项目（当前项目 `● ` 置顶、其它项目 `○ `）；当前 cwd 若不在 `listAll()` 结果中（全新文件夹无会话）也补一项 `● <当前路径>   0 个会话` 置顶，保证当前项目项恒存在；即使 `listAll()` 为空也仍显示新文件夹第一项；选中第一项（index 0）转入 `ctx.ui.input` 路径输入；选中已有项目逻辑不变。 | `buildProjectPickerModel` 纯函数断言 `labels[0]` 精确、当前项目 `● `、其它 `○ `；假 `SessionManager` + 假 `ui.custom` 断言空项目列表仍可选新文件夹且当前项目项仍出现。 | 第一项没有圆圈；加在末尾导致按 ↑ 选不到；文案大小写/斜杠错；无历史项目时列表缺当前项目或直接报错。 | 断言全过。 |
| S13 | **新文件夹路径输入与切换**：选择第一项后 `ctx.ui.input('选择新的文件夹：输入文件夹的绝对路径…', …)`；`validateNewProjectFolder()` 接受绝对路径并规范化（去首尾空白、去成对引号、`path.resolve`），拒绝空值/相对路径/不存在/非目录并给出中文错误；`switchToNewFolderVia` 对无效输入 `ui.notify(message,'error')` 后**重新输入**直到合法或取消（`undefined`）；合法路径若等于当前 cwd 返回「已经在」不切换；否则 `ensureProjectSession(SessionManager, path)` 建/取会话文件并 `ctx.switchSession(file)`，`header.cwd` 为目标文件夹；`ui.input` 不可用返回明确错误。 | 纯函数 `validateNewProjectFolder` 逐类断言；假 `ui.input` 队列喂 `['relative','missing','file','valid']` 断言 3 次 error 通知后成功；取消不调 `switchSession`；目标会话 header `cwd` 精确；空项目列表下同样成功。 | 相对路径或文件被当成项目；输入错误后直接退出或死循环；不创建会话文件或 cwd 没写进 header；取消后仍切换。 | 断言全过。 |
| S14 | **默认选中项按入口决定**：`dispatchFooterEntry` 把 `project` / `switch` 映射成 `initial: 'current'`，把 `home` 映射成 `initial: 'first'`；`switchProjectVia(ctx, SessionManager, { initial })` 经纯函数 `buildProjectPickerModel(projects, currentKey, initial)` 得出 `initialIndex`：`first` 恒为 0（新文件夹第一项），`current` 为当前项目在 `labels` 中的下标（新文件夹占 0，项目从 1 起；`groupProjects` 当前项目置顶，通常为 1），当前项目一切情况下都存在因此 `current` 必定指向 `●` 行；`initial` 缺省为 `'first'`。 | 纯函数断言 `initialIndex`：`first` → 0、`current` → 当前项目行下标（含当前项目被补进列表的情况）；`dispatchFooterEntry` 注入依赖断言传参；`switchProjectVia` 经真实 `ProjectPickerComponent` 断言打开时 `selectedIndex` 等于期望值。 | 两个入口默认都停在第一项（点项目路径仍不指向当前项目）；初始下标算错（把新文件夹项偏移漏算）；`current` 在无历史会话时指空。 | 断言全过。 |
| S15 | **圆点标记**：第一项 `○ 选择新的文件夹 / Select a new folder as the project`；当前项目行 `● <路径>   N 个会话`；其它项目行 `○ <路径>   N 个会话`（临时项目尾缀 `  [临时]` 保留）。圆点与空格在行文本的最左侧（游标 `→ ` 由选择器另加在前，不替换圆点）。既有 `NEW_FOLDER_PROJECT_LABEL` 常量仍是纯文案，不把圆点混进常量；带圆点的完整首项由 `PROJECT_MARK_OTHER + NEW_FOLDER_PROJECT_LABEL` 组成。 | `buildProjectPickerModel` 的 `labels` 逐项前缀断言；组件渲染文本断言：选中第一项时同时出现 `→ ` 与 `○ `，选中当前项目时出现 `→ ` 与 `● `。 | 第一项漏圆圈；把 `○` 当前错误地加到当前项目上（当前必须是 `●`）；把圆点写进常量导致其它处文案错。 | 断言全过。 |
| S16 | **自定义选择器 `ProjectPickerComponent`（走官方 `ctx.ui.custom`）**：`switchProjectVia` 不再调用 `ctx.ui.select`（其 `ExtensionSelectorComponent` 固定从 0 开始且无初始下标参数、私有字段不可从外部改写），改为 `ctx.ui.custom((tui, theme, keybindings, done) => new ProjectPickerComponent(model, done, { tui, theme, keybindings }))`；组件继承 pi-tui 公开 `Container`，只用公开导出（`Container` / `Spacer` / `Text` / `matchesKey` / 注入的 `theme` 与 `keybindings`），不导入 pi 内部 dist、不改 pi 文件、不改写 pi 组件私有状态。视觉与 pi 选择器一致：上下 `─` 边框（`border`）、标题 `accent` + `bold` 且左右各 1 格内边距；列表每行 1 格内边距，选中行前缀 `→ `（`accent`）+ 文案（`accent`），非选中行前缀两空格 + 文案（`text`）；可视 10 行，窗口以选中行为中心并夹在列表边界内，超出窗口时在列表后显示 muted 的 `  (n/total)`；底部提示行 `↑↓ navigate  enter select  escape/ctrl+c cancel`（键名取自注入的 `keybindings.getKeys()`，`dim` 键 + `muted` 说明）。键位：`tui.select.up` / `k` 上移、`tui.select.down` / `j` 下移（到边界钳制不循环）、`tui.select.confirm` / `\r` / `\n` 确认（`done(selectedIndex)`）、`tui.select.cancel` 取消（`done(undefined)`）；确认/取消只结算一次（`finished` 幂等）；其它键不误触发。宿主没有 `ui.custom` 时 `switchProjectVia` 返回中文错误 message 不抛。 | 真 `.ts` 扩展经 jiti 加载；直接用真实 `KeybindingsManager` 默认键位与真 `Container`/`Text` 渲染组件：断言边框/标题/行前缀/提示文案/选中下标；断言上下键与 `j`/`k`、确认、Esc、Ctrl+C 的返回值与 `selectedIndex` 变化及边界钳制；断言 13 项列表在靠后选中时只渲染 10 行 + `(n/total)`，窗口居中且 `(n/total)` 数值精确；断言组件源只从 `@earendil-works/pi-coding-agent` / `@earendil-works/pi-tui` 公开入口与同目录模块导入且不含 `ui.select` 调用。 | 继续用 `ctx.ui.select` 导致无法按入口预选；照搬/修改 pi 的 `ExtensionSelectorComponent` 内部私有字段（升级即碎）；键盘导航无效或循环跑出边界；列表超 10 项溢出屏幕；确认后重复 resolve；用非公开 `dist/` 导入。 | 断言全过。 |

## 3. 全量测试用例

### 3.1 身份扩展（`test/tui-identity.mjs`，新增门禁）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| I01 | 用 jiti + pi 同款 alias 加载 `extensions/superpi-identity.ts` | `default` 为函数，导出 `IDENTITY_SECTION_NAME` / `IDENTITY_GUIDANCE` / `applyIdentityToOptions` |
| I02 | `IDENTITY_SECTION_NAME` 符合 pi section 命名规则（小写字母开头，仅 `[a-z0-9_-]`，不等于 `preamble`） | 正则断言 |
| I03 | 固定文案明确声明对外身份为 `SuperPi`，并禁止以 `pi` / `pi coding agent` 自称 | 逐条子串断言 |
| I04 | 文案解释内部 `pi` 引用（preamble / 文档 / `.pi` 目录）不改变对外身份 | 子串断言 |
| I05 | 假 `pi` 的 `before_agent_start` 处理器写入 `systemPromptOptions.sections.superpi_identity` | 真 `.ts` 扩展事件调用 |
| I06 | 处理器返回值不带 `systemPrompt`（避免 forceSystemPrompt 整份重放） | `result === undefined` 或对象无 `systemPrompt` |
| I07 | 连续两轮同一 section 幂等（字符串相同、不重复追加） | 两次触发比较 |
| I08 | 事件缺 `systemPromptOptions` / `sections` 为坏类型时不抛且能补建 sections | 不抛 + 断言 |
| I09 | 扩展工厂对空 `pi` / 无 `on` 不抛 | 假对象调用 |
| I10 | 扩展不标 `tuiOnly`（面板 RPC 子进程也加载） | `EXTENSION_FILES` 条目无 `tuiOnly`、`rpcExtensionArgs` 临时目录包含它 |
| I11 | `SELF_FILES` 登记 `extensions/superpi-identity.ts`（`runtime:false`） | `index.js` 源断言 |
| I12 | 真 pi 扩展加载器（`discoverAndLoadExtensions`）从临时 agentDir 加载全部扩展零 error，且身份扩展被发现 | 断言 |
| I13 | 源文件只依赖 `./superpi-brand.mjs`（无第三方/无内部 dist 路径） | import 清单断言 |
| I14 | 与用户规则共存：规则扩展与身份扩展都触发后两个 section 同时存在，且身份 section 在 `sections` 键序的最后（提示最末） | 模拟两个处理器顺序执行断言 |
| I15 | pi 系统提示 builder 合成结果中 `sections` 包含 `<superpi_identity>` 且位于 `<user_defined_rules>` 之后 | 调 `buildSystemPromptSections` 纯函数（用拼装后的 sections） |

### 3.2 工具块三态与点击（`test/tui-chrome.mjs` 扩展）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| C01 | 常量：`MAX_PREVIEW_ROWS=2`、`EXPANDED_PREVIEW_ROWS=5`、`PREVIEW_STAGES` 语义 0/1/2 | 导出断言 |
| C02 | `previewStage(state)` 对缺失/非法值归一为 0；`advancePreviewStage` 走 `0→1→2→0` | 纯函数断言 |
| C03 | 9 行 shell 输出 stage0：2 非空行（提示 N=8 + 最后一行） | 既有 T22–T24 更新为三态入口 |
| C04 | 同一输出 stage1：总非空行 = 5（提示 N=5 + 最后 4 行），不含更早的中间行 | 真组件断言 |
| C05 | stage2：9 行全部出现、无提示 | 断言 |
| C06 | 真 `ToolExecutionComponent` 点击循环：初始 2 → click 5 → click 9 → click 2 | 真 `handleMouse` 左键 click 断言 |
| C07 | 点击调用行（第 0 行区域）与点击结果行都能推进同一 stage | 两处坐标各点一次，验证共享 `context.state` |
| C08 | 右键 click、move、press 不推进 stage | 返回未消费 / 行数不变 |
| C09 | `setExpanded(true)`（ctrl+o）显示全部且本地 stage 归零；点击后 pi 默认收起回折叠 2 行 | 真组件断言 |
| C10 | 3 行输出 stage0 提示 N=2 + 最后一行；stage1 全部 3 行；stage2 仍 3 行 | 断言 |
| C11 | 2 行 / 1 行 / 空输出 stage0、stage1、stage2 均不出现提示、不抛 | 断言 |
| C12 | 窄宽度 20 列长输出三个 stage 都满足各自上限（≤2 / ≤5 / 全部视觉行） | 断言 |
| C13 | 多行 `bash` 调用块（`node -e "..."` 9 行）：stage0 标题行 + 1 续行 + 提示（非空 3 行）；stage1 标题 + 4 续行 + 提示（非空 6 行）；stage2 全部 10 行 | 真 `ToolExecutionComponent('bash')` 断言 |
| C14 | 单行 `$ echo hi` 调用块三态都只有 1 行，不出现提示 | 断言 |
| C15 | `write` 30 行：stage0 标题+首行+提示 N=29/T=30；stage1 标题+前 4 行+提示 N=26/T=30；stage2 全部 30 行 | 真组件断言 |
| C16 | `write` 2 行 stage0 原样；3 行 stage0 提示 N=2；stage1 3 行全出现 | 断言 |
| C17 | `grep` 20 行：stage0 首行+提示 N=19；stage1 前 4 行+提示 N=16；stage2 20 行 | 真组件断言 |
| C18 | `find` / `ls` 同三态规则 | 真组件断言 |
| C19 | `grep`/`find`/`ls` 告警 `[Truncated: …]` 在三个 stage 都保留，且不被算进预览行预算 | 断言 |
| C20 | `read`：stage0 仅标题（普通文件无提示）；stage1 标题 + 预览 ≤5 行（含提示）；stage2 全部文件行 | 真组件（临时文件）断言 |
| C21 | `edit`：通过包装器 + 假内层行断言 stage0 标题/空行 + 1 行 diff + 提示，stage1 ≤5 行预览，stage2 全部；真 `resolver('edit')` 返回包装对象而非原对象 | 纯函数 + 引用断言 |
| C22 | 计时行 / 截断告警 / 图片回退 / `fullOutputPath` 尾剥离在 stage0/1/2 都保留 | 断言 |
| C23 | stage1 提示按终端宽度截断不折行 | 窄宽度断言 |
| C24 | `PreviewCap` 缓存：同宽度命中、换宽度重算、`invalidate()` 清缓存并透传内层；`handleMouse` 点击循环后调用 `invalidate()` | 断言 |
| C25 | 包装器复用 `lastComponent`（内层实例不重建）；read/edit/未知/MCP 的 resolver 行为更新（`read`/`edit` 包装，`mcp__*`/未知透传同一引用） | 断言 |
| C26 | `next()` 只调一次；`next()` 为 undefined 原样返回；工厂无 API 不抛 | 既有 T18/T19/T14 保留 |

### 3.3 状态图标与 footer（`test/tui-editor.mjs` 扩展）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| E01 | `statusIcon('success') === '✓'`、`statusIcon('warning') === '✓'`、`statusIcon('error') === '✕'` | 精确断言 |
| E02 | `✓`/`✕` 的 `\p{Emoji}` 为 false，`visibleWidth` 为 1；不再含 `✔`/`✖` | 属性断言 |
| E03 | 成功/警告上边框：图标与右侧文案使用同一 `STATUS_RGB`：渲染串等于 `sgrFg(color) + '✓' + RESET + sgrFg(color) + ' ' + 文案 + RESET` 的组成 | 精确 SGR 片段断言 |
| E04 | 宽 60 / 窄 22 下上边框 `visibleWidth === 渲染宽度` 且窄宽度保留 `✓ 本轮已结束` | 既有断言更新字号 |
| E05 | 运行帧 8 个月相、双宽、无 VS16 的既有断言保留 | 既有断言保留 |
| E06 | `EDITOR_ACTIONS` 恰为 `settings`、`New session`、`home`（顺序/大小写） | 精确断言 |
| E07 | footer 第一行顺序 `settings` < `New session` < `home`，右对齐，`home` 小写；`New session` 内含大写 N 其余小写 | 文本断言 |
| E08 | 点 `New session` 的首字符/末字符都触发 `new-session`；点台词空隙不触发；悬停变亮逻辑保留 | 既有通用命中不变量 + 新断言 |
| E09 | `dispatchFooterEntry`：`home` 调用项目切换并传 `initial='first'`，`project` / `switch` 传 `initial='current'`；均不提交 `/new`；运行中点击仍可分发 | 注入依赖捕获 `initial` 逐条断言 |
| E10 | `switchProjectVia` 假 `SessionManager` + 假 `ui.custom`（运行真实 `ProjectPickerComponent` 并喂按键）：选目标项目 → `switchSession(file)` 且返回 `{switched:true,cwd}`；选当前项目/取消 → 不切换；`ui.custom` 不可用 → 明确错误 message 不抛 | 既有项目切换断言保留 + 扩展 |
| E11 | `superpi-cli.mjs` 在加载 pi 入口前设 `SUPERPI_PLUGIN_ROOT`；真子进程（打桩 CLI）收到该值；显式非空值保留 | 真子进程断言 |
| E12 | `buildNewSessionLaunch`：`pluginRoot` + `cwd` → `{args}` 包含 `-NoWeb`、`-Resume new`、`-WorkDir <cwd>`、`-NoProfile`、`-ExecutionPolicy Bypass`、`-File <root>/tools/launch-both.ps1`；缺 root 返回 null | 纯函数断言 |
| E13 | `launchNewSessionWindow` 注入假 spawn：以 `windowsHide: true`、`stdio: 'ignore'` 启动并 `unref()`（不设 `detached`）；spawn 抛错返回错误信息不抛；缺 root 返回错误 | 断言 |
| E14 | `dispatchFooterAction('new-session', ...)` 用当前 `sessionManager.getCwd()` 调启动器；不提交消息、不要求 idle | 断言 |
| E15 | 运行中点击 `home` / `New session` 不触发「运行中无法切换」拦截（home 走项目选择、new-session 开新窗口），`settings` / `model` / `thinking` 仍按原路径 | 断言 |
| E16 | `tools/launch-both.ps1` 的 `-Resume new` 不再传 `--new`，改为空参；`src/superpi-cli.mjs --help` 无 `Unknown option: --new` 回归；pi `dist/cli/args.js` 无 `--new` 分支（事实核对） | 源码/命令断言 |
| E17 | 安装清单包含 `superpi-identity.ts` 且顺序在 `superpi-rules` 之后（保证身份 section 在规则之后注入） | 清单索引断言 |
| E18 | 新文件夹项目选项与路径输入：`NEW_FOLDER_PROJECT_LABEL` 精确文案；列表 `labels[0] === '○ ' + NEW_FOLDER_PROJECT_LABEL`；`validateNewProjectFolder` 接受引号/空白/尾分隔符的绝对目录并规范化，拒绝相对/不存在/文件/空；输入合法目录 → `switchSession` 且新会话 header.cwd 为目标目录；无效输入循环（relative/missing/file）各一次 error 通知后接受合法输入；取消输入不切换；输入当前项目目录返回「已经在」；空历史项目仍可用 | `test/tui-editor.mjs` ⑥c |
| E19 | `buildProjectPickerModel`：`labels[0] === '○ 选择新的文件夹 / Select a new folder as the project'`；当前项目行 `● ` 前缀，其它项目 `○ ` 前缀，临时后缀保留；`initial==='first'` → `initialIndex===0`；`initial==='current'` → 当前项目行下标（含新文件夹偏移）；当前项目不在 projects 时 `initialIndex===0`；缺省 `initial` 视为 `'first'` | 纯函数断言 |
| E20 | `ProjectPickerComponent` 渲染：真 `Container`/`Text`/`Spacer` + 真 `KeybindingsManager` 默认键位；首行为 `─` 边框、标题 `accent`+`bold`、选中行是 `→ ` + label（`accent`）、其它行两空格（`text`）、底部提示含 `↑↓ navigate`、`enter select`、`escape/ctrl+c cancel`、尾行 `─`；非空行可见宽度等于渲染宽度 | 真组件 `render(width)` 断言（剥离 ANSI 后逐行） |
| E21 | 键位：`↑`/`k` 上移、`↓`/`j` 下移且不循环（首项再上仍 0、末项再下仍末项）；`\r`/`\n`/`tui.select.confirm` 确认后 `done(selectedIndex)` 恰一次、`selectedIndex` 保持不变到返回；Esc / Ctrl+C 取消 `done(undefined)`；结算后继续喂键不再调用 `done`；无关字符不移动不确认 | 组件 `handleInput` 断言 |
| E22 | 滚动窗口：13 项列表（新文件夹 + 12 项目）；选中第 1 项（index 0）渲染前 10 行 + `(1/13)`；选中第 9 项（index 8）窗口居中显示 index 3..12 + `(9/13)`；选中末项 index 12 显示 index 3..12 + `(13/13)`，实际列表行恒 ≤10；≤10 项时不显示 `(n/total)` | 组件 `render(80)` 断言 |
| E23 | `switchProjectVia` 入口默认项：`{ initial: 'current' }` 时真组件打开瞬间 `selectedIndex === 1`（当前项目行，此时屏上 `→ ` 在 `● ` 行）；`{ initial: 'first' }` 时 `selectedIndex === 0`（新文件夹行 `○ `）；直接回车分别得到「已经在」提示（不切换）/ 进入路径输入流程 | 假 `ui.custom` 记录打开时组件快照 + 真实按键断言 |
| E24 | 结构：`switchProjectVia` 源码走 `ctx.ui.custom`、不再出现 `ui.select`；`ProjectPickerComponent` 继承 `Container` 且仅从 `@earendil-works/pi-coding-agent` / `@earendil-works/pi-tui` 公开入口与 `./` 模块导入（扩展文件 import 清单断言）；`project`/`switch`/`home` 三个 kind 经 `dispatchFooterEntry` 正确映射初始项 | 源码 import 清单 + 组件原型断言 |

### 3.4 门禁登记与版本

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| G01 | `test/tui-identity.mjs` 进入 `SUITE_GATES` 且登记下限，实测 ≥ 登记 | `npm test` |
| G02 | `tui-chrome` / `tui-editor` 登记值按实测上调，不下降 | `gate-inventory.json` |
| G03 | 版本四处一致 `0.74.0` | `version.mjs` / `parity.mjs` |
| G04 | `npm test` 退出码 0、全部登记门禁实测 ≥ 下限 | 全量 |

## 4. 端到端验收步骤

| 编号 | 步骤 | 通过判据 |
| --- | --- | --- |
| E2E-01 | `npm run superpi:editor` 同步本机扩展并重启命令行窗口；问「你是谁？你是什么产品？」 | 回答身份为 SuperPi，不自称 pi（可说明内部运行时机制，但身份是 SuperPi） |
| E2E-02 | 让 agent 跑 9 行输出的 `bash` 命令 | 绿色结果块折叠态 2 行：折叠提示 + 最后一行；调用行单行 |
| E2E-03 | 左键点该绿色块任意位置 | 展开态显示 5 行（提示 N=5 + 最后 4 行），中间行仍不可见 |
| E2E-04 | 再点一次 | 全部 9 行显示，无提示 |
| E2E-05 | 再点一次 | 回到初始 2 行（提示 N=8 + 最后一行） |
| E2E-06 | 跑多行命令 `node -e "…"`（含换行） | 调用块折叠态不超过「标题行 + 1 续行 + 提示」；点击两次依次展开 5 行预览 → 全部命令；再点回折叠 |
| E2E-07 | 触发一次 `write` 大文件、`read` 大文件、`grep` 多结果 | 三类绿色块折叠态都不超过 2 行预览；点击按 2 → 5 → 全部 → 2 循环 |
| E2E-08 | 一轮正常结束后看输入框左上角 | 对号是单列文本字形 `✓`，与「本轮已结束」同色（绿色系）、不偏位，整条上边框右端对齐 |
| E2E-09 | 点 footer 的 `home` | 弹出项目列表（自定义 `ProjectPickerComponent`，样式与 pi 选择器一致）；光标 `→` 默认在**第一项** `○ 选择新的文件夹 / Select a new folder as the project` 上；不新启会话、当前会话保留 |
| E2E-10 | 点 `New session` | 在当前项目目录新开一个真实控制台窗口运行全新 SuperPi 会话；当前窗口不受影响；新窗口无 `Unknown option: --new` |
| E2E-11 | 按 `ctrl+o` 再点任意绿色块 | `ctrl+o` 仍展开全部；点击后收起回初始 2 行 |
| E2E-12 | 右键点绿色块 / 鼠标移到块上 | 不改变展开状态；右键粘贴等既有行为不被吞 |
| E2E-13 | 点 footer `home` 打开项目列表（默认就在第一项）；直接回车；输入一个已存在文件夹的绝对路径并回车 | 列表第一行显示 `○ 选择新的文件夹 / Select a new folder as the project` 且左侧有 `→` 光标；回车后出现绝对路径输入框；输入合法目录后切换到该文件夹项目的新会话（新会话 header.cwd 为该目录），输入无效时提示并重新输入，Esc 取消不切换 |
| E2E-14 | 点 footer 左下角的项目文件路径（或 `⇄` 图标）打开项目列表 | 光标 `→` 默认在**当前项目**那一行（`● D:\...\   N 个会话`）上；第一项仍是 `○ 选择新的文件夹...`；直接回车提示「已经在 … 了」不切换；按 `↑` 到第一项可改选新文件夹 |
| E2E-15 | 两个入口分别打开项目列表后核对行首标记 | 第一项左侧为空心圆 `○ `；当前项目左侧为实心圆 `● `；其它项目左侧为空心圆 `○ `；`→ ` 游标作为独立前缀出现在默认选中行上，不替代圆点 |
| E2E-16 | 项目数量超过 10 个时打开列表并上下移动 | 仅显示 10 行窗口并随光标居中滚动，列表下方显示 `(光标位置/总数)`；到顶/到底不循环；Esc / Ctrl+C 取消不切换会话 |

## 5. 非目标

- 不改 pi / pi-tui 的 `node_modules` 任何文件，不改 `--new` 之外的上游 CLI 行为。
- 不改 DSH 面板（`client.js`）的渲染与面板端身份/图标/底部入口。
- 不改颜色 token 定义：状态图标只改用单列文本字形并沿用既有 `STATUS_RGB`；footer 入口继续用主题 `dim`/`accent`。
- 不重写 pi 的工具渲染器：仍以 pi 原生 renderer 为内层，只套预览裁剪与点击状态机。
- 不改写 pi `ExtensionSelectorComponent` 的私有字段、不改 pi 文件；项目选择器以 pi 公开的 `ctx.ui.custom` 与公开组件原语实现。

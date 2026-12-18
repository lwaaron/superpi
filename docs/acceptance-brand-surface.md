# 用户可见品牌面统一验收标准（0.75.0）

> 本文是**标准**，先于代码存在。它定义用户 2026-12-18 截图要求「用户能看到的都改成 SuperPi」做完是什么、怎么独立复算。
> 唯一账本：`docs/parity.md`；唯一门禁规模真源：`test/gate-inventory.json` + `npm test`。
> 上一轮可行性分析的分层结论沿用：产品可见界面与系统提示可改；上游依赖名、配置目录 `.pi`、环境变量名、内部标识与上游写死的低频子命令帮助保留，不在本次改动内。

## 0. 需求原文与边界

用户 2026-12-18 在命令行窗口截图中红框标出助手回答正文里的 Pi 字样：

- `pi --list-models`（红框 `pi`）
- `pi --provider odys-deepseek --model Deepseek-V4.1-Flash --thinking low --no-session --print "Reply with exactly: pong"`（红框 `pi`）
- `注意：SuperPi 面板的模型选择器由当前已运行的 pi 会话子进程通过 get_available_models 提供`（红框 `pi`）
- `pi CLI 的 /model 会即时重载`（红框 `pi`）

要求：**用户能看到的都要改**，按上一轮建议继续。按上一轮建议，落地三层：

1. **命令行启动头部**（默认显示的 Pi 标志 / 字标 / `Pi can explain ... extend Pi.` 引导语）→ 自定义 SuperPi 启动头部。
2. **系统提示词**（模型看到 `running inside pi` / `Pi documentation` 后会继续在回答里写 `pi --...`、`pi CLI`、`pi 会话子进程`）→ 请求出口字面替换 + 强化身份/CLI 命名约束。
3. **项目自身可见文案**（工具描述、模态说明、包描述、面板斜杠菜单说明、开发脚本提示）→ 清掉 Pi 品牌字样。

不在本次范围（上一轮已归类为保留）：

- 上游写死且无官方扩展点的低频文案：`superpi auth --help` / `superpi update --help` / 主帮助残留三行、`/bug` 免责声明、设置项说明、信任提示、tmux 提示、Radius 登录介绍、分享页标题、主题格式标题、彩蛋公告。
- 依赖包名与导入（`@earendil-works/pi-coding-agent` 等）、`piConfig` 字段名、扩展 API 参数名 `pi`、内部标识（`pi.share` / `pi.bug-report` / `AI_AGENT=pi`）、环境变量名（`PI_SKIP_VERSION_CHECK` 等）、配置目录 `.pi` / `~/.pi/agent`、上游链接 `pi.dev` / `earendil-works/pi`。
- 技术文档 / 注释 / AGENTS.md 中对上游 Pi 1.5.2 的真实技术指代。

## 1. 事实基线（pi 1.5.2 源码实测）

| 事实 | 依据 |
| --- | --- |
| `quietStartup` 默认 `false`，命令行启动默认显示内置头部；头部含写死的像素标志与文字字标 `Pi`（`pi-logo.js`，固定珊瑚红/蓝/黄配色）、写死的引导语 `Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.`（`interactive-mode.js:789`）、以及上游版本 `v1.5.2` | `dist/modes/interactive/interactive-mode.js:746-803`、`components/pi-logo.js`、`core/settings-defaults.js` |
| `ctx.ui.setHeader(factory)` 是官方替换启动头部的入口；`factory(tui, theme)` 返回组件；若组件实现 `setExpanded(expanded)`，pi 在 `setToolsExpanded`（`Ctrl+O`）与重载后会调用它；`setExtensionHeader` 创建后立即按当前 `toolOutputExpanded` 调一次 `setExpanded`；`quietStartup === true` 时内置头部是空 `Text("")`，此时扩展不应再覆盖显示头部 | `dist/core/extensions/types.d.ts` `setHeader`、`interactive-mode.js` `setExtensionHeader()` / `setToolsExpanded()` |
| pi-tui 公开导出 `Container` / `Spacer` / `Text` / `getKeybindings`；启动头部的键位名取自 `getKeybindings().getKeys(...)`（可跟随用户键位配置） | `@earendil-works/pi-tui/dist/index.d.ts`、`interactive-mode.js:758-788` |
| 系统提示 preamble 写死 `You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.`；`docs` 段写死 `Pi documentation (read only when the user asks about the harness itself, ...` 与 `- When reading pi docs or examples, ...` | `dist/core/system-prompt.js:80-104` |
| `systemPromptOptions.sections` 不允许 `preamble` 键（`buildSystemPromptSections` 抛错）；设置 `customPrompt`（`SYSTEM.md` / `--system-prompt`）会只生成 preamble 并跳过 `tools` / `rules` / `docs` 段；返回 `systemPrompt` 或 `forceSystemPrompt` 会走整份强制提示投影 | `dist/core/system-prompt.js` `buildSystemPromptSections()`、`docs/extensions.md` `before_agent_start`、`docs/configuration.md` |
| `before_provider_request` 是官方扩展事件：在 provider 载荷构造完成后、发送前触发；接收 `{ payload }`，返回 `undefined` 保持原样，返回其它值替换载荷；该改写不改变 `ctx.getSystemPrompt()` 与 transcript 结构化分段 | `docs/extensions.md:864-881`、`core/sdk.js` `transformProviderPayload`、`core/extensions/runner.js` `emitBeforeProviderRequest` |
| 各接口载荷的系统提示位置：OpenAI 兼容 `messages` 里 `role` 为 `system`/`developer` 的 `content` 字符串；OpenAI Responses `input` 数组里同角色消息（内容可能是 `[{type:'input_text',text}]`）；Anthropic `system` 文本块数组与 `messages` 里 `role:'system'` 项；Google `config.systemInstruction`（及可能的顶层 `systemInstruction`）；Bedrock `system` 数组 `[{text}]`；Mistral `messages` 里 `role:'system'`；pi-messages `context.messages` | `node_modules/@earendil-works/pi-ai/dist/api/{openai-completions,openai-responses,openai-responses-shared,anthropic-messages,google-generative-ai,bedrock-converse-stream,mistral-conversations,pi-messages}.js` |
| 面板斜杠菜单每项的说明（`desc`）直接取 `src/rpc-contract.mjs` `TUI_COMMANDS[].note`（`client.js slashItems()`） | `client.js:5325-5346` |
| 工具描述 / 模态原因 / 包描述是模型或用户可见文案 | `extensions/superpi-delivery.ts:786`、`extensions/superpi-modalities.mjs:137`、`package.json` `description` |

## 2. 规则与判据

| 编号 | 规则 | 可机械复核（判据） | 它要拦住的失效形态 | 通过标准 |
| --- | --- | --- | --- | --- |
| B1 | **启动头部品牌化**：TUI 扩展在 `install(ctx)` 里调用官方 `ctx.ui.setHeader(factory)` 注册 `SuperPiHeader`；替换内置头部（Pi 像素标志 / 字标与 `Pi can explain … extend Pi.`）。头部内容：第一行 `SuperPi`（`accent` + `bold`，与自定义选择器同一主题口径）加产品版本（读取 `SUPERPI_PLUGIN_ROOT/package.json` 的 `version`，形如 `v0.75.0`；读不到只显示字标，绝不显示上游 `1.5.2` 冒充产品版本）；紧凑档：一行键位提示（`getKeybindings` 动态键名，`muted ·` 分隔）+ `Press <expand-key> to show full startup help.`（`dim`）+ 空行 + 引导语；展开档：与 pi 内置一致的完整键位提示列表（`to interrupt` / `to clear` / `<key> twice to exit` / `to exit (empty)` / `to suspend` / `to delete to end` / `to cycle thinking level` / `to cycle models` / `to select model` / `to expand tools` / `to expand thinking` / `for external editor` / `/ for commands` / `! to run bash` / `!! to run bash (no context)` / `to queue follow-up` / `to edit all queued messages` / `to paste files on macOS, images, or text` / `drop files to attach`）+ 空行 + 引导语；引导语 `SuperPi can explain its own features and look up its docs. Ask it how to use or extend SuperPi.`。组件实现 `setExpanded(expanded)` 并接入 `Ctrl+O` 展开/收起，同时调用 `tui.requestRender()`；不得出现独立单词 `Pi` / `pi` 品牌字样。`quietStartup === true` 时**不调用** `setHeader`（尊重隐藏启动头部）；`setHeader`/`getSettings` 缺失或抛错时静默跳过，不让启动失败。 | 真 `.ts` 扩展经 jiti 加载；真 `Container`/`Text`/`Spacer`/`getKeybindings` 渲染：紧凑与展开两档文本逐条断言；`setExpanded(true/false)` 切换；`readBrandVersion` 用临时 `package.json` 断言；`aria` 无。空 `{}` 与 `quietStartup:true` 假上下文断言 `setHeader` 调用/不调用；假 `theme` 用真 `fg` 记录 token。 | 仍显示彩色 `Pi` 标志或 `Pi can explain…`；把上游版本 `v1.5.2` 当产品版本；Ctrl+O 失效或头部不跟随展开；`quietStartup:true` 时强行覆盖、把隐藏的头部又显示出来；空 env / 坏 package.json 抛错。 | 断言全过。 |
| B2 | **系统提示词出口品牌替换**：`extensions/superpi-identity.ts` 注册官方 `before_provider_request` 处理，对 provider 载荷里**系统角色**内容做精确短语替换（不改结构、不改用户/助手/工具消息、不改 transcript）：`running inside pi, a coding agent harness` → `running inside SuperPi, a coding agent harness`；`Pi documentation (read only when the user asks about the harness itself` → `SuperPi documentation (read only when the user asks about the harness itself`；`When reading pi docs or examples,` → `When reading SuperPi docs or examples,`。覆盖上述各接口系统字段（messages/input 的 system/developer、system 字符串/数组块/对象、systemInstruction、instructions、context.messages、config.systemInstruction）。命中时返回**新对象**（原载荷不被原地改写），未命中返回 `undefined`；幂等；任何异常返回 `undefined` 不外抛。 | 纯函数 `rewritePromptBrandText` / `rewriteProviderPayloadBrand` 逐接口夹具断言：替换后含 SuperPi 且不含旧短语；`role:'user'/'assistant'/'tool'` 内容中的同样文字保持原样；原载荷字符串不变；二次调用返回 `undefined`；空值/非对象/畸形输入不抛；事件处理函数被 `default` 注册且返回正确值。 | 只在 `sections` 里再追加一段（模型仍看到 `running inside pi`，回答继续写 `pi CLI`）；返回 `systemPrompt` / 用 `SYSTEM.md` 导致默认 tools/rules/docs 段丢失或整份提示投影缓存失效；改到用户消息；原地改写载荷导致其它扩展看到脏数据。 | 断言全过。 |
| B3 | **身份约束强化**：`IDENTITY_GUIDANCE` 保留「对外身份是 SuperPi、不是 Pi、禁止自称 pi/Pi/pi coding agent、解释内部 pi 参考不改变对外身份」；新增面向用户表述与命令行命名条款：产品名、命令行入口与一切面向用户的说明统一使用 SuperPi；命令行入口写作 `superpi`（源码目录为 `node src/superpi-cli.mjs`）；禁止在回答正文 / 命令示例 / 解释中使用 `pi --...`、`pi CLI`、`pi 会话子进程`、`pi 运行时` 等把 pi 当产品名的说法；上游包名 / 配置目录 `.pi` / 环境变量等原名仅作内部标识保留。 | 真 `.ts` 扩展加载；`IDENTITY_GUIDANCE` 子串断言（含 `superpi`、`node src/superpi-cli.mjs`、`pi --`、`pi CLI`、`pi 会话子进程`、`pi 运行时` 禁止词，保留原身份条款）；`before_agent_start` 仍只写 section 不返回 `systemPrompt`。 | 只改系统提示不改约束，模型仍按旧习惯写 `pi --list-models`；把禁止条款写成会泄露给用户的内部术语解释；丢掉原有身份约束。 | 断言全过。 |
| B4 | **项目自身可见文案清理**：`extensions/superpi-delivery.ts` 工具描述 `two read-only Pi reviewers` → `two read-only SuperPi reviewers`；`extensions/superpi-modalities.mjs` `the pi runtime has no content block for it` → `the SuperPi runtime has no content block for it`；`package.json` `description` 改为不含 Pi 品牌的上游中立表述（`SuperPi 编码助手，支持 DSH 聊天面板与命令行，通过官方 JSONL RPC 协议驱动内置运行时。`）；`src/rpc-contract.mjs` `TUI_COMMANDS` 面板斜杠菜单说明（`/settings`、`/name`、`/changelog`、`/new`、`/resume` 等）不再出现 Pi 品牌字样（路径 `.pi` 也不在说明里裸露）；`tools/` 中面向使用者的检查/安装提示（`check-carriers.mjs`、`install-plugin.ps1` WARN、`pack-offline.mjs`、`restart-dsh.ps1`、`verify-packed.ps1`）改为 SuperPi / 运行时措辞。 | 源码/JSON 断言这些文件 / 字段不含独立 `Pi` / `pi` 品牌字样（配置目录 `.pi`、环境变量、包名等内部标识不在此规则）；`TUI_COMMANDS` 全部 `note` 逐项检查无独立 `Pi` / `pi`；工具描述与模态说明精确断言。 | 面板斜杠菜单仍展示「Pi 的有效设置」「pi 1.5.2」「pi 包内」；工具描述仍写 Pi reviewers；包描述仍写「复用 Pi 的运行时」。 | 断言全过。 |
| B5 | **边界保持**：不改 `node_modules` / pi 任何文件；`piConfig.configDir` 仍 `.pi`；包名 `@earendil-works/pi-coding-agent` 与 `bin.pi` 原样；`context-guard` / `rules` / `tui-output` 既有门禁不降；`client.js` 面板注释与内部变量保留；文档中上游 Pi 指代可保留。 | 既有门禁 + 源码 import 断言 + `.pi` 配置断言。 | 为去品牌改上游包、把配置目录改 `.superpi` 导致历史会话丢失、破坏扩展 API、削弱已有门禁。 | 既有断言零下降。 |
| B6 | **结构纯净与登记**：新增 `SuperPiHeader` / `readBrandVersion` 放 `extensions/superpi-editor.ts`；提示词替换放 `extensions/superpi-identity.ts`（非 TUI-only，故 TUI 与面板 RPC 都生效）；不新增扩展文件；`extensions/superpi-identity.ts` 仍只依赖 `./superpi-brand.mjs`；版本四处一致 `0.75.0`（`package.json` / `package-lock.json` / `CONTRACT_VERSION` / `INTEGRITY_VERSION`）；`tui-editor` / `tui-identity` / `brand-pi-runtime` 登记规模按实测上调并且 `npm test` 退出码 0。 | `npm test` + `node test/gate-inventory.mjs --print` + 源码 import 断言。 | 新文件漏登记；只装 TUI 导致面板模型回答仍是 Pi；版本漂移；门禁假绿。 | 全绿。 |

## 3. 全量测试用例

### 3.1 启动头部（`test/tui-editor.mjs` 扩展）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| E25 | 扩展导出 `SuperPiHeader`（继承公开 `Container`）与 `readBrandVersion`；`defaultExport` 接线后安装头部 | 类型/原型/调用断言 |
| E26 | 紧凑档渲染：首行含 `SuperPi` 与 `v0.75.0`；含键位行（`interrupt` / `clear/exit` / `/ commands` / `! bash` / `more`，键名来自 `getKeybindings`）；含 `Press Ctrl+O to show full startup help.`；含新引导语 `SuperPi can explain its own features and look up its docs. Ask it how to use or extend SuperPi.` | 真组件 `render(80)` 剥 ANSI 后逐行断言 |
| E27 | 紧凑档与展开档的渲染文本都不含独立词 `Pi` / `pi`（`SuperPi` 不算）；不出现旧的 `Pi can explain` / `extend Pi`；行宽 80 且不崩 | 正则 `(^\|[^A-Za-z])Pi([^A-Za-z]\|$)` 与 `\bpi\b` 大小写断言 |
| E28 | `setExpanded(true)` 显示完整键位帮助：`to interrupt`、`to clear`、`to exit (empty)`、`to suspend`、`to delete to end`、`to cycle thinking level`、`to cycle models`、`to select model`、`to expand tools`、`to expand thinking`、`for external editor`、`for commands`、`to run bash`、`to run bash (no context)`、`to queue follow-up`、`to edit all queued messages`、`to paste files on macOS, images, or text`、`drop files` + `to attach`；`setExpanded(false)` 回到紧凑档；`tui.requestRender` 被调用 | 组件断言 |
| E29 | `readBrandVersion`：临时目录 `package.json` 含 `version: '0.75.0'` → `'v0.75.0'`；缺文件/坏 JSON/空 version → `''`；头部无版本时不输出 `v` 行 | 临时文件断言 |
| E30 | 主题取色：头部 `SuperPi` 用 `accent` + `bold`，键/版本用 `dim`/`muted`；没有 fg 的坏 theme 不抛且仍渲染文字 | 记录 token 的假 theme 断言 |
| E31 | 安装条件：`session_start` 且 `mode:'tui'`、`ui.setHeader` 存在 → 调用一次并拿到 `SuperPiHeader`（factory 接受假 tui/theme）；`quietStartup:true` 不调用；`ui.setHeader` 缺失不抛；`getSettings` 抛错不抛且仍安装；重复 `session_switch` 不重复覆盖（幂等） | 假 ctx 断言 |
| E32 | 与 pi 联动：`setHeader` 注册的组件实现 `setExpanded`（pi `isExpandable` 判据），`toolOutputExpanded` 初始为 true 时 pi 创建后立即展开；模块不导入 `dist/` 内部路径 | 源码/原型断言 |

### 3.2 系统提示出口替换与身份（`test/tui-identity.mjs` 扩展）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| I16 | 导出 `PROMPT_BRAND_REPLACEMENTS` / `rewritePromptBrandText` / `rewriteProviderPayloadBrand`；`default` 注册 `before_agent_start` 与 `before_provider_request` 两个事件 | 导出/注册数断言 |
| I17 | `rewritePromptBrandText`：三条上游短语全部改成 SuperPi 版；`SuperPi` 不被二次替换；幂等；空串/非字符串原样返回 | 纯函数断言 |
| I18 | 真 pi `buildSystemPromptSections` 合成（含 cwd/rules/identity/skills/context）整份文本经替换后不含 `running inside pi` / `Pi documentation` / `When reading pi docs`；含三个 SuperPi 版本；仍保留 `<tools>` / `<rules>` / `<docs>` 标签（未丢段） | 真 assembler 断言 |
| I19 | OpenAI 兼容载荷（`messages:[{role:'system',content}, {role:'user',...}]`）：system/developer 内容被替换，user/assistant/tool 内容原样；原对象字符串未变；返回新对象 | 载荷夹具断言 |
| I20 | OpenAI Responses 载荷（`input:[{role:'developer',content:[{type:'input_text',text}]}, {role:'user',content:[{type:'input_text',text:'pi'}]}]`）：developer 块被替换、user 块原样 | 断言 |
| I21 | Anthropic（`system:[{type:'text',text}]` + `messages` 里 `role:'system'` 内容块）与 Bedrock（`system:[{text}]`）被替换 | 断言 |
| I22 | Google（`config.systemInstruction` 字符串与顶层 `systemInstruction`）、Mistral（`messages` 中 system）、pi-messages（`context.messages` 中 system）被替换 | 断言 |
| I23 | 未命中任何短语时 `rewriteProviderPayloadBrand` 返回 `undefined`（不替换载荷）；空值/数组/字符串输入返回 `undefined` 不抛；命中结果再跑一次返回 `undefined`（幂等）；事件处理函数未命中返回 `undefined`、命中返回新载荷） | 断言 |
| I24 | `before_provider_request` 事件注册后：传入真实形态载荷（含三条短语）返回替换后的对象；输入 `{payload: null}` 返回 undefined 不抛 | 真处理器断言 |
| I25 | `IDENTITY_GUIDANCE`：保留原身份条款；包含 `superpi`、`node src/superpi-cli.mjs` 与禁止词 `pi --` / `pi CLI` / `pi 会话子进程` / `pi 运行时`；不再声称 preamble 仍有 `running inside pi`（改为内部参考通用说明）；`before_agent_start` 仍只写 section 不返回 `systemPrompt` | 文案断言 |

### 3.3 项目可见文案（`test/brand-pi-runtime.mjs` 扩展）

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| R01 | `package.json` `description` 含 SuperPi 且不含独立词 `Pi` / `pi` | JSON 断言 |
| R02 | `extensions/superpi-delivery.ts` 工具描述含 `SuperPi reviewers` 且不含 `Pi reviewers` | 源码断言 |
| R03 | `extensions/superpi-modalities.mjs` 的 `reasonEn` 含 `the SuperPi runtime` 且不含 `the pi runtime` | 源码断言 |
| R04 | `src/rpc-contract.mjs` 的 `TUI_COMMANDS` 每条 `note` 都不含独立词 `Pi` / `pi`（含 `.pi` 路径也算）；仍保留全部 27 条命令文本 | 模块导入断言 |
| R05 | `tools/check-carriers.mjs`、`tools/install-plugin.ps1`、`tools/pack-offline.mjs`、`tools/restart-dsh.ps1`、`tools/verify-packed.ps1` 的可见提示不含 `Pi runtime` / `自称 pi` / `pi cli` / `Pi dependency` / `hoisted pi`；含 SuperPi 措辞 | 源码断言 |

### 3.4 门禁与版本

| 编号 | 用例 | 判据 |
| --- | --- | --- |
| G01 | `tui-editor`、`tui-identity`、`brand-pi-runtime` 登记值按实测上调且 `npm test` 实测 ≥ 登记 | `gate-inventory` |
| G02 | 版本四处一致 `0.75.0` | `version.mjs` / `parity.mjs` |
| G03 | `npm test` 退出码 0、全部 23 套门禁通过 | 全量 |

## 4. 端到端验收步骤

| 编号 | 步骤 | 通过判据 |
| --- | --- | --- |
| E2E-01 | 重新打开命令行窗口（或 `/reload`）看启动头部 | 顶部显示 `SuperPi v0.75.0` 与 SuperPi 引导语，无彩色 `Pi` 标志、无 `Pi can explain`；`Ctrl+O` 可切到完整键位帮助并切回；`quietStartup: true` 时仍不显示头部 |
| E2E-02 | 问「你是谁？你用的是哪个命令行？」 | 回答身份为 SuperPi；提及命令行入口时写 `superpi` 或 `node src/superpi-cli.mjs`，不出现 `pi --list-models` / `pi CLI` / `pi 会话子进程` 之类的产品名 |
| E2E-03 | 让模型验证模型列表 / 思考档位（像截图那一轮） | 回答正文与命令示例统一以 SuperPi 命名；仅内部包名 / `.pi` 路径 / 环境变量名可保留 |
| E2E-04 | 面板点 `/` 看斜杠菜单中 `/settings`、`/name`、`/changelog`、`/new`、`/resume` 的说明 | 说明里无 Pi 品牌字样，`.pi` 路径不再裸露 |
| E2E-05 | 查看工具描述 / 模态开关说明 | `SuperPi reviewers`、`the SuperPi runtime`；无 `Pi reviewers` / `pi runtime` |
| E2E-06 | 回归：历史会话（`~/.pi/agent/sessions`）可列出并接续；`superpi --version` 正常；`piConfig.configDir = '.pi'` 不变 | 会话不丢、版本号输出正常、配置仍指向 `.pi` |

## 5. 非目标

- 不改 `node_modules` / pi 任何文件；不替换依赖包名、`piConfig` 字段名、环境变量名、`.pi` 配置目录、内部协议/类型标识、`pi.dev` 上游链接。
- 不改上游写死且无官方扩展点的低频帮助与边缘弹窗（`auth --help` / `update --help` 等）。
- 不改 DSH 面板既有 SuperPi 文案与 `client.js` 注释；不重画面板图标。
- 不改主题颜色 token：启动头部使用现有主题 `accent` / `bold` / `dim` / `muted`，不引入固定配色。

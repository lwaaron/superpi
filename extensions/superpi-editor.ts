/**
 * superpi-editor —— pi 命令行会话窗口（TUI）的输入框增强。
 *
 * 装法：`npm run superpi:editor`（把本文件复制到 ~/.pi/agent/extensions/，pi 重启会话或 /reload 后生效）
 *
 * ---------------------------------------------------------------------------
 * 为什么需要它（pi 1.5.2 实测）
 *
 * 1. **剪贴板里的文件贴不进来**。pi 的 Ctrl+V 走 handleClipboardPaste：
 *    filePaths → 图片 → 文本。读文件列表用的是 pi-tui 的 native `getFilePaths()`，
 *    而 Windows 的 native 模块只实现了 getText / setText / getImage —— 没有 getFilePaths
 *    （macOS 才有）。于是「资源管理器里复制一张图 → Ctrl+V」三档全空，什么都没发生。
 *
 * 2. **输入框没有选区**。pi-tui 的 Editor 没有选区模型：Ctrl+A 是「移到行首」，
 *    Ctrl+C 被 pi 的 app.clear 吃掉去清空输入框（这就是「按 Ctrl+C 内容消失」），
 *    Ctrl+X 无绑定，选中后 Backspace 只删一个字符。
 *
 * 3. **输入框只有上下两条线**，没有左右边框；没有状态颜色；粘贴进来的长路径和普通
 *    文字长得一样，肉眼分不出来；也没有 settings / home 入口。
 *
 * 4. **「回到项目选择」没有入口**。pi 的 cwd 是进程启动时定死的，TUI 里只有
 *    `/new`（同项目新树）与 `/resume`（会话列表，没有按项目分组的页面）。
 *    这里补一个切换图标：列出别的项目，选一个就在那里开新会话（走 pi 官方
 *    SessionManager + ctx.switchSession，不伪造 pi 没有的能力）。
 *
 * ---------------------------------------------------------------------------
 * 做法：**不动 pi 的任何文件**，只用 pi 公开的扩展 API
 *   - `ctx.ui.setEditorComponent()` 换输入框（官方 modal-editor.ts 同款做法）
 *   - `ctx.ui.setFooter()` 接管 footer —— cwd 那行要跟 settings/home 同行、模型名要可点，
 *     而那一行整份归 pi 的 FooterComponent 所有，没有第二个官方入口
 *   - `ctx.ui.setWorkingVisible(false)` 关掉 pi 内置的 Working 行，改由本扩展按状态上色
 *   - `pi.on('agent_start' / 'tool_execution_end' / 'agent_settled')` 驱动状态机
 *
 * 键位（对齐 Windows 输入框的肌肉记忆）
 *   Ctrl+A                   全选（Home 仍是行首）
 *   Shift+←/→/↑/↓            扩/收选区
 *   Shift+Home / Shift+End   选到行首 / 行尾
 *   Ctrl+C                   复制（有选区复制选区，无选区复制全文；**都不清空内容**）
 *   Ctrl+X                   剪切（无选区 = 剪切全文）
 *   Backspace / Delete       删除选区
 *   可打印字符 / 粘贴        替换选区
 *   Esc                      先关 settings 菜单，再清选区，其余归 pi
 *   Ctrl+V                   剪贴板里有**文件**就插入绝对路径（Windows 专用回落），
 *                            否则完全交回 pi（图片写临时文件、文本按原样插入）
 *
 * 界面
 *   - 四边闭合的框（┌─┐ │ │ └─┘），框线 80% 白（255 × 0.8）
 *   - 框内上边框：左侧运行状态（就绪与运行白 / 顺利结束绿 / 曾有错误黄 / 响应异常红）
 *   - 框外**两行**由本扩展接管的 footer 画（0.9.9 起）：
 *       `D:\proj\SuperPi (master)  ⇄              settings  home`   ← 本扩展画
 *       `↑12k ↓3.4k 24%/1.0M (auto)    (prov) Model • max`           ← pi 自己的第 2 行
 *     项目名右侧的 ⇄ 是「回到项目选择」；`Model` / `max` 各自可点（→ /model、/thinking）。
 *   - 那几处文字按钮**鼠标移入会变亮 + 下划线**（常态是 dim，与模型名同色）
 *   - 粘贴进来的绝对路径带浅灰底色（终端单元格没有真正的圆角，首尾各留一格底色当圆角）
 *
 * 刻意不做的事：不碰 Ctrl+C 之外的 pi 退出语义（空编辑器时 Ctrl+C 原样放行），
 * 不伪造 pi 没有的能力，不改 node_modules，不伪造 pi 没有的 settings 项 ——
 * settings 里的每一条都是 pi 自己的斜杠命令（门禁用 grep 断言它们在 pi 里仍然存在）。
 */

import * as piPublicApi from '@earendil-works/pi-coding-agent'
import { CustomEditor } from '@earendil-works/pi-coding-agent'
import { Container, Spacer, Text, getKeybindings, getNativeClipboard, matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAND_NAME } from './superpi-brand.mjs'
import { saveClipboardFile } from './superpi-clipboard.mjs'
import { detectTurnVerdict, settledRunStatus } from './superpi-turn-verdict.mjs'

/**
 * verdict 的形状（与 `superpi-turn-verdict.mjs` 的 `detectTurnVerdict` 逐字段一致）。
 *
 * 在本文件里再声明一次类型，而不是从 `.mjs` `import type`：那个模块是纯 JS，
 * 没有 `.d.ts`，jiti 能跑但类型解析拿不到东西。**只声明类型、不复制判据** ——
 * 判据永远在模块里，这里连一个标记字符串都没有。
 */
export type TurnVerdict = {
  delivered: boolean
  kind: string
  bytes: number
  notice: { zh: string; en: string }
  detail: string
}

/* ------------------------------------------------------------------ 外观 */

/** 输入框框线：80% 白。 */
export const FRAME_RGB = [204, 204, 204] as const
/** 项目行上「切换项目」的图标。选 U+21C4 是因为它是**单列宽**：全角图标会把整行撑歪。 */
export const SWITCH_ICON = '\u21c4'
/** 粘贴路径底色：浅灰。 */
export const PATH_CHIP_RGB = [104, 104, 104] as const
/** 上边框的文案和图标共用状态色。 */
export const STATUS_RGB = {
  idle: [255, 255, 255],
  running: [255, 255, 255],
  success: [126, 211, 133],
  warning: [240, 190, 92],
  error: [236, 94, 94],
} as const

const SGR_RESET = '\x1b[0m'
const SEL_OPEN = '\x1b[7m'
const SEL_CLOSE = '\x1b[27m'
const SGR_UNDERLINE = '\x1b[4m'
const SGR_NO_UNDERLINE = '\x1b[24m'

const sgrFg = (rgb: readonly number[]) => `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`
const sgrBg = (rgb: readonly number[]) => `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m`

/** 一次 Ctrl+V 里允许的 PowerShell 读取超时（ms）。慢机器上让位给 pi 自己的粘贴。 */
const FILE_LIST_TIMEOUT_MS = 1500
const CLIPBOARD_READ_TIMEOUT_MS = 5000
/** 上一次粘贴读取被卡住多久后就允许重新尝试（ms）。 */
const PASTE_STALE_MS = 6000

type Point = { line: number; col: number }
type Range = { start: Point; end: Point }

const CTRL_A = '\x01'
const CTRL_C = '\x03'
const CTRL_X = '\x18'
const ESC = '\x1b'

/* -------------------------------------------------------------- 运行状态 */

/**
 * Working 行要按状态换色，所以这里维护一台最小状态机。
 * 输入来自 pi 的扩展事件（agent_start / tool_execution_end / agent_settled），
 * 消费者是编辑器渲染 —— 所以是模块级共享，不挂在某个实例上。
 */
export type RunPhase = 'idle' | 'running' | 'success' | 'warning' | 'error'

/**
 * 当前正在执行的那一个工具。
 *
 * 为什么需要它（0.14.1）：实测一个真实会话里，**一轮**跑 25 次工具执行、累计
 * 2028 秒（33.8 分钟），其中单条 `timeout=960` 的命令就要 371~494 秒。
 * 这些等待是**合法的**（跑全量变异测试），但界面上只有一个一直涨的秒数，
 * 用户无从判断「它在干活」还是「它卡死了」，实际体感就是"卡在 Working"。
 * 把工具名与它自设的上限摆出来，等待就从"疑似卡死"变成"可见的进度"。
 *
 * `lastOutputAt`（0.15.0）：最近一次收到工具输出的时刻。
 * bash 每 100ms 就会发 `tool_execution_update`（`bash.js:15` 的
 * BASH_UPDATE_THROTTLE_MS），所以「有输出」说明真的在推进；
 * 而长时间**没有新输出**才是用户觉得卡住的原因（例如跑一个只打印一次的测试）。
 * 有了它就能区分这两种静默，见 `workingLabel` 的心跳段。
 *
 * 与面板端（client.js 的 `view.activeTool`）逐字对齐 —— AGENTS.md §3 的
 * 100% 对齐在这里是结构性成立的：两端都从 `tool_execution_start.args.timeout` 取上限。
 */
export type ActiveTool = { id: string; name: string; startedAt: number; limitSeconds: number; lastOutputAt: number } | null

export const runState: {
  phase: RunPhase
  failed: boolean
  /**
   * 本轮「没交付」的判读（0.15.1 起是布尔 `malformed`，0.18.0 起是整份 verdict）。
   *
   * 从布尔改成整份的原因：六类形态要给六句不同的话，布尔装不下。
   * `null` = 本轮正常（或还没收到 assistant 消息）。
   */
  verdict: TurnVerdict | null
  startedAt: number
  tool: ActiveTool
} = {
  phase: 'idle',
  failed: false,
  verdict: null,
  startedAt: 0,
  tool: null,
}

/**
 * 从 `tool_execution_start` 的 args 里取命令自带的上限（秒）。
 *
 * pi 的 bash 工具把 `timeout` 当**秒**用且没有上限钳制 —— 实测模型给过
 * 1200 / 1800 / 6000，甚至 120000。取不到就返回 0（表示这次调用没声明上限），
 * 不用「猜一个默认值」：猜错会让"还剩多久"变成假信息。
 */
export function toolLimitSeconds(args: unknown): number {
  if (args === null || typeof args !== 'object') return 0
  const raw = (args as { timeout?: unknown }).timeout
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.floor(raw)
}

export function markRunStart(now = Date.now()): void {
  runState.phase = 'running'
  runState.failed = false
  runState.verdict = null
  runState.startedAt = now
  runState.tool = null
  // 开始干活就要转起来（幂等：重复调用不会叠加定时器）。
  startAnimation()
}

export function markToolStart(name: unknown, args: unknown, now = Date.now(), id = ''): void {
  runState.phase = 'running'
  runState.tool = {
    id: typeof id === 'string' ? id : '',
    name: typeof name === 'string' && name !== '' ? name : 'tool',
    startedAt: now,
    limitSeconds: toolLimitSeconds(args),
    // 起始时刻即"最近一次活动"，否则第一帧就会误报"已静默 N 秒"。
    lastOutputAt: now,
  }
}

/**
 * 工具产出了新输出（0.15.0）。
 *
 * bash 每 100ms 就会发一次 `tool_execution_update`（`core/tools/bash.js:15`
 * 的 `BASH_UPDATE_THROTTLE_MS`），所以收到它就说明命令确实在推进。
 * 只更新 `lastOutputAt`，不改 phase、不重置 startedAt —— 计时是"这一轮跑了多久"，
 * 不该被输出频率影响。
 */
export function markToolOutput(now = Date.now(), id = ''): void {
  if (runState.tool === null) return
  /**
   * 按 id 匹配（0.15.0）。
   *
   * 并行工具调用时，工具 B 的输出**不能**刷新工具 A 的静默计时 ——
   * 否则 A 明明卡住了，心跳却被 B 不断重置，永远不报警。
   * id 为空（老调用方/事件缺字段）时退化为"刷新当前"，保持向后兼容。
   */
  if (id !== '' && runState.tool.id !== '' && runState.tool.id !== id) return
  runState.tool = { ...runState.tool, lastOutputAt: now }
}

export function markToolEnd(): void {
  // 只清工具，不改 phase：工具结束之后 agent 还要继续推理/推进，
  // 把 phase 置 idle 会让 Working 行消失一下又出现（闪烁）。
  runState.tool = null
}

export function markToolError(): void {
  if (runState.phase === 'running') runState.failed = true
}

/**
 * 模型这一轮没交付（0.18.0；前身 `markMalformedOutput` 0.15.1）。
 *
 * 与 `markToolError` 的区别在**责任归属**：工具失败是"命令跑挂了"，没交付是
 * "模型没按协议说话 / 吐了坏字节 / 被截断"。响应异常到收尾仍未解决时，
 * 保留诊断文案和继续入口。中途报过错的正常收尾显示黄色勾号。
 *
 * 存整份 verdict 而不是布尔：Working 行要按 `kind` 说六类不同的话，
 * 文案本体取自模块（与面板逐字相同），这里不复制任何一个字。
 */
export function markUndelivered(verdict: TurnVerdict): void {
  runState.failed = true
  runState.verdict = verdict
}

/**
 * 判读一条 assistant 消息（唯一实现在 `extensions/superpi-turn-verdict.mjs`）。
 *
 * 0.16.2 起这个函数只做转发，不再自己实现判据 —— 形状的分叉史见模块头部注释。
 */
export function turnVerdictOf(message: any): TurnVerdict {
  return detectTurnVerdict(message)
}

/** 只要布尔值的调用方（既有门禁与自动重发判据）走这里。 */
export function isUndeliveredTurn(message: any): boolean {
  return detectTurnVerdict(message).delivered !== true
}

/** 带上形态（`dsml-text` / `corrupt` / `truncated` …），供日志与门禁断言是哪一类。 */
export function verdictKindOf(message: any): string {
  return detectTurnVerdict(message).kind
}

export function markRunSettled(): void {
  runState.phase = settledRunStatus(runState.failed, runState.verdict)
  runState.startedAt = 0
  runState.tool = null
  // 本轮结束就停表：idle 态不该继续烧 CPU（也让门禁能断言"settled 之后不转"）。
  stopAnimation()
}

export function resetRunState(): void {
  runState.phase = 'idle'
  runState.failed = false
  runState.verdict = null
  runState.startedAt = 0
  runState.tool = null
  stopAnimation()
}

/**
 * 时长文案，口径与 pi 自己的 `formatToolDuration`
 * （`dist/core/tools/render-utils.js:97-106`）**逐字一致**：
 *   <60s  → `4.2s`（一位小数）
 *   <60m  → `5m 41s`
 *   更久  → `2h 3m 4s`
 *
 * 为什么必须同口径：同一条命令，pi 的工具行写 `Elapsed 5m 41s`，Working 行要是写
 * `341s` 或 `16分`，用户会以为是两个不同的计时（实测反馈里就出现过这个困惑）。
 *
 * 注意 `<60s` 的分界是**秒**不是 10 秒：写成 `seconds < 10` 会让
 * `formatRunDuration(42000)` 输出 `42s` 而 pi 输出 `42.0s`，口径又分叉了。
 */
export function formatRunDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0
  const seconds = safe / 1000
  if (seconds < 60) return seconds.toFixed(1) + 's'
  const totalSeconds = Math.floor(seconds)
  const minutes = Math.floor(totalSeconds / 60)
  const remainder = totalSeconds % 60
  if (minutes < 60) return minutes + 'm ' + remainder + 's'
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm ' + remainder + 's'
}

/**
 * Working 行主文案：`◐ Working · 38m 7s · bash · 上限 16m`。
 *
 * 三段各有职责，缺一段就会让某一类等待变得不可解释：
 *   · `Working · 38m 7s` —— 本轮**累计**耗时（不是单个工具）。实测一轮里 25 次工具
 *     执行累计 2028 秒，用户看到的"卡了好久"多数是这个累计值。
 *   · `bash`             —— 此刻在跑什么。没有它，累计秒数涨到 38 分钟时无法区分
 *     "模型卡死"与"命令在跑"。
 *   · `上限 16m`         —— 这条命令自带的 timeout。模型常给 960/1800 秒，
 *     知道上限就能算出最坏还要等多久；超限时改说「已超出上限」，那是真该报警的时刻。
 *
 * 窄终端依次退让：完整三段 → 只留 Working+累计 → 只留图标（见 topBorder 的 widthOfVisible 判断）。
 */
export function workingLabel(now = Date.now(), detailed = true): string {
  const phase = runState.phase
  const startedAt = runState.startedAt
  /**
   * 没交付的解释（0.15.1 起，0.18.0 扩到六类）。
   *
   * 这条路必须**先于** phase 判断：没交付时本轮已经 settled（phase 变 error 或 idle），
   * 而用户最需要的恰恰是那一刻的解释 —— 否则他只会看到红色 ✖ 或图标消失，
   * 完全不知道"为什么这轮什么都没做就结束了"。
   *
   * 文案直接取模块的 `notice.zh`，**不在本文件里写第二份**：
   * 面板读的是同一份 notice（host 随事件下发），两端必须逐字相同 ——
   * 同一个故障给出两种解释，用户会以为是两个不同的问题（D1 类失真）。
   */
  const verdict = runState.verdict
  if (verdict !== null && typeof verdict.notice?.zh === 'string' && verdict.notice.zh !== '') {
    return verdict.notice.zh
  }
  if (phase === 'idle') return '就绪'
  if (phase === 'success') return '本轮已结束'
  if (phase === 'warning') return detailed ? '本轮已结束 · 曾有错误' : '本轮已结束'
  if (phase === 'error') return '本轮异常结束'
  if (startedAt <= 0) return 'Working'
  let text = 'Working · ' + formatRunDuration(now - startedAt)
  const tool = runState.tool
  if (detailed === true && tool !== null) {
    text += ' · ' + tool.name
    if (tool.limitSeconds > 0) {
      const limitMs = tool.limitSeconds * 1000
      const elapsed = now - tool.startedAt
      text += elapsed > limitMs
        ? ' · 已超出上限 ' + formatRunDuration(limitMs)
        : ' · 上限 ' + formatRunDuration(limitMs)
    }
    // 心跳段（0.15.0）：静默超过阈值时明确说"还在跑、只是没输出"。
    // 这是用户要的「隔一段时间反馈一下进度，以免让用户觉得卡着了」——
    // 且必须是**诚实的**：不编造百分比，只陈述"已静默 N 秒 + 仍在运行"。
    // 有输出时（bash 每 100ms 发一次 update）不显示这一段，免得噪音。
    const silentMs = now - tool.lastOutputAt
    if (silentMs >= HEARTBEAT_AFTER_MS) {
      text += ' · 已静默 ' + formatRunDuration(silentMs) + '，仍在运行'
    }
  }
  return text
}

/* ------------------------------------------------------------------ 入口 */

/**
 * 输入框右下角的入口（0.73.0 起三个）。
 * `New session` 位于 `home` 左侧（用户 2026-12-18 明确文案与大小写）；`home` 仍全小写。
 */
export const EDITOR_ACTIONS = [
  { id: 'settings', label: 'settings' },
  { id: 'new-session', label: 'New session' },
  { id: 'home', label: 'home' },
] as const

/**
 * settings 菜单里的条目。
 *
 * **同一份菜单两种来源**（`source` 字段），这才是关键：
 *  - `'pi'`      —— pi 自己的斜杠命令。门禁 `test/tui-editor.mjs` 会去 pi 的 dist 里
 *                   grep 这些命令，pi 删了就红。一条都不自造。
 *  - `'superpi'` —— 本仓库自己的扩展命令（由 `extensions/superpi-rules.ts` 注册），
 *                   同一条门禁改成断言「那个扩展里真的注册了这个名字」。
 *
 * 为什么不能把自造的命令混进去当 pi 的：用户点了没反应，而且把"pi 支持 X"这句话变成了假话。
 */
export const SETTINGS_COMMANDS = [
  { label: 'settings', command: '/settings', source: 'pi' },
  { label: 'model', command: '/model', source: 'pi' },
  { label: 'thinking', command: '/thinking', source: 'pi' },
  { label: 'scoped-models', command: '/scoped-models', source: 'pi' },
  // 用户自定义规则（最高优先级）—— 与面板设置里那一节是同一份文件（<home>/.superpi/rules.json）。
  { label: 'rules', command: '/superpi-rules', source: 'superpi' },
  // 模型模态开关（0.13.0）—— 与面板设置里「模型模态」一节是同一份文件。
  { label: 'modalities', command: '/superpi-modalities', source: 'superpi' },
] as const

/**
 * `New session` 按钮的环境变量与启动器（0.73.0）。
 *
 * 为什么不是 `/new`：用户 2026-12-18 明确区分了两个入口 —— `home` 回到项目列表，
 * `New session` 在**当前目录下新起一个会话窗口**（独立进程、独立终端窗口，不打断当前会话）。
 * 扩展被安装在 `<agentDir>/extensions/`，不知道仓库位置，所以由 `src/superpi-cli.mjs`
 * 启动时注入 `SUPERPI_PLUGIN_ROOT`（唯一知道 `pluginRoot` 的地方），这里拼出既有启动器
 * `tools/launch-both.ps1 -NoWeb -Resume new -WorkDir <cwd>` —— 终端选择（便携 WT / wt /
 * conhost）、运行时解析、扩展同步全部复用启动器这一份真源。
 */
export const NEW_SESSION_ENV = 'SUPERPI_PLUGIN_ROOT'

/** 构造 `New session` 的启动参数；缺 `pluginRoot` / `cwd` 或非 Windows 返回 null。 */
export function buildNewSessionLaunch(options: {
  pluginRoot?: string
  cwd?: string
  platform?: string
} = {}): { script: string; args: string[] } | null {
  const pluginRoot = options.pluginRoot
  const cwd = options.cwd
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') return null
  if (typeof pluginRoot !== 'string' || pluginRoot === '') return null
  if (typeof cwd !== 'string' || cwd === '') return null
  const script = path.join(pluginRoot, 'tools', 'launch-both.ps1')
  return {
    script,
    args: [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-NoWeb',
      '-Resume',
      'new',
      '-WorkDir',
      cwd,
    ],
  }
}

/** 解析 Windows 上的脚本宿主：优先 PATH 里的 pwsh.exe，退化到系统自带 Windows PowerShell。 */
export function resolvePowerShellExecutable(env: Record<string, string | undefined> = process.env): string {
  const candidates: string[] = []
  const explicit = env.SUPERPI_PWSH
  if (typeof explicit === 'string' && explicit !== '') candidates.push(explicit)
  const pathVar = env.PATH ?? env.Path ?? env.path ?? ''
  for (const dir of String(pathVar).split(path.delimiter)) {
    if (dir !== '') candidates.push(path.join(dir, 'pwsh.exe'))
  }
  const systemRoot = env.SystemRoot ?? env.windir ?? env.WINDIR ?? 'C:\\Windows'
  const fallback = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  candidates.push(fallback)
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* 继续找下一个 */
    }
  }
  return fallback
}

/**
 * 以隐藏宿主进程（windowsHide + stdio ignore + unref，不设 detached）异步启动 `New session`
 * 启动器；启动器自己会打开真实控制台窗口。
 * 不阻塞 UI、不修改当前会话。返回 `{ ok: false, message }` 时由调用方 `ui.notify` 报错。
 */
export function launchNewSessionWindow(options: {
  cwd?: string
  env?: Record<string, string | undefined>
  platform?: string
  spawnImpl?: typeof spawn
  shellExe?: string
  onError?: (error: unknown) => void
} = {}): { ok: true; pid: number } | { ok: false; message: string } {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const cwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : process.cwd()
  const launch = buildNewSessionLaunch({ pluginRoot: env[NEW_SESSION_ENV], cwd, platform })
  if (!launch) {
    if (platform !== 'win32') return { ok: false, message: 'New session 目前只支持 Windows 控制台窗口' }
    if (typeof env[NEW_SESSION_ENV] !== 'string' || env[NEW_SESSION_ENV] === '') {
      return { ok: false, message: '无法定位 SuperPi 启动器（SUPERPI_PLUGIN_ROOT 未设置），请通过 SuperPi 启动入口打开窗口' }
    }
    return { ok: false, message: 'New session 参数不完整' }
  }
  try {
    const spawnImpl = options.spawnImpl ?? spawn
    const shellExe = options.shellExe ?? resolvePowerShellExecutable(env)
    const child: any = spawnImpl(shellExe, launch.args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      // 不设 detached：Windows 下 Node 的 `detached: true` 会让 pwsh 子进程在无控制台
      // 状态下启动失败（实测探针 4 秒后落盘文件不存在）；`windowsHide + stdio ignore + unref`
      // 已足够异步、不阻塞当前 TUI，启动器自己再开真实控制台窗口。
      stdio: 'ignore',
      windowsHide: true,
    })
    child?.on?.('error', (error: unknown) => {
      try {
        options.onError?.(error)
      } catch {
        /* 回调失败不影响子进程错误已消费 */
      }
    })
    child?.unref?.()
    return { ok: true, pid: typeof child?.pid === 'number' ? child.pid : 0 }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** 项目列表的初始选中项语义：first = 第一项（新文件夹）；current = 当前项目行。 */
export type ProjectSwitchInitial = 'first' | 'current'

/**
 * footer / 编辑器入口动作的纯分发（可注入依赖，供门禁逐条断言）：
 *  - `project` / `switch`（左下角项目路径与 ⇄）→ `runProjectSwitch('current')`（光标默认停在当前项目）
 *  - `home` → `runProjectSwitch('first')`（光标默认停在第一项：选择新的文件夹）
 *  - `settings` → `toggleMenu`
 *  - `new-session` → `launchNewSession`（当前目录新开会话窗口）
 *  - `model` / `thinking` → 提交 pi 自己的 `/model` `/thinking`
 */
export function dispatchFooterEntry(
  kind: string,
  ctx: any,
  deps: {
    toggleMenu?: () => void
    submit?: (command: string) => void
    runProjectSwitch?: (initial: ProjectSwitchInitial) => void
    launchNewSession?: () => void
  } = {},
): boolean {
  if (kind === 'project' || kind === 'switch') {
    deps.runProjectSwitch?.('current')
    return true
  }
  if (kind === 'home') {
    deps.runProjectSwitch?.('first')
    return true
  }
  if (kind === 'settings') {
    deps.toggleMenu?.()
    return true
  }
  if (kind === 'new-session') {
    deps.launchNewSession?.()
    return true
  }
  if (kind === 'model' || kind === 'thinking') {
    deps.submit?.(kind === 'model' ? '/model' : '/thinking')
    return true
  }
  return false
}

/**
 * 项目名：`<cwd 缩成 ~> (branch)`。
 *
 * 取值与 pi footer 的 cwd 行同一套（`formatCwdForFooter` + `(${branch})`），
 * 只是不带 ` • sessionName` —— 会话名已经由终端标题和面板表达，footer 这行留给项目。
 */
export function projectLabel(cwd: string, branch: string | null, home?: string): string {
  const raw = typeof cwd === 'string' ? cwd : ''
  if (raw === '') return branch ? '(' + branch + ')' : ''
  let shown = raw
  if (typeof home === 'string' && home !== '') {
    try {
      const rel = path.relative(path.resolve(home), path.resolve(raw))
      const inside = rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
      if (inside) shown = rel === '' ? '~' : '~' + path.sep + rel
    } catch {
      /* 路径解析失败就用原始 cwd */
    }
  }
  return branch ? shown + ' (' + branch + ')' : shown
}

/**
 * 当前悬停的可点元素 id（``settings`` / ``new-session`` / ``home`` / ``switch``）。
 *
 * 模块级：鼠标事件落到的是**编辑器实例**，而框外那几行（项目行 + 入口）由
 * footer 画 —— 两边必须是同一份悬停状态，否则鼠标移上去 footer 不知道要变亮。
 */
export const hoverState: { id: string | null } = { id: null }

/**
 * 鼠标移入时的「可用」样式：高亮（accent）+ 下划线。
 *
 * 只换颜色不够：这几个入口平时就是 dim（与模型名同色），浅色主题里
 * dim → accent 的差别几乎看不出来；下划线是终端里最稳的「可点击」信号。
 */
export function hoverStyle(text: string, fg: ((token: string, value: string) => string) | null): string {
  let body = text
  try {
    if (typeof fg === 'function') body = fg('accent', text)
  } catch {
    body = text
  }
  return SGR_UNDERLINE + body + SGR_NO_UNDERLINE
}

/**
 * 只认左键。
 *
 * pi-tui 的 `event.button` 是 `left|middle|right|none` 字符串（数字只出现在测试夹具里），
 * 而 Windows 终端下右键是 pi 自己的粘贴手势（`tui-alt-screen.js` 的 `handleRightClickPaste`）——
 * 命中区把右键也吞掉，等于让用户在输入框上方右键粘贴失效。
 */
function isLeftButton(event: any): boolean {
  const button = event?.button
  return button === undefined || button === 'left' || button === 0
}

/** 编辑器里一个可点矩形（组件坐标，y 是本组件输出的行号）。 */
export type EditorHit = { id: string; kind: 'action' | 'command'; command?: string; x: number; y: number; width: number }

export class SuperPiEditor extends CustomEditor {
  /** 选区锚点；null = 没有选区。焦点就是编辑器光标。 */
  private selAnchor: Point | null = null
  /** 正在异步读剪贴板，避免连按 Ctrl+V 叠多次 PowerShell。 */
  private pasteRequest = 0
  /** 上一次读取的开始时间：过久未结束就认为已失效，不阻塞后续粘贴。 */
  private pasteStartedAt = 0
  /** settings 菜单是否展开。 */
  private menuOpen = false
  /**
   * settings 菜单里当前选中的那一项（键盘 ↑↓ 移动、Enter 执行）。
   *
   * 0.60.2：菜单原本只是一组「画出来的行 + 鼠标命中区」—— 没有"当前项"这个状态，
   * 键盘就没有东西可改。弹层必须自己持有一个光标，这是它作为组件的完整定义。
   */
  private menuIndex = 0
  /** 鼠标悬停的入口 id（与模块级 hoverState 同步）。 */
  private hovered: string | null = null
  /** 下边框在最近一次渲染里的行号；之下都是我们自己画的框外区域。 */
  private lastBoxBottom = -1
  /** 本次渲染里可点的矩形（组件坐标，y 是本组件输出行号）。 */
  private hits: EditorHit[] = []
  /**
   * press 落在哪个可点矩形上（等 click 再执行）。
   *
   * pi-tui 的一次真实点击是 **press → release → 合成 click** 三段，只有 press/release
   * 落在同一格才合成 click。动作挂在 press 上就会执行两次（0.60.1 用户报的
   * 「settings 展开又立即收起」）。记下 press 时的目标还有第二个理由：菜单展开/收起
   * 会增删行，click 时重算坐标可能已经指向别处。
   */
  private pressedHit: EditorHit | null = null
  /** 由扩展入口注入（notify 等），测试里可不给。 */
  private hooks: {
    notify?: (text: string, level?: string) => void
    /** 与模型名一致的「暗色」包装（pi 的 ctx.ui.theme.fg('dim', …)）。 */
    dim?: (text: string) => string
    /** 任意主题色的包装（悬停高亮用 accent）；拿不到就原样返回。 */
    fg?: (token: string, text: string) => string
    readClipboard?: typeof resolveClipboardPaste
  }

  constructor(tui: any, theme: any, keybindings: any, options: any = {}) {
    super(tui, theme, keybindings, options)
    this.hooks = options?.hooks ?? {}
    /**
     * 把渲染通道交给动画定时器（0.14.2）。
     *
     * 这个编辑器是扩展唯一能拿到 `tui.requestRender` 的地方（官方设置入口
     * `ctx.ui.setEditorComponent()` 交给我们的实例），所以在这里绑定。
     * 定时器自己按 FRAME_INTERVAL_MS 敲它，pi 的 16ms 节流会合并 ——
     * 这样即使 pi 在等一条 5 分钟的 bash、期间没有任何输入与 token，
     * 图标也照样在转（此前正是因为"没人重绘"而停在最后一帧）。
     */
    bindFrameTarget(tui)
  }

  /* ------------------------------------------------------------ 输入入口 */

  handleInput(data: string): void {
    if (typeof data !== 'string' || data === '') {
      super.handleInput(data)
      return
    }
    try {
      if (this.handleSelectionKeys(data)) return
    } catch {
      // 选区/菜单逻辑出任何意外都退回 pi 的原始处理，绝不把输入吞掉。
      this.selAnchor = null
    }
    super.handleInput(data)
  }

  /** 返回 true 表示本函数已消费该按键。 */
  private handleSelectionKeys(data: string): boolean {
    // 弹层优先：菜单打开时它先拿键盘。这一条必须排在所有编辑器语义之前。
    if (this.menuOpen && this.handleMenuKeys(data)) return true

    // Esc：清选区后交出键（菜单已由上面处理）。
    if (data === ESC) {
      if (this.hasSelection()) this.selAnchor = null
      return false
    }

    // Ctrl+V 由剪贴板内容决定插入文字还是文件路径。
    if (this.isPasteKey(data)) {
      void this.pasteClipboard()
      return true
    }

    // 括号内粘贴：先按选区语义删掉选中内容，再交给 pi 插入。
    if (data.includes('\x1b[200~')) {
      if (this.hasSelection()) this.deleteSelection()
      return false
    }

    // 自动补全菜单打开时，方向键 / Tab / Enter 属于菜单，一律放行。
    if (typeof this.isShowingAutocomplete === 'function' && this.isShowingAutocomplete()) return false

    // Ctrl+A 全选（覆盖 pi 的 cursorLineStart；Home 单独保留行首语义）。
    if (data === CTRL_A) {
      this.selectAll()
      return true
    }

    if (data === CTRL_C) return this.copyOrCut(false)
    if (data === CTRL_X) return this.copyOrCut(true)

    const hasSel = this.hasSelection()

    if (hasSel && (data === '\x7f' || data === '\x08' || data === '\x1b[3~' || matchesKey(data, 'shift+delete'))) {
      this.deleteSelection()
      this.selAnchor = null
      return true
    }

    const shiftMove = this.shiftMovement(data)
    if (shiftMove) {
      if (!hasSel) this.selAnchor = { line: this.state.cursorLine, col: this.state.cursorCol }
      shiftMove()
      return true
    }

    // 普通移动键会打断选区（同 Windows 输入框）：清掉后照常交给 pi。
    if (hasSel && this.isNavigationKey(data)) this.selAnchor = null

    // 可打印字符：先删选区再插入，否则新字会插在选区前面。
    if (hasSel && isPrintable(data)) {
      this.deleteSelection()
      this.selAnchor = null
      this.insertTextAtCursor(data)
      return true
    }

    return false
  }

  private isPasteKey(data: string): boolean {
    try {
      if (this.keybindings?.matches?.(data, 'app.clipboard.pasteImage')) return true
    } catch {
      /* 自定义键位读不到就退回默认 */
    }
    return matchesKey(data, 'ctrl+v') || matchesKey(data, 'alt+v')
  }

  private shiftMovement(data: string): (() => void) | null {
    const map: Array<[string, () => void]> = [
      ['shift+left', () => this.moveCursor(0, -1)],
      ['shift+right', () => this.moveCursor(0, 1)],
      ['shift+up', () => this.moveCursor(-1, 0)],
      ['shift+down', () => this.moveCursor(1, 0)],
      ['shift+home', () => this.moveToLineStart()],
      ['shift+end', () => this.moveToLineEnd()],
    ]
    for (const [name, run] of map) if (matchesKey(data, name)) return run
    return null
  }

  private isNavigationKey(data: string): boolean {
    const names = [
      'left',
      'right',
      'up',
      'down',
      'home',
      'end',
      'alt+left',
      'alt+right',
      'ctrl+left',
      'ctrl+right',
      'pageup',
      'pagedown',
    ]
    return names.some(name => matchesKey(data, name))
  }

  /* -------------------------------------------------------------- 复制剪切 */

  private copyOrCut(cut: boolean): boolean {
    const hasSel = this.hasSelection()
    const full = this.getExpandedTextSync()
    // 空编辑器：不拦，让 pi 的 app.clear 照旧工作（两次 Ctrl+C 退出）。
    if (!hasSel && full === '') return false
    const text = hasSel ? this.selectionText() : full
    if (text === '') return false

    void writeClipboard(text)

    if (cut) {
      if (hasSel) {
        this.deleteSelection()
      } else {
        this.pushUndoSnapshot()
        this.setText('')
      }
      this.selAnchor = null
    }
    // 复制后保留选区与内容：用户可以接着按 Backspace / Delete 删掉它。
    this.tui?.requestRender?.()
    return true
  }

  private getExpandedTextSync(): string {
    try {
      return this.getExpandedText?.() ?? this.getText()
    } catch {
      return ''
    }
  }

  /* ---------------------------------------------------------------- 选区 */

  private focus(): Point {
    return { line: this.state.cursorLine, col: this.state.cursorCol }
  }

  private anchor(): Point | null {
    const anchor = this.selAnchor
    if (!anchor) return null
    const lines = this.state.lines ?? []
    if (anchor.line < 0 || anchor.line >= lines.length) return null
    if (anchor.col < 0 || anchor.col > (lines[anchor.line] ?? '').length) return null
    return anchor
  }

  private hasSelection(): boolean {
    const anchor = this.anchor()
    if (!anchor) return false
    const focus = this.focus()
    return anchor.line !== focus.line || anchor.col !== focus.col
  }

  /** 归一化选区：start 在前。行列都是 state.lines 里的 UTF-16 索引。 */
  selectionRange(): Range {
    const anchor = this.anchor()
    const focus = this.focus()
    if (!anchor) return { start: focus, end: focus }
    const anchorFirst = anchor.line < focus.line || (anchor.line === focus.line && anchor.col <= focus.col)
    return anchorFirst ? { start: anchor, end: focus } : { start: focus, end: anchor }
  }

  selectionText(): string {
    const { start, end } = this.selectionRange()
    const lines = this.state.lines ?? []
    if (start.line === end.line) return (lines[start.line] ?? '').slice(start.col, end.col)
    const parts = [(lines[start.line] ?? '').slice(start.col)]
    for (let i = start.line + 1; i < end.line; i += 1) parts.push(lines[i] ?? '')
    parts.push((lines[end.line] ?? '').slice(0, end.col))
    return parts.join('\n')
  }

  private selectAll(): void {
    const lines = this.state.lines ?? []
    if (lines.length === 0) return
    const lastLine = lines.length - 1
    const lastCol = (lines[lastLine] ?? '').length
    if (lastLine === 0 && lastCol === 0) return
    this.selAnchor = { line: 0, col: 0 }
    this.state.cursorLine = lastLine
    this.setCursorCol(lastCol)
    this.lastAction = null
    this.tui?.requestRender?.()
  }

  /** 直接改 state.lines，不走 setText —— 避免把粘贴标记（[paste #1 …]）整份冲掉。 */
  private deleteSelection(): void {
    const { start, end } = this.selectionRange()
    const lines = this.state.lines ?? []
    if (lines.length === 0) return
    const head = (lines[start.line] ?? '').slice(0, start.col)
    const tail = (lines[end.line] ?? '').slice(end.col)
    this.cancelAutocomplete()
    this.pushUndoSnapshot()
    this.state.lines = [...lines.slice(0, start.line), head + tail, ...lines.slice(end.line + 1)]
    this.state.cursorLine = start.line
    this.setCursorCol(start.col)
    this.lastAction = null
    this.exitHistoryBrowsing?.()
    this.invalidate?.()
    this.onChange?.(this.getText())
  }

  /* -------------------------------------------------------------- 渲染 */

  render(width: number): string[] {
    // 两侧框线各占 1 列，内容按 width-2 排；排版宽度变了光标位置也得跟着算，
    // 所以整份交给 super.render(inner)。
    const inner = Math.max(8, width - 2)
    let rows: string[]
    try {
      rows = super.render(inner)
    } catch {
      return super.render(width)
    }
    const visibleCount = Number.isFinite((this as any).renderedVisibleLineCount)
      ? (this as any).renderedVisibleLineCount
      : Math.max(0, rows.length - 2)
    const decorated = this.decorate(rows, inner, visibleCount)
    // 套框失败时必须**仍然给出一个可用的框**（哪怕是素的），否则用户看到的
    // 就是「改了没变化」——0.9.4 的 dim 取色抛错走的正是这条兜底。
    try {
      return this.compose(decorated, inner, visibleCount)
    } catch {
      try {
        return this.plainFrame(decorated, inner, visibleCount)
      } catch {
        return decorated
      }
    }
  }

  /** 最退化但可用的框：只有框线与 Working 图标，不依赖任何主题取色。 */
  private plainFrame(rows: string[], inner: number, visibleCount: number): string[] {
    const line = '─'.repeat(inner)
    const out = ['┌' + line + '┐']
    for (const row of rows.slice(1, 1 + visibleCount)) out.push('│' + padToWidth(row, inner) + '│')
    out.push('└' + line + '┘')
    return out
  }

  /** 路径底色 + 选区反色（都画在 pi 自己的行上，之后才套框）。 */
  private decorate(rows: string[], width: number, visibleCount: number): string[] {
    const out = rows.slice()
    try {
      paintPathChips(this, out, width, visibleCount)
    } catch {
      /* 装饰失败不能影响输入 */
    }
    try {
      if (this.anchor()) paintSelection(this, out, width)
    } catch {
      /* 同上 */
    }
    return out
  }

  /**
   * 套上四边框（**直角**），Working 状态回到 pi 原来的位置（上边框内侧左侧），
   * settings / home 放到**框外**右下角、模型信息上方。
   *
   * pi 的 Editor.render 布局是 [上边框, …可见内容, 下边框, …自动补全]，
   * 这里把上/下边框换成自己的闭合框，自动补全也收进框内。
   */
  private compose(rows: string[], inner: number, visibleCount: number): string[] {
    this.hits = []
    const frame = (text: string) => sgrFg(FRAME_RGB) + text + SGR_RESET
    const bar = frame('│')
    const content = rows.slice(1, 1 + visibleCount)
    const rest = rows.slice(2 + visibleCount)
    // pi 的上/下边框会带滚动提示（↑ N more / ↓ N more）。有内容时保留它，
    // 否则换成一条素色横线 —— 不能为了套框把「还有几行被折在里面」吃掉。
    const bottom = borderBody(rows[1 + visibleCount], inner)
    const out: string[] = [frame('┌' + this.topBorder(rows[0], inner) + '┐')]
    const push = (body: string): void => {
      out.push(bar + padToWidth(body, inner) + bar)
    }

    for (const row of content) push(row)
    for (const row of rest) push(row)
    out.push(frame('└' + bottom + '┘'))
    this.lastBoxBottom = out.length - 1

    // ── 以下是框外（输入框下方）──────────────────────────────────────────
    //
    // settings / home 与项目行**不再画在这里**：0.9.9 起它们跟 cwd 同行，
    // 由 `SuperPiFooter` 在 footer 的坐标系里画（见文件末尾）。这里只留
    // settings 展开出来的子菜单 —— 它紧贴框底，视觉上属于输入框。
    if (this.menuOpen) {
      const cursor = this.menuCursor()
      for (let index = 0; index < SETTINGS_COMMANDS.length; index += 1) {
        const item = SETTINGS_COMMANDS[index]
        const y = out.length
        // 前缀与 pi 的 SelectList 同形：`> ` 标记当前项，其余用两格空白（等宽）。
        // 选中态复用鼠标悬停的样式（accent + 下划线）—— 终端里最稳的两个"被选中"信号。
        const marker = index === cursor ? '> ' : '  '
        const text = marker + item.label
        out.push(padToWidth(index === cursor ? hoverStyle(text, (t, v) => this.fg(t, v)) : this.dim(text), inner + 2))
        this.hits.push({ id: item.label, kind: 'command', command: item.command, x: 0, y, width: inner + 2 })
      }
    }
    return out
  }

  /** footer 那边点了 settings：开关子菜单（settings/home 的绘制归 footer）。 */
  toggleMenu(): void {
    this.menuOpen = !this.menuOpen
    // 每次展开都从第一项开始：菜单没有"当前值"语义，保留上次位置只会让人猜。
    if (this.menuOpen) this.menuIndex = 0
    // CustomEditor may be wrapped in a cached TUI container. Changing only the
    // flag and requesting a frame can leave the previous child height cached,
    // so invalidate before asking the terminal to render.
    this.invalidate?.()
    this.tui?.requestRender?.()
  }

  /**
   * 菜单打开时的键盘路由（↑↓ / Enter / Esc）。返回 true 表示本次按键已被菜单消费。
   *
   * 为什么必须先于编辑器语义：菜单是弹层，屏幕上只有一个光标——如果 ↑↓ 同时
   * 既移动菜单又移动输入框光标，用户看到的就会是"菜单没反应、输入框里光标乱跳"。
   * 与 pi 自己的 SelectList 同一套键位名（`tui.select.*`），跟随用户键位配置。
   * 其它键先把菜单收起，再**原样返回**，让输入 / 粘贴 / Ctrl+C 照旧工作。
   */
  private handleMenuKeys(data: string): boolean {
    if (this.menuKeyMatches(data, 'tui.select.up', 'up')) {
      this.moveMenu(-1)
      return true
    }
    if (this.menuKeyMatches(data, 'tui.select.down', 'down')) {
      this.moveMenu(1)
      return true
    }
    if (this.menuKeyMatches(data, 'tui.select.confirm', 'enter')) {
      this.confirmMenu()
      return true
    }
    if (this.menuKeyMatches(data, 'tui.select.cancel', 'esc')) {
      this.closeMenu()
      return true
    }
    this.closeMenu()
    return false
  }

  /** 先问用户键位配置，再退到 pi-tui 的默认键名。 */
  private menuKeyMatches(data: string, action: string, fallback: string): boolean {
    try {
      if (this.keybindings?.matches?.(data, action)) return true
    } catch {
      /* 自定义键位读不到就用默认 */
    }
    return matchesKey(data, fallback)
  }

  /** 上下移动选中项（循环，与 pi 的 SelectList 一致）。 */
  private moveMenu(delta: number): void {
    const count = SETTINGS_COMMANDS.length
    if (count === 0) return
    this.menuIndex = (this.menuCursor() + delta + count) % count
    this.invalidate?.()
    this.tui?.requestRender?.()
  }

  /** Enter：执行当前项（与鼠标点条目同一条路径，单一执行点）。 */
  private confirmMenu(): void {
    const item = SETTINGS_COMMANDS[this.menuCursor()]
    if (!item) {
      this.closeMenu()
      return
    }
    this.activateHit({ id: item.label, kind: 'command', command: item.command, x: 0, y: 0, width: 0 })
  }

  /** 选中项在合法范围内；命令表将来变短也不会让高亮整体消失。 */
  private menuCursor(): number {
    const count = SETTINGS_COMMANDS.length
    if (count === 0) return 0
    return ((this.menuIndex % count) + count) % count
  }

  /** settings 菜单是否展开（footer 画 settings 时要用它决定高亮）。 */
  isMenuOpen(): boolean {
    return this.menuOpen
  }

  /** 上边框内侧显示运行状态，右侧保留框线与滚动提示。 */
  private topBorder(raw: string | undefined, inner: number): string {
    const phase: RunPhase = runState.phase
    const color = STATUS_RGB[phase] ?? STATUS_RGB.idle
    // 0.14.2：图标本身已是双宽（月相 emoji 实测 visibleWidth=2），自带呼吸区，
    // 不再额外加两侧空格 —— 那会把它推得太远、看着像孤立符号。
    // 0.73.0：图标与文案**共用同一个 SGR 段**（一个前导色码 + 一次复位），
    // 成功/警告/异常改用单列文本字形（✓ / ✕），不再被表情字体抢色或撑歪框线。
    const icon = statusIcon(phase)
    // 0.14.1：主文案带上「当前工具 + 它自设的上限」，让合法长等待可见。
    // 实测一轮累计 2028s、单命令 371~494s，界面只涨秒数时用户会判定成卡死。
    const full = sgrFg(color) + icon + ' ' + workingLabel() + SGR_RESET
    // 退化档：只留 Working 与累计时长（去掉工具段）—— 工具名比累计值次要，
    // 但"正在跑什么"仍要尽量保留，所以它排在图标档之前。
    // 收尾警告也有短版，保留勾号和「本轮已结束」。
    const short = sgrFg(color) + icon + ' ' + workingLabel(Date.now(), false) + SGR_RESET
    const compact = sgrFg(color) + icon + SGR_RESET
    // 窄面板上依次退让：完整三段 → 去掉工具段 → 只剩图标 → 只画横线。
    let chosen = ''
    if (widthOfVisible(full) + 5 <= inner) chosen = full
    else if (widthOfVisible(short) + 5 <= inner) chosen = short
    else if (widthOfVisible(compact) + 5 <= inner) chosen = compact
    if (chosen === '') return borderBody(raw, inner)
    // 行宽账目：'─ '（2 列）+ chosen（w 列）+ ' '（1 列）+ rest = inner。
    // w 由 visibleWidth 算（不是字符串长度）：图标换成双宽 emoji 后这段账目自动跟着变。
    const rest = Math.max(0, inner - 2 - widthOfVisible(chosen) - 1)
    return '─ ' + chosen + ' ' + borderBody(raw, rest)
  }

  /**
   * 取「与模型名一致」的颜色。
   *
   * pi 通过 `getEditorTheme()` 交给编辑器的 theme **只有 borderColor 与 selectList**，
   * 没有 fg —— 直接 this.theme.fg(...) 会抛，而 render() 的兜底会退化成无框原始行
   * （0.9.4 上线后的实测现象就是「改了没变化」）。所以这里走 pi-tui 的模块级主题。
   */
  private dim(text: string): string {
    const themeObj: any = this.theme as any
    if (themeObj && typeof themeObj.fg === 'function') {
      try {
        return themeObj.fg('dim', text)
      } catch {
        /* 落到注入的 dimFn */
      }
    }
    const injected = (this.hooks as any)?.dim
    if (typeof injected === 'function') {
      try {
        const value = injected(text)
        if (typeof value === 'string') return value
      } catch {
        /* 无色 */
      }
    }
    return text
  }

  /**
   * 取任意主题色（拿不到就原样返回）。
   *
   * 次序与 dim() 一致：编辑器拿到的 theme → 注入的 hooks.fg（扩展入口用
   * `ctx.ui.theme.fg` 提供）→ 纯文本。**任何情况下都能返回字符串**，
   * 因为悬停装饰不允许把整行搞没（0.9.8 的教训）。
   */
  private fg(token: string, text: string): string {
    const themeObj: any = this.theme as any
    if (themeObj && typeof themeObj.fg === 'function') {
      try {
        return themeObj.fg(token, text)
      } catch {
        /* 落到注入的取色 */
      }
    }
    const injected = (this.hooks as any)?.fg
    if (typeof injected === 'function') {
      try {
        const out = injected(token, text)
        if (typeof out === 'string') return out
      } catch {
        /* 无色 */
      }
    }
    return text
  }

  handleMouse(event: any): any {
    if (!event) return super.handleMouse(event)
    /** pi-tui 合成的「真点击」；press 只是它的一半，不许在这里触发动作。 */
    const isClick = event.type === 'click'
    const isPress = event.type === 'press' || isClick
    const isMove = event.type === 'move' || event.type === 'drag'
    // 右键交给 pi（Windows 下是粘贴手势），我们的命中区只认左键。
    // 判定只作用于 press/click：**move 事件的 button 是 `none`**（pi-tui 的
    // `createMouseEvent` 对 motion 走 decode 后的 'none'），把它也拦掉，悬停就不亮了。
    if ((event.type === 'press' || isClick) && !isLeftButton(event)) return super.handleMouse(event)
    // 新的一次按下：上一次没等到 click（拖到别处释放）的待触发目标就此作废。
    if (event.type === 'press') this.pressedHit = null

    // 框外（下边框之下）是我们自己的区域：只有 settings 展开出来的菜单可点
    // （settings / home 两个入口由 footer 画）。
    if (typeof event.y === 'number' && event.y > this.lastBoxBottom) {
      const hit = this.hits.find(
        h => h.y === event.y && event.x >= h.x && event.x < h.x + Math.max(1, h.width),
      )
      if (isMove) {
        // 悬停：移入变亮、移出复原。这是「这里能点」的唯一视觉提示。
        if (this.setHover(hit ? hit.id : null)) return { handled: true, render: true }
        return { handled: true }
      }
      if (hit) {
        if (event.type === 'press') {
          this.pressedHit = hit
          return { handled: true }
        }
        if (isClick) {
          const target = this.pressedHit ?? hit
          this.pressedHit = null
          this.activateHit(target)
        }
        return { handled: true }
      }
      if (isPress) this.closeMenu()
      // 框外的空白不交给 pi（否则会按错误的行号定位光标）。
      return { handled: true }
    }

    // 离开框外区域（移到输入框上）→ 清掉悬停高亮。
    if (isMove && hoverState.id !== null) this.setHover(null)

    if (isPress) this.closeMenu()
    // 鼠标点击（含拖选后的合成 click）会重置光标：先丢掉键盘选区，避免两套选区打架。
    if (isPress) this.selAnchor = null
    // x 减 1 跳过左侧框线，回到 super.render 的坐标系。
    const x = typeof event.x === 'number' ? Math.max(0, event.x - 1) : event.x
    return super.handleMouse(typeof event.x === 'number' ? { ...event, x } : event)
  }

  /**
   * 收起子菜单。
   *
   * 四条关闭路径（Esc / 点框外空白 / 点框内 / 提交命令）共用：漏掉 `invalidate()`
   * 会让外层 TUI 的缓存盖住「已收起」这件事（0.60.0 那个菜单关闭一致性修复）。
   */
  private closeMenu(): void {
    if (!this.menuOpen) return
    this.menuOpen = false
    this.invalidate?.()
    this.tui?.requestRender?.()
  }

  /** 更新悬停态；真的变了才要求重画（移动事件很密，不能每次都重排）。 */
  private setHover(id: string | null): boolean {
    if (this.hovered === id && hoverState.id === id) return false
    this.hovered = id
    hoverState.id = id
    this.tui?.requestRender?.()
    return true
  }

  private activateHit(hit: EditorHit): void {
    if (hit.kind === 'action' && hit.id === 'settings') {
      this.toggleMenu()
      return
    }
    if (hit.kind === 'command' && hit.command) {
      this.closeMenu()
      this.runCommand(hit.command)
    }
  }

  /**
   * 跑一条 pi 的斜杠命令：交回 pi 自己的 onSubmit（等同用户敲完回车）。
   * 运行中不打断 —— 由用户决定先 Esc。
   */
  private runCommand(command: string): void {
    if (runState.phase === 'running') {
      this.hooks.notify?.('运行中无法切换，先按 Esc 中断', 'warning')
      return
    }
    this.closeMenu()
    const submit = (this as any).onSubmit
    if (typeof submit === 'function') {
      void submit(command)
      this.tui?.requestRender?.()
      return
    }
    // 兜底（例如 onSubmit 还没接上）：把命令塞进输入框，用户自己回车。
    this.insertTextAtCursor(command)
  }

  /* ---------------------------------------------------------- Ctrl+V 文件 */

  private async pasteClipboard(): Promise<void> {
    if (this.pasteStartedAt && Date.now() - this.pasteStartedAt < PASTE_STALE_MS) return
    const request = ++this.pasteRequest
    this.pasteStartedAt = Date.now()
    try {
      const content = await (this.hooks.readClipboard ?? resolveClipboardPaste)()
      if (request !== this.pasteRequest) return
      if (content.error) throw new Error(content.error)
      if (content.files.length === 0 && !content.text) { this.onPasteImage?.(); return }
      if (content.files.some(file => /\p{Cc}/u.test(file))) throw new Error('剪贴板路径含有控制字符')
      if (this.hasSelection()) this.deleteSelection()
      this.selAnchor = null
      if (content.files.length > 0) this.insertFilePaths(content.files)
      else this.insertTextAtCursor(content.text)
      this.tui?.requestRender?.()
    } catch (error) {
      if (request === this.pasteRequest) this.hooks.notify?.('粘贴失败：' + String((error as Error).message), 'warning')
    } finally {
      if (request === this.pasteRequest) this.pasteStartedAt = 0
    }
  }
  /** 与 pi 的 handleClipboardPaste 同一套插入语义（bash 模式用引号+空格，否则每行一条）。 */
  private insertFilePaths(files: string[]): void {
    const bashMode = this.getText().trimStart().startsWith('!')
    const payload = files.map(file => bashMode || /\s/u.test(file) ? quoteIfNeeded(file) : file).join(bashMode ? ' ' : '\n')
    const cursor = this.getCursor?.()
    const line = cursor ? (this.getText().split('\n')[cursor.line] ?? '') : ''
    const before = cursor && cursor.col > 0 ? line[cursor.col - 1] : ''
    const after = cursor ? line[cursor.col] : ''
    const leading = before && !/\s/.test(before) ? ' ' : ''
    const trailing = after && !/\s/.test(after) ? ' ' : ''
    this.insertTextAtCursor(`${leading}${payload}${trailing}`)
  }
}

/* ------------------------------------------------------------------ 状态行 */

/**
 * 旋转帧序列（0.14.2）。
 *
 * 用户三条要求：「图标稍微大一点」「动效流畅一点」「发送消息之后不能停下来静止」。
 *
 * ---------------------------------------------------------------------------
 * 为什么是月相（🌑🌒🌓🌔🌕🌖🌗🌘），而不是原来的 ◐◓◑◒
 *
 * | 维度 | 旧方案 ◐◓◑◒ | 新方案 月相 8 帧 |
 * | --- | --- | --- |
 * | 视觉大小 | 1 列宽（`visibleWidth` 实测 1） | **2 列宽（天然双倍）** |
 * | 帧数 | 4 | **8**（每帧位移更小 → 更流畅） |
 * | 帧间差异 | 只有一条直径翻向，几乎看不出在动 | 明暗面积连续推移，像一个真转盘 |
 * | 循环 | 4 帧循环，接缝明显 | 月相盈亏天生是闭环（🌘→🌑 无缝） |
 *
 * 「更大」这件事在终端里没有字号可调，唯一可靠的手段就是**换双宽字符**。
 * 我核对过：8 个码位 `visibleWidth` 全部为 2、且都不含 VS16 变体选择符
 * （含 VS16 的 emoji 在不同终端宽度会跳变，会把框线挤歪）。
 *
 * 为什么不用 1/8 圆几何符号：Unicode 里只有四分之一圆（`◴◵◶◷` / `◔◕◖◗`），
 * 没有 1/8 圆的码位 —— 硬凑 8 帧只能重复帧，那是"看起来更卡"而不是"更流畅"。
 * 月相是唯一既有 8 个真实不同的帧、又是双宽、又天生闭环的一组。
 */
export const RUN_FRAMES = ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘'] as const

/**
 * 动画帧间隔（毫秒）。
 *
 * 取 120ms：8 帧 × 120ms = 960ms 转一圈，接近 1 秒/圈的舒适节奏。
 * 下限有讲究 —— 低于 ~80ms 时终端渲染会与 pi 的 16ms 节流叠加出抖动感，
 * 而且每个 tick 都触发一次全屏 diff，纯属浪费 CPU。
 */
export const FRAME_INTERVAL_MS = 120

/**
 * 工具静默多久之后开始心跳（毫秒）。
 *
 * 取 20 秒：短命令（ls/grep）本来就该秒回，20 秒足够区分"正常慢"与"值得解释"；
 * 又远小于任何一次合法长等待（实测 p90 就 11 秒、长任务 300~500 秒），
 * 所以真正让人焦虑的那段时间一定被覆盖。
 *
 * 为什么是"静默"而不是"总时长"：bash 每 100ms 就发 tool_execution_update
 * （`core/tools/bash.js:15`），有输出时用户能在工具行里看到实时内容 ——
 * 那时再叠一句"仍在运行"纯属噪音。只有**长时间没有任何新输出**才是"看起来卡住"的来源。
 */
export const HEARTBEAT_AFTER_MS = 20_000

/**
 * 取当前帧。
 *
 * 用「已运行时长」而不是 `Date.now()` 取模：定时器启动晚于 runState.startedAt 时，
 * 用绝对时间会让第一帧随机落在某一格（看起来像"跳了一下"）；用相对时间则恒定从
 * 第 0 帧开始转，每轮都是同一个起点。
 */
export function statusIcon(phase: RunPhase, at = Date.now()): string {
  switch (phase) {
    case 'running': {
      const startedAt = runState.startedAt > 0 ? runState.startedAt : at
      const index = Math.floor(Math.max(0, at - startedAt) / FRAME_INTERVAL_MS) % RUN_FRAMES.length
      return RUN_FRAMES[index]
    }
    case 'success':
    case 'warning':
      // 0.73.0：U+2713 单列文本字形 —— U+2714 `✔` 的 `\p{Emoji}=true`，Windows 终端会用
      // 表情字体渲染成紫色双宽字形，既盖掉 SGR 颜色又把框线挤歪（用户截图红框）。
      return '✓'
    case 'error':
      // U+2715 同理替换掉 U+2716 `✖`（emoji 属性），与 ✓ 组成同风格的单列文本字形。
      return '✕'
    default:
      return '○'
  }
}

/* ------------------------------------------------------- 自驱动动画定时器 */

/**
 * 让图标真的转起来 —— 这是「发送消息后动效静止」的根治。
 *
 * ---------------------------------------------------------------------------
 * 病根（0.14.2 实测）
 *
 * `statusIcon()` 是按时间取帧的**纯函数**，但"取帧"只在**有人重绘时**才发生。
 * 而 pi-tui 的 `requestRender()` 是**被动**的（`tui.js:658-669`：它只置一个标志，
 * 等下一次 `scheduleRender` 才真的画）—— 没有输入事件、没有流式 token 到达时，
 * 界面**根本不会重绘**。
 *
 * 于是出现了用户看到的现象：消息发出去之后，模型在跑一条 5 分钟的 bash，
 * 期间既没有键盘输入也没有新 token → pi 不重绘 → 图标**永远停在最后一帧**，
 * 看起来就是"动效停下来了、卡死了"。这与 0.14.1 修的「Waiting 秒数不涨」是同一类病：
 * 信息其实都在，缺的是**驱动的节拍**。
 *
 * ---------------------------------------------------------------------------
 * 为什么定时器必须挂在扩展这边而不是 pi 那边
 *
 * 不改 pi 一行代码是本仓库的硬约束（AGENTS.md）。扩展能拿到的唯一公开入口是
 * `ctx.ui.setEditorComponent()` 给的那个编辑器实例，它的 `this.tui.requestRender()`
 * 就是官方渲染通道。所以由我们按固定节拍敲它 —— pi 的 16ms 节流会自动合并，
 * 我们敲 160ms 一次，实际帧率就是 160ms 一次，不多不少。
 *
 * 生命周期三条铁律：
 *  ① 只在 `running` 时开表（`idle` 不转，省电）；
 *  ② **幂等**：重复 start 不叠加定时器（否则每轮 agent_start 就泄漏一个）；
 *  ③ 退出即停：`agent_settled` / `session_start` / `dispose` 全部走 stop。
 */
let frameTimer: ReturnType<typeof setInterval> | null = null
/** 定时器要敲的目标；`install()` 换编辑器实例时更新它。 */
let frameTarget: { requestRender?: () => void } | null = null

/** 记录当前要驱动重绘的 tui（install 时调用；传 null 表示卸载）。 */
export function bindFrameTarget(tui: { requestRender?: () => void } | null): void {
  frameTarget = tui
}

/** 定时器是否在跑（门禁据此断言生命周期）。 */
export function isAnimating(): boolean {
  return frameTimer !== null
}

/**
 * 开动效。**幂等**：已经在跑就不再起一个。
 * @returns 本次是否真的启动了（门禁据此断言幂等性）
 */
export function startAnimation(): boolean {
  if (frameTimer !== null) return false
  const target = frameTarget
  if (target === null || typeof target.requestRender !== 'function') return false
  frameTimer = setInterval(() => {
    // 目标可能已经被 dispose（窗口关了）——自己停掉，不留悬空定时器。
    if (frameTarget === null) {
      stopAnimation()
      return
    }
    try {
      frameTarget.requestRender?.()
    } catch {
      // 渲染通道出错不该拖垮会话：停表即可，下一轮 agent_start 会重开。
      stopAnimation()
    }
  }, FRAME_INTERVAL_MS)
  // 不 unref：这个定时器本来就该在会话期间活着；pi 退出时 dispose 负责收尾。
  return true
}

/** 停动效。幂等。 */
export function stopAnimation(): void {
  if (frameTimer === null) return
  clearInterval(frameTimer)
  frameTimer = null
}

/** 门禁用：把帧序列按给定时间点采样出来（不依赖真实定时器）。 */
export function sampleFrames(count: number, stepMs = FRAME_INTERVAL_MS, base = 1000000): string[] {
  const out: string[] = []
  // 必须临时把 startedAt 对齐到 base：statusIcon 是按「距 startedAt 的时长」取帧的，
  // 如果 runState.startedAt 还是 0 或别的值，采样会一直落在第 0 帧
  // （第一次写这条门禁时就踩到了：得到 "◴◴◴◴" 而不是 "◴◵◶◷"）。
  const saved = runState.startedAt
  runState.startedAt = base
  try {
    for (let i = 0; i < count; i += 1) out.push(statusIcon('running', base + i * stepMs))
  } finally {
    runState.startedAt = saved
  }
  return out
}


/* ------------------------------------------------------------------ 渲染实现 */

type VisualChunk = {
  rowIndex: number
  paddingX: number
  logicalLine: number
  chunkStart: number
  chunkEnd: number
}

/**
 * 视觉行 ↔ 逻辑字符区间的对应表。
 *
 * pi 的 render() 每一行 = 左边距 + displayText + 右填充 + 右边距，displayText 来自
 * layoutText()；而 buildVisualLineMap() 与 layoutText() 用同一套 word-wrap，
 * 行数一一对应。所以靠它就能把「逻辑行列」翻译成「某一行里的显示列」。
 */
function visualChunks(editor: SuperPiEditor, width: number, visibleCount: number): VisualChunk[] {
  const layoutWidth = (editor as any).lastWidth
  if (!Number.isFinite(layoutWidth) || layoutWidth <= 0) return []
  const paddingX = Math.min((editor as any).paddingX ?? 0, Math.max(0, Math.floor((width - 1) / 2)))
  const visualLines: Array<{ logicalLine: number; startCol: number; length: number }> =
    (editor as any).buildVisualLineMap?.(layoutWidth) ?? []
  if (!Array.isArray(visualLines) || visualLines.length === 0) return []
  const scrollOffset = (editor as any).scrollOffset ?? 0
  const chunks: VisualChunk[] = []
  for (let i = 0; i < visibleCount; i += 1) {
    const visual = visualLines[scrollOffset + i]
    if (!visual) continue
    chunks.push({
      rowIndex: i + 1, // 第 0 行是上边框
      paddingX,
      logicalLine: visual.logicalLine,
      chunkStart: visual.startCol,
      chunkEnd: visual.startCol + visual.length,
    })
  }
  return chunks
}

/** 选区反色。 */
function paintSelection(editor: SuperPiEditor, rendered: string[], width: number): string[] {
  const { start, end } = editor.selectionRange()
  if (start.line === end.line && start.col === end.col) return rendered
  const visibleCount = Number.isFinite((editor as any).renderedVisibleLineCount)
    ? (editor as any).renderedVisibleLineCount
    : Math.max(0, rendered.length - 2)
  const lines: string[] = (editor as any).state?.lines ?? []
  const cursorLine = (editor as any).state?.cursorLine ?? 0
  const cursorCol = (editor as any).state?.cursorCol ?? 0
  for (const chunk of visualChunks(editor, width, visibleCount)) {
    const logical = chunk.logicalLine
    if (logical < start.line || logical > end.line) continue
    const rowFrom = logical === start.line ? start.col : 0
    const rowTo = logical === end.line ? end.col : (lines[logical] ?? '').length
    const from = Math.max(rowFrom, chunk.chunkStart)
    const to = Math.min(rowTo, chunk.chunkEnd)
    if (to <= from) continue
    const text = (lines[logical] ?? '').slice(chunk.chunkStart, chunk.chunkEnd)
    const relFrom = Math.max(0, Math.min(text.length, from - chunk.chunkStart))
    const relTo = Math.max(relFrom, Math.min(text.length, to - chunk.chunkStart))
    const colFrom = widthOf(text.slice(0, relFrom))
    const colTo = colFrom + widthOf(text.slice(relFrom, relTo))
    // 光标所在格跳过：反色叠反色会把光标变隐形。
    const cursorHere = logical === cursorLine && cursorCol >= from && cursorCol < to
    const skip = cursorHere ? chunk.paddingX + widthOf(text.slice(0, Math.max(0, cursorCol - chunk.chunkStart))) : -1
    rendered[chunk.rowIndex] = paintColumns(rendered[chunk.rowIndex], chunk.paddingX + colFrom, chunk.paddingX + colTo, skip)
  }
  return rendered
}

/**
 * 粘贴进来的绝对路径加浅灰底色。
 * 终端单元格没有真正的圆角 —— 这里在 token 左右各吃一格底色当「圆角」，视觉上是个药丸。
 */
export function paintPathChips(editor: SuperPiEditor, rendered: string[], width: number, visibleCount: number): string[] {
  const lines: string[] = (editor as any).state?.lines ?? []
  if (lines.length === 0) return rendered
  const tokensByLine = new Map<number, Array<{ from: number; to: number }>>()
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (!line.includes('\\') && !line.includes('/')) continue
    const found: Array<{ from: number; to: number; padLeft: boolean; padRight: boolean }> = []
    for (const match of line.matchAll(PATH_TOKEN_RE)) {
      const text = match[1] ?? trimPathToken(match[0])
      if (!isLikelyPath(text) && !(match[1] && text.startsWith('/') && text.slice(1).includes('/'))) continue
      const from = match.index + (match[1] ? 1 : 0)
      // 药丸左右各吃一格当「圆角」，但不能盖住相邻的普通文字：
      // 只有那一格确实是空白时才吃掉。
      const before = from > 0 ? line[from - 1] : ''
      const afterIndex = from + text.length
      const after = afterIndex < line.length ? line[afterIndex] : ''
      found.push({
        from,
        to: afterIndex,
        padLeft: before === '' || /\s/.test(before),
        padRight: after === '' || /\s/.test(after),
      })
    }
    if (found.length > 0) tokensByLine.set(i, found)
  }
  if (tokensByLine.size === 0) return rendered

  for (const chunk of visualChunks(editor, width, visibleCount)) {
    const tokens = tokensByLine.get(chunk.logicalLine)
    if (!tokens) continue
    const text = (lines[chunk.logicalLine] ?? '').slice(chunk.chunkStart, chunk.chunkEnd)
    for (const token of tokens) {
      const from = Math.max(token.from, chunk.chunkStart)
      const to = Math.min(token.to, chunk.chunkEnd)
      if (to <= from) continue
      const relFrom = from - chunk.chunkStart
      const relTo = to - chunk.chunkStart
      const cellFrom = widthOf(text.slice(0, relFrom))
      const cellTo = widthOf(text.slice(0, relTo))
      const padLeft = token.padLeft && from === token.from
      const padRight = token.padRight && to === token.to
      const colFrom = Math.max(0, padLeft ? cellFrom - 1 : cellFrom)
      const colTo = Math.min(widthOf(text), padRight ? cellTo + 1 : cellTo)
      if (colTo <= colFrom) continue
      rendered[chunk.rowIndex] = paintBackground(
        rendered[chunk.rowIndex],
        chunk.paddingX + colFrom,
        chunk.paddingX + colTo,
      )
    }
  }
  return rendered
}

/**
 * 绝对路径（Windows 盘符 / UNC / POSIX），宁可少认不要误认。
 *
 * 候选 token 允许非空白字符连续（路径里可能有中文目录名），但这会让
 * 「D:\a.png 然后把这张图改成深色」整段连成一个 token —— 中英文之间没有空白时
 * 底色会一直铺到后面的普通文字上（用户实测的溢出）。所以再由
 * `trimPathToken()` 在**最后一个已知扩展名**处截断。
 */
export const PATH_TOKEN_RE = /"((?:[A-Za-z]:[\\/]|\\\\|\/)[^"\r\n]+)"|(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'`<>|]*/g

/** 认得出来的文件扩展名（宁可少认：只有这些才拿来当路径边界）。 */
export const PATH_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|bmp|svg|ico|pdf|txt|md|json|ya?ml|toml|ini|log|csv|tsv|xlsx?|docx?|pptx?|zip|rar|7z|gz|tar|mp[34]|wav|mov|avi|webm|ts|tsx|jsx?|mjs|cjs|py|rb|go|rs|java|kt|c|h|cpp|cs|php|sh|ps1|bat|cmd|sql|html?|css|scss|vue|ipynb|exe|dll)/gi

/**
 * 把候选 token 裁到最后一个已知扩展名结尾。
 * 例如 `D:\我的项目\a.png然后把图改深色` → `D:\我的项目\a.png`。
 * 没有任何可识别扩展名时原样返回（纯目录路径没法靠扩展名判断边界）。
 */
export function trimPathToken(token: string): string {
  if (typeof token !== 'string' || token === '') return token
  let lastEnd = -1
  PATH_EXT_RE.lastIndex = 0
  for (const match of token.matchAll(PATH_EXT_RE)) {
    lastEnd = (match.index ?? 0) + match[0].length
  }
  if (lastEnd <= 0 || lastEnd >= token.length) return token
  return token.slice(0, lastEnd)
}

export function isLikelyPath(text: string): boolean {
  if (typeof text !== 'string' || text.length < 4) return false
  if (/^[a-z]+:\/\//i.test(text)) return false // URL 不是路径
  if (text.startsWith('//') && !text.startsWith('///')) {
    // 只认 UNC（\\server\share 形式在这里已被上面的分支吃掉），其余当协议相对 URL
    return false
  }
  if (text.startsWith('\\\\')) return /^\\\\[^\\\s]+\\[^\\\s]+/.test(text)
  if (/^[A-Za-z]:[\\/]/.test(text)) return true
  if (text.startsWith('/')) {
    // 至少两段才算路径：/settings 这类斜杠命令、/tmp 这类单段歧义词都不涂底色。
    if (/^\/(?:[^/\s]+\/)+[^/\s]+$/u.test(text)) return true
    return false
  }
  return false
}

/** 按可见列给 ANSI 字符串加 SGR 区间；跳过已有 ANSI 序列，`skipColumn` 那一列不涂。 */
export function paintColumns(
  line: string,
  startCol: number,
  endCol: number,
  skipColumn = -1,
  open = SEL_OPEN,
  close = SEL_CLOSE,
): string {
  return paintRange(line, startCol, endCol, skipColumn, open, close)
}

/** 同上，但涂的是浅灰底色（路径药丸）。 */
export function paintBackground(line: string, startCol: number, endCol: number): string {
  return paintRange(line, startCol, endCol, -1, sgrBg(PATH_CHIP_RGB), '\x1b[49m')
}

function paintRange(line: string, startCol: number, endCol: number, skipColumn: number, open: string, close: string): string {
  if (typeof line !== 'string' || endCol <= startCol) return line
  let out = ''
  let visible = 0
  let isOpen = false
  let i = 0
  while (i < line.length) {
    if (line[i] === '\x1b') {
      const stop = ansiEnd(line, i)
      out += line.slice(i, stop)
      i = stop
      continue
    }
    const cp = line.codePointAt(i) ?? 32
    const ch = String.fromCodePoint(cp)
    const w = charWidth(cp)
    const target = visible >= startCol && visible < endCol && visible !== skipColumn
    if (target && !isOpen) {
      out += open
      isOpen = true
    } else if (!target && isOpen) {
      out += close
      isOpen = false
    }
    out += ch
    visible += w
    i += ch.length
  }
  if (isOpen) out += close
  return out
}

function ansiEnd(line: string, start: number): number {
  const next = line[start + 1]
  if (next === '[') {
    let i = start + 2
    while (i < line.length) {
      const code = line.charCodeAt(i)
      if (code >= 0x40 && code <= 0x7e) return i + 1
      i += 1
    }
    return line.length
  }
  if (next === ']') {
    let i = start + 2
    while (i < line.length) {
      if (line[i] === '\x07') return i + 1
      if (line[i] === '\x1b' && line[i + 1] === '\\') return i + 2
      i += 1
    }
    return line.length
  }
  // APC（如 pi 的光标标记 `\x1b_pi:c\x07`）与 OSC 同样以 BEL / ST 结束。
  // 不按 APC 处理时只跳 2 个字符，剩下的载荷会被当可见字算，列号整段错位。
  if (next === '_' || next === 'P' || next === '^') {
    let i = start + 2
    while (i < line.length) {
      if (line[i] === '\x07') return i + 1
      if (line[i] === '\x1b' && line[i + 1] === '\\') return i + 2
      i += 1
    }
    return line.length
  }
  return Math.min(line.length, start + 2)
}

/**
 * 取 pi 边框行里的「中间内容」：普通情况就是一条横线；
 * 有滚动提示（↑ N more / ↓ N more）时原样保留，只剥掉颜色。
 */
export function borderBody(row: string | undefined, inner: number): string {
  if (typeof row !== 'string') return '─'.repeat(inner)
  const plain = row.replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, '').replace(/\x1b[\]_P^][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  // 纯横线（或空）→ 用自己的素色横线，保证颜色统一
  if (/^[─\s]*$/.test(plain)) return '─'.repeat(inner)
  return padToWidth(plain, inner)
}

/** 补齐到目标显示宽度（不足补空格，超了截断且不带省略号 —— 框线不能错位）。 */
export function padToWidth(line: string, target: number): string {  const width = widthOfVisible(line)
  if (width === target) return line
  if (width > target) {
    try {
      return truncateToWidth(line, target, '')
    } catch {
      return line
    }
  }
  return line + ' '.repeat(target - width)
}

/**
 * 截断到目标显示宽度。
 * `truncateToWidth` 不可用（老版本 pi-tui）时按字符宽度自己退一步 —— 不抛。
 */
export function truncateToWidthQuiet(text: string, target: number): string {
  if (typeof text !== 'string' || target <= 0) return ''
  try {
    return truncateToWidth(text, target, '')
  } catch {
    let out = ''
    let used = 0
    for (const ch of text) {
      const w = charWidth(ch.codePointAt(0) ?? 0)
      if (used + w > target) break
      out += ch
      used += w
    }
    return out
  }
}

/** 去掉 CSI / OSC / APC（pi 的光标标记就是 APC）后的可见文本。 */
export function stripAnsi(text: string): string {
  if (typeof text !== 'string' || text === '') return ''
  let out = ''
  let i = 0
  while (i < text.length) {
    if (text[i] === '\x1b') {
      i = ansiEnd(text, i)
      continue
    }
    out += text[i]
    i += 1
  }
  return out
}

function widthOfVisible(text: string): number {
  try {
    return visibleWidth(text)
  } catch {
    return widthOf(text)
  }
}

function widthOf(text: string): number {
  try {
    return visibleWidth(text)
  } catch {
    let total = 0
    for (const ch of text) total += charWidth(ch.codePointAt(0) ?? 0)
    return total
  }
}

function charWidth(cp: number): number {
  if (cp === 0) return 0
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f9ff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2
  }
  return 1
}

function isPrintable(data: string): boolean {
  if (data.length === 0 || data.includes('\x1b')) return false
  const cp = data.codePointAt(0)
  if (cp === undefined) return false
  if (cp < 32 || cp === 127) return false
  return data.length === (cp > 0xffff ? 2 : 1)
}

/** pi 的 quoteIfNeeded 同义：含空白或引号才用双引号包起来。 */
function quoteIfNeeded(value: string): string {
  if (value === '') return '""'
  if (/^[A-Za-z0-9_@%+=:,./\\:-]+$/.test(value) && !/[\s"]/u.test(value)) return value
  return `"${value.replaceAll('"', '\\"')}"`
}

/* ---------------------------------------------------------------- 剪贴板 */

/** 原生剪贴板快路径结果（不 spawn 任何进程）。 */
export async function readNativeClipboard(): Promise<{ text: string | null; image: Uint8Array | null }> {
  const out: { text: string | null; image: Uint8Array | null } = { text: null, image: null }
  try {
    const clipboard = await Promise.resolve(getNativeClipboard?.()).catch(() => null)
    if (!clipboard) return out
    if (clipboard.getText) {
      const text = await Promise.resolve(clipboard.getText()).catch(() => null)
      if (typeof text === 'string' && text !== '') out.text = text
    }
    if (clipboard.getImage) {
      const image = await Promise.resolve(clipboard.getImage()).catch(() => null)
      if (image && image.length > 0) out.image = image
    }
  } catch {
    /* 原生通道不可用 → 交给 PowerShell 慢路径 */
  }
  return out
}

export type ClipboardProbe = { files: string[]; text: string; error?: string }

const emptyClipboard = (): ClipboardProbe => ({ files: [], text: '' })

export async function resolveClipboardPaste(): Promise<ClipboardProbe> {
  const windows = await readWindowsClipboard()
  if (windows.files.length || windows.text) return windows
  const native = await readNativeClipboard()
  if (native.image) {
    const file = await saveClipboardImage(native.image)
    return { files: [file], text: '' }
  }
  return native.text ? { files: [], text: native.text } : windows
}

export function saveClipboardImage(bytes: Uint8Array, directory?: string): Promise<string> {
  const data = Buffer.from(bytes)
  const prefix = data.subarray(0, 8).toString('hex')
  let format = ''
  if (prefix === '89504e470d0a1a0a') format = 'image/png'
  else if (prefix.startsWith('ffd8ff')) format = 'image/jpeg'
  else if (prefix.startsWith('47494638')) format = 'image/gif'
  else if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') format = 'image/webp'
  else if (prefix.startsWith('424d')) format = 'image/bmp'
  return saveClipboardFile([data], { format, directory })
}

export function windowsClipboardScript(staged: string): string {
  const quoted = staged.replace(/'/g, "''")
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    "$target = '" + quoted + "'",
    '$data = [System.Windows.Forms.Clipboard]::GetDataObject()',
    'if (!$data) { exit }',
    'function Send($key, [string]$value) {',
    '  $line = $key + "=" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))',
    '  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($line))',
    '}',
    'function Save($format) {',
    '  try {',
    '    $value = $data.GetData($format)',
    '    if ($value -is [System.Drawing.Image]) {',
    '      try { $value.Save($target, [System.Drawing.Imaging.ImageFormat]::Png) } finally { $value.Dispose() }',
    "      return 'image/png'",
    '    }',
    '    if ($value -is [byte[]] -and $value.Length) { [IO.File]::WriteAllBytes($target, $value); return $format }',
    '    if ($value -is [IO.Stream]) {',
    '      $stream = [IO.File]::Create($target)',
    '      try { if ($value.CanSeek) { $value.Position = 0 }; $value.CopyTo($stream) } finally { $stream.Dispose() }',
    '      if ((Get-Item -LiteralPath $target).Length) { return $format }',
    '    }',
    '  } catch {}',
    '  return $null',
    '}',
    "$files = $data.GetData('FileDrop')",
    "if ($files -and $files.Count) { Send 'files' ([string]::Join([string][char]10, [string[]]$files)); exit }",
    '$formats = @($data.GetFormats($false))',
    "$media = @('PNG','Bitmap','WaveAudio','JPEG','JFIF','GIF')",
    'foreach ($format in $media) {',
    '  if ($data.GetDataPresent($format)) {',
    '    $saved = Save $format',
    "    if ($saved) { Send 'format' $saved; exit }",
    '  }',
    '}',
    "$text = $data.GetData('UnicodeText')",
    "if ($text -is [string] -and $text) { Send 'text' $text; exit }",
    // Read other registered formats as bytes. IDataObject.GetData can deserialize an opaque object.
    "$raw = @($formats | Where-Object { $_ -notmatch '^Ole|^DataObject|DropEffect|^FileGroupDescriptor|^Object Descriptor$|^Web Custom Format Map$' })",
    'if ($raw.Count) {',
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.IO;',
    'using System.Runtime.InteropServices;',
    'public static class SuperPiClipboardBytes {',
    '  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr window);',
    '  [DllImport("user32.dll")] static extern bool CloseClipboard();',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);',
    '  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);',
    '  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr memory);',
    '  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);',
    '  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);',
    '  public static string Copy(string[] formats, string target) {',
    '    if (!OpenClipboard(IntPtr.Zero)) return null;',
    '    try {',
    '      foreach (var format in formats) {',
    '        uint id = RegisterClipboardFormat(format);',
    '        IntPtr memory = GetClipboardData(id);',
    '        ulong size = memory == IntPtr.Zero ? 0 : GlobalSize(memory).ToUInt64();',
    '        if (size == 0 || size > Int32.MaxValue) continue;',
    '        IntPtr bytes = GlobalLock(memory);',
    '        if (bytes == IntPtr.Zero) continue;',
    '        try {',
    '          using (var output = File.Create(target)) {',
    '            var buffer = new byte[65536];',
    '            int total = (int)size;',
    '            for (int offset = 0; offset < total;) {',
    '              int count = Math.Min(buffer.Length, total - offset);',
    '              Marshal.Copy(IntPtr.Add(bytes, offset), buffer, 0, count);',
    '              output.Write(buffer, 0, count);',
    '              offset += count;',
    '            }',
    '          }',
    '          return format;',
    '        } finally { GlobalUnlock(memory); }',
    '      }',
    '      return null;',
    '    } finally { CloseClipboard(); }',
    '  }',
    '}',
    "'@",
    '  $saved = [SuperPiClipboardBytes]::Copy([string[]]$raw, $target)',
    "  if ($saved) { Send 'format' $saved; exit }",
    '}',
    "if ($formats.Count) { Send 'error' '剪贴板没有可读取的文件字节' }",
  ].join('\n')
}

/** Read one Windows clipboard data object and stage a binary payload outside the terminal stream. */
export async function readWindowsClipboard(directory?: string): Promise<ClipboardProbe> {
  if (process.platform !== 'win32') return emptyClipboard()
  const staged = path.join(os.tmpdir(), 'superpi-clipboard-' + randomUUID() + '.part')
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA',
        '-EncodedCommand', Buffer.from(windowsClipboardScript(staged), 'utf16le').toString('base64')],
      { timeout: CLIPBOARD_READ_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 << 20 },
      (error, output) => error ? reject(error) : resolve(output))
    }).catch(() => '')
    const probe = parseProbe(stdout)
    if (!probe.format) return { files: probe.files, text: probe.text, error: probe.error }
    const file = await saveClipboardFile(fs.createReadStream(staged), { format: probe.format, directory })
    return { files: [file], text: '' }
  } catch (error) {
    return { ...emptyClipboard(), error: String((error as Error).message) }
  } finally {
    await fs.promises.rm(staged, { force: true }).catch(() => {})
  }
}

/** Decode the probe envelope. Payload bytes travel separately to preserve large media. */
export function parseProbe(stdout: string): ClipboardProbe & { format?: string } {
  const out: ClipboardProbe & { format?: string } = emptyClipboard()
  const decoded = Buffer.from(stdout.trim(), 'base64').toString('utf8')
  for (const line of decoded.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq)
    const value = line.slice(eq + 1)
    const text = Buffer.from(value, 'base64').toString('utf8')
    if (key === 'files') out.files = text.split(/\r?\n/).filter(file => file !== '')
    else if (key === 'text') out.text = text
    else if (key === 'format' && text) out.format = text
    else if (key === 'error' && text) out.error = text
  }
  return out
}

/**
 * 读 Windows 的 CF_HDROP（文件拖放）剪贴板。
 *
 * 走 PowerShell 的 [Windows.Forms.Clipboard]::GetFileDropList()，输出 base64
 * （控制台代码页会把中文路径搞成乱码，所以不直接打印路径）。
 * 非 Windows、没有文件、超时、任何异常 → null，与上游 readClipboardFilePaths 的契约一致。
 */
export function readWindowsFileDropList(): Promise<string[] | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$list = [System.Windows.Forms.Clipboard]::GetFileDropList()',
    'if ($list -and $list.Count -gt 0) {',
    '  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]::Join("`n", @($list))))',
    '}',
  ].join('; ')
  return new Promise(resolve => {
    let done = false
    const finish = (value: string[] | null) => {
      if (done) return
      done = true
      resolve(value)
    }
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: FILE_LIST_TIMEOUT_MS, windowsHide: true, maxBuffer: 1 << 20 },
      (error, stdout) => {
        if (error) return finish(null)
        finish(decodeListing(stdout))
      },
    )
    child.on('error', () => finish(null))
  })
}

/** base64 列表 → 路径数组；空、解码失败、含控制字符 → null。 */
export function decodeListing(stdout: string): string[] | null {
  const raw = typeof stdout === 'string' ? stdout.trim() : ''
  if (raw === '') return null
  let decoded = ''
  try {
    decoded = Buffer.from(raw, 'base64').toString('utf8')
  } catch {
    return null
  }
  const files = decoded
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')
  if (files.length === 0) return null
  if (files.some(file => /\p{Cc}/u.test(file))) return null
  return files
}

/**
 * 写系统剪贴板：优先 pi-tui 的 native setText；回落 PowerShell 的 Set-Clipboard。
 * 回落时用临时文件传 UTF-8，因为 clip.exe 会按控制台代码页解码管道输入。
 * 全程异步、失败静默 —— 复制是副作用，不该卡住输入框。
 */
export function writeClipboard(text: string): Promise<boolean> {
  return (async () => {
    try {
      const clipboard = await Promise.resolve(getNativeClipboard?.()).catch(() => null)
      if (clipboard?.setText) {
        await Promise.resolve(clipboard.setText(text))
        return true
      }
    } catch {
      /* 继续试回落 */
    }
    return writeViaPowerShell(text)
  })().catch(() => false) as Promise<boolean>
}

function writeViaPowerShell(text: string): Promise<boolean> {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve(false)
    const file = path.join(os.tmpdir(), `superpi-clip-${process.pid}-${Date.now()}.txt`)
    try {
      fs.writeFileSync(file, text, { encoding: 'utf8' })
    } catch {
      return resolve(false)
    }
    const quoted = file.replace(/'/g, "''")
    const script = `Set-Clipboard -Value ([System.IO.File]::ReadAllText('${quoted}', [System.Text.Encoding]::UTF8))`
    const cleanup = () => {
      try {
        fs.unlinkSync(file)
      } catch {
        /* 临时文件可能已被清理 */
      }
    }
    try {
      const child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { timeout: 5000, windowsHide: true },
        error => {
          cleanup()
          resolve(!error)
        },
      )
      child.on('error', () => {
        cleanup()
        resolve(false)
      })
    } catch {
      cleanup()
      resolve(false)
    }
  })
}

/* -------------------------------------------------------------------- Header */

/**
 * 读取 SuperPi 产品版本（`SUPERPI_PLUGIN_ROOT/package.json` 的 `version`）。
 * 启动头部只展示产品版本，绝不拿上游运行时版本 `1.5.2` 冒充 SuperPi 版本；
 * 读不到或格式坏了返回空串（头部只显示字标）。
 */
export function readBrandVersion(pluginRoot?: string): string {
  try {
    const root =
      typeof pluginRoot === 'string' && pluginRoot !== ''
        ? pluginRoot
        : String(process.env.SUPERPI_PLUGIN_ROOT ?? '')
    if (root === '') return ''
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    const version = typeof manifest?.version === 'string' ? manifest.version.trim() : ''
    return version === '' ? '' : 'v' + version
  } catch {
    return ''
  }
}

/**
 * 自定义启动头部（0.75.0）。
 *
 * pi 的内置头部用 `pi-logo.js` 写死的像素标志 / 文字字标 `Pi`（固定珊瑚红/蓝/黄配色），
 * 并写死引导语 `Pi can explain its own features and look up its docs. Ask it how to use
 * or extend Pi.`（`interactive-mode.js:789`）；这些不走 `APP_NAME`，`piConfig.name=SuperPi`
 * 覆盖不到，默认 `quietStartup=false` 时每次启动都会显示。走官方 `ctx.ui.setHeader(factory)`
 * 替换成 SuperPi 头部 —— 不改 pi 任何文件。
 *
 * 视觉与交互保持与内置一致：
 *   · 第一行 `SuperPi`（accent + bold）+ 产品版本（dim）；不留上游 `1.5.2`。
 *   · 紧凑档：一行键位提示（键名取自 `getKeybindings()`，跟随用户键位配置）+
 *     `Press <expand-key> to show full startup help.` + 空行 + 引导语。
 *   · 展开档：与内置完全一致的完整键位帮助列表 + 空行 + 引导语。
 *   · 实现 `setExpanded(expanded)`：pi 的 `setToolsExpanded`（Ctrl+O）与重载后会调用，
 *     头部随全局工具展开状态切换；每次渲染按当前主题重新取色。
 */
export class SuperPiHeader extends Container {
  private tui: any
  private theme: any
  private version: string
  private expanded = false

  constructor(tui: any, theme: any, options: { version?: string } = {}) {
    super()
    this.tui = tui
    this.theme = theme
    this.version = typeof options?.version === 'string' ? options.version : ''
  }

  setExpanded(expanded: boolean): void {
    const next = expanded === true
    if (next === this.expanded) return
    this.expanded = next
    this.tui?.requestRender?.()
  }

  private fg(token: string, text: string): string {
    try {
      const theme = this.theme
      if (theme && typeof theme.fg === 'function') {
        const out = theme.fg(token, text)
        if (typeof out === 'string') return out
      }
    } catch {
      /* 取色失败原样返回 */
    }
    return text
  }

  private bold(text: string): string {
    try {
      const theme = this.theme
      if (theme && typeof theme.bold === 'function') {
        const out = theme.bold(text)
        if (typeof out === 'string') return out
      }
    } catch {
      /* 加粗失败原样返回 */
    }
    return text
  }

  private keyLabel(binding: string, fallback: string): string {
    try {
      const keybindings = getKeybindings()
      if (keybindings && typeof keybindings.getKeys === 'function') {
        const keys = keybindings.getKeys(binding)
        // 键位表认识这个动作就按它来（[] 表示用户清空了绑定，照实显示为空，与 pi 内置头部一致）。
        if (Array.isArray(keys)) return keys.join('/')
      }
    } catch {
      /* 键位拿不到用默认文案 */
    }
    return fallback
  }

  private content(): string {
    const hint = (binding: string, description: string, fallback: string) =>
      this.fg('dim', this.keyLabel(binding, fallback)) + this.fg('muted', ` ${description}`)
    const raw = (key: string, description: string) =>
      this.fg('dim', key) + this.fg('muted', ` ${description}`)
    const title = this.fg('accent', this.bold(BRAND_NAME)) + (this.version === '' ? '' : ' ' + this.fg('dim', this.version))
    const onboarding = this.fg(
      'dim',
      `${BRAND_NAME} can explain its own features and look up its docs. Ask it how to use or extend ${BRAND_NAME}.`,
    )
    if (this.expanded) {
      const clearKey = this.keyLabel('app.clear', 'ctrl+c')
      const hints = [
        hint('app.interrupt', 'to interrupt', 'escape'),
        hint('app.clear', 'to clear', 'ctrl+c'),
        raw(`${clearKey} twice`, 'to exit'),
        hint('app.exit', 'to exit (empty)', 'ctrl+d'),
        hint('app.suspend', 'to suspend', 'ctrl+z'),
        hint('tui.editor.deleteToLineEnd', 'to delete to end', 'ctrl+k'),
        hint('app.thinking.cycle', 'to cycle thinking level', 'shift+tab'),
        raw(
          `${this.keyLabel('app.model.cycleForward', 'ctrl+p')}/${this.keyLabel('app.model.cycleBackward', 'alt+p')}`,
          'to cycle models',
        ),
        hint('app.model.select', 'to select model', 'ctrl+l'),
        hint('app.tools.expand', 'to expand tools', 'ctrl+o'),
        hint('app.thinking.toggle', 'to expand thinking', 'ctrl+t'),
        hint('app.editor.external', 'for external editor', 'ctrl+g'),
        raw('/', 'for commands'),
        raw('!', 'to run bash'),
        raw('!!', 'to run bash (no context)'),
        hint('app.message.followUp', 'to queue follow-up', 'ctrl+q'),
        hint('app.message.dequeue', 'to edit all queued messages', 'alt+q'),
        hint('app.clipboard.pasteImage', 'to paste files on macOS, images, or text', 'alt+v/ctrl+v'),
        raw('drop files', 'to attach'),
      ].join('\n')
      return [title, hints, '', onboarding].join('\n')
    }
    const compact = [
      hint('app.interrupt', 'interrupt', 'escape'),
      raw(`${this.keyLabel('app.clear', 'ctrl+c')}/${this.keyLabel('app.exit', 'ctrl+d')}`, 'clear/exit'),
      raw('/', 'commands'),
      raw('!', 'bash'),
      hint('app.tools.expand', 'more', 'ctrl+o'),
    ].join(this.fg('muted', ' · '))
    const press = this.fg(
      'dim',
      `Press ${this.keyLabel('app.tools.expand', 'ctrl+o')} to show full startup help.`,
    )
    return [title, compact, press, '', onboarding].join('\n')
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, Math.floor(Number(width) || 1))
    try {
      // 每次渲染重新取色：主题切换后 invalidate 会重新走到这里，不会留下旧 ANSI 色。
      return new Text(this.content(), 1, 0).render(safeWidth)
    } catch {
      return [BRAND_NAME]
    }
  }
}

/* -------------------------------------------------------------------- Footer */

/**
 * 自定义 footer（0.9.9）。
 *
 * 为什么必须由扩展自己画：用户提了三条要求 ——
 *   ① `settings` 与 `home` 跟 `D:\my_projects\SuperPi\SuperPi (master)` **同一行**；
 *   ② 项目名右侧紧贴一个切换图标，点了回到项目选择；
 *   ③ 点 pi footer 上的 `max`（推理档位）能切换选项。
 * 前两条要改 cwd 那一行的排版，第三条要拦「模型名 / 档位」那一段的点击 ——
 * 这一行整份归 pi 的 `FooterComponent` 所有，只能用官方 `ctx.ui.setFooter()` 接管。
 *
 * 形态（两行，与 pi 自己的 footer 同高）：
 *   `D:\proj\SuperPi (master)  ⇄                 settings  home`   ← 本扩展画
 *   `↑12k ↓3.4k 24%/1.0M (auto)      (prov) Model • max`           ← 复用 pi 自己的第 2 行
 *
 * 第二行**不重写**：`FooterComponent` 是 pi 的公开导出，直接实例化它、取 `render()`
 * 的第 2 行 —— 统计口径、上下文百分比、模型名、推理档位全部由 pi 自己算，
 * 本扩展只把 `Model` 与 `• max` 两段找出来当点击区。上游改了统计规则也不会分叉。
 *
 * 点击区一律按**显示列**计算（不按字符数 —— 路径里有中文）：
 *   - 项目名 / 切换图标 → 项目列表（见 `switchProjectVia`）
 *   - `Model` 那一段 → `/model`（pi 自己的模型选择器）
 *   - `• max` 那一段 → `/thinking`（pi 自己的推理档位选择器）
 * 鼠标移入时同样变亮 + 下划线（与输入框右下角的入口同一套反馈）。
 */
export type FooterHitKind = 'project' | 'settings' | 'new-session' | 'home' | 'model' | 'thinking' | 'continue'
export type FooterHit = { kind: FooterHitKind; x: number; y: number; width: number }

/**
 * 把 footer 第 2 行切成「左侧统计」与「右侧模型/档位」两段。
 * 判定依据是 pi 自己补的那段 padding：两种内容之间至少 2 个空格。
 */
export function splitFooterLine(plain: string): { stats: string; model: string } {
  const line = typeof plain === 'string' ? plain : ''
  const trimmed = line.replace(/\s+$/, '')
  if (trimmed === '') return { stats: '', model: '' }
  // 从**最后一个**「连续 2+ 空格」处切 —— 不能用 /(?:^|\s{2,})(\S.*\S)$/ 那种正则：
  // 它从最左边开始匹配、`.*` 又会吃掉空格，整行都会被当成模型段（实测踩过）。
  // 模型段内部只有单个空格（`(prov) Model • max`、`… → routed • high`），
  // 所以最后一个 2+ 空格就是统计与模型的分界。
  let cut = -1
  for (let i = trimmed.length - 2; i >= 0; i -= 1) {
    if (trimmed[i] === ' ' && trimmed[i + 1] === ' ') {
      cut = i
      break
    }
  }
  if (cut <= 0) return { stats: trimmed, model: '' }
  const stats = trimmed.slice(0, cut).replace(/\s+$/, '')
  const model = trimmed.slice(cut).trim()
  if (stats === '' || model === '') return { stats: trimmed, model: '' }
  return { stats, model }
}

/**
 * 从右侧那一段里切出「模型名」与「档位」。pi 的格式是
 * `Model` / `Model • thinking off` / `(provider) Model • max` / `… → routed • high`。
 */
export function splitModelSegment(segment: string): { model: string; thinking: string } {
  const text = typeof segment === 'string' ? segment : ''
  if (text === '') return { model: '', thinking: '' }
  const index = text.lastIndexOf(' • ')
  if (index < 0) return { model: text, thinking: '' }
  return { model: text.slice(0, index), thinking: text.slice(index + 3) }
}

/** 安全读 ctx 上的字段（getter 可能抛；扩展 ctx 可能缺字段）。 */
function readCtx<T>(ctx: any, pick: (ctx: any) => T): T | undefined {
  try {
    const value = pick(ctx)
    return value === null || value === undefined ? undefined : value
  } catch {
    return undefined
  }
}

/**
 * 从 `ctx.sessionManager.getEntries()` 累加 usage —— 与 pi footer 的
 * `getSessionStats()`（`footer.js:83-125`）同一套口径：assistant 消息的 usage
 * + `usage` 条目 + toolResult 的 usage + branch_summary/compaction 的 usage，
 * 命中率取**最后一条** assistant 消息的 cacheRead/(input+cacheRead+cacheWrite)。
 */
export function sumUsage(sessionManager: any): {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  latestCacheHitRate: number | undefined
} {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, latestCacheHitRate: undefined as number | undefined }
  let entries: any[] = []
  try {
    entries = Array.isArray(sessionManager?.getEntries?.()) ? sessionManager.getEntries() : []
  } catch {
    return totals
  }
  for (const entry of entries) {
    const usage =
      entry?.type === 'usage'
        ? entry.usage
        : entry?.type === 'message' && entry.message?.role === 'assistant'
          ? entry.message.usage
          : entry?.type === 'message' && entry.message?.role === 'toolResult'
            ? entry.message.usage
            : entry?.type === 'branch_summary' || entry?.type === 'compaction'
              ? entry.usage
              : undefined
    if (!usage) continue
    totals.input += Number(usage.input ?? 0)
    totals.output += Number(usage.output ?? 0)
    totals.cacheRead += Number(usage.cacheRead ?? 0)
    totals.cacheWrite += Number(usage.cacheWrite ?? 0)
    if (entry?.type === 'message' && entry.message?.role === 'assistant') {
      const prompt = totalsCachePrompt(usage)
      totals.latestCacheHitRate = prompt > 0 ? (Number(usage.cacheRead ?? 0) / prompt) * 100 : undefined
    }
  }
  return totals
}

function totalsCachePrompt(usage: any): number {
  return Number(usage?.input ?? 0) + Number(usage?.cacheRead ?? 0) + Number(usage?.cacheWrite ?? 0)
}

/** token 数缩写（与 pi footer 的 formatTokens 同一条规则）。 */
export function formatTokens(count: number): string {
  const value = Number(count ?? 0)
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value < 1000) return String(value)
  if (value < 10000) return (value / 1000).toFixed(1) + 'k'
  if (value < 1000000) return Math.round(value / 1000) + 'k'
  if (value < 10000000) return (value / 1000000).toFixed(1) + 'M'
  return Math.round(value / 1000000) + 'M'
}

/* --------------------------------------- 真实上下文占用（0.12.2，footer 用） */

/**
 * 为什么 footer 要自己读守卫日志，而不是 import `./superpi-context-guard.mjs`：
 * 静态 import 会让「守卫模块缺失或语法坏」直接拖垮**整个编辑器扩展** ——
 * 用户丢掉的是 Ctrl+A/粘贴路径/footer 全部能力，只为了一个可选的数字。
 * 所以这里只做一件事：读日志最后一行。读不到就返回 null，footer 退回 pi 原值。
 *
 * 路径规则与守卫模块、host 的 `/context` 三处必须一致，由 `test/tui-editor.mjs`
 * 断言（拿守卫模块的 `resolveGuardLogPath` 做对照），不靠人记。
 */
const GUARD_DIR_NAME = '.superpi'
const GUARD_LOG_FILE_NAME = 'context-guard.log.jsonl'
const GUARD_LOG_TAIL_BYTES = 128 * 1024
export function resolveGuardLogPath({ env = process.env, home = os.homedir() }: { env?: any; home?: string } = {}): string {
  const override = typeof env?.SUPERPI_CONTEXT_GUARD === 'string' ? env.SUPERPI_CONTEXT_GUARD.trim() : ''
  const dir = override !== '' ? path.dirname(path.resolve(override)) : path.join(home, GUARD_DIR_NAME)
  return path.join(dir, GUARD_LOG_FILE_NAME)
}

/**
 * 读「本会话」最后一条守卫记录。
 *
 * 为什么带 sessionId：日志是所有会话共用的一份，不带过滤会拿到别的会话的数
 * —— 那比不显示更糟（用户会以为自己的上下文变了）。
 */
export function readGuardUsageSync(
  sessionId: string,
  { env = process.env, home = os.homedir() }: { env?: any; home?: string } = {},
): { after: number; window: number } | null {
  try {
    const file = resolveGuardLogPath({ env, home })
    const stat = fs.statSync(file)
    if (stat.size <= 0) return null
    const readBytes = Math.min(stat.size, GUARD_LOG_TAIL_BYTES)
    const buffer = Buffer.alloc(readBytes)
    const handle = fs.openSync(file, 'r')
    try {
      fs.readSync(handle, buffer, 0, readBytes, stat.size - readBytes)
    } finally {
      fs.closeSync(handle)
    }
    const lines = buffer.toString('utf8').split('\n')
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const text = lines[i].trim()
      if (text === '') continue
      let row: any
      try {
        row = JSON.parse(text)
      } catch {
        continue
      }
      if (row === null || typeof row !== 'object') continue
      // sessionId 为空 = 无法确认这条记录属于当前会话 → 宁可退回 pi 的原值，
      // 也不能把别的会话的真实占用挂到当前窗口上（那比不显示更糟）。
      if (sessionId === '' || row.sessionId !== sessionId) continue
      const after = Number(row.after)
      if (!Number.isFinite(after) || after < 0) return null
      const window = Number(row.window)
      return { after, window: Number.isFinite(window) && window > 0 ? window : 0 }
    }
    return null
  } catch {
    return null
  }
}

/** footer 里的可点元素 → 命中的那个（按显示列）。 */
function hitAt(hits: FooterHit[], x: unknown, y: unknown): FooterHit | undefined {
  if (typeof x !== 'number' || typeof y !== 'number') return undefined
  return hits.find(h => h.y === y && x >= h.x && x < h.x + Math.max(1, h.width))
}

export class SuperPiFooter {
  private tui: any
  private theme: any
  private footerData: any
  private ctx: any
  private hits: FooterHit[] = []
  /** press 落在哪个入口上（等 pi-tui 合成的 click 再执行，见 handleMouse）。 */
  private pressed: FooterHit | null = null
  /** 守卫真实占用的缓存：footer 每帧都可能渲染，不能每帧读盘。 */
  private guardCache: { at: number; value: { after: number; window: number } | null } = { at: 0, value: null }
  private lastWidth = 80

  constructor(tui: any, theme: any, footerData: any, options: any = {}) {
    this.tui = tui
    this.theme = theme
    this.footerData = footerData
    this.ctx = options?.ctx
    // git 分支变了要重画（pi 的内置 footer 也是这么订阅的）。
    try {
      this.footerData?.onBranchChange?.(() => this.tui?.requestRender?.())
    } catch {
      /* 拿不到订阅就不订阅 */
    }
  }

  /** 与模型名一致的暗色；取不到色就原样返回（footer 不许因取色失败消失）。 */
  private dim(text: string): string {
    return this.fg('dim', text)
  }

  private fg(token: string, text: string): string {
    try {
      const fgFn = this.theme?.fg
      if (typeof fgFn === 'function') return fgFn.call(this.theme, token, text)
    } catch {
      /* 主题没有这个 token → 原样 */
    }
    return text
  }

  /** 项目名：cwd 缩成 `~` + git 分支（与 pi footer 的取值同一套）。 */
  private projectLabel(): string {
    let cwd = ''
    try {
      cwd = this.ctx?.sessionManager?.getCwd?.() ?? ''
    } catch {
      cwd = ''
    }
    if (cwd === '') cwd = process.cwd()
    let branch: string | null = null
    try {
      branch = this.footerData?.getGitBranch?.() ?? null
    } catch {
      branch = null
    }
    return projectLabel(cwd, branch, process.env.HOME || process.env.USERPROFILE)
  }

  invalidate(): void {
    // 第 2 行每帧现算，无缓存可失效。
  }

  dispose(): void {
    // footer 自身没有订阅要释放（分支订阅由 pi 的 footerData 自己管）。
    // 但它是「窗口正在关闭」的最早信号之一：顺手停掉动画与目标绑定，
    // 免得定时器继续敲一个已经销毁的 tui（那会每 160ms 抛一次异常）。
    stopAnimation()
    bindFrameTarget(null)
  }

  /**
   * 第 2 行：**统计 + 模型/档位**。
   *
   * 为什么不直接 new pi 的 `FooterComponent`：它要一个 `AgentSession`
   * （`session.state` / `session.modelRuntime` / `session.getContextUsage()` /
   * `session.sessionManager.getEntries()` …），而 **扩展的 `ExtensionContext`
   * 里根本没有 `session`**（0.9.9 第一版就踩了这个坑：`ctx.session` 恒 undefined
   * → 内层 footer 建不出来 → 用户看到「窗口最底部那一行信息没有了」）。
   * 扩展能拿到的公开面只有 `ctx.model / ctx.thinkingLevel / ctx.sessionManager /
   * ctx.getContextUsage() / footerData.getGetBranch()`，所以这一行由本扩展
   * **按 pi 同一套公式**算出来（`footer.js:160-236` 逐项照抄）：
   *   `↑input ↓output RcacheRead WcacheWrite CH命中率 (auto) 上下文%/窗口` + 右对齐 `(provider) Model • 档位`
   * 只用了 4 个可空字段，任何一项取不到就跳过它，绝不整行消失。
   */
  private innerLine(): string {
    const width = this.lastWidth
    const model = readCtx(this.ctx, c => c.model)
    const thinking = readCtx(this.ctx, c => c.thinkingLevel)
    let usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as any
    try {
      usage = sumUsage(readCtx(this.ctx, c => c.sessionManager)) ?? usage
    } catch {
      /* 统计拿不到就只显示上下文与模型 */
    }
    let context: any = undefined
    try {
      context = this.ctx?.getContextUsage?.()
    } catch {
      context = undefined
    }

    // 左侧统计（顺序与 pi footer 一致：输入、输出、缓存读、缓存写、命中率、上下文）
    const parts: string[] = []
    if (usage.input) parts.push('↑' + formatTokens(usage.input))
    if (usage.output) parts.push('↓' + formatTokens(usage.output))
    if (usage.cacheRead) parts.push('R' + formatTokens(usage.cacheRead))
    if (usage.cacheWrite) parts.push('W' + formatTokens(usage.cacheWrite))
    const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite
    if (promptTokens > 0 && usage.latestCacheHitRate !== undefined) {
      parts.push('CH' + usage.latestCacheHitRate.toFixed(1) + '%')
    }
    // 上下文占用的来源优先级：守卫的真实估算（`~` 标记）> pi 的 usage 派生值。
    // 守卫没有这个会话的记录（没装 / 还没发过请求）时，原样显示 pi 的数 —— 绝不显示 '?' 骗人。
    const real = this.guardUsage()
    const window = Number(context?.contextWindow ?? model?.contextWindow ?? real?.window ?? 0)
    if (context !== undefined || real !== null) {
      const auto = this.autoCompactEnabled()
      let shown = '?'
      let estimated = false
      if (real !== null && real.after > 0 && window > 0) {
        shown = Math.min(100, (real.after / window) * 100).toFixed(1) + '%'
        estimated = true
      } else if (context !== undefined) {
        const percent = context?.percent
        shown = percent === null || percent === undefined ? '?' : Number(percent).toFixed(1) + '%'
      }
      parts.push((estimated ? '~' : '') + shown + '/' + formatTokens(window) + (auto ? ' (auto)' : ''))
    }
    const stats = parts.join(' ')

    // 右侧：`(provider) Model • 档位`（provider 只在有多个 provider 时加，与 pi 同规则）
    if (!model) return stats
    const modelName = String(model?.id ?? '') || 'no-model'
    let right = modelName
    if (model?.reasoning) {
      const level = thinking || 'off'
      right = level === 'off' ? modelName + ' • thinking off' : modelName + ' • ' + level
    }
    let providers = 1
    try {
      providers = Number(this.footerData?.getAvailableProviderCount?.() ?? 1)
    } catch {
      providers = 1
    }
    if (providers > 1 && model?.provider) {
      const withProvider = '(' + model.provider + ') ' + right
      if (widthOf(stats) + 2 + widthOf(withProvider) <= width) right = withProvider
    }

    const leftWidth = widthOf(stats)
    const rightWidth = widthOf(right)
    if (stats === '') return right
    if (leftWidth + 2 + rightWidth > width) return stats
    return stats + ' '.repeat(Math.max(2, width - leftWidth - rightWidth)) + right
  }

  /**
   * 真实上下文占用（2 秒节流）。
   *
   * pi 的 `getContextUsage()` 是 usage 派生值：当前上游把 prompt 全记在 cache 且
   * `input=0`，真实 1.31M 的上下文会被算成 **3.7%** —— 用户以为还有 96% 空间，
   * 直到撞上 400。这里读守卫每次请求前算的估算，只在这个会话有记录时覆盖显示。
   */
  private guardUsage(): { after: number; window: number } | null {
    const now = Date.now()
    if (now - this.guardCache.at < 2000) return this.guardCache.value
    this.guardCache.at = now
    let sessionId = ''
    try {
      const manager = readCtx(this.ctx, c => c.sessionManager)
      const value = typeof manager?.getSessionId === 'function' ? manager.getSessionId() : ''
      sessionId = value === null || value === undefined ? '' : String(value)
    } catch {
      sessionId = ''
    }
    this.guardCache.value = readGuardUsageSync(sessionId)
    return this.guardCache.value
  }

  /** 自动压缩开关（`ctx.getSettings().compaction.enabled`，拿不到就当开 —— 与 pi 同默认）。 */  private autoCompactEnabled(): boolean {
    try {
      const enabled = this.ctx?.getSettings?.()?.compaction?.enabled
      return typeof enabled === 'boolean' ? enabled : true
    } catch {
      return true
    }
  }

  render(width: number): string[] {
    this.lastWidth = width
    this.hits = []
    const lines: string[] = [this.projectRow(width, 0)]

    const inner = this.innerLine()
    if (inner === '') return lines
    const { stats, model } = splitFooterLine(stripAnsi(inner))
    // 拿不到右对齐的模型段 → 整行只当统计用（绝不吞掉统计）。
    const statsWidth = widthOf(stats)
    const modelWidth = widthOf(model)
    const gap = Math.max(2, width - statsWidth - modelWidth)
    const modelX = statsWidth + gap
    const { model: modelName } = splitModelSegment(model)
    const nameWidth = widthOf(modelName)
    const thinkWidth = Math.max(0, modelWidth - nameWidth)

    // 模型名与档位各自可点、各自可悬停（用户要求「点 max 能切换选项」）。
    const modelHovered = hoverState.id === 'model'
    const thinkHovered = hoverState.id === 'thinking'
    let row = stats === '' ? '' : this.dim(stats)
    if (model !== '') {
      row += ' '.repeat(gap)
      if (nameWidth > 0) {
        row += modelHovered ? hoverStyle(modelName, (t, v) => this.fg(t, v)) : this.dim(modelName)
        this.hits.push({ kind: 'model', x: modelX, y: 1, width: nameWidth })
      }
      if (thinkWidth > 0) {
        const tail = model.slice(modelName.length)
        row += thinkHovered ? hoverStyle(tail, (t, v) => this.fg(t, v)) : this.dim(tail)
        this.hits.push({ kind: 'thinking', x: modelX + nameWidth, y: 1, width: thinkWidth })
      } else if (nameWidth === 0) {
        // 整段都不认得：当成档位处理，至少能点。
        row += thinkHovered ? hoverStyle(model, (t, v) => this.fg(t, v)) : this.dim(model)
        this.hits.push({ kind: 'thinking', x: modelX, y: 1, width: Math.max(1, modelWidth) })
      }
    }
    if (row !== '') lines.push(padToWidth(row, width))
    return lines
  }

  /** 第 1 行：`<cwd (branch)>  ⇄` + 右对齐的 `settings  home`。 */
  private projectRow(width: number, y: number): string {
    const actions = runState.phase === 'error' && runState.verdict !== null
      ? [{ id: 'continue', label: '继续' } as const, ...EDITOR_ACTIONS]
      : EDITOR_ACTIONS
    const actionsPlain = actions.map(action => action.label).join('  ')
    const actionsWidth = widthOf(actionsPlain)
    const iconWidth = widthOf(SWITCH_ICON)
    let label = this.projectLabel()
    // 项目名 + 2 格缝 + 图标 + 至少 2 格缝 + 右侧入口
    const room = Math.max(0, width - actionsWidth - iconWidth - 4)
    const labelWidth = widthOf(label)
    if (labelWidth > room) label = truncateToWidthQuiet(label, room)

    const switchHovered = hoverState.id === 'switch'
    let row = ''
    let cursor = 0
    if (label !== '') {
      // 项目名本身也是切换入口 —— 悬停时同样变亮。
      row += switchHovered ? hoverStyle(label, (t, v) => this.fg(t, v)) : this.dim(label)
      row += '  '
      cursor += widthOf(label) + 2
      this.hits.push({ kind: 'project', x: 0, y, width: widthOf(label) })
    }
    row += switchHovered ? hoverStyle(SWITCH_ICON, (t, v) => this.fg(t, v)) : this.dim(SWITCH_ICON)
    this.hits.push({ kind: 'project', x: cursor, y, width: iconWidth })
    cursor += iconWidth

    const gap = Math.max(2, width - cursor - actionsWidth)
    row += ' '.repeat(gap)
    cursor += gap
    const pieces: string[] = []
    for (const action of actions) {
      const text = action.label
      const actionWidth = widthOf(text)
      // **必须登记命中区**，否则这两个入口只有悬停、没有点击
      // （0.9.9 把这一行从编辑器搬到 footer 时漏了这一句 —— 用户实测点不动）。
      this.hits.push({ kind: action.id, x: cursor, y, width: actionWidth })
      pieces.push(hoverState.id === action.id ? hoverStyle(text, (t, v) => this.fg(t, v)) : this.dim(text))
      cursor += actionWidth + 2
    }
    row += pieces.join('  ')
    return padToWidth(row, width)
  }

  /**
   * 鼠标事件：悬停（move）只改悬停态并重画，动作只在 **click** 上执行。
   *
   * 为什么不是 press：pi-tui 把一次真实点击切成 **press → release → 合成 click** 三段
   * （`tui-alt-screen.js` 的 `handleMouseEvent`），只把「按下」给组件，移动过就不合成。
   * 两个阶段都触发动作，一次点击就会执行两次 —— 用户实测到的正是「settings 展开又立即
   * 收起」（toggle 两遍）。pi 自己的 `BuiltInHeader`（只认 click）与 `SelectList`
   * （press 只记 `mousePressedIndex`、click 才提交）都是这个语义。
   *
   * 命不中就返回 undefined，让 pi 自己的处理继续（例如滚轮滚动聊天区）。
   */
  handleMouse(event: any): any {
    if (!event) return undefined
    const isClick = event.type === 'click'
    const isMove = event.type === 'move' || event.type === 'drag'
    const isPress = event.type === 'press' || isClick
    if (!isMove && !isPress) return undefined
    // 右键是 Windows 下 pi 自己的粘贴手势，命中区不许吞掉它。
    // 只判 press/click：move 事件的 button 是 `none`，拦掉会让悬停失效。
    if (!isMove && !isLeftButton(event)) return undefined
    const hit = hitAt(this.hits, event.x, event.y)
    if (!hit) {
      // 一次 press 没命中就作废上一次没等到 click 的待触发目标。
      if (event.type === 'press') this.pressed = null
      if (isMove && hoverState.id !== null) {
        hoverState.id = null
        this.tui?.requestRender?.()
        return { handled: true, render: true }
      }
      return undefined
    }
    const hoverId = hit.kind === 'project' ? 'switch' : hit.kind
    if (isMove) {
      if (hoverState.id === hoverId) return { handled: true }
      hoverState.id = hoverId
      this.tui?.requestRender?.()
      return { handled: true, render: true }
    }
    if (event.type === 'press') {
      // 只记下按在哪个入口上：动作留到 click。布局在两步之间可能已经变了
      // （展开菜单会插入行），所以 click 时按记录的目标执行，不再重算坐标。
      this.pressed = hit
      return { handled: true }
    }
    const target = this.pressed ?? hit
    this.pressed = null
    try {
      this.ctx?.onFooterAction?.(target.kind)
    } catch {
      /* 回调失败不能崩 footer */
    }
    this.tui?.requestRender?.()
    return { handled: true }
  }
}

/* -------------------------------------------------------------------- 注册 */

/** 终端窗口标题的品牌前缀。pi 未配置 piConfig.name 时默认用 "π"。 */

/**
 * 把窗口标题设成 `SuperPi - <cwd 目录名>`，形状对齐 pi 自己的
 * `${APP_TITLE} - ${cwdBasename}`（interactive-mode.js 的 updateTerminalTitle）。
 *
 * 只在 TUI 模式下动：RPC 模式下面板把 setTitle 收到的字符串当作会话名的
 * 回退值，从 RPC 侧发标题会污染面板显示，必须挡掉。
 */
function applyWindowTitle(ctx: any): void {
  try {
    if (ctx?.mode !== 'tui') return
    if (typeof ctx?.ui?.setTitle !== 'function') return
    let base = ''
    try {
      const cwd = ctx?.sessionManager?.getCwd?.()
      if (typeof cwd === 'string' && cwd !== '') {
        base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
      }
    } catch { /* cwd 拿不到就只显示品牌名 */ }
    // 目录名与品牌同名（例如就在 SuperPi 仓库里）时不要拼成 "SuperPi - SuperPi"。
    const sameAsBrand = base.toLowerCase() === BRAND_NAME.toLowerCase()
    ctx.ui.setTitle(base === '' || sameAsBrand ? BRAND_NAME : BRAND_NAME + ' - ' + base)
  } catch (error) {
    // 终端不支持设置标题（或 API 变了）→ 静默跳过，绝不让 pi 起不来。
    void error
  }
}

/* --------------------------------------------------------------- 项目切换 */

/** 目录比较键：Windows 忽略大小写、分隔符归一（与 pi / 面板同一条规则）。 */
export function pathComparisonKey(target: string): string {
  if (typeof target !== 'string' || target === '') return ''
  let value = target.replace(/\//g, '\\').replace(/\\+$/, '')
  if (process.platform === 'win32') value = value.toLowerCase()
  return value
}

/**
 * 会话列表 → 项目列表。排序规则逐条照抄 pi 的 session-selector：
 * 当前项目置顶 → 非临时目录优先 → 最近活动降序。
 */
export function groupProjects(sessions: any[], currentCwd: string): Array<{
  key: string
  cwd: string
  displayPath: string
  sessionCount: number
  isTemporary: boolean
  lastActivityMs: number
  lastSessionPath: string
}> {
  const currentKey = pathComparisonKey(currentCwd)
  const byProject = new Map<string, any>()
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const cwd = typeof session?.cwd === 'string' ? session.cwd : ''
    if (cwd === '') continue
    const key = pathComparisonKey(cwd)
    const modified = new Date(session?.modified ?? 0).getTime()
    const ms = Number.isNaN(modified) ? 0 : modified
    let entry = byProject.get(key)
    if (entry === undefined) {
      entry = {
        key,
        cwd,
        displayPath: shortenHome(cwd),
        sessionCount: 0,
        isTemporary: isTemporaryProjectPath(cwd),
        lastActivityMs: 0,
        lastSessionPath: '',
      }
      byProject.set(key, entry)
    }
    entry.sessionCount += 1
    if (ms >= entry.lastActivityMs) {
      entry.lastActivityMs = ms
      const candidate = typeof session?.path === 'string' ? session.path : ''
      if (candidate !== '') entry.lastSessionPath = candidate
    }
  }
  const rank = (entry: any) => (entry.key === currentKey ? 0 : entry.isTemporary ? 2 : 1)
  return [...byProject.values()].sort((a, b) => rank(a) - rank(b) || b.lastActivityMs - a.lastActivityMs)
}

/** 家目录缩成 `~`（对齐 pi 的 shortenHomePath）。 */
export function shortenHome(target: string, home = process.env.HOME || process.env.USERPROFILE || ''): string {
  if (typeof target !== 'string' || target === '') return ''
  if (typeof home !== 'string' || home === '') return target
  try {
    const rel = path.relative(path.resolve(home), path.resolve(target))
    if (rel === '') return '~'
    if (rel.startsWith('..') || path.isAbsolute(rel)) return target
    return '~' + path.sep + rel
  } catch {
    return target
  }
}

/** 临时目录判定（与 pi 的 TEMPORARY_PATH_PATTERNS 同义，只用于排序沉底）。 */
export function isTemporaryProjectPath(target: string): boolean {
  if (typeof target !== 'string' || target === '') return false
  const normalized = target.replace(/\\/g, '/')
  return (
    /^\/?(tmp|var\/tmp|private\/var\/folders)\//i.test(normalized) ||
    /(^|\/)(appdata\/local\/temp|temp|tmp)(\/|$)/i.test(normalized) ||
    /(^|\/)pi-runtime[-\w.]*/i.test(normalized)
  )
}

/**
 * 目标项目的一个会话文件：有最近的会话就用它，否则按 pi 自己的 header 格式
 * 写一个空会话（`type/version/id/timestamp/cwd`）。
 *
 * 为什么必须先有文件：pi 换 cwd 的唯一官方通道是
 * `ctx.switchSession(sessionFile)`（`agent-session-runtime.js:128-146` 用
 * session header 的 cwd 建 runtime），它要求文件存在。空 header 的文件
 * `SessionManager.open()` 能正常读出来，所以「写 header 再切」等价于
 * 「在这个项目里开一个新会话」—— 与 `SessionManager.create()` 的落盘格式一致。
 */
export function ensureProjectSession(SessionManager: any, cwd: string): string {
  try {
    if (!SessionManager || typeof SessionManager.create !== 'function') return ''
    const manager = SessionManager.create(cwd)
    const file = String(manager?.getSessionFile?.() ?? '')
    if (file === '') return ''
    const entries = typeof manager?.getEntries === 'function' ? manager.getEntries() : []
    // 已有会话（文件里已经有内容）→ 直接用最近的那条。
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const version = Number(SessionManager?.CURRENT_SESSION_VERSION)
    const header = {
      type: 'session',
      version: Number.isFinite(version) && version > 0 ? version : 3,
      id: String(manager?.getSessionId?.() ?? ''),
      timestamp: new Date().toISOString(),
      cwd: String(manager?.getCwd?.() ?? cwd),
    }
    void entries
    fs.writeFileSync(file, JSON.stringify(header) + '\n', 'utf8')
    return file
  } catch {
    return ''
  }
}

/**
 * 项目选择列表第一项（用户 2026-12-18 追加）：选择一个新的文件夹作为项目。
 * 文案按用户原文保留中英文；它永远排在项目列表第一项（当前项目紧随其后），
 * 0.74.0 起行首与其它可选项目一样带空心圆 `○ `（由 `buildProjectPickerModel` 拼出）。
 */
export const NEW_FOLDER_PROJECT_LABEL = '选择新的文件夹 / Select a new folder as the project'

/** 列表行首标记：● = 当前项目；○ = 其它可选项目（含第一项「选择新的文件夹」）。 */
export const PROJECT_MARK_CURRENT = '● '
export const PROJECT_MARK_OTHER = '○ '

/** 项目选择器一次最多显示的行数（与 pi 选择器一致）。 */
export const PROJECT_PICKER_MAX_VISIBLE = 10

export interface ProjectPickerModel {
  title: string
  labels: string[]
  initialIndex: number
}

/**
 * 构建项目选择列表模型（纯函数）：
 *   · 第一项固定是 `○ 选择新的文件夹 / Select a new folder as the project`（也带空心圆）
 *   · 当前项目 `● ` 置顶，其它项目 `○ `，临时目录保留 `[临时]` 尾缀
 *   · initial='first'（home 入口）→ 初始选中下标 0（新文件夹）
 *   · initial='current'（左下角项目路径 / ⇄ 入口）→ 初始选中当前项目那一行；
 *     当前项目不在列表里时回落 0
 */
export function buildProjectPickerModel(
  projects: any[],
  currentKey: string,
  initial: ProjectSwitchInitial = 'first',
): ProjectPickerModel {
  const list = Array.isArray(projects) ? projects : []
  const projectLabels = list.map(project => {
    const mark = project?.key === currentKey ? PROJECT_MARK_CURRENT : PROJECT_MARK_OTHER
    const temp = project?.isTemporary ? '  [临时]' : ''
    return (
      mark +
      String(project?.displayPath ?? '') +
      '   ' +
      String(project?.sessionCount ?? 0) +
      ' 个会话' +
      temp
    )
  })
  const labels = [PROJECT_MARK_OTHER + NEW_FOLDER_PROJECT_LABEL, ...projectLabels]
  const currentProjectIndex = initial === 'current' ? list.findIndex(project => project?.key === currentKey) : -1
  const initialIndex = currentProjectIndex >= 0 ? currentProjectIndex + 1 : 0
  return { title: '回到项目选择（选中即在那个项目开新会话）', labels, initialIndex }
}

/**
 * 项目选择列表组件（0.74.0）：走 pi 公开的 `ctx.ui.custom(factory)`，替代 `ctx.ui.select` ——
 * 后者固定 `selectedIndex = 0` 且没有初始下标参数，无法做到「home 停在第一项、项目路径停在当前项目」。
 *
 * 视觉与 pi 的 `ExtensionSelectorComponent` 一致：上下 `─` 边框（border）、accent + bold 标题、
 * 选中行 `→ ` 前缀（accent）、非选中行两空格（text）、10 行居中滚动窗口、`(n/total)` 提示、
 * 底部键位提示。只依赖 pi-tui 公开导出的 `Container` / `Spacer` / `Text` 与注入的
 * theme / keybindings，不改写 pi 组件私有状态、不导入 dist 内部路径、不改 pi 文件。
 */
export class ProjectPickerComponent extends Container {
  readonly title: string
  readonly options: string[]
  selectedIndex: number
  private listContainer: any
  private done: (result: number | undefined) => void
  private finished = false
  private tui: any
  private theme: any
  private keybindings: any

  constructor(
    model: ProjectPickerModel,
    done: (result: number | undefined) => void,
    options: { tui?: any; theme?: any; keybindings?: any } = {},
  ) {
    super()
    this.title = String(model?.title ?? '回到项目选择（选中即在那个项目开新会话）')
    this.options = Array.isArray(model?.labels) ? model.labels.slice() : []
    const requested = Math.floor(Number(model?.initialIndex))
    const clamped = Number.isFinite(requested) ? Math.max(0, Math.min(this.options.length - 1, requested)) : 0
    this.selectedIndex = this.options.length > 0 ? clamped : -1
    this.done = typeof done === 'function' ? done : () => {}
    this.tui = options?.tui
    this.theme = options?.theme
    this.keybindings = options?.keybindings

    this.addChild(this.borderLine())
    this.addChild(new Spacer(1))
    this.addChild(new Text(this.fg('accent', this.bold(this.title)), 1, 0))
    this.addChild(new Spacer(1))
    this.listContainer = new Container()
    this.addChild(this.listContainer)
    this.addChild(new Spacer(1))
    this.addChild(new Text(this.hintText(), 1, 0))
    this.addChild(new Spacer(1))
    this.addChild(this.borderLine())
    this.updateList()
  }

  private fg(token: string, text: string): string {
    try {
      const theme = this.theme
      if (theme && typeof theme.fg === 'function') {
        const out = theme.fg(token, text)
        if (typeof out === 'string') return out
      }
    } catch {
      /* 取色失败原样返回 */
    }
    return text
  }

  private bold(text: string): string {
    try {
      const theme = this.theme
      if (theme && typeof theme.bold === 'function') {
        const out = theme.bold(text)
        if (typeof out === 'string') return out
      }
    } catch {
      /* 加粗失败原样返回 */
    }
    return text
  }

  private borderLine(): any {
    return {
      render: (width: number) => [this.fg('border', '─'.repeat(Math.max(1, width)))],
      invalidate: () => {},
    }
  }

  private keyLabel(binding: string, fallback: string): string {
    try {
      const keys = this.keybindings?.getKeys?.(binding)
      if (Array.isArray(keys) && keys.length > 0) return keys.join('/')
    } catch {
      /* 键位拿不到用默认文案 */
    }
    return fallback
  }

  private hintText(): string {
    const nav = this.fg('dim', '↑↓') + this.fg('muted', ' navigate')
    const confirm = this.fg('dim', this.keyLabel('tui.select.confirm', 'enter')) + this.fg('muted', ' select')
    const cancel = this.fg('dim', this.keyLabel('tui.select.cancel', 'escape/ctrl+c')) + this.fg('muted', ' cancel')
    return [nav, confirm, cancel].join('  ')
  }

  private updateList(): void {
    this.listContainer.clear()
    const total = this.options.length
    if (total === 0) return
    const maxVisible = PROJECT_PICKER_MAX_VISIBLE
    const startIndex = Math.max(0, Math.min(this.selectedIndex - Math.floor(maxVisible / 2), total - maxVisible))
    const endIndex = Math.min(startIndex + maxVisible, total)
    for (let i = startIndex; i < endIndex; i += 1) {
      const isSelected = i === this.selectedIndex
      const row = isSelected
        ? this.fg('accent', '→ ') + this.fg('accent', this.options[i])
        : '  ' + this.fg('text', this.options[i])
      this.listContainer.addChild(new Text(row, 1, 0))
    }
    if (startIndex > 0 || endIndex < total) {
      this.listContainer.addChild(new Text(this.fg('muted', `  (${this.selectedIndex + 1}/${total})`), 0, 0))
    }
  }

  private matchesBinding(data: string, binding: string): boolean {
    try {
      if (this.keybindings && typeof this.keybindings.matches === 'function') {
        return this.keybindings.matches(data, binding) === true
      }
    } catch {
      /* 回落到 pi-tui 的 matchesKey */
    }
    try {
      return matchesKey(data, binding)
    } catch {
      return false
    }
  }

  handleInput(data: string): void {
    if (this.finished || typeof data !== 'string' || data === '') return
    if (this.options.length === 0) return
    if (this.matchesBinding(data, 'tui.select.up') || data === 'k') {
      const next = Math.max(0, this.selectedIndex - 1)
      if (next !== this.selectedIndex) {
        this.selectedIndex = next
        this.updateList()
        this.tui?.requestRender?.()
      }
      return
    }
    if (this.matchesBinding(data, 'tui.select.down') || data === 'j') {
      const next = Math.min(this.options.length - 1, this.selectedIndex + 1)
      if (next !== this.selectedIndex) {
        this.selectedIndex = next
        this.updateList()
        this.tui?.requestRender?.()
      }
      return
    }
    if (this.matchesBinding(data, 'tui.select.confirm') || data === '\r' || data === '\n') {
      this.finish(this.selectedIndex)
      return
    }
    if (this.matchesBinding(data, 'tui.select.cancel')) {
      this.finish(undefined)
    }
  }

  private finish(result: number | undefined): void {
    if (this.finished) return
    this.finished = true
    this.done(result)
  }
}

/**
 * 校验用户输入的新项目文件夹路径：必须是绝对路径、存在且是目录。
 * 允许粘贴时带成对引号（资源管理器「复制为路径」带引号）；返回规范化后的绝对路径。
 */
export function validateNewProjectFolder(raw: unknown): { ok: true; path: string } | { ok: false; message: string } {
  if (typeof raw !== 'string') return { ok: false, message: '请输入文件夹的绝对路径' }
  let value = raw.trim()
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim()
  }
  if (value === '') return { ok: false, message: '请输入文件夹的绝对路径' }
  if (!path.isAbsolute(value)) {
    return { ok: false, message: '请输入文件夹的绝对路径（例如 D:\\my_projects\\new-folder）' }
  }
  const resolved = path.resolve(value)
  let stat: fs.Stats
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { ok: false, message: '文件夹不存在：' + resolved }
  }
  if (!stat.isDirectory()) return { ok: false, message: '不是文件夹：' + resolved }
  return { ok: true, path: resolved }
}

/**
 * 输入新项目文件夹 → 校验 → 在该文件夹开新会话（与项目列表选中走同一条
 * `ensureProjectSession` + `ctx.switchSession` 路径）。路径无效时提示并重新输入，
 * 直到用户取消（Esc → undefined）或输入合法目录。
 */
async function switchToNewFolderVia(
  ctx: any,
  SessionManager: any,
  currentCwd: string,
): Promise<{ switched: boolean; cwd?: string; message?: string }> {
  if (typeof ctx?.ui?.input !== 'function') {
    return { switched: false, message: '当前界面不支持输入文件夹路径' }
  }
  const currentKey = pathComparisonKey(currentCwd)
  while (true) {
    const raw = await ctx.ui.input(
      '选择新的文件夹：输入文件夹的绝对路径（例如 D:\\my_projects\\new-folder）',
      '输入文件夹的绝对路径',
    )
    if (typeof raw !== 'string') return { switched: false }
    const checked = validateNewProjectFolder(raw)
    if (!checked.ok) {
      try {
        ctx?.ui?.notify?.(checked.message, 'error')
      } catch {
        /* 通知失败不影响重新输入 */
      }
      continue
    }
    if (currentKey !== '' && pathComparisonKey(checked.path) === currentKey) {
      return { switched: false, message: '已经在 ' + checked.path + ' 了' }
    }
    const file = ensureProjectSession(SessionManager, checked.path)
    if (file === '') return { switched: false, message: '无法在该文件夹创建会话文件：' + checked.path }
    await ctx.switchSession(file)
    return { switched: true, cwd: checked.path }
  }
}

/**
 * 「回到项目选择」：第一项固定是 `○ 选择新的文件夹 / Select a new folder as the project`，
 * 其后列出已有项目（当前项目 `● ` 置顶、其它 `○ `；当前 cwd 若还没有会话文件也补一项
 * `● … 0 个会话`，保证当前项目项恒存在）；选已有项目或输入新文件夹路径，都在那里开新会话。
 *
 * 列表走 pi 公开的 `ctx.ui.custom` + `ProjectPickerComponent`（`ctx.ui.select` 固定从
 * 首项开始且没有初始下标参数，无法按入口预选）。`options.initial` 决定默认选中项：
 *   · `'first'`（右下角 home 入口）→ 停在第一项（新文件夹）
 *   · `'current'`（左下角项目路径 / ⇄ 入口）→ 停在当前项目那一行
 * 缺省为 `'first'`。
 */
export async function switchProjectVia(
  ctx: any,
  SessionManager: any,
  options: { initial?: ProjectSwitchInitial } = {},
): Promise<{ switched: boolean; cwd?: string; message?: string }> {
  try {
    if (!SessionManager || typeof SessionManager.listAll !== 'function') {
      return { switched: false, message: '当前运行时没有 SessionManager.listAll' }
    }
    let currentCwd = ''
    try {
      currentCwd = String(ctx?.sessionManager?.getCwd?.() ?? '')
    } catch {
      currentCwd = ''
    }
    const sessions = await SessionManager.listAll()
    const projects = groupProjects(sessions, currentCwd)
    const currentKey = pathComparisonKey(currentCwd)
    if (currentKey !== '' && !projects.some(project => project.key === currentKey)) {
      projects.unshift({
        key: currentKey,
        cwd: currentCwd,
        displayPath: shortenHome(currentCwd),
        sessionCount: 0,
        isTemporary: isTemporaryProjectPath(currentCwd),
        lastActivityMs: 0,
        lastSessionPath: '',
      })
    }
    const model = buildProjectPickerModel(projects, currentKey, options?.initial ?? 'first')
    if (typeof ctx?.ui?.custom !== 'function') {
      return { switched: false, message: '当前界面不支持项目选择列表' }
    }
    const picked = await ctx.ui.custom(
      (tui: any, theme: any, keybindings: any, done: (result: number | undefined) => void) =>
        new ProjectPickerComponent(model, done, { tui, theme, keybindings }),
    )
    if (typeof picked !== 'number') return { switched: false }
    if (picked === 0) {
      return await switchToNewFolderVia(ctx, SessionManager, currentCwd)
    }
    const target = projects[picked - 1]
    if (!target) return { switched: false }
    if (target.key === currentKey) return { switched: false, message: '已经在 ' + target.cwd + ' 了' }
    const file = ensureProjectSession(SessionManager, target.cwd)
    if (file === '') return { switched: false, message: '无法在目标项目里创建会话文件' }
    await ctx.switchSession(file)
    return { switched: true, cwd: target.cwd }
  } catch (error) {
    return { switched: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * pi 的公开导出台（`dist/index.js`）。**惰性、可选**：
 * 拿不到就什么都不做（绝不让 pi 起不来）。
 */
function publicApi(): any {
  return piPublicApi
}

/**
 * 扩展入口。pi 在 session_start 之后才允许 setEditorComponent，所以在这里挂工厂。
 * 同时关掉 pi 内置的 Working 行：状态改由本扩展渲染（要按状态换色）。
 */
export default function superpiEditor(pi: any): void {
  /** 当前活着的编辑器实例（footer 点 settings 时要它来开子菜单）。 */
  let liveEditor: SuperPiEditor | null = null
  /** 一个进程里只装一次 footer：session_switch 会再调 install，重装会叠层。 */
  let footerInstalled = false
  /** 一个进程里只装一次启动头部；quietStartup=true 时不装（尊重隐藏头部的设置）。 */
  let headerInstalled = false

  const runProjectSwitch = (ctx: any, initial: ProjectSwitchInitial = 'first') => {
    const SessionManager = (publicApi() as any)?.SessionManager ?? ctx?.SessionManager
    void switchProjectVia(ctx, SessionManager, { initial }).then(result => {
      if (result.switched) ctx?.ui?.notify?.('已切换到 ' + String(result.cwd), 'info')
      else if (result.message) ctx?.ui?.notify?.(result.message, result.message.includes('已经在') ? 'info' : 'error')
    })
  }

  const submitCommand = (ctx: any, command: string) => {
    const submit = (liveEditor as any)?.onSubmit
    if (typeof submit === 'function') {
      void submit(command)
      return
    }
    ctx?.ui?.setEditorText?.(command)
  }

  const launchNewSession = (ctx: any) => {
    let cwd = ''
    try {
      cwd = String(ctx?.sessionManager?.getCwd?.() ?? '')
    } catch {
      cwd = ''
    }
    if (cwd === '') cwd = process.cwd()
    const result = launchNewSessionWindow({
      cwd,
      onError: error => ctx?.ui?.notify?.('新开会话窗口失败：' + (error instanceof Error ? error.message : String(error)), 'error'),
    })
    if (!result.ok) ctx?.ui?.notify?.(result.message, 'error')
  }

  const onFooterAction = (ctx: any, kind: string) => {
    if (kind === 'continue') {
      if (runState.verdict === null || runState.phase !== 'error' || !ctx.isIdle()) return
      const previous = runState.verdict
      runState.verdict = null
      try {
        pi.sendUserMessage('继续')
      } catch (error) {
        runState.verdict = previous
        ctx.ui.notify(String(error), 'error')
      }
      return
    }
    dispatchFooterEntry(kind, ctx, {
      toggleMenu: () => liveEditor?.toggleMenu(),
      submit: command => submitCommand(ctx, command),
      runProjectSwitch: initial => runProjectSwitch(ctx, initial),
      launchNewSession: () => launchNewSession(ctx),
    })
  }

  const installFooter = (ctx: any) => {
    if (footerInstalled) return
    try {
      if (typeof ctx?.ui?.setFooter !== 'function') return
      footerInstalled = true
      ctx.ui.setFooter((tui: any, theme: any, footerData: any) => {
        // 全部用 getter，**不用快照**：switchSession 之后 pi 会换一个新的 ctx，
        // 快照会让 footer 永远盯着旧会话（统计 / 模型名从此不动）。
        //
        // 只暴露 `ExtensionContext` 真实存在的字段 —— 它**没有 `session`**
        // （0.9.9 首版就是从这里拿 AgentSession，结果 footer 第二行整条消失）。
        const component: any = new SuperPiFooter(tui, theme, footerData, {
          ctx: {
            get model() {
              return ctx?.model
            },
            get thinkingLevel() {
              return ctx?.thinkingLevel
            },
            get sessionManager() {
              return ctx?.sessionManager
            },
            getContextUsage: () => {
              try {
                return ctx?.getContextUsage?.()
              } catch {
                return undefined
              }
            },
            getSettings: () => {
              try {
                return ctx?.getSettings?.()
              } catch {
                return undefined
              }
            },
            get menuOpen() {
              return liveEditor?.isMenuOpen?.() === true
            },
            onFooterAction: (kind: string) => onFooterAction(ctx, kind),
          },
        })
        // settings 子菜单挂在编辑器上，footer 只负责把点击转过去。
        return component
      })
    } catch {
      footerInstalled = false
    }
  }

  const installHeader = (ctx: any) => {
    if (headerInstalled) return
    try {
      if (typeof ctx?.ui?.setHeader !== 'function') return
      let settings: any
      try {
        settings = ctx?.getSettings?.()
      } catch {
        settings = undefined
      }
      // pi 在 quietStartup=true 时把内置头部换成空 Text；此时不要再把头部显示出来。
      if (settings?.quietStartup === true) return
      headerInstalled = true
      const version = readBrandVersion()
      ctx.ui.setHeader((tui: any, theme: any) => new SuperPiHeader(tui, theme, { version }))
    } catch {
      headerInstalled = false
    }
  }

  const install = (ctx: any) => {
    if (ctx?.mode !== undefined && ctx.mode !== 'tui') return
    try {
      ctx?.ui?.setWorkingVisible?.(false)
      ctx?.ui?.setEditorComponent?.(
        (tui: any, theme: any, keybindings: any) => {
          const editor = new SuperPiEditor(tui, theme, keybindings, {
            embedWorkingStatus: false,
            hooks: {
              notify: (text: string, level?: string) => ctx?.ui?.notify?.(text, level),
              // 颜色与模型名一致：pi footer 画模型名用的是 theme.fg('dim', …)。
              // 扩展里能拿到主题的唯一公开入口是 ctx.ui.theme。
              dim: (text: string) => {
                try {
                  return ctx?.ui?.theme?.fg?.('dim', text) ?? text
                } catch {
                  return text
                }
              },
              // 悬停高亮用 accent（与 pi 自己的选中色同一个 token）。
              fg: (token: string, text: string) => {
                try {
                  return ctx?.ui?.theme?.fg?.(token, text) ?? text
                } catch {
                  return text
                }
              },
              switchProject: () => runProjectSwitch(ctx, 'current'),
            },
          })
          liveEditor = editor
          return editor
        },
      )
    } catch (error) {
      // 拿不到 UI（print/json 模式）或 API 变了 → 静默跳过，绝不让 pi 起不来。
      void error
    }
    installHeader(ctx)
    installFooter(ctx)
    applyWindowTitle(ctx)
  }
  if (typeof pi?.on !== 'function') return
  pi.on('agent_start', (_event: any, ctx: any) => {
    if (ctx?.mode === undefined || ctx.mode === 'tui') markRunStart()
  })
  pi.on('message_end', (event: any, ctx: any) => {
    if (ctx?.mode !== undefined && ctx.mode !== 'tui') return
    const message = event?.message
    if (message?.role !== 'assistant') return
    const verdict = detectTurnVerdict(message)
    if (!verdict.delivered) markUndelivered(verdict)
    else {
      runState.verdict = null
      if (message.stopReason === 'error') runState.failed = true
    }
  })
  /**
   * 工具开始/结束（0.14.1）。
   *
   * 为什么必须订阅 `tool_execution_start`：只有它带 `args`，而 `args.timeout` 是
   * 这条命令自带的执行上限。实测模型会给 bash 传 960 / 1800 / 6000 秒（最大见过
   * 120000），一条命令合法地跑 371~494 秒、一轮累计 2028 秒 —— 没有这个事件，
   * Working 行只能显示一个一直涨的秒数，用户无法区分"在跑"与"卡死"。
   *
   * 面板端在 `client.js` 的同一事件上做同一件事（`view.activeTool`），
   * 两端取的是同一个字段，所以不会出现"面板有上限、命令行没有"的偏差。
   */
  pi.on('tool_execution_start', (event: any) => {
    markToolStart(event?.toolName ?? event?.name, event?.args ?? event?.arguments, Date.now(), String(event?.toolCallId ?? ''))
  })
  /**
   * 工具产出新输出（0.15.0）。
   *
   * bash 每 100ms 就发一次这个事件（`core/tools/bash.js:15` BASH_UPDATE_THROTTLE_MS），
   * 收到它就说明命令确实在推进 —— 于是 `workingLabel` 不会打「已静默 N 秒」。
   * 反过来，一条只打印一次的测试跑 400 秒，这期间没有新输出，
   * Working 行就会明确写「已静默 3m 20s，仍在运行」，而不是干等一个不动的秒数。
   *
   * 注意：这里**不做渲染节流** —— 状态更新是纯内存操作（一个数字），
   * 真正的重绘节流由 pi 的 16ms 和我们的 120ms 动画定时器共同保证。
   */
  pi.on('tool_execution_update', (event: any) => {
    markToolOutput(Date.now(), String(event?.toolCallId ?? ''))
  })
  pi.on('tool_execution_end', (event: any) => {
    if (event?.isError) markToolError()
    markToolEnd()
  })
  pi.on('agent_settled', (event: any) => {
    if (event?.aborted) resetRunState()
    else markRunSettled()
  })
  pi.on('session_start', (_event: any, ctx: any) => {
    if (ctx?.mode !== undefined && ctx.mode !== 'tui') return
    resetRunState()
    install(ctx)
    // pi 在 init() 末尾与「检查包更新」之后各重设一次标题（后者是 win32 的异步
    // .finally）。延后一拍再设一次，才能盖住那两次重置。
    setTimeout(() => applyWindowTitle(ctx), 0)
  })
  pi.on('session_switch', (_event: any, ctx: any) => install(ctx))
  // /name 改名后 pi 会重算标题 → 跟着重设，否则又回落成 "π"。
  pi.on('session_info_changed', (_event: any, ctx: any) => applyWindowTitle(ctx))
}

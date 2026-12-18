/**
 * superpi-tui-output —— 命令行窗口（pi TUI）的绿色工具块预览与点击策略（0.71.0 / 0.72.0 / 0.73.0）。
 *
 * 需求（用户 2026-12-18 截图批注）：绿色背景的块「最多显示两行必要数据，其它折叠，
 * 点击之后展开，再点击展开全部，再点击回到初始化两行」。pi 的折叠预览各自写死行数且
 * 没有任何设置项可调（shell 5 行 / write 10 行 / grep 15 行 / find、ls 20 行）。
 *
 * 0.73.0 三态（按一次工具执行共享 `context.state.superpiPreviewStage`，call + result 同步）：
 *   · stage 0 折叠：预览区 ≤ 2 个视觉行（含提示行）
 *   · stage 1 展开：预览区 ≤ 5 个视觉行（含提示行）
 *   · stage 2 全部：不裁剪
 * 左键点击任意绿色区域循环 `0 → 1 → 2 → 0`（`PreviewCap.handleMouse` 拦截左键 click，
 * 推进 stage 后调 `context.invalidate()` 重绘）；`press` / 移动 / 右键都放行给 pi；
 * `ctrl+o`（`expanded=true`）仍是全局展开全部，并把本地 stage 归零。
 *
 * 范围覆盖所有内置工具的默认绿色壳：`bash` / `powershell`（多行调用块 + 结果）、
 * `write`、`read`、`grep` / `find` / `ls`、`edit`（自绘 diff 也套同一裁剪与点击循环）。
 * 内层一律仍是 pi 原生 renderer（只套外包装 / 裁剪），保留语法高亮、告警、计时、缓存与展开态。
 */

import { DEFAULT_MAX_BYTES, formatSize, keyHint, truncateToVisualLines } from '@earendil-works/pi-coding-agent'
import {
  Container,
  Spacer,
  Text,
  getCapabilities,
  getImageDimensions,
  imageFallback,
  stripTerminalSequences,
  truncateToWidth,
} from '@earendil-works/pi-tui'
import { formatRunDuration } from './superpi-editor.ts'

/** 折叠态（stage 0）预览区最多占用的视觉行数（含折叠提示行；不含调用标题行/告警/计时）。 */
export const MAX_PREVIEW_ROWS = 2

/** 展开态（stage 1）预览区最多占用的视觉行数（含折叠提示行）。 */
export const EXPANDED_PREVIEW_ROWS = 5

/** 三态 stage 存在每次工具执行的共享 `context.state` 里（renderCall 与 renderResult 共用）。 */
export const PREVIEW_STAGE_KEY = 'superpiPreviewStage'
export type PreviewStage = 0 | 1 | 2

/** 读取当前 stage（缺失/非法一律归一为 0 折叠态）。 */
export function previewStageOf(state: any): PreviewStage {
  const raw = state !== null && typeof state === 'object' ? state[PREVIEW_STAGE_KEY] : undefined
  return raw === 1 || raw === 2 ? raw : 0
}

/** 点击循环：0 折叠 → 1 展开 → 2 全部 → 0。 */
export function advancePreviewStage(state: any): PreviewStage {
  const current = previewStageOf(state)
  const next = ((current + 1) % 3) as PreviewStage
  if (state !== null && typeof state === 'object') state[PREVIEW_STAGE_KEY] = next
  return next
}

/** stage 对应的预览行预算（stage 2 返回 Infinity = 不裁剪）。 */
export function stagePreviewRows(stage: number): number {
  if (stage >= 2) return Number.POSITIVE_INFINITY
  return stage === 1 ? EXPANDED_PREVIEW_ROWS : MAX_PREVIEW_ROWS
}

/** 确保 `context.state` 是可写的共享对象；拿不到时退化为临时对象（不抛）。 */
function stateOf(context: any): any {
  if (context !== null && typeof context === 'object') {
    if (context.state === null || typeof context.state !== 'object') {
      try {
        context.state = {}
      } catch {
        /* 只读 context：返回临时对象 */
      }
    }
    if (context.state !== null && typeof context.state === 'object') return context.state
  }
  return {}
}

/**
 * 计算本次渲染的 stage 与「是否由 ctrl+o 全局展开」。
 * 全局展开时显示全部，并把本地 stage 归零 —— 之后 ctrl+o 收起（或点击被 pi 默认收起）
 * 回到的是初始折叠两行，而不是上次点击留下的中间态。
 */
function stageStateOf(state: any, expanded: boolean): { stage: PreviewStage; globalExpanded: boolean } {
  if (expanded) {
    if (state !== null && typeof state === 'object') state[PREVIEW_STAGE_KEY] = 0
    return { stage: 2, globalExpanded: true }
  }
  return { stage: previewStageOf(state), globalExpanded: false }
}

/** 左键 click 才推进 stage（press/move/右键都放行给 pi，右键是 Windows 粘贴手势）。 */
function isLeftClick(event: any): boolean {
  if (!event || event.type !== 'click') return false
  const button = event.button
  return button === undefined || button === 'left' || button === 0
}

/** 生成点击循环回调；全局展开态下返回 null（让点击穿透到 pi 的收起）。 */
function makeCycle(state: any, context: any, globalExpanded: boolean): (() => void) | null {
  if (globalExpanded) return null
  return () => {
    advancePreviewStage(state)
    try {
      context?.invalidate?.()
    } catch {
      /* 重绘请求失败不影响状态推进 */
    }
  }
}

/** 二进制/控制字符清理：口径同 pi 的 `sanitizeBinaryOutput`（保留 \t \n \r）。 */
const BINARY_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFF9-\uFFFB]/g

/**
 * 清理一段 shell 文本：先去终端序列，再去二进制控制字符与 `\r`。
 * 顺序与 pi 的 `getTextOutput` 一致（`sanitizeBinaryOutput(stripAnsi(text)).replace(/\r/g, '')`）。
 */
export function sanitizeShellText(text: string): string {
  return stripTerminalSequences(String(text ?? ''))
    .replace(BINARY_CONTROL_RE, '')
    .replace(/\r/g, '')
}

/**
 * 取 shell 结果的文本输出：与 pi 的 `getTextOutput` 同口径。
 * 有图片块且终端不支持/用户关了 `showImages` 时，补上 pi 的 `imageFallback` 占位行。
 */
export function shellTextOutput(result: any, showImages = true): string {
  if (!result) return ''
  const content = Array.isArray(result.content) ? result.content : []
  const textBlocks = content.filter((c: any) => c?.type === 'text')
  const imageBlocks = content.filter((c: any) => c?.type === 'image')
  let output = textBlocks.map((c: any) => sanitizeShellText(c.text ?? '')).join('\n')
  const caps = getCapabilities()
  if (imageBlocks.length > 0 && (!caps.images || !showImages)) {
    const indicators = imageBlocks
      .map((img: any) => {
        const mimeType = img.mimeType ?? 'image/unknown'
        const dims = img.data && img.mimeType ? (getImageDimensions(img.data, img.mimeType) ?? undefined) : undefined
        return imageFallback(mimeType, dims)
      })
      .join('\n')
    output = output ? `${output}\n${indicators}` : indicators
  }
  return output
}

/**
 * pi 的 bash 渲染器在预览前剥掉「完整输出文件」的尾部回显
 *（`output` 以 `\n\n[…Full output: <path>…]` 结尾时那段不属于正文）。
 * 逐字对齐 `rebuildBashResultRenderComponent` 的判据；告警行随后照旧单独显示。
 */
export function stripTruncationFooter(output: string, details: any, isPartial: boolean): string {
  const truncation = details?.truncation
  const fullOutputPath = details?.fullOutputPath
  if (!isPartial && truncation?.truncated && fullOutputPath && output.endsWith(']')) {
    const footerStart = output.lastIndexOf('\n\n[')
    if (footerStart !== -1 && output.slice(footerStart).includes(fullOutputPath)) {
      return output.slice(0, footerStart).trimEnd()
    }
  }
  return output
}

/**
 * 折叠态预览的「视觉行」列表。纯函数（给定 width 算出该宽度的行），便于门禁逐条断言。
 *
 * `truncateToVisualLines` 是 pi 公开导出（内部用 pi-tui 的 `Text` 处理 ANSI 宽度与折行）。
 * 这里先用 `maxRows` 取末尾 N 个视觉行；若发生折叠（`skippedCount > 0`），提示行占掉
 * 1 行，内容只剩 `maxRows - 1` 行 —— 总可见行数严格 ≤ `maxRows`。
 * 提示行本身按终端宽度截断（同 pi 的 `VisualLinePreview`）：不截的话窄终端里
 * 它自己会折成两行，「最多两行」就被绕过了。
 */
export function shellPreviewRows(
  text: string,
  width: number,
  maxRows: number,
  formatHint: (hidden: number) => string,
): string[] {
  if (!text) return []
  const limit = Math.max(1, Math.floor(maxRows))
  const preview = truncateToVisualLines(text, limit, width, 0, 'end')
  const lines = preview.visualLines
  if (preview.skippedCount === 0) return lines
  const total = preview.skippedCount + limit
  const keep = limit - 1
  const tail = keep > 0 ? lines.slice(lines.length - keep) : []
  const hidden = total - keep
  return [truncateToWidth(formatHint(hidden), width, '...'), ...tail]
}

/**
 * 按宽度缓存结果的预览组件（与 pi 的 `VisualLinePreview` 同一职责）：
 * 每帧每个工具结果都会 `render(width)`，长输出不能每帧重算。
 */
export class ShellOutputPreview {
  private readonly text: string
  private readonly maxRows: number
  private readonly formatHint: (hidden: number) => string
  private cachedWidth: number | undefined
  private cachedLines: string[] | undefined

  constructor(text: string, maxRows: number, formatHint: (hidden: number) => string) {
    this.text = text
    this.maxRows = maxRows
    this.formatHint = formatHint
  }

  render(width: number): string[] {
    if (this.cachedLines === undefined || this.cachedWidth !== width) {
      this.cachedWidth = width
      this.cachedLines = shellPreviewRows(this.text, width, this.maxRows, this.formatHint)
    }
    return this.cachedLines
  }

  invalidate(): void {
    this.cachedWidth = undefined
    this.cachedLines = undefined
  }
}

/**
 * 计时文案：与 pi 的 `toolTimerText` 同口径 —— 运行中 `Elapsed x.xs`（每秒 invalidate 重绘），
 * 终态 `Took x.xs`，有 `context.durationMs` 时以它为准（单调、重载后仍在）。
 * `context.state` 与 pi 的 renderCall（`startToolTimer`）共用同一份 renderer state。
 */
export function shellTimerText(context: any, isPartial: boolean): string | undefined {
  const state = context?.state ?? {}
  if (state.startedAt !== undefined && isPartial && !state.interval) {
    state.interval = setInterval(() => context?.invalidate?.(), 1000)
  }
  if (!isPartial || context?.isError) {
    state.endedAt ??= Date.now()
    if (state.interval) {
      clearInterval(state.interval)
      state.interval = undefined
    }
  }
  if (!isPartial && context?.durationMs !== undefined) return `Took ${formatRunDuration(context.durationMs)}`
  if (state.startedAt === undefined) return undefined
  const endTime = state.endedAt ?? Date.now()
  return `${isPartial ? 'Elapsed' : 'Took'} ${formatRunDuration(endTime - state.startedAt)}`
}

/**
 * 替换 pi 内置的 shell 结果渲染器（`bash` / `powershell` 共用）。
 *
 * 三态（0 折叠 2 行 / 1 展开 5 行 / 2 全部）与点击循环由 `PreviewCap` 承载：
 * 返回的外包装组件接管左键 click、推进共享 `context.state` 的 stage 并 `invalidate()` 重绘；
 * 壳子与绿色背景仍由 `ToolExecutionComponent` 画，这里只管内容。
 */
export function renderShellResult(result: any, options: any, theme: any, context: any): any {
  const isPartial = options?.isPartial === true
  const state = stateOf(context)
  const expanded = options?.expanded === true || context?.expanded === true
  const { stage, globalExpanded } = stageStateOf(state, expanded)
  const timerText = shellTimerText(context, isPartial)
  const previous = context?.lastComponent
  const component: any = previous instanceof PreviewCap
    ? previous.inner
    : previous && typeof previous.clear === 'function'
      ? previous
      : new Container()
  component.clear()

  const details = result?.details
  let output = shellTextOutput(result, context?.showImages ?? true).trim()
  output = stripTruncationFooter(output, details, isPartial)

  if (output) {
    const styledOutput = output
      .split('\n')
      .map((line: string) => theme.fg('toolOutput', line))
      .join('\n')
    if (stage === 2) {
      component.addChild(new Text(`\n${styledOutput}`, 0, 0))
    } else {
      component.addChild(new Spacer(1))
      component.addChild(
        new ShellOutputPreview(
          styledOutput,
          stagePreviewRows(stage),
          (hidden) =>
            theme.fg('muted', `... (${hidden} earlier lines,`) +
            ` ${keyHint('app.tools.expand', 'to expand')}${theme.fg('muted', ')')}`,
        ),
      )
    }
  }

  const truncation = details?.truncation
  const fullOutputPath = details?.fullOutputPath
  if (truncation?.truncated || fullOutputPath) {
    const warnings: string[] = []
    if (fullOutputPath) warnings.push(`Full output: ${fullOutputPath}`)
    if (truncation?.truncated) {
      if (truncation.truncatedBy === 'lines') {
        warnings.push(`Truncated: showing ${truncation.outputLines} of ${truncation.totalLines} lines`)
      } else {
        warnings.push(
          `Truncated: ${truncation.outputLines} lines shown (${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit)`,
        )
      }
    }
    component.addChild(new Text(`\n${theme.fg('warning', `[${warnings.join('. ')}]`)}`, 0, 0))
  }
  if (timerText) component.addChild(new Text(`\n${theme.fg('muted', timerText)}`, 0, 0))
  component.invalidate?.()

  const cap = previewCapOf(context)
  cap.inner = component
  cap.clip = null
  cap.cycle = makeCycle(state, context, globalExpanded)
  cap.resetCache()
  return cap
}

/* ------------------------------------------- 其它工具的预览裁剪（0.72.0 起；0.73.0 扩至三态） */

function str(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return null
}

const plainRow = (row: string): string => stripTerminalSequences(row).trim()

const isExpandHintRow = (row: string): boolean => {
  const text = plainRow(row)
  return text.startsWith('... (') && text.includes('to expand')
}

/** write 的折叠提示，文案与 pi 的 `formatWriteCall` 一致（`N more lines, T total,`）。 */
function writePreviewHint(theme: any, hidden: number, totalLines: number): string {
  return (
    theme.fg('muted', `... (${hidden} more lines, ${totalLines} total,`) +
    ` ${keyHint('app.tools.expand', 'to expand')}${theme.fg('muted', ')')}`
  )
}

/** grep / find / ls 的折叠提示，文案与 pi 的 `format*Result` 一致（`N more lines,`）。 */
function listPreviewHint(theme: any, hidden: number): string {
  return (
    theme.fg('muted', `... (${hidden} more lines,`) +
    ` ${keyHint('app.tools.expand', 'to expand')}${theme.fg('muted', ')')}`
  )
}

/**
 * write 的 `args.content` 总逻辑行数：口径同 pi 的 `formatWriteCall`
 *（`normalizeDisplayText` 去 `\r` + `trimTrailingEmptyLines` 去尾部空行）。
 * 非字符串（pi 视为无效参数）与空串 → 0。
 */
export function writeContentLineCount(content: unknown): number {
  const value = str(content)
  if (value === null || value === '') return 0
  const lines = value.replace(/\r/g, '').split('\n')
  let end = lines.length
  while (end > 0 && lines[end - 1] === '') end -= 1
  return end
}

/** 文本逻辑行数（去 CR、去尾部空行；空文本 0），供 read 等按行数算 hidden。 */
export function plainTextLineCount(text: unknown): number {
  if (typeof text !== 'string' || text.trim() === '') return 0
  const lines = text.replace(/\r/g, '').split('\n')
  let end = lines.length
  while (end > 0 && lines[end - 1].trim() === '') end -= 1
  return end
}

/**
 * write 折叠/展开态裁剪（纯函数）：`rows` 来自 pi `renderCall` 的渲染结果
 *（调用标题行、空行、内容前 N 行、可选的 pi 自己的提示）。
 * 预算：调用标题行之后的内容预览最多 `maxRows` 个视觉行（含提示行）。
 *   · 内容预览 ≤ maxRows 行 → 原样返回
 *   · 内容预览 > maxRows 行 → 调用标题 + 空行 + 前 `maxRows-1` 个内容视觉行 + 自己的提示
 *     （hidden = 总逻辑行 − 保留行数，total = 总逻辑行）
 *   · 单行超长（总逻辑行 ≤ 1）→ 只取前 maxRows 个视觉行，不编造 `(0 more lines)`
 */
export function capWriteCallRows(
  rows: string[],
  width: number,
  totalLines: number,
  formatHint: (hidden: number) => string,
  maxRows: number = MAX_PREVIEW_ROWS,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0 || totalLines <= 0) return rows
  const limit = Math.max(1, Math.floor(maxRows))
  const blank = rows.findIndex(row => plainRow(row) === '')
  if (blank === -1) return rows
  const header = rows.slice(0, blank + 1)
  const preview = rows.slice(blank + 1)
  if (preview.length <= limit) return rows
  if (totalLines <= 1) return [...header, ...preview.slice(0, limit)]
  const keep = Math.max(0, limit - 1)
  if (keep === 0) return [...header, truncateToWidth(formatHint(totalLines), width, '...')]
  return [...header, ...preview.slice(0, keep), truncateToWidth(formatHint(totalLines - keep), width, '...')]
}

/**
 * 调用行（标题行 + 续行）的裁剪（纯函数）：第 1 个视觉行是标题/首行，始终保留；
 * 其后续行按预览预算裁剪（`maxRows` 含提示行）。
 * 用于多行 shell 命令（`$ node -e "…"`）与其它单行调用的超长折行。
 */
export function capShellCallRows(
  rows: string[],
  width: number,
  maxRows: number,
  formatHint: (hidden: number) => string,
): string[] {
  if (!Array.isArray(rows) || rows.length <= 1) return rows
  const limit = Math.max(1, Math.floor(maxRows))
  const rest = rows.slice(1)
  if (rest.length <= limit) return rows
  const keep = Math.max(0, limit - 1)
  if (keep === 0) return [rows[0], truncateToWidth(formatHint(rest.length), width, '...')]
  return [rows[0], ...rest.slice(0, keep), truncateToWidth(formatHint(rest.length - keep), width, '...')]
}

/** 无标题行的纯文本块裁剪（纯函数）：保留首行/前几行 + 提示行。 */
export function capPlainRows(
  rows: string[],
  width: number,
  maxRows: number,
  formatHint: (hidden: number) => string,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0) return rows
  const limit = Math.max(1, Math.floor(maxRows))
  if (rows.length <= limit) return rows
  const keep = Math.max(0, limit - 1)
  if (keep === 0) return [truncateToWidth(formatHint(rows.length), width, '...')]
  return [...rows.slice(0, keep), truncateToWidth(formatHint(rows.length - keep), width, '...')]
}

/**
 * 标题 + 空行 + 正文块（`write` 之外的 `edit` 自绘 diff / 错误输出）的裁剪（纯函数）：
 * 首个「标题行 + 空行」之后是正文预览，尾部空行（`Box` 的底部留白）原样保留。
 */
export function capHeaderPreviewRows(
  rows: string[],
  width: number,
  maxRows: number,
  formatHint: (hidden: number) => string,
  styleHint?: (row: string, width: number) => string,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0) return rows
  const limit = Math.max(1, Math.floor(maxRows))
  let blank = -1
  for (let i = 1; i < rows.length; i += 1) {
    if (plainRow(rows[i]) === '') {
      blank = i
      break
    }
  }
  const headerEnd = blank === -1 ? 1 : blank + 1
  const header = rows.slice(0, headerEnd)
  const tailRaw = rows.slice(headerEnd)
  let end = tailRaw.length
  const tail: string[] = []
  while (end > 0 && plainRow(tailRaw[end - 1]) === '') {
    tail.unshift(tailRaw[end - 1])
    end -= 1
  }
  const preview = tailRaw.slice(0, end)
  if (preview.length <= limit) return rows
  const keep = Math.max(0, limit - 1)
  const makeHint = (hidden: number): string => {
    const row = truncateToWidth(formatHint(hidden), width, '...')
    return typeof styleHint === 'function' ? styleHint(row, width) : row
  }
  if (keep === 0) return [...header, makeHint(preview.length), ...tail]
  return [...header, ...preview.slice(0, keep), makeHint(preview.length - keep), ...tail]
}

/**
 * grep / find / ls 的折叠/展开态裁剪（纯函数）：`rows` 来自 pi `renderResult` 的渲染结果
 *（首部空行、最多 15/20 行或展开后的全部内容、可选的 pi 提示行、尾部可选告警行 `[Truncated: …]`）。
 * 预算与 write 相同；告警行属于状态信息，原样保留在预览之后。
 *   · 内容 ≤ maxRows 个视觉行 → 原样返回
 *   · 超出 → 首部空行 + 前 `maxRows-1` 个内容视觉行 + 提示（hidden = 总逻辑行 − 保留行数）+ 告警行
 *   · 单行超长（总逻辑行 ≤ 1）→ 只取前 maxRows 个视觉行，不编造 `(0 more lines)`
 */
export function capListResultRows(
  rows: string[],
  width: number,
  totalLines: number,
  formatHint: (hidden: number) => string,
  maxRows: number = MAX_PREVIEW_ROWS,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0 || totalLines <= 0) return rows
  const limit = Math.max(1, Math.floor(maxRows))
  let warnStart = -1
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (plainRow(rows[i]).startsWith('[Truncated: ')) {
      warnStart = i
      break
    }
  }
  const warnings = warnStart === -1 ? [] : rows.slice(warnStart)
  const body = warnStart === -1 ? rows : rows.slice(0, warnStart)
  let start = 0
  while (start < body.length && plainRow(body[start]) === '') start += 1
  let end = body.length
  while (end > start && isExpandHintRow(body[end - 1])) end -= 1
  const content = body.slice(start, end)
  if (content.length <= limit) return rows
  const lead = body.slice(0, start)
  if (totalLines <= 1) return [...lead, ...content.slice(0, limit), ...warnings]
  const keep = Math.max(0, limit - 1)
  if (keep === 0) return [...lead, truncateToWidth(formatHint(totalLines), width, '...'), ...warnings]
  const hint = truncateToWidth(formatHint(totalLines - keep), width, '...')
  return [...lead, ...content.slice(0, keep), hint, ...warnings]
}

/** 给自绘 `Box`（`edit` 的 self shell）追加的提示行补上同一块绿色/红色底色，避免断块。 */
function applyRowBackground(theme: any, row: string, width: number, token: string): string {
  try {
    if (typeof theme?.bg === 'function') {
      return theme.bg(token, truncateToWidth(row, width, '...', true))
    }
  } catch {
    /* 主题没有 bg 或 token → 退回原样 */
  }
  return row
}

/**
 * 外包装组件：渲染内层（pi 原 renderer 的产出）的原始行，再由 `clip` 裁剪；
 * `clip === null` 时原样返回（展开态 / 无需裁剪）。
 * 按宽度缓存渲染结果（每帧每个工具行都会 render），`resetCache()` 由包装器在
 * 每次调用内层 renderer 后调用 —— 内容更新或展开态切换不会读到旧行。
 */
export class PreviewCap {
  inner: any
  clip: ((rows: string[], width: number) => string[]) | null = null
  /** 左键 click 回调：推进三态 stage 并让 ToolExecutionComponent 重绘；null = 让点击穿透给 pi。 */
  cycle: (() => void) | null = null
  private cachedWidth: number | undefined
  private cachedRows: string[] | undefined

  constructor(inner: any = undefined) {
    this.inner = inner
  }

  resetCache(): void {
    this.cachedWidth = undefined
    this.cachedRows = undefined
  }

  render(width: number): string[] {
    if (this.cachedRows === undefined || this.cachedWidth !== width) {
      const rows: string[] = this.inner?.render?.(width) ?? []
      this.cachedRows = this.clip ? this.clip(rows, width) : rows
      this.cachedWidth = width
    }
    return this.cachedRows
  }

  invalidate(): void {
    this.resetCache()
    this.inner?.invalidate?.()
  }

  handleMouse(event: any): any {
    if (this.cycle !== null && isLeftClick(event)) {
      this.cycle()
      return { handled: true }
    }
    return this.inner?.handleMouse?.(event)
  }
}

function previewCapOf(context: any): PreviewCap {
  return context?.lastComponent instanceof PreviewCap ? context.lastComponent : new PreviewCap()
}

function wrapShellRenderCall(baseRenderCall: any): any {
  return function renderShellCallWithStage(args: any, theme: any, context: any) {
    const state = stateOf(context)
    const { stage, globalExpanded } = stageStateOf(state, context?.expanded === true)
    const cap = previewCapOf(context)
    const inner = baseRenderCall(args, theme, { ...context, state, lastComponent: cap.inner })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      cap.clip = (rows: string[], width: number) =>
        capShellCallRows(rows, width, maxRows, hidden => listPreviewHint(theme, hidden))
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapSimpleRenderCall(baseRenderCall: any): any {
  return function renderSimpleCallWithStage(args: any, theme: any, context: any) {
    const state = stateOf(context)
    const { stage, globalExpanded } = stageStateOf(state, context?.expanded === true)
    const cap = previewCapOf(context)
    const inner = baseRenderCall(args, theme, { ...context, state, lastComponent: cap.inner })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      cap.clip = (rows: string[], width: number) =>
        capShellCallRows(rows, width, maxRows, hidden => listPreviewHint(theme, hidden))
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapWriteRenderCall(baseRenderCall: any): any {
  return function renderWriteCallWithPreview(args: any, theme: any, context: any) {
    const state = stateOf(context)
    const { stage, globalExpanded } = stageStateOf(state, context?.expanded === true)
    const cap = previewCapOf(context)
    const inner = baseRenderCall(args, theme, {
      ...context,
      state,
      expanded: stage > 0 || context?.expanded === true,
      lastComponent: cap.inner,
    })
    cap.inner = inner
    const totalLines = writeContentLineCount(args?.content)
    if (stage === 2 || totalLines <= 0) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      cap.clip = (rows: string[], width: number) =>
        capWriteCallRows(rows, width, totalLines, hidden => writePreviewHint(theme, hidden, totalLines), maxRows)
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapListRenderResult(baseRenderResult: any): any {
  return function renderListResultWithPreview(result: any, options: any, theme: any, context: any) {
    const state = stateOf(context)
    const expandedOption = options?.expanded === true || context?.expanded === true
    const { stage, globalExpanded } = stageStateOf(state, expandedOption)
    const cap = previewCapOf(context)
    const expandedForBase = stage > 0 || expandedOption
    const inner = baseRenderResult(
      result,
      { ...options, expanded: expandedForBase },
      theme,
      { ...context, state, expanded: expandedForBase, lastComponent: cap.inner },
    )
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const output = shellTextOutput(result, context?.showImages ?? true).trim()
      const totalLines = output === '' ? 0 : output.split('\n').length
      const maxRows = stagePreviewRows(stage)
      cap.clip =
        totalLines > 0
          ? (rows: string[], width: number) =>
              capListResultRows(rows, width, totalLines, hidden => listPreviewHint(theme, hidden), maxRows)
          : null
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

/** `write` 的 `renderResult`（错误文本）等无标题结果：支持点击循环与三态行上限。 */
function wrapPlainResultRenderer(baseRenderResult: any): any {
  return function renderPlainResultWithStage(result: any, options: any, theme: any, context: any) {
    const state = stateOf(context)
    const expandedOption = options?.expanded === true || context?.expanded === true
    const { stage, globalExpanded } = stageStateOf(state, expandedOption)
    const cap = previewCapOf(context)
    const inner = baseRenderResult(result, options, theme, { ...context, state, lastComponent: cap.inner })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      cap.clip = (rows: string[], width: number) =>
        capPlainRows(rows, width, maxRows, hidden => listPreviewHint(theme, hidden))
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapReadRenderCall(baseRenderCall: any): any {
  return function renderReadCallWithStage(rawArgs: any, theme: any, context: any) {
    const state = stateOf(context)
    const { stage, globalExpanded } = stageStateOf(state, context?.expanded === true)
    const cap = previewCapOf(context)
    const expandedForBase = stage > 0 || context?.expanded === true
    const inner = baseRenderCall(rawArgs, theme, {
      ...context,
      state,
      expanded: expandedForBase,
      lastComponent: cap.inner,
    })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      cap.clip = (rows: string[], width: number) =>
        capShellCallRows(rows, width, maxRows, hidden => listPreviewHint(theme, hidden))
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapReadRenderResult(baseRenderResult: any): any {
  return function renderReadResultWithStage(result: any, options: any, theme: any, context: any) {
    const state = stateOf(context)
    const expandedOption = options?.expanded === true || context?.expanded === true
    const { stage, globalExpanded } = stageStateOf(state, expandedOption)
    const cap = previewCapOf(context)
    const expandedForBase = stage > 0 || expandedOption
    const inner = baseRenderResult(
      result,
      { ...options, expanded: expandedForBase },
      theme,
      { ...context, state, expanded: expandedForBase, lastComponent: cap.inner },
    )
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else if (stage === 1) {
      const totalLines = plainTextLineCount(shellTextOutput(result, context?.showImages ?? true))
      cap.clip =
        totalLines > 0
          ? (rows: string[], width: number) =>
              capListResultRows(
                rows,
                width,
                totalLines,
                hidden => listPreviewHint(theme, hidden),
                EXPANDED_PREVIEW_ROWS,
              )
          : null
    } else {
      cap.clip = null
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function editBackgroundToken(context: any): string {
  if (context?.isPartial) return 'toolPendingBg'
  if (context?.isError) return 'toolErrorBg'
  return 'toolSuccessBg'
}

function wrapEditRenderCall(baseRenderCall: any): any {
  return function renderEditCallWithStage(args: any, theme: any, context: any) {
    const state = stateOf(context)
    const { stage, globalExpanded } = stageStateOf(state, context?.expanded === true)
    const cap = previewCapOf(context)
    const inner = baseRenderCall(args, theme, { ...context, state, lastComponent: cap.inner })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      const token = editBackgroundToken(context)
      cap.clip = (rows: string[], width: number) =>
        capHeaderPreviewRows(
          rows,
          width,
          maxRows,
          hidden => listPreviewHint(theme, hidden),
          (row, w) => applyRowBackground(theme, row, w, token),
        )
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapEditRenderResult(baseRenderResult: any): any {
  return function renderEditResultWithStage(result: any, options: any, theme: any, context: any) {
    const state = stateOf(context)
    const expandedOption = options?.expanded === true || context?.expanded === true
    const { stage, globalExpanded } = stageStateOf(state, expandedOption)
    const cap = previewCapOf(context)
    const inner = baseRenderResult(result, options, theme, { ...context, state, lastComponent: cap.inner })
    cap.inner = inner
    if (stage === 2) {
      cap.clip = null
    } else {
      const maxRows = stagePreviewRows(stage)
      const token = editBackgroundToken(context)
      cap.clip = (rows: string[], width: number) =>
        capHeaderPreviewRows(
          rows,
          width,
          maxRows,
          hidden => listPreviewHint(theme, hidden),
          (row, w) => applyRowBackground(theme, row, w, token),
        )
    }
    cap.cycle = makeCycle(state, context, globalExpanded)
    cap.resetCache()
    return cap
  }
}

function wrapSlot(base: any, slot: 'renderCall' | 'renderResult', wrapper: (fn: any) => any): any {
  return typeof base?.[slot] === 'function' ? wrapper(base[slot]) : undefined
}

/**
 * 扩展入口：注册 resolver。所有工具先经 `next()` 取 pi 内置渲染器（只调一次），再按工具名决定：
 *   · `bash` / `powershell` → 包装 `renderCall`（多行命令三态折叠）+ 换 `renderResult`（shell 输出三态）
 *   · `write` / `grep` / `find` / `ls` / `read` / `edit` → 包装 `renderCall` 与 `renderResult`，
 *     套 `PreviewCap` 三态裁剪与点击循环（内层仍是 pi 原 renderer）
 *   · MCP / 未注册工具 → 原样返回 `next()` 的结果（同一引用）
 * API 不在时静默跳过，绝不让 pi 起不来。
 */
export default function superpiTuiOutput(pi: any): void {
  if (typeof pi?.registerToolRenderer !== 'function') return
  try {
    pi.registerToolRenderer((toolName: string, next: () => any) => {
      const base = next()
      if (!base) return base
      if (toolName === 'bash' || toolName === 'powershell') {
        const renderCall = wrapSlot(base, 'renderCall', wrapShellRenderCall)
        return { ...base, ...(renderCall ? { renderCall } : {}), renderResult: renderShellResult }
      }
      if (toolName === 'write') {
        const renderCall = wrapSlot(base, 'renderCall', wrapWriteRenderCall)
        const renderResult = wrapSlot(base, 'renderResult', wrapPlainResultRenderer)
        return { ...base, ...(renderCall ? { renderCall } : {}), ...(renderResult ? { renderResult } : {}) }
      }
      if (toolName === 'grep' || toolName === 'find' || toolName === 'ls') {
        const renderCall = wrapSlot(base, 'renderCall', wrapSimpleRenderCall)
        const renderResult = wrapSlot(base, 'renderResult', wrapListRenderResult)
        return { ...base, ...(renderCall ? { renderCall } : {}), ...(renderResult ? { renderResult } : {}) }
      }
      if (toolName === 'read') {
        const renderCall = wrapSlot(base, 'renderCall', wrapReadRenderCall)
        const renderResult = wrapSlot(base, 'renderResult', wrapReadRenderResult)
        return { ...base, ...(renderCall ? { renderCall } : {}), ...(renderResult ? { renderResult } : {}) }
      }
      if (toolName === 'edit') {
        const renderCall = wrapSlot(base, 'renderCall', wrapEditRenderCall)
        const renderResult = wrapSlot(base, 'renderResult', wrapEditRenderResult)
        return { ...base, ...(renderCall ? { renderCall } : {}), ...(renderResult ? { renderResult } : {}) }
      }
      return base
    })
  } catch {
    /* pi 的扩展 API 没有该入口或签名变了：不影响启动，预览保持 pi 原样。 */
  }
}

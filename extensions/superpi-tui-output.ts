/**
 * superpi-tui-output —— 命令行窗口（pi TUI）的工具输出预览策略（0.71.0，0.72.0 扩展）。
 *
 * 需求（用户 2026-12-18 截图批注）：绿色背景的工具输出块「最多保留两行，中间过程默认不显示」。
 * pi 的折叠预览各自写死行数且没有任何设置项可调：
 *   · `bash` / `powershell`：5 个视觉行 + 1 行折叠提示 = 6 行（`BASH_PREVIEW_LINES = 5`）
 *   · `write`：`renderCall` 里预览文件内容前 10 行 + `... (N more lines, T total, …)`
 *   · `grep` 15 行 / `find` 20 行 / `ls` 20 行的结果预览（`renderResult`）
 * 0.71.0 只覆盖了 shell 输出；真机复核发现同一屏里 `write` 的绿块仍是 10 行，0.72.0 起
 * 全部带折叠预览的内置工具走同一个「预览区最多 2 个视觉行」上限（`MAX_PREVIEW_ROWS = 2`）。
 *
 * 做法：**走 pi 官方扩展点 `pi.registerToolRenderer(resolver)`**
 *（docs/extensions.md：「Choose how calls to any tool are drawn」）：
 *   · `bash` / `powershell`：换 `renderResult`（自己画输出与提示，见 `renderShellResult`）
 *   · `write` / `grep` / `find` / `ls`：给 pi 原 renderer 的产出套一层 `PreviewCap`
 *     外包装组件（保留语法高亮、告警、缓存、展开态），只裁剪折叠态的预览行
 *   · 其余工具（`read` / `edit` / MCP / 未知）原样透传 `next()`
 * 不改 pi 任何文件，不碰 node_modules。
 *
 * 折叠态规则（预览区不含调用标题行 / 告警行 / 计时行）：
 *   · 预览 ≤ 2 个视觉行 → 原样显示（不出现提示行）
 *   · 超出 → 第 1 行是各自的折叠提示（shell：`... (N earlier lines, …)`；
 *     write：`... (N more lines, T total, …)`；grep/find/ls：`... (N more lines, …)`），
 *     第 2 行是内容：shell 取**最后一个**视觉行（结论），其余取**第一个**视觉行。
 * 展开态（`ctrl+o`，`expanded === true`）不截断：全部输出照旧显示。
 *
 * 其余行为逐项保留 pi 原生渲染的口径（少一项都算能力退化）：`toolOutput` 主题色、
 * `Spacer(1)`、`Took` / `Elapsed` 计时、截断告警（`[Full output: …]` / `[Truncated: …]`）、
 * `fullOutputPath` 尾部回显先剥离再预览、图片回退文本、ANSI/二进制控制字符/`\r` 清理、
 * write 的调用标题与语法高亮、list 工具的 `[Truncated: …]` 告警。
 *
 * 只 import 两个官方公开入口：`@earendil-works/pi-coding-agent` /
 * `@earendil-works/pi-tui`（不引用 dist 内部路径）。TUI-only：进 `EXTENSION_FILES`
 * 时标 `tuiOnly: true`，RPC 子进程不加载它（`rpcExtensionArgs`）。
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

/** 折叠态工具预览区最多占用的视觉行数（含折叠提示行；不含调用标题行/告警/计时）。 */
export const MAX_PREVIEW_ROWS = 2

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
 * 返回 pi-tui 的 `Container`（壳子与绿色背景仍由 `ToolExecutionComponent` 画，这里只管内容）。
 */
export function renderShellResult(result: any, options: any, theme: any, context: any): any {
  const isPartial = options?.isPartial === true
  const expanded = options?.expanded === true
  const timerText = shellTimerText(context, isPartial)
  const component: any = context?.lastComponent ?? new Container()
  component.clear()

  const details = result?.details
  let output = shellTextOutput(result, context?.showImages ?? true).trim()
  output = stripTruncationFooter(output, details, isPartial)

  if (output) {
    const styledOutput = output
      .split('\n')
      .map((line: string) => theme.fg('toolOutput', line))
      .join('\n')
    if (expanded) {
      component.addChild(new Text(`\n${styledOutput}`, 0, 0))
    } else {
      component.addChild(new Spacer(1))
      component.addChild(
        new ShellOutputPreview(
          styledOutput,
          MAX_PREVIEW_ROWS,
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
  return component
}

/* ------------------------------------------- 其它工具的折叠预览上限（0.72.0） */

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

/**
 * write 折叠态裁剪（纯函数）：`rows` 来自 pi `renderCall` 的渲染结果
 *（调用标题行、空行、内容前 10 行、可选的 pi 自己的提示）。
 * 预算：调用标题行之后的内容预览最多 `MAX_PREVIEW_ROWS` 个视觉行（含提示行）。
 *   · 内容预览 ≤ 2 行 → 原样返回
 *   · 内容预览 > 2 行 → 调用标题 + 空行 + 第 1 个内容视觉行 + 自己的提示
 *     （hidden = 总逻辑行 − 1，total = 总逻辑行）
 *   · 单行超长（总逻辑行 ≤ 1）→ 只取前 2 个视觉行，不编造 `(0 more lines)`
 */
export function capWriteCallRows(
  rows: string[],
  width: number,
  totalLines: number,
  formatHint: (hidden: number) => string,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0 || totalLines <= 0) return rows
  const blank = rows.findIndex(row => plainRow(row) === '')
  if (blank === -1) return rows
  const header = rows.slice(0, blank + 1)
  const preview = rows.slice(blank + 1)
  if (preview.length <= MAX_PREVIEW_ROWS) return rows
  if (totalLines <= 1) return [...header, ...preview.slice(0, MAX_PREVIEW_ROWS)]
  return [...header, preview[0], truncateToWidth(formatHint(totalLines - 1), width, '...')]
}

/**
 * grep / find / ls 的折叠态裁剪（纯函数）：`rows` 来自 pi `renderResult` 的渲染结果
 *（首部空行、最多 15/20 行内容、可选的 pi 提示行、尾部可选告警行 `[Truncated: …]`）。
 * 预算与 write 相同；告警行属于状态信息，原样保留在预览之后。
 *   · 内容 ≤ 2 个视觉行 → 原样返回
 *   · 超出 → 首部空行 + 第 1 个内容视觉行 + 提示（hidden = 总逻辑行 − 1）+ 告警行
 *   · 单行超长（总逻辑行 ≤ 1）→ 只取前 2 个视觉行，不编造 `(0 more lines)`
 */
export function capListResultRows(
  rows: string[],
  width: number,
  totalLines: number,
  formatHint: (hidden: number) => string,
): string[] {
  if (!Array.isArray(rows) || rows.length === 0 || totalLines <= 0) return rows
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
  if (content.length <= MAX_PREVIEW_ROWS) return rows
  const lead = body.slice(0, start)
  if (totalLines <= 1) return [...lead, ...content.slice(0, MAX_PREVIEW_ROWS), ...warnings]
  const hint = truncateToWidth(formatHint(totalLines - 1), width, '...')
  return [...lead, content[0], hint, ...warnings]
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
    return this.inner?.handleMouse?.(event)
  }
}

function previewCapOf(context: any): PreviewCap {
  return context?.lastComponent instanceof PreviewCap ? context.lastComponent : new PreviewCap()
}

function wrapWriteRenderCall(baseRenderCall: any): any {
  return function renderWriteCallWithPreview(args: any, theme: any, context: any) {
    const cap = previewCapOf(context)
    const inner = baseRenderCall(args, theme, { ...context, lastComponent: cap.inner })
    cap.inner = inner
    if (context?.expanded) {
      cap.clip = null
    } else {
      const totalLines = writeContentLineCount(args?.content)
      cap.clip =
        totalLines > 0
          ? (rows: string[], width: number) =>
              capWriteCallRows(rows, width, totalLines, hidden => writePreviewHint(theme, hidden, totalLines))
          : null
    }
    cap.resetCache()
    return cap
  }
}

function wrapListRenderResult(baseRenderResult: any): any {
  return function renderListResultWithPreview(result: any, options: any, theme: any, context: any) {
    const cap = previewCapOf(context)
    const inner = baseRenderResult(result, options, theme, { ...context, lastComponent: cap.inner })
    cap.inner = inner
    if (options?.expanded) {
      cap.clip = null
    } else {
      const output = shellTextOutput(result, context?.showImages ?? true).trim()
      const totalLines = output === '' ? 0 : output.split('\n').length
      cap.clip =
        totalLines > 0
          ? (rows: string[], width: number) => capListResultRows(rows, width, totalLines, hidden => listPreviewHint(theme, hidden))
          : null
    }
    cap.resetCache()
    return cap
  }
}

/**
 * 扩展入口：注册 resolver。所有工具先经 `next()` 取 pi 内置渲染器（只调一次），再按工具名决定：
 *   · `bash` / `powershell` → 换 `renderResult`（shell 输出预览，保留 `renderCall` 与计时起点）
 *   · `write` → 换 `renderCall`（文件内容预览套 `PreviewCap`，`renderResult` 保留 pi 错误输出）
 *   · `grep` / `find` / `ls` → 换 `renderResult`（结果预览套 `PreviewCap`，`renderCall` 保留）
 *   · 其它（`read` / `edit` / MCP / 未注册工具）→ 原样返回 `next()` 的结果（同一引用）
 * API 不在时静默跳过，绝不让 pi 起不来。
 */
export default function superpiTuiOutput(pi: any): void {
  if (typeof pi?.registerToolRenderer !== 'function') return
  try {
    pi.registerToolRenderer((toolName: string, next: () => any) => {
      const base = next()
      if (!base) return base
      if (toolName === 'bash' || toolName === 'powershell') {
        return { ...base, renderResult: renderShellResult }
      }
      if (toolName === 'write' && typeof base.renderCall === 'function') {
        return { ...base, renderCall: wrapWriteRenderCall(base.renderCall) }
      }
      if ((toolName === 'grep' || toolName === 'find' || toolName === 'ls') && typeof base.renderResult === 'function') {
        return { ...base, renderResult: wrapListRenderResult(base.renderResult) }
      }
      return base
    })
  } catch {
    /* pi 的扩展 API 没有该入口或签名变了：不影响启动，预览保持 pi 原样。 */
  }
}

/**
 * superpi-tui-output —— 命令行窗口（pi TUI）的工具输出预览策略（0.71.0）。
 *
 * 需求（用户 2026-12-18 截图批注）：bash 工具结果那块绿色背景的输出预览
 * 「最多保留两行，中间过程默认不显示」。pi 的折叠预览固定 5 个视觉行
 * （`BASH_PREVIEW_LINES = 5`）+ 1 行折叠提示 = 6 行，且没有任何设置项可调。
 *
 * 做法：**走 pi 官方扩展点 `pi.registerToolRenderer(resolver)`**
 *（docs/extensions.md：「Choose how calls to any tool are drawn」），只替换
 * `bash` / `powershell` 的结果渲染器，其余工具原样返回 `next()`。不改 pi 任何文件，
 * 不碰 node_modules，不重写 `renderCall`（`$ cmd` / `PS> cmd` 与计时起点仍由 pi 画）。
 *
 * 折叠态规则（`MAX_SHELL_PREVIEW_ROWS = 2`，总视觉行数封顶）：
 *   · 输出 ≤ 2 个视觉行 → 原样显示（不出现提示行）
 *   · 输出 > 2 个视觉行 → 第 1 行是 `... (N earlier lines, ctrl+o to expand)`，
 *     第 2 行是**最后一个视觉行**（N = 总视觉行数 − 1）
 * 展开态（`ctrl+o`，`options.expanded === true`）不截断：全部输出照旧显示。
 *
 * 其余行为逐项保留 pi 原生 `createShellRenderers` 的口径（少一项都算能力退化）：
 * 每行 `toolOutput` 主题色、`Spacer(1)`、`Took` / `Elapsed` 计时、截断告警
 * （`[Full output: …]` / `[Truncated: …]`）、`fullOutputPath` 尾部回显先剥离再预览、
 * 图片回退文本、ANSI 序列剥离、二进制控制字符清理、`\r` 移除。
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

/** 折叠态 shell 输出预览最多占用的视觉行数（含折叠提示行）。 */
export const MAX_SHELL_PREVIEW_ROWS = 2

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
          MAX_SHELL_PREVIEW_ROWS,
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

/**
 * 扩展入口：注册 resolver。只认 `bash` / `powershell`，其余（含未注册工具）原样
 * 透传 `next()`（同一引用，不重建、不吞下一位扩展的结果）。API 不在时静默跳过，
 * 绝不让 pi 起不来。
 */
export default function superpiTuiOutput(pi: any): void {
  if (typeof pi?.registerToolRenderer !== 'function') return
  try {
    pi.registerToolRenderer((toolName: string, next: () => any) => {
      if (toolName !== 'bash' && toolName !== 'powershell') return next()
      const base = next()
      if (!base) return base
      return { ...base, renderResult: renderShellResult }
    })
  } catch {
    /* pi 的扩展 API 没有该入口或签名变了：不影响启动，预览保持 pi 原样。 */
  }
}

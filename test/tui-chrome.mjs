/**
 * 命令行窗口两条外观要求的门禁（0.71.0）：
 *   ① 上游版本检查关闭 → 不再出现含 `Changelog: https://pi.dev/changelog` 的 Update Available 通知
 *   ② shell 输出预览最多两行（`docs/acceptance-tui-output.md` 的 T01–T44）
 *
 * 关键点：加载真扩展（jiti，与 pi 同 alias）、真 pi-tui 组件（Text / Container /
 * ToolExecutionComponent）、真 pi 公开的 `truncateToVisualLines`；`superpi-cli.mjs` 用
 * 真子进程 + 打桩 CLI 验证环境变量真的送进了 pi。不改 pi 任何文件。
 *
 * 跑法：node test/tui-chrome.mjs
 * 依赖判据统一走 test/preflight.mjs（缺 pi / jiti 直接失败，不 SKIP）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { requireRuntime, requireJiti } from './preflight.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)

let checks = 0
function ok(condition, message) {
  checks += 1
  if (condition) return
  console.error('FAIL: ' + message)
  throw new Error(message)
}
function eq(actual, expected, message) {
  ok(actual === expected, `${message} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`)
}

/* --------------------------------------------------------------- 定位运行时 */

const pi = requireRuntime()
ok(Boolean(pi.cliPath && pi.packageDir), 'preflight: pi 运行时信息完整')
const piEntry = path.join(pi.packageDir, 'dist', 'index.js')
const piTuiEntry = path.join(pi.packageDir, '..', 'pi-tui', 'dist', 'index.js')
ok(fs.existsSync(piTuiEntry), '找到 @earendil-works/pi-tui')
const jitiPath = requireJiti(pi)

const piIndex = await import(pathToFileURL(piEntry).href)
const piTui = await import(pathToFileURL(piTuiEntry).href)
const themeModule = await import(
  pathToFileURL(path.join(pi.packageDir, 'dist', 'modes', 'interactive', 'theme', 'theme.js')).href
)
// pi 的 keyHint / ToolExecutionComponent 渲染要读模块级主题单例 —— 照 pi 启动顺序初始化一次。
themeModule.initTheme('dark')

const plain = text => String(text).replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]/g, '')
const trimEnd = text => text.replace(/\s+$/, '')
const rowsOf = (component, width = 80) => component.render(width).map(line => trimEnd(plain(line)))
const nonEmpty = rows => rows.filter(row => row !== '')

const tempDirs = []
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

try {
  /* ═════════════════════════════════════════════ 需求 1：上游版本检查关闭 */

  const cliSource = fs.readFileSync(path.join(root, 'src', 'superpi-cli.mjs'), 'utf8')

  // T01 赋值早于 pi 入口 import（顺序错了 pi 的 checkForNewPiVersion 已经读完 env）
  {
    const at = cliSource.indexOf("process.env.PI_SKIP_VERSION_CHECK = '1'")
    const loadAt = cliSource.indexOf('await import(pathToFileURL(runtime.cliPath).href)')
    ok(at !== -1, 'T01 superpi-cli 设置 PI_SKIP_VERSION_CHECK')
    ok(loadAt !== -1 && at < loadAt, 'T01 赋值位于加载 pi 入口之前')
  }

  // T02–T06 真子进程 + 打桩 CLI
  {
    const tmp = tempDir('superpi-chrome-')
    const probe = path.join(tmp, 'fake-pi-cli.mjs')
    fs.writeFileSync(
      probe,
      "process.stdout.write(JSON.stringify({ skip: process.env.PI_SKIP_VERSION_CHECK ?? null, argv: process.argv.slice(2) }))\n",
    )
    const baseEnv = { ...process.env, SUPERPI_CLI_PATH: probe, SUPERPI_CODING_AGENT_DIR: path.join(tmp, 'agent') }
    delete baseEnv.PI_SKIP_VERSION_CHECK
    delete baseEnv.PI_CODING_AGENT_DIR
    const run = (args, extraEnv = {}) =>
      JSON.parse(
        execFileSync(process.execPath, [path.join(root, 'src', 'superpi-cli.mjs'), ...args], {
          cwd: root,
          env: { ...baseEnv, ...extraEnv },
          encoding: 'utf8',
          timeout: 20000,
          windowsHide: true,
        }),
      )

    const noEnv = run(['--help'])
    eq(noEnv.skip, '1', 'T02 父环境缺席时注入 1')

    const explicit = run(['--help'], { PI_SKIP_VERSION_CHECK: 'yes' })
    eq(explicit.skip, 'yes', 'T03 显式非空值保留')

    const empty = run(['--help'], { PI_SKIP_VERSION_CHECK: '' })
    eq(empty.skip, '1', 'T04 空串等同未设，补成 1')

    const version = run(['--version'])
    eq(version.skip, '1', 'T05 --version 元数据路径同样注入')

    const passed = run(['--no-extensions', '--', 'alpha', 'beta'])
    eq(JSON.stringify(passed.argv), JSON.stringify(['--no-extensions', '--', 'alpha', 'beta']), 'T06 参数原样透传')
  }

  // T07 未修改 pi：原通知代码仍在磁盘上
  {
    const source = fs.readFileSync(path.join(pi.packageDir, 'dist', 'modes', 'interactive', 'interactive-mode.js'), 'utf8')
    ok(source.includes('showNewVersionNotification'), 'T07 pi 的 showNewVersionNotification 原样存在')
    ok(source.includes('https://pi.dev/changelog'), 'T07 pi 的 changelog 行原样存在（未打补丁）')
  }

  // T08 superpi-cli 不对 pi 文件做任何写/改
  {
    ok(!/node_modules/.test(cliSource), 'T08 superpi-cli 不引用 node_modules 路径')
    ok(!/interactive-mode\.js|writeFileSync|writeFile\(/.test(cliSource), 'T08 superpi-cli 不写 pi 文件')
  }

  // T09 官方环境变量在 pi 文档里
  {
    const docs = fs.readFileSync(path.join(pi.packageDir, 'docs', 'environment-variables.md'), 'utf8')
    ok(docs.includes('PI_SKIP_VERSION_CHECK'), 'T09 PI_SKIP_VERSION_CHECK 是 pi 官方环境变量')
  }

  /* ═════════════════════════════════════════════ 需求 2：装载新扩展 */

  const extensionFile = path.join(root, 'extensions', 'superpi-tui-output.ts')
  const { createJiti } = await import(pathToFileURL(jitiPath).href)
  const jiti = createJiti(extensionFile, {
    interopDefault: true,
    moduleCache: false,
    alias: {
      '@earendil-works/pi-coding-agent': piEntry,
      '@earendil-works/pi-tui': piTuiEntry,
    },
  })
  const mod = await jiti.import(extensionFile)

  // T12 导出齐全
  ok(typeof mod.default === 'function', 'T12 默认导出工厂函数')
  ok(typeof mod.renderShellResult === 'function', 'T12 导出 renderShellResult')
  ok(typeof mod.ShellOutputPreview === 'function', 'T12 导出 ShellOutputPreview')
  ok(typeof mod.shellPreviewRows === 'function', 'T12 导出 shellPreviewRows')
  eq(mod.MAX_PREVIEW_ROWS, 2, 'T12 MAX_PREVIEW_ROWS = 2')
  ok(typeof mod.shellTextOutput === 'function' && typeof mod.stripTruncationFooter === 'function', 'T12 导出文本提取辅助')
  ok(typeof mod.PreviewCap === 'function', 'T12 导出 PreviewCap')
  ok(typeof mod.writeContentLineCount === 'function', 'T12 导出 writeContentLineCount')
  ok(typeof mod.capWriteCallRows === 'function' && typeof mod.capListResultRows === 'function', 'T12 导出裁剪纯函数')
  ok(typeof mod.capShellCallRows === 'function' && typeof mod.capPlainRows === 'function', 'T12 导出调用/纯文本裁剪纯函数')
  ok(typeof mod.capHeaderPreviewRows === 'function' && typeof mod.plainTextLineCount === 'function', 'T12 导出 edit/read 辅助')
  ok(typeof mod.previewStageOf === 'function' && typeof mod.advancePreviewStage === 'function', 'T12 导出三态 stage 函数')
  eq(mod.MAX_PREVIEW_ROWS, 2, 'T12 MAX_PREVIEW_ROWS = 2')
  eq(mod.EXPANDED_PREVIEW_ROWS, 5, 'T12 EXPANDED_PREVIEW_ROWS = 5')
  eq(mod.PREVIEW_STAGE_KEY, 'superpiPreviewStage', 'T12 PREVIEW_STAGE_KEY 固定')

  // T11 只 import 两个公开入口（+ 同目录 editor 的时长格式化）
  {
    const source = fs.readFileSync(extensionFile, 'utf8')
    const imports = Array.from(source.matchAll(/from\s+'([^']+)'/g)).map(match => match[1])
    eq(
      imports.slice().sort().join(','),
      ['./superpi-editor.ts', '@earendil-works/pi-coding-agent', '@earendil-works/pi-tui'].sort().join(','),
      'T11 只依赖两个官方公开入口与同目录 editor',
    )
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    ok(!/node_modules|\/dist\//.test(code), 'T11 代码无内部路径依赖（注释不算）')
  }

  // T13–T19 resolver 行为
  const resolvers = []
  mod.default({ registerToolRenderer: resolver => resolvers.push(resolver) })
  eq(resolvers.length, 1, 'T13 工厂注册 1 个 tool renderer resolver')
  {
    let threw = false
    try {
      mod.default({})
    } catch {
      threw = true
    }
    ok(!threw, 'T14 无 registerToolRenderer 时静默跳过')
  }
  {
    const resolver = resolvers[0]
    const base = { renderCall: () => 'call', renderResult: () => 'result' }
    let nextCalls = 0
    const next = () => {
      nextCalls += 1
      return base
    }
    const bash = resolver('bash', next)
    ok(bash !== base, 'T15 bash 返回包装对象')
    ok(bash.renderCall !== base.renderCall && typeof bash.renderCall === 'function', 'T15 bash 包装 renderCall（多行命令三态折叠）')
    eq(bash.renderResult, mod.renderShellResult, 'T15 bash 替换 renderResult')
    eq(nextCalls, 1, 'T19 next 只调一次')

    const ps = resolver('powershell', () => base)
    eq(ps.renderResult, mod.renderShellResult, 'T16 powershell 同样替换 renderResult')
    ok(ps.renderCall !== base.renderCall && typeof ps.renderCall === 'function', 'T16 powershell 同样包装 renderCall')

    const writeWrapped = resolver('write', () => base)
    ok(writeWrapped !== base, 'T17 write 返回包装对象')
    ok(writeWrapped.renderResult !== base.renderResult && typeof writeWrapped.renderResult === 'function', 'T17 write 包装 renderResult（错误输出也支持三态/点击）')
    ok(writeWrapped.renderCall !== base.renderCall && typeof writeWrapped.renderCall === 'function', 'T17 write 包装 renderCall')
    for (const name of ['grep', 'find', 'ls']) {
      const wrapped = resolver(name, () => base)
      ok(wrapped !== base, 'T17 ' + name + ' 返回包装对象')
      ok(wrapped.renderCall !== base.renderCall && typeof wrapped.renderCall === 'function', 'T17 ' + name + ' 包装 renderCall')
      ok(wrapped.renderResult !== base.renderResult && typeof wrapped.renderResult === 'function', 'T17 ' + name + ' 包装 renderResult')
    }
    for (const name of ['read', 'edit']) {
      const wrapped = resolver(name, () => base)
      ok(wrapped !== base, 'T17 ' + name + ' 返回包装对象')
      ok(wrapped.renderCall !== base.renderCall && typeof wrapped.renderCall === 'function', 'T17 ' + name + ' 包装 renderCall')
      ok(wrapped.renderResult !== base.renderResult && typeof wrapped.renderResult === 'function', 'T17 ' + name + ' 包装 renderResult')
    }
    for (const name of ['mcp__srv__tool', 'unknown_tool']) {
      eq(resolver(name, () => base), base, 'T17 ' + name + ' 原样返回 next() 的同一对象')
    }
    eq(resolver('bash', () => undefined), undefined, 'T18 next() 为 undefined 时原样返回')
  }

  // T20 扩展清单标记
  const { EXTENSION_FILES, rpcExtensionArgs, syncExtensionFiles } = await import('../src/runtime-extensions.mjs')
  {
    const editorEntry = EXTENSION_FILES.find(file => file.name === 'superpi-editor.ts')
    const outputEntry = EXTENSION_FILES.find(file => file.name === 'superpi-tui-output.ts')
    ok(Boolean(outputEntry), 'T20 EXTENSION_FILES 登记 superpi-tui-output.ts')
    eq(outputEntry.tuiOnly, true, 'T20 tui-output 标 tuiOnly')
    eq(editorEntry.tuiOnly, true, 'T20 editor 也标 tuiOnly')
    ok(
      EXTENSION_FILES.findIndex(file => file.name === 'superpi-editor.ts') <
        EXTENSION_FILES.findIndex(file => file.name === 'superpi-tui-output.ts'),
      'T20 editor 排在 tui-output 之前（后者 import 前者）',
    )
  }

  // T21 rpcExtensionArgs 按 tuiOnly 排除（不再硬编码 editor）
  {
    const agentDir = tempDir('superpi-chrome-rpc-')
    const args = rpcExtensionArgs(root, agentDir)
    const paths = args.filter((_, index) => index % 2 === 1)
    const has = name => paths.some(target => target.endsWith(name))
    ok(!has('superpi-editor.ts'), 'T21 RPC 列表不含 editor')
    ok(!has('superpi-tui-output.ts'), 'T21 RPC 列表不含 tui-output')
    ok(has('superpi-context-guard.ts'), 'T21 RPC 列表仍含其它 .ts 扩展')
    ok(!has('superpi-rules.mjs'), 'T21 RPC 列表只收 .ts')
  }

  /* ═════════════════════════════════════════════ 需求 2：预览规则 */

  const makeTheme = () => {
    const tokens = []
    return {
      tokens,
      fg(token, text) {
        tokens.push(token)
        return '\x1b[2m' + text + '\x1b[22m'
      },
      bold(text) {
        return text
      },
    }
  }
  const makeContext = (overrides = {}) => ({
    args: { command: 'echo hi' },
    state: {},
    cwd: process.cwd(),
    showImages: false,
    isError: false,
    expanded: false,
    isPartial: false,
    durationMs: undefined,
    lastComponent: undefined,
    invalidate() {},
    ...overrides,
  })
  const renderResult = (text, overrides = {}) => {
    const theme = makeTheme()
    const options = { expanded: false, isPartial: false, ...(overrides.options ?? {}) }
    const context = makeContext(overrides.context ?? {})
    const result = {
      content: text === null ? [] : [{ type: 'text', text }],
      details: overrides.details ?? {},
      isError: overrides.isError === true,
    }
    const component = mod.renderShellResult(result, options, theme, context)
    return { component, theme, context, options }
  }

  const LINES_9 = [
    '行 1442 message/user 1 处 生产系统-前端页面架构-深色模式.png',
    '行 1915 message/user 1 处 Clipboard_Screenshot.png',
    '行 2163 message/user 1 处 Clipboard_Screenshot.png',
    '行 10839 message/user 1 处 Clipboard_Screenshot.png',
    'p5',
    'p6',
    'p7',
    'p8',
    '结论：需要修复（--apply）。',
  ]
  const NINE = LINES_9.join('\n')

  // T22–T24 9 行 → 2 行：提示 + 最后一行
  {
    const { component } = renderResult(NINE)
    const rows = rowsOf(component)
    const content = nonEmpty(rows)
    eq(content.length, 2, 'T22 9 行输出折叠后恰 2 个非空行')
    ok(content[0].includes('... (8 earlier lines,') && content[0].includes('to expand'), 'T23 第 1 行是折叠提示且 N=8')
    eq(content[1], '结论：需要修复（--apply）。', 'T24 第 2 行是最后一行原文')
  }

  // T25 3 行 → 2 行
  {
    const { component } = renderResult('a\nb\nc')
    const content = nonEmpty(rowsOf(component))
    eq(content.length, 2, 'T25 3 行输出折叠后 2 行')
    ok(content[0].includes('... (2 earlier lines,'), 'T25 提示 N=2')
    eq(content[1], 'c', 'T25 保留最后一行')
  }

  // T26 2 行 → 原样 2 行、无提示
  {
    const { component } = renderResult('a\nb')
    const content = nonEmpty(rowsOf(component))
    eq(content.join('|'), 'a|b', 'T26 2 行输出原样显示')
    ok(!content.join('\n').includes('earlier lines'), 'T26 2 行不出现提示')
  }

  // T27 1 行 → 原样 1 行
  {
    const { component } = renderResult('only')
    eq(nonEmpty(rowsOf(component)).join('|'), 'only', 'T27 1 行输出原样显示')
  }

  // T28 空输出
  {
    const { component } = renderResult(null)
    eq(nonEmpty(rowsOf(component)).length, 0, 'T28 空输出不产生预览')
  }

  // T29 展开态不截断
  {
    const { component } = renderResult(NINE, { options: { expanded: true } })
    const content = nonEmpty(rowsOf(component))
    eq(content.length, 9, 'T29 展开态显示全部 9 行')
    ok(LINES_9.every(line => content.includes(line)), 'T29 展开态包含每一行')
    ok(!content.join('\n').includes('earlier lines'), 'T29 展开态没有折叠提示')
  }

  // T30 窄宽度折行也 ≤ 2 行
  {
    const { component } = renderResult('x'.repeat(100))
    const content = nonEmpty(rowsOf(component, 20))
    eq(content.length, 2, 'T30 窄宽度（20 列）折行后仍 2 行')
    ok(content[0].includes('earlier') || content[0].includes('...'), 'T30 提示行按宽度截断')
  }

  // T31 每行输出带 toolOutput 主题色
  {
    const { theme } = renderResult(NINE)
    eq(theme.tokens.filter(token => token === 'toolOutput').length, 9, 'T31 9 行输出逐行染 toolOutput')
  }

  // T32 折叠预览前 Spacer(1)
  {
    const { component } = renderResult(NINE)
    const rows = rowsOf(component)
    eq(rows[0], '', 'T32 首行为空行（Spacer）')
    ok(rows[1].includes('earlier lines'), 'T32 第二行起是预览')
  }

  // T33 计时：终态 Took、运行中 Elapsed 且结束后清 interval
  {
    const done = renderResult('ok', { context: { durationMs: 700 } })
    ok(nonEmpty(rowsOf(done.component)).includes('Took 0.7s'), 'T33 durationMs 700 → Took 0.7s')

    const state = { startedAt: Date.now() - 1500 }
    const running = renderResult('ok', { context: { state, durationMs: undefined }, options: { isPartial: true } })
    const runningRows = nonEmpty(rowsOf(running.component))
    ok(runningRows.some(row => /^Elapsed \d+\.\d+s$/.test(row)), 'T33 运行中显示 Elapsed x.xs')
    ok(state.interval !== undefined, 'T33 运行中挂上 1s 刷新 interval')
    const finished = renderResult('ok', { context: { state, durationMs: 2000 }, options: { isPartial: false } })
    ok(nonEmpty(rowsOf(finished.component)).includes('Took 2.0s'), 'T33 终态 durationMs 优先 → Took 2.0s')
    eq(state.interval, undefined, 'T33 终态清掉 interval')
  }

  // T34 分钟级口径
  {
    const { component } = renderResult('ok', { context: { durationMs: 61000 } })
    ok(nonEmpty(rowsOf(component)).includes('Took 1m 1s'), 'T34 durationMs 61000 → Took 1m 1s')
  }

  // T35 截断告警
  {
    const { component } = renderResult('a\nb\nc', {
      details: {
        truncation: { truncated: true, truncatedBy: 'lines', outputLines: 10, totalLines: 100 },
        fullOutputPath: 'C:\\tmp\\full.log',
      },
    })
    const joined = nonEmpty(rowsOf(component)).join('\n')
    ok(joined.includes('[Full output: C:\\tmp\\full.log'), 'T35 显示 Full output 告警')
    ok(joined.includes('Truncated: showing 10 of 100 lines'), 'T35 显示 Truncated 告警')
  }

  // T36 尾部回显先剥离再预览
  {
    const body = 'r1\nr2\nr3\nr4\nr5'
    const fullOutputPath = 'C:\\tmp\\full.log'
    const { component } = renderResult(body + '\n\n[Full output: ' + fullOutputPath + ']', {
      details: {
        truncation: { truncated: true, truncatedBy: 'lines', outputLines: 5, totalLines: 50 },
        fullOutputPath,
      },
    })
    const content = nonEmpty(rowsOf(component))
    ok(content[0].includes('... (4 earlier lines,'), 'T36 预览按正文 5 行算（尾部回显被剥离）')
    eq(content[1], 'r5', 'T36 预览最后一行是正文 r5')
    ok(content.some(row => row.startsWith('[Full output: ')), 'T36 告警行仍单独显示')
  }

  // T37 错误结果仍保留输出与计时
  {
    const { component } = renderResult('boom', { context: { durationMs: 1500, isError: true }, isError: true })
    const content = nonEmpty(rowsOf(component))
    ok(content.includes('boom'), 'T37 错误结果保留输出')
    ok(content.includes('Took 1.5s'), 'T37 错误结果照常结算计时')
  }

  // T38 图片回退
  {
    const expected = piTui.imageFallback('image/png', undefined)
    const output = mod.shellTextOutput(
      { content: [{ type: 'text', text: 'hello' }, { type: 'image', mimeType: 'image/png', data: '' }] },
      false,
    )
    eq(output, 'hello\n' + expected, 'T38 图片回退与 pi 的 imageFallback 同口径')
  }

  // T39 文本清理
  {
    eq(mod.sanitizeShellText('\x1b[31mred\x1b[0m\r\x01ok'), 'redok', 'T39 去 ANSI/控制字符/CR')
  }

  // T40 真 ToolExecutionComponent 集成（真 pi renderCall + 我们的 renderResult）
  {
    const renderersModule = await import(
      pathToFileURL(path.join(pi.packageDir, 'dist', 'core', 'tools', 'renderers', 'index.js')).href
    )
    const baseBash = renderersModule.createAllToolRenderers().bash
    const bashDef = resolvers[0]('bash', () => baseBash)
    const ui = { requestRender() {} }
    const component = new piIndex.ToolExecutionComponent(
      'bash',
      'tc-1',
      { command: 'echo hi' },
      { showImages: false, outputPad: 0 },
      { renderShell: 'default', ...bashDef },
      ui,
      process.cwd(),
    )
    component.markExecutionStarted()
    component.setArgsComplete()
    component.updateResult({ content: [{ type: 'text', text: NINE }], details: {}, isError: false }, false)
    const collapsed = nonEmpty(rowsOf(component))
    ok(collapsed.some(row => row === '$ echo hi'), 'T40 真组件保留 pi 的调用行 $ echo hi')
    ok(collapsed.some(row => row.includes('... (8 earlier lines,')), 'T40 真组件折叠态有折叠提示')
    ok(collapsed.some(row => row === '结论：需要修复（--apply）。'), 'T40 真组件折叠态有最后一行')
    ok(!collapsed.some(row => row.includes('行 1915')), 'T40 真组件折叠态不显示中间过程')
    ok(collapsed.some(row => /Took \d+\.\d+s/.test(row)), 'T40 真组件保留计时行')
    ok(collapsed.length <= 4, 'T40 真组件折叠态非空行 ≤ 4（调用行 + 2 预览行 + 计时）')

    component.setExpanded(true)
    const expanded = nonEmpty(rowsOf(component))
    ok(LINES_9.every(line => expanded.includes(line)), 'T40 展开后出现全部 9 行')
  }

  // T41 换宽度缓存失效
  {
    const preview = new mod.ShellOutputPreview(NINE, 2, hidden => 'HINT(' + hidden + ')')
    const first = preview.render(80)
    eq(preview.render(80), first, 'T41 同宽度命中缓存（同一数组引用）')
    const narrow = preview.render(20)
    ok(narrow !== first, 'T41 换宽度后缓存失效并重算')
    ok(narrow.length <= 2 && narrow.every(row => plain(row).trim() !== ''), 'T41 重算结果仍 ≤ 2 行')
  }

  /* ═════════════════════════════════════════════ 0.72.0：write / grep / find / ls 预览上限 */

  const renderersModule = await import(
    pathToFileURL(path.join(pi.packageDir, 'dist', 'core', 'tools', 'renderers', 'index.js')).href
  )
  const baseRenderers = renderersModule.createAllToolRenderers()
  const ui = { requestRender() {} }
  const renderTool = (toolName, args, base, result, expanded, width = 80) => {
    const def = resolvers[0](toolName, () => base)
    const component = new piIndex.ToolExecutionComponent(
      toolName,
      'tc-' + toolName,
      args,
      { showImages: false, outputPad: 0 },
      { renderShell: 'default', ...def },
      ui,
      process.cwd(),
    )
    component.markExecutionStarted()
    component.setArgsComplete()
    component.updateResult(result, false)
    const collapsed = nonEmpty(rowsOf(component, width))
    component.setExpanded(expanded)
    const expandedRows = nonEmpty(rowsOf(component, width))
    return { collapsed, expandedRows }
  }

  // T45/T46 write 集成：177 行级别的大文件预览只留调用行 + 首行 + 提示
  const WRITE_LINES = ['#!/usr/bin/env node', '/**', ' * demo', ...Array.from({ length: 27 }, (_, i) => 'line ' + (i + 4))]
  {
    const content = WRITE_LINES.join('\n')
    const { collapsed, expandedRows } = renderTool(
      'write',
      { path: 'demo.mjs', content },
      baseRenderers.write,
      { content: [{ type: 'text', text: 'Wrote 30 lines' }], details: {}, isError: false },
      true,
    )
    eq(collapsed.length, 3, 'T45 write 30 行折叠：调用行 + 2 预览行')
    eq(collapsed[0], 'write demo.mjs', 'T45 write 调用行原样')
    eq(collapsed[1], '#!/usr/bin/env node', 'T45 write 预览首行')
    ok(collapsed[2].includes('... (29 more lines, 30 total,') && collapsed[2].includes('to expand'), 'T45 write 提示 N=29 T=30')
    ok(!collapsed.some(row => row.includes('line 5')), 'T45 write 折叠不显示中间行')
    ok(WRITE_LINES.every(line => expandedRows.includes(line)), 'T46 write 展开显示全部 30 行')
  }
  {
    const two = renderTool(
      'write',
      { path: 'two.mjs', content: 'first\nsecond' },
      baseRenderers.write,
      { content: [{ type: 'text', text: 'ok' }], details: {}, isError: false },
      false,
    )
    eq(two.collapsed.join('|'), 'write two.mjs|first|second', 'T46 write 2 行原样显示无提示')
    const three = renderTool(
      'write',
      { path: 'three.mjs', content: 'a\nb\nc' },
      baseRenderers.write,
      { content: [{ type: 'text', text: 'ok' }], details: {}, isError: false },
      false,
    )
    ok(three.collapsed.some(row => row.includes('... (2 more lines, 3 total,')), 'T46 write 3 行提示 N=2 T=3')
    ok(!three.collapsed.some(row => row === 'b'), 'T46 write 3 行不显示第二行')
  }

  // T47 write 行数口径
  {
    eq(mod.writeContentLineCount('a\nb\n'), 2, 'T47 尾部空行剥除')
    eq(mod.writeContentLineCount('a\r\nb\r\nc'), 3, 'T47 CRLF 计行')
    eq(mod.writeContentLineCount(''), 0, 'T47 空串 0')
    eq(mod.writeContentLineCount(null), 0, 'T47 null 0')
    eq(mod.writeContentLineCount(123), 0, 'T47 非字符串 0')
    eq(mod.writeContentLineCount('a\n\n'), 1, 'T47 多个尾部空行剥除')
  }

  // T48 write 单行超长折行：不出 (0 more lines)，最多 2 个视觉行
  {
    const { collapsed } = renderTool(
      'write',
      { path: 'long.txt', content: 'x'.repeat(200) },
      baseRenderers.write,
      { content: [{ type: 'text', text: 'ok' }], details: {}, isError: false },
      false,
      40,
    )
    ok(!collapsed.some(row => row.includes('more lines')), 'T48 单行超长不出 (0 more lines)')
    eq(collapsed.length, 3, 'T48 单行超长：调用行 + 2 视觉行')
  }

  // T49 grep 集成
  const GREP_LINES = Array.from({ length: 20 }, (_, i) => 'src/file' + (i + 1) + '.ts:' + (i + 1) + ': hit ' + i)
  {
    const { collapsed, expandedRows } = renderTool(
      'grep',
      { pattern: 'hit', path: 'src' },
      baseRenderers.grep,
      { content: [{ type: 'text', text: GREP_LINES.join('\n') }], details: {}, isError: false },
      true,
    )
    eq(collapsed.length, 3, 'T49 grep 20 行折叠：调用行 + 2 预览行')
    ok(collapsed[0].includes('grep /hit/ in src'), 'T49 grep 调用行原样')
    eq(collapsed[1], GREP_LINES[0], 'T49 grep 预览首行')
    ok(collapsed[2].includes('... (19 more lines,') && collapsed[2].includes('to expand'), 'T49 grep 提示 N=19')
    ok(!collapsed.some(row => row.includes('file2.ts')), 'T49 grep 折叠不显示中间行')
    eq(expandedRows.filter(row => row.startsWith('src/file')).length, 20, 'T49 grep 展开显示全部 20 行')
  }

  // T51 grep 告警保留
  {
    const { collapsed } = renderTool(
      'grep',
      { pattern: 'hit', path: 'src' },
      baseRenderers.grep,
      { content: [{ type: 'text', text: GREP_LINES.join('\n') }], details: { matchLimitReached: 50 }, isError: false },
      false,
    )
    ok(collapsed.some(row => row === '[Truncated: 50 matches limit]'), 'T51 grep 告警行保留')
    eq(collapsed.length, 4, 'T51 grep 折叠：调用行 + 2 预览行 + 告警')
  }

  // T50 find / ls 集成
  {
    const findLines = Array.from({ length: 5 }, (_, i) => 'dir/file' + i + '.ts')
    const fr = renderTool(
      'find',
      { pattern: '*.ts', path: '.' },
      baseRenderers.find,
      { content: [{ type: 'text', text: findLines.join('\n') }], details: {}, isError: false },
      true,
    )
    ok(fr.collapsed.some(row => row.includes('... (4 more lines,')), 'T50 find 提示 N=4')
    eq(fr.collapsed.filter(row => row.startsWith('dir/file')).length, 1, 'T50 find 折叠只留首行')
    eq(fr.expandedRows.filter(row => row.startsWith('dir/file')).length, 5, 'T50 find 展开全部 5 行')

    const lsLines = ['a.txt', 'b.txt', 'c.txt', 'd.txt']
    const lr = renderTool(
      'ls',
      { path: '.' },
      baseRenderers.ls,
      { content: [{ type: 'text', text: lsLines.join('\n') }], details: {}, isError: false },
      true,
    )
    ok(lr.collapsed.some(row => row.includes('... (3 more lines,')), 'T50 ls 提示 N=3')
    eq(lr.collapsed.filter(row => row === 'a.txt').length, 1, 'T50 ls 折叠只留首行')
    eq(lr.expandedRows.filter(row => lsLines.includes(row)).length, 4, 'T50 ls 展开全部 4 行')
  }

  // T52 列表 ≤2 行原样、空结果不产生预览
  {
    const lr2 = renderTool(
      'ls',
      { path: '.' },
      baseRenderers.ls,
      { content: [{ type: 'text', text: 'a.txt\nb.txt' }], details: {}, isError: false },
      false,
    )
    eq(lr2.collapsed.join('|'), 'ls .|a.txt|b.txt', 'T52 列表 2 行原样显示无提示')
    const empty = renderTool(
      'ls',
      { path: '.' },
      baseRenderers.ls,
      { content: [], details: {}, isError: false },
      false,
    )
    ok(empty.collapsed.length <= 1, 'T52 空结果不产生预览')
  }

  // T53/T54/T55 纯函数：单行折行、提示截断、警告保留
  {
    const hint = n => 'H' + n
    const small = ['write x', '', 'a', 'b']
    eq(JSON.stringify(mod.capWriteCallRows(small, 80, 2, hint)), JSON.stringify(small), 'T55 write ≤2 行原样')
    const big = ['write x', '', 'a', 'b', 'c', '... (7 more lines, 10 total,  to expand)']
    eq(
      JSON.stringify(mod.capWriteCallRows(big, 80, 10, hint)),
      JSON.stringify(['write x', '', 'a', 'H9']),
      'T55 write 裁剪为首行 + H(总逻辑行-1)',
    )
    const listRows = ['', 'l1', 'l2', 'l3', '... (17 more lines,  to expand)', '[Truncated: 5 results limit]']
    eq(
      JSON.stringify(mod.capListResultRows(listRows, 80, 20, hint)),
      JSON.stringify(['', 'l1', 'H19', '[Truncated: 5 results limit]']),
      'T55 list 裁剪保留告警并重算 N',
    )
    const listSmall = ['', 'l1', 'l2']
    eq(JSON.stringify(mod.capListResultRows(listSmall, 80, 2, hint)), JSON.stringify(listSmall), 'T55 list ≤2 行原样')
    const longRows = ['', 'p1', 'p2', 'p3']
    eq(
      JSON.stringify(mod.capListResultRows(longRows, 80, 1, hint)),
      JSON.stringify(['', 'p1', 'p2']),
      'T53 单行折行取前 2 视觉行且无提示',
    )
    const narrowHint = mod.capListResultRows(
      ['', 'l1', 'l2', 'l3', '... (7 more lines,  ctrl+o to expand)'],
      16,
      10,
      hidden => '... (' + hidden + ' more lines,  ctrl+o to expand)',
    )
    ok(plain(narrowHint[2]).length <= 16, 'T54 提示按宽度截断')
    ok(narrowHint.length === 3, 'T54 裁剪后仍 3 行（前导空行 + 内容 + 提示）')
    ok(plain(narrowHint[2]).startsWith('... (9'), 'T54 截断的提示文案以重算后的 N=9 开头')
    ok(!/l2|l3/.test(narrowHint.join('\n')), 'T54 中间行被裁掉')
  }

  // T56 PreviewCap 缓存与 invalidate 透传
  {
    let renders = 0
    let invalidated = 0
    const cap = new mod.PreviewCap()
    cap.inner = {
      render: width => {
        renders += 1
        return ['a'.repeat(width)]
      },
      invalidate() {
        invalidated += 1
      },
    }
    cap.clip = rows => rows
    const first = cap.render(10)
    eq(cap.render(10), first, 'T56 同宽度命中缓存（同一数组引用）')
    eq(renders, 1, 'T56 内层只渲染一次')
    cap.render(20)
    eq(renders, 2, 'T56 换宽度重算')
    cap.invalidate()
    eq(invalidated, 1, 'T56 invalidate 透传内层')
  }

  // T57/T58 包装器复用：二次调用复用 PreviewCap、内层实例继续透传；展开态解除裁剪
  {
    let created = 0
    const base = {
      renderCall: (args, theme, ctx) => {
        if (!ctx.lastComponent) {
          created += 1
          return { render: () => ['write x', '', 'a', 'b', 'c'], invalidate() {} }
        }
        return ctx.lastComponent
      },
      renderResult: () => ({}),
    }
    const def = resolvers[0]('write', () => base)
    const theme = makeTheme()
    const args = { path: 'x', content: 'a\nb\nc' }
    const first = def.renderCall(args, theme, makeContext({ args }))
    const inner = first.inner
    const second = def.renderCall(args, theme, makeContext({ args, lastComponent: first }))
    ok(second === first, 'T57 二次调用复用同一个 PreviewCap')
    eq(second.inner, inner, 'T57 内层组件实例继续透传给 pi renderer')
    eq(created, 1, 'T57 内层只创建一次')
    eq(second.clip === null, false, 'T57 折叠态有裁剪函数')

    const expandedDef = def.renderCall(args, theme, makeContext({ args, expanded: true }))
    eq(expandedDef.clip, null, 'T58 展开态 clip 为 null')
    eq(expandedDef.render(80).length, 5, 'T58 展开态原样返回内层行')
  }

  /* ═════════════════════════════════════════════ 0.73.0：三态折叠（2 → 5 → 全部 → 2）与点击循环 */

  const makeTool = (toolName, args, base, result, options = {}) => {
    const def = resolvers[0](toolName, () => base)
    const component = new piIndex.ToolExecutionComponent(
      toolName,
      'tc-lane3-' + toolName + '-' + Math.random().toString(36).slice(2),
      args,
      { showImages: false, outputPad: 0 },
      { renderShell: options.renderShell ?? 'default', ...def },
      ui,
      process.cwd(),
    )
    component.markExecutionStarted()
    component.setArgsComplete()
    if (result) component.updateResult(result, false)
    return component
  }
  const nonEmptyRows = (component, width = 80) => nonEmpty(rowsOf(component, width))
  const rowIndexContaining = (component, needle) => {
    const lines = component.render(80)
    return lines.findIndex(line => plain(line).includes(needle))
  }
  const clickRow = (component, rowIndex, extra = {}) => {
    const rendered = component.render(80)
    return component.handleMouse({
      type: 'click',
      button: 'left',
      x: 3,
      y: rowIndex,
      width: 80,
      height: rendered.length,
      screenX: 3,
      screenY: rowIndex,
      ...extra,
    })
  }

  // C01/C02 stage 常量与纯函数
  {
    const state = {}
    eq(mod.previewStageOf(state), 0, 'C02 缺失 stage 归一为 0')
    eq(mod.previewStageOf({ [mod.PREVIEW_STAGE_KEY]: 9 }), 0, 'C02 非法 stage 归一为 0')
    eq(mod.advancePreviewStage(state), 1, 'C02 首次推进 0→1')
    eq(mod.advancePreviewStage(state), 2, 'C02 再次推进 1→2')
    eq(mod.advancePreviewStage(state), 0, 'C02 第三次推进 2→0')
    eq(mod.stagePreviewRows(0), 2, 'C01 stage0 预算 2 行')
    eq(mod.stagePreviewRows(1), 5, 'C01 stage1 预算 5 行')
    eq(mod.stagePreviewRows(2), Number.POSITIVE_INFINITY, 'C01 stage2 不裁剪')
    eq(mod.capShellCallRows(['$ a', 'b', 'c', 'd'], 80, 2, n => 'H' + n).join('|'), '$ a|b|H2', 'C13 调用续行裁剪：标题 + 1 行 + 提示')
    eq(mod.capShellCallRows(['$ a', 'b'], 80, 2, n => 'H' + n).join('|'), '$ a|b', 'C14 调用续行 ≤2 行原样')
    eq(mod.capShellCallRows(['$ a', 'b', 'c', 'd', 'e', 'f', 'g'], 80, 5, n => 'H' + n).join('|'), '$ a|b|c|d|e|H2', 'C13 stage1 调用：标题 + 4 行 + 提示')
    eq(mod.plainTextLineCount('a\nb\n\n'), 2, 'C20 文本行数剥除尾部空行')
    eq(mod.plainTextLineCount('   '), 0, 'C20 空白文本 0 行')
    const headerRows = ['edit x', '', '+1', '+2', '+3', '']
    eq(
      mod.capHeaderPreviewRows(headerRows, 80, 2, n => 'H' + n).join('|'),
      'edit x||+1|H2|',
      'C21 edit 标题 + 空行 + 1 行 diff + 提示（尾部留白保留）',
    )
    eq(
      mod.capHeaderPreviewRows(['edit x', '', '+1', '+2'], 80, 5, n => 'H' + n).join('|'),
      'edit x||+1|+2',
      'C21 edit 预览 ≤5 行原样',
    )
    eq(mod.capPlainRows(['x', 'y', 'z'], 80, 2, n => 'H' + n).join('|'), 'x|H2', 'C21 纯文本块裁剪')
  }

  // C03–C09 / C22 9 行 shell 三态 + 真组件点击循环 + 全局 ctrl+o
  {
    const component = makeTool(
      'bash',
      { command: 'echo hi' },
      baseRenderers.bash,
      { content: [{ type: 'text', text: NINE }], details: {}, isError: false },
    )
    const stage0 = nonEmptyRows(component)
    ok(stage0[0] === '$ echo hi', 'C03 真组件 stage0 调用行原样')
    eq(stage0.filter(row => row.includes('earlier lines') || row === '结论：需要修复（--apply）。').length, 2, 'C03 stage0 预览恰 2 行')
    ok(stage0.join('\n').includes('... (8 earlier lines,'), 'C03 stage0 提示 N=8')
    ok(stage0.includes('结论：需要修复（--apply）。') && !stage0.includes('行 1915 message/user 1 处 Clipboard_Screenshot.png'), 'C03 stage0 只留最后一行')

    const callRow = rowIndexContaining(component, '$ echo hi')
    const click1 = clickRow(component, callRow)
    ok(click1 && click1.handled, 'C06 左键点击调用行被组件消费')
    const stage1 = nonEmptyRows(component)
    ok(stage1.join('\n').includes('... (5 earlier lines,'), 'C04 stage1 提示 N=5')
    ok(stage1.includes('p6') && stage1.includes('p7') && stage1.includes('p8') && stage1.includes('结论：需要修复（--apply）。'), 'C04 stage1 保留最后 4 行')
    ok(!stage1.includes('p5'), 'C04 stage1 不显示更早一行')
    eq(stage1.filter(row => !row.startsWith('$ ') && !/^Took /.test(row)).length, 5, 'C04 stage1 预览区恰 5 个非空行')
    ok(!stage1.includes('行 1915 message/user 1 处 Clipboard_Screenshot.png'), 'C04 stage1 不显示更早中间行')

    const resultRow1 = rowIndexContaining(component, '结论：需要修复')
    ok(resultRow1 >= 0 && clickRow(component, resultRow1).handled, 'C07 点击结果行同样被消费')
    const stage2 = nonEmptyRows(component)
    ok(LINES_9.every(line => stage2.includes(line)), 'C05 stage2 显示全部 9 行')
    ok(!stage2.join('\n').includes('earlier lines'), 'C05 stage2 无折叠提示')
    ok(stage2.some(row => /Took \d+\.\d+s/.test(row)), 'C22 stage2 计时行保留')

    const callRow2 = rowIndexContaining(component, '$ echo hi')
    ok(clickRow(component, callRow2).handled, 'C06 第三次点击被消费')
    const back = nonEmptyRows(component)
    eq(back.length, stage0.length, 'C06 第四次点击后回到 stage0 行数')
    ok(back.join('\n').includes('... (8 earlier lines,') && back.includes('结论：需要修复（--apply）。'), 'C06 完整循环 0→1→2→0')

    // 右键 / move / press 不推进 stage
    const before = nonEmptyRows(component).join('\n')
    const rightResult = clickRow(component, callRow2, { button: 'right' })
    eq(rightResult, undefined, 'C08 右键 click 不被 PreviewCap 消费')
    ok(nonEmptyRows(component).join('\n') === before, 'C08 右键不改变 stage')
    component.handleMouse({ type: 'move', button: 'none', x: 3, y: callRow2, width: 80, height: component.render(80).length, screenX: 3, screenY: callRow2 })
    component.handleMouse({ type: 'press', button: 'left', x: 3, y: callRow2, width: 80, height: component.render(80).length, screenX: 3, screenY: callRow2 })
    ok(nonEmptyRows(component).join('\n') === before, 'C08 move / press 不改变 stage')
  }

  // C09 点击结果行也能进入循环（独立组件），全局 ctrl+o 仍展开全部且点击收起回 stage0
  {
    const component = makeTool(
      'bash',
      { command: 'echo hi' },
      baseRenderers.bash,
      { content: [{ type: 'text', text: NINE }], details: {}, isError: false },
    )
    const resultRow = rowIndexContaining(component, '结论：需要修复')
    ok(resultRow > 0 && clickRow(component, resultRow).handled, 'C07 点击结果区单独生效')
    ok(nonEmptyRows(component).join('\n').includes('... (5 earlier lines,'), 'C07 结果区点击推到 stage1')

    component.setExpanded(true)
    const full = nonEmptyRows(component)
    ok(LINES_9.every(line => full.includes(line)), 'C09 ctrl+o 展开全部 9 行')
    const expandedCallRow = rowIndexContaining(component, '$ echo hi')
    const collapse = clickRow(component, expandedCallRow)
    ok(collapse && collapse.handled, 'C09 全局展开态点击由 pi 默认回调消费（收起）')
    const collapsed = nonEmptyRows(component)
    eq(component.expanded, false, 'C09 点击后 pi expanded 变回 false')
    ok(collapsed.join('\n').includes('... (8 earlier lines,'), 'C09 收起回到初始 stage0 两行')
  }

  // C10–C12 3 行 / 2 行 / 1 行 / 空输出与窄宽度
  {
    const three = makeTool('bash', { command: 'echo 1' }, baseRenderers.bash, {
      content: [{ type: 'text', text: 'a\nb\nc' }], details: {}, isError: false,
    })
    ok(nonEmptyRows(three).join('\n').includes('... (2 earlier lines,'), 'C10 3 行 stage0 提示 N=2')
    clickRow(three, rowIndexContaining(three, '$ echo 1'))
    eq(nonEmptyRows(three).filter(row => ['a', 'b', 'c'].includes(row)).length, 3, 'C10 3 行 stage1 全部出现')
    ok(!nonEmptyRows(three).join('\n').includes('earlier lines'), 'C10 3 行 stage1 无提示')
    clickRow(three, rowIndexContaining(three, '$ echo 1'))
    ok(!nonEmptyRows(three).join('\n').includes('earlier lines'), 'C10 3 行 stage2 仍无提示')

    for (const text of ['a\nb', 'only']) {
      const small = makeTool('bash', { command: 'echo s' }, baseRenderers.bash, {
        content: [{ type: 'text', text }], details: {}, isError: false,
      })
      const rows = nonEmptyRows(small)
      ok(rows.some(row => row === 'a' || row === 'b' || row === 'only'), 'C11 小输出保留内容')
      ok(!rows.join('\n').includes('earlier lines'), 'C11 ' + JSON.stringify(text) + ' 无提示')
    }
    const empty = makeTool('bash', { command: 'echo e' }, baseRenderers.bash, {
      content: [], details: {}, isError: false,
    })
    ok(!nonEmptyRows(empty).join('\n').includes('earlier lines'), 'C11 空输出无提示不抛')
    clickRow(empty, rowIndexContaining(empty, '$ echo e'))
    ok(!nonEmptyRows(empty).join('\n').includes('earlier lines'), 'C11 空输出点击也无提示不抛')

    const narrow = makeTool('bash', { command: 'echo n' }, baseRenderers.bash, {
      content: [{ type: 'text', text: 'x'.repeat(100) + '\ny'.repeat(100) + '\nz'.repeat(100) }], details: {}, isError: false,
    })
    const narrow0 = nonEmptyRows(narrow, 20).filter(row => !row.startsWith('$ ') && !/^Took /.test(row))
    ok(narrow0.length <= 2 && narrow0.some(row => row.includes('earlier')), 'C12 窄宽度 stage0 ≤2 行')
    clickRow(narrow, rowIndexContaining(narrow, '$ echo n'))
    const narrow1 = nonEmptyRows(narrow, 20).filter(row => !row.startsWith('$ ') && !/^Took /.test(row))
    ok(narrow1.length <= 5 && narrow1.some(row => row.includes('earlier')), 'C12 窄宽度 stage1 ≤5 行（提示按宽度截断）')
    clickRow(narrow, rowIndexContaining(narrow, '$ echo n'))
    const narrow2 = nonEmptyRows(narrow, 20).filter(row => !row.startsWith('$ ') && !/^Took /.test(row))
    ok(narrow2.length > 5 && !narrow2.join('\n').includes('earlier lines'), 'C12 窄宽度 stage2 显示全部视觉行')
  }

  // C13/C14 多行 bash 调用块三态
  {
    const command = ['node -e "', ...Array.from({ length: 8 }, (_, i) => 'line' + (i + 1)), '"'].join('\n')
    const component = makeTool('bash', { command }, baseRenderers.bash, {
      content: [{ type: 'text', text: 'ok' }], details: {}, isError: false,
    })
    const stage0 = nonEmptyRows(component)
    ok(stage0[0] === '$ node -e "', 'C13 调用块 stage0 保留标题行')
    ok(stage0.includes('line1'), 'C13 stage0 保留第 1 条续行')
    ok(stage0.join('\n').includes('... (8 more lines,'), 'C13 stage0 提示 N=8（9 条续行保留 1 条）')
    ok(!stage0.includes('line3'), 'C13 stage0 隐藏更后面的命令续行')
    clickRow(component, rowIndexContaining(component, '$ node -e "'))
    const stage1 = nonEmptyRows(component)
    ok(stage1.includes('line4') && !stage1.includes('line5'), 'C13 stage1 保留前 4 条续行')
    ok(stage1.join('\n').includes('... (5 more lines,'), 'C13 stage1 提示 N=5')
    clickRow(component, rowIndexContaining(component, '$ node -e "'))
    const stage2 = nonEmptyRows(component)
    ok(Array.from({ length: 8 }, (_, i) => 'line' + (i + 1)).every(line => stage2.includes(line)), 'C13 stage2 全部命令续行出现')
    ok(!stage2.join('\n').includes('more lines'), 'C13 stage2 无提示')

    const single = makeTool('bash', { command: 'echo hi' }, baseRenderers.bash, {
      content: [{ type: 'text', text: 'ok' }], details: {}, isError: false,
    })
    const callRows = nonEmptyRows(single).filter(row => row.startsWith('$ '))
    eq(callRows.length, 1, 'C14 单行调用块 1 行')
    ok(!nonEmptyRows(single).join('\n').includes('more lines'), 'C14 单行调用无提示')
  }

  // C15/C16 write 三态
  {
    const WRITE30 = Array.from({ length: 30 }, (_, i) => 'line ' + (i + 1))
    const content = ['#!/usr/bin/env node', ...WRITE30.slice(1)].join('\n')
    const component = makeTool('write', { path: 'demo.mjs', content }, baseRenderers.write, {
      content: [{ type: 'text', text: 'Wrote 30 lines' }], details: {}, isError: false,
    })
    const stage0 = nonEmptyRows(component)
    eq(stage0[0], 'write demo.mjs', 'C15 write stage0 调用行')
    eq(stage0[1], '#!/usr/bin/env node', 'C15 write stage0 首行')
    ok(stage0[2].includes('... (29 more lines, 30 total,'), 'C15 write stage0 提示 N=29 T=30')
    clickRow(component, rowIndexContaining(component, 'write demo.mjs'))
    const stage1 = nonEmptyRows(component)
    ok(stage1.includes('line 4') && !stage1.includes('line 6'), 'C15 write stage1 保留前 4 行')
    ok(stage1.some(row => row.includes('... (26 more lines, 30 total,')), 'C15 write stage1 提示 N=26 T=30')
    clickRow(component, rowIndexContaining(component, 'write demo.mjs'))
    const stage2 = nonEmptyRows(component)
    ok(['#!/usr/bin/env node', ...WRITE30.slice(1)].every(line => stage2.includes(line)), 'C15 write stage2 全部 30 行')
    ok(!stage2.join('\n').includes('more lines'), 'C15 write stage2 无提示')

    const two = makeTool('write', { path: 'two.mjs', content: 'first\nsecond' }, baseRenderers.write, {
      content: [{ type: 'text', text: 'ok' }], details: {}, isError: false,
    })
    eq(nonEmptyRows(two).join('|'), 'write two.mjs|first|second', 'C16 write 2 行 stage0 原样')
    const three = makeTool('write', { path: 'three.mjs', content: 'a\nb\nc' }, baseRenderers.write, {
      content: [{ type: 'text', text: 'ok' }], details: {}, isError: false,
    })
    ok(nonEmptyRows(three).some(row => row.includes('... (2 more lines, 3 total,')), 'C16 write 3 行 stage0 提示 N=2')
    clickRow(three, rowIndexContaining(three, 'write three.mjs'))
    ok(['write three.mjs', 'a', 'b', 'c'].every(row => nonEmptyRows(three).includes(row)), 'C16 write 3 行 stage1 全出现')
  }

  // C17–C19 grep / find / ls 三态与告警
  {
    const grep = makeTool('grep', { pattern: 'hit', path: 'src' }, baseRenderers.grep, {
      content: [{ type: 'text', text: GREP_LINES.join('\n') }], details: { matchLimitReached: 50 }, isError: false,
    })
    const g0 = nonEmptyRows(grep)
    ok(g0.some(row => row.includes('... (19 more lines,')), 'C17 grep stage0 提示 N=19')
    ok(g0.includes('[Truncated: 50 matches limit]'), 'C19 grep stage0 告警保留')
    clickRow(grep, rowIndexContaining(grep, 'grep /hit/ in src'))
    const g1 = nonEmptyRows(grep)
    eq(g1.filter(row => row.startsWith('src/file')).length, 4, 'C17 grep stage1 保留前 4 行')
    ok(g1.some(row => row.includes('... (16 more lines,')), 'C17 grep stage1 提示 N=16')
    ok(g1.includes('[Truncated: 50 matches limit]'), 'C19 grep stage1 告警保留')
    clickRow(grep, rowIndexContaining(grep, 'grep /hit/ in src'))
    const g2 = nonEmptyRows(grep)
    eq(g2.filter(row => row.startsWith('src/file')).length, 20, 'C17 grep stage2 全部 20 行')
    ok(g2.includes('[Truncated: 50 matches limit]'), 'C19 grep stage2 告警保留')

    const find = makeTool('find', { pattern: '*.ts', path: '.' }, baseRenderers.find, {
      content: [{ type: 'text', text: Array.from({ length: 9 }, (_, i) => 'dir/file' + i + '.ts').join('\n') }], details: {}, isError: false,
    })
    ok(nonEmptyRows(find).some(row => row.includes('... (8 more lines,')), 'C18 find stage0 提示 N=8')
    clickRow(find, rowIndexContaining(find, 'find '))
    ok(nonEmptyRows(find).some(row => row.includes('... (5 more lines,')) && nonEmptyRows(find).filter(row => row.startsWith('dir/file')).length === 4, 'C18 find stage1 前 4 行 + N=5')
    clickRow(find, rowIndexContaining(find, 'find '))
    eq(nonEmptyRows(find).filter(row => row.startsWith('dir/file')).length, 9, 'C18 find stage2 全部 9 行')

    const ls = makeTool('ls', { path: '.' }, baseRenderers.ls, {
      content: [{ type: 'text', text: Array.from({ length: 7 }, (_, i) => 'f' + i + '.txt').join('\n') }], details: {}, isError: false,
    })
    ok(nonEmptyRows(ls).some(row => row.includes('... (6 more lines,')), 'C18 ls stage0 提示 N=6')
    clickRow(ls, rowIndexContaining(ls, 'ls '))
    ok(nonEmptyRows(ls).filter(row => row.startsWith('f') && row.endsWith('.txt')).length === 4, 'C18 ls stage1 前 4 行')
    clickRow(ls, rowIndexContaining(ls, 'ls '))
    eq(nonEmptyRows(ls).filter(row => row.startsWith('f') && row.endsWith('.txt')).length, 7, 'C18 ls stage2 全部 7 行')
  }

  // C20 read 三态（真 read renderer，临时文件内容 20 行）
  {
    const tmp = tempDir('superpi-read-')
    const filePath = path.join(tmp, 'big.txt')
    const readLines = Array.from({ length: 20 }, (_, i) => 'line ' + (i + 1))
    fs.writeFileSync(filePath, readLines.join('\n') + '\n', 'utf8')
    const component = makeTool('read', { path: filePath }, baseRenderers.read, {
      content: [{ type: 'text', text: readLines.join('\n') }], details: {}, isError: false,
    })
    const r0 = nonEmptyRows(component)
    eq(r0.length, 1, 'C20 read stage0 只有标题行')
    ok(r0[0].startsWith('read '), 'C20 read stage0 保留调用标题行')
    clickRow(component, rowIndexContaining(component, 'read '))
    const r1 = nonEmptyRows(component)
    eq(r1.filter(row => /^line \d+$/.test(row)).length, 4, 'C20 read stage1 保留前 4 行')
    ok(r1.some(row => row.includes('... (16 more lines,')), 'C20 read stage1 提示 N=16')
    clickRow(component, rowIndexContaining(component, 'read '))
    const r2 = nonEmptyRows(component)
    eq(r2.filter(row => /^line \d+$/.test(row)).length, 20, 'C20 read stage2 全部 20 行')
    ok(!r2.join('\n').includes('more lines'), 'C20 read stage2 无提示')
  }

  // C21 edit 包装（假内层行，验证标题/空行/diff 三态与点击）
  {
    const diffLines = Array.from({ length: 8 }, (_, i) => '+line ' + (i + 1))
    const fakeEditBase = {
      renderCall: (args, theme, ctx) => new piTui.Text(['edit demo.ts', '', ...diffLines].join('\n'), 0, 0),
      renderResult: () => new piTui.Container(),
    }
    const component = makeTool('edit', { path: 'demo.ts' }, fakeEditBase, undefined, { renderShell: 'self' })
    component.updateResult({ content: [], details: {}, isError: false }, false)
    const e0 = nonEmptyRows(component)
    ok(e0[0] === 'edit demo.ts' && e0[1] === '+line 1', 'C21 edit stage0 标题 + 首行 diff')
    ok(e0.some(row => row.includes('... (7 more lines,')), 'C21 edit stage0 提示 N=7')
    ok(clickRow(component, rowIndexContaining(component, 'edit demo.ts')).handled, 'C21 edit 点击被消费')
    const e1 = nonEmptyRows(component)
    eq(e1.filter(row => row.startsWith('+line')).length, 4, 'C21 edit stage1 前 4 行 diff')
    ok(e1.some(row => row.includes('... (4 more lines,')), 'C21 edit stage1 提示 N=4')
    clickRow(component, rowIndexContaining(component, 'edit demo.ts'))
    const e2 = nonEmptyRows(component)
    eq(e2.filter(row => row.startsWith('+line')).length, 8, 'C21 edit stage2 全部 diff 行')
    ok(!e2.join('\n').includes('more lines'), 'C21 edit stage2 无提示')
  }

  // C23 窄宽度 stage1 提示不折成两行；C24 PreviewCap 点击调用 invalidate
  {
    const { component } = renderResult(NINE, { context: { state: { [mod.PREVIEW_STAGE_KEY]: 1 } } })
    const narrowRows = nonEmpty(rowsOf(component, 20))
    eq(narrowRows.length, 5, 'C23 窄宽度 stage1 仍 5 个非空行')
    let invalidated = 0
    let clicks = []
    const cap = new mod.PreviewCap({
      render: () => ['row'],
      invalidate() { invalidated += 1 },
    })
    cap.cycle = () => { clicks.push('cycle') }
    const handled = cap.handleMouse({ type: 'click', button: 'left' })
    eq(handled?.handled, true, 'C24 PreviewCap 左键 click 返回 handled')
    eq(clicks.length, 1, 'C24 左键 click 触发 cycle')
    eq(cap.handleMouse({ type: 'click', button: 'right' }), undefined, 'C24 右键 click 不触发 cycle')
    eq(clicks.length, 1, 'C24 右键不推进')
    cap.cycle = null
    eq(cap.handleMouse({ type: 'click', button: 'left' }), undefined, 'C24 cycle 为 null 时点击穿透')
    void invalidated
  }

  /* ═════════════════════════════════════════════ 装载与登记 */

  // T42 pi 真扩展加载器：临时 agentDir 装齐后零错误，新扩展带 toolRenderers
  {
    const agentDir = path.join(tempDir('superpi-chrome-agent-'), 'agent')
    syncExtensionFiles(root, path.join(agentDir, 'extensions'))
    const loaderPath = path.join(pi.packageDir, 'dist', 'core', 'extensions', 'loader.js')
    const loader = await import(pathToFileURL(loaderPath).href)
    const loaded = await loader.discoverAndLoadExtensions([], root, agentDir, undefined, loader.createExtensionRuntime())
    eq((loaded.errors ?? []).length, 0, 'T42 临时 agentDir 全部扩展零加载错误')
    const found = (loaded.extensions ?? []).find(entry => String(entry.path).includes('superpi-tui-output.ts'))
    ok(Boolean(found), 'T42 pi 加载器发现 superpi-tui-output.ts')
    ok(!found.error, 'T42 superpi-tui-output 加载无错误')
    ok(Array.isArray(found.toolRenderers) && found.toolRenderers.length >= 1, 'T42 新扩展在 pi 侧挂上 toolRenderers')
  }

  // T43 SELF_FILES 登记
  {
    const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    ok(indexSource.includes("{ rel: 'extensions/superpi-tui-output.ts', runtime: false }"), 'T43 SELF_FILES 登记 tui-output')
    ok(/rel: 'src\/superpi-cli\.mjs', runtime: false/.test(indexSource), 'T10 SELF_FILES 含 superpi-cli.mjs')
  }

  // T44 门禁登记
  {
    const inventory = JSON.parse(fs.readFileSync(path.join(root, 'test', 'gate-inventory.json'), 'utf8'))
    ok(Number.isSafeInteger(inventory['tui-chrome']) && inventory['tui-chrome'] >= 1, 'T44 gate-inventory 登记 tui-chrome 下限')
    const runner = fs.readFileSync(path.join(root, 'test', 'gate-inventory.mjs'), 'utf8')
    ok(runner.includes("'tui-chrome'"), 'T44 SUITE_GATES 包含 tui-chrome')
  }

  console.log(`PASS (${checks} checks)`)
} finally {
  for (const dir of tempDirs.reverse()) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* 清理失败不影响结论 */
    }
  }
}

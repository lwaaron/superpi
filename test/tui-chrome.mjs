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
  eq(mod.MAX_SHELL_PREVIEW_ROWS, 2, 'T12 MAX_SHELL_PREVIEW_ROWS = 2')
  ok(typeof mod.shellTextOutput === 'function' && typeof mod.stripTruncationFooter === 'function', 'T12 导出文本提取辅助')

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
    eq(bash.renderCall, base.renderCall, 'T15 bash 保留 pi 的 renderCall')
    eq(bash.renderResult, mod.renderShellResult, 'T15 bash 替换 renderResult')
    eq(nextCalls, 1, 'T19 next 只调一次')

    const ps = resolver('powershell', () => base)
    eq(ps.renderResult, mod.renderShellResult, 'T16 powershell 同样替换 renderResult')
    eq(ps.renderCall, base.renderCall, 'T16 powershell 保留 renderCall')

    for (const name of ['read', 'write', 'edit', 'grep', 'find', 'ls', 'mcp__srv__tool', 'unknown_tool']) {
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

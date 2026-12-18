/**
 * SuperPi 身份注入门禁（0.73.0）：
 *   ① `extensions/superpi-identity.ts` 可被 jiti 加载（与 pi 同 alias）
 *   ② `before_agent_start` 只写 `systemPromptOptions.sections.superpi_identity`，不返回 systemPrompt
 *   ③ 文案明确「对外身份是 SuperPi、禁止自称 pi」，并解释内部 pi 引用
 *   ④ 身份扩展非 TUI-only（RPC 子进程也加载），在 EXTENSION_FILES 中排在规则扩展之后
 *   ⑤ pi 真扩展加载器零错误；pi 系统提示 assembler 把身份段排在规则段之后
 *
 * 跑法：node test/tui-identity.mjs
 * 依赖判据统一走 test/preflight.mjs（缺 pi / jiti 直接失败，不 SKIP）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

const pi = requireRuntime()
ok(Boolean(pi.cliPath && pi.packageDir), 'preflight: pi 运行时信息完整')
const piEntry = path.join(pi.packageDir, 'dist', 'index.js')
const piTuiEntry = path.join(pi.packageDir, '..', 'pi-tui', 'dist', 'index.js')
const jitiPath = requireJiti(pi)
const { createJiti } = await import(pathToFileURL(jitiPath).href)

const extensionFile = path.join(root, 'extensions', 'superpi-identity.ts')
const identitySource = fs.readFileSync(extensionFile, 'utf8')
const jiti = createJiti(extensionFile, {
  interopDefault: true,
  moduleCache: false,
  alias: {
    '@earendil-works/pi-coding-agent': piEntry,
    '@earendil-works/pi-tui': piTuiEntry,
  },
})
const mod = await jiti.import(extensionFile)

const tempDirs = []
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

try {
  /* ═════════════════════════════════════════════ 导出与文案 */

  ok(typeof mod.default === 'function', 'I01 默认导出扩展工厂函数')
  eq(mod.IDENTITY_SECTION_NAME, 'superpi_identity', 'I01 导出 IDENTITY_SECTION_NAME')
  ok(typeof mod.IDENTITY_GUIDANCE === 'string' && mod.IDENTITY_GUIDANCE.length > 0, 'I01 导出 IDENTITY_GUIDANCE 文案')
  ok(typeof mod.applyIdentityToOptions === 'function', 'I01 导出 applyIdentityToOptions')

  ok(/^[a-z][a-z0-9_-]*$/.test(mod.IDENTITY_SECTION_NAME), 'I02 section 名符合 pi 的 SYSTEM_PROMPT_SECTION_NAME')
  ok(mod.IDENTITY_SECTION_NAME !== 'preamble', 'I02 section 名不是保留的 preamble')

  ok(mod.IDENTITY_GUIDANCE.includes('SuperPi'), 'I03 文案明确对外身份是 SuperPi')
  ok(/不是 Pi/.test(mod.IDENTITY_GUIDANCE), 'I03 文案明确不是 Pi')
  ok(mod.IDENTITY_GUIDANCE.includes('禁止自称 pi、Pi、pi coding agent'), 'I03 文案禁止以 pi / pi coding agent 自称')
  ok(mod.IDENTITY_GUIDANCE.includes('你是谁') && mod.IDENTITY_GUIDANCE.includes('你是什么产品'), 'I03 覆盖身份类问题')
  ok(mod.IDENTITY_GUIDANCE.includes('running inside pi'), 'I04 解释 preamble 的 running inside pi 只是内部运行时名')
  ok(mod.IDENTITY_GUIDANCE.includes('.pi'), 'I04 解释配置目录 .pi 不改变对外身份')

  /* ═════════════════════════════════════════════ 事件注入 */

  const handlers = new Map()
  let registered = 0
  mod.default({
    on(name, fn) {
      registered += 1
      handlers.set(name, fn)
    },
  })
  eq(registered, 1, 'I05 工厂只注册 1 个事件处理器')
  ok(typeof handlers.get('before_agent_start') === 'function', 'I05 注册 before_agent_start')

  const event = { systemPromptOptions: { sections: {} } }
  const result = handlers.get('before_agent_start')(event)
  eq(event.systemPromptOptions.sections[mod.IDENTITY_SECTION_NAME], mod.IDENTITY_GUIDANCE, 'I05 身份段写入 sections')
  ok(result === undefined || (result && typeof result === 'object' && !('systemPrompt' in result)), 'I06 不返回 systemPrompt（避免整份重放缓存 miss）')

  const first = event.systemPromptOptions.sections[mod.IDENTITY_SECTION_NAME]
  handlers.get('before_agent_start')(event)
  eq(event.systemPromptOptions.sections[mod.IDENTITY_SECTION_NAME], first, 'I07 连续两轮幂等（同一段文本）')
  eq(Object.keys(event.systemPromptOptions.sections).length, 1, 'I07 不重复追加键')

  {
    const noOptions = handlers.get('before_agent_start')({})
    ok(noOptions === undefined, 'I08 事件缺 systemPromptOptions 时不抛、不返回 systemPrompt')
    const badSections = { systemPromptOptions: { sections: 'broken' } }
    handlers.get('before_agent_start')(badSections)
    eq(badSections.systemPromptOptions.sections[mod.IDENTITY_SECTION_NAME], mod.IDENTITY_GUIDANCE, 'I08 sections 为坏类型时补建对象')
    const noSections = { systemPromptOptions: {} }
    handlers.get('before_agent_start')(noSections)
    eq(noSections.systemPromptOptions.sections[mod.IDENTITY_SECTION_NAME], mod.IDENTITY_GUIDANCE, 'I08 缺 sections 时补建')
  }

  {
    let threw = false
    try {
      mod.default({})
      mod.default(null)
      mod.default({ on: 'not-a-function' })
    } catch {
      threw = true
    }
    ok(!threw, 'I09 空 pi / 无 on 不抛')
  }

  /* ═════════════════════════════════════════════ 与规则扩展共存、位置最末 */

  {
    const rulesFile = path.join(root, 'extensions', 'superpi-rules.ts')
    const rulesJiti = createJiti(rulesFile, {
      interopDefault: true,
      moduleCache: false,
      alias: {
        '@earendil-works/pi-coding-agent': piEntry,
        '@earendil-works/pi-tui': piTuiEntry,
      },
    })
    const rulesMod = await rulesJiti.import(rulesFile)
    const options = { sections: {} }
    rulesMod.applyRulesToOptions(options, '规则正文')
    mod.applyIdentityToOptions(options)
    eq(Object.keys(options.sections).join(','), 'user_defined_rules,superpi_identity', 'I14 规则段与身份段共存且身份段在最后')
  }

  {
    const systemPromptModule = await import(
      pathToFileURL(path.join(pi.packageDir, 'dist', 'core', 'system-prompt.js')).href
    )
    const sections = systemPromptModule.buildSystemPromptSections({
      cwd: root,
      sections: {
        user_defined_rules: '规则正文',
        superpi_identity: mod.IDENTITY_GUIDANCE,
      },
      selectedTools: ['bash'],
    })
    ok(typeof sections.superpi_identity === 'string', 'I15 pi assembler 接受 superpi_identity section')
    ok(sections.superpi_identity.includes('<superpi_identity>') && sections.superpi_identity.includes('</superpi_identity>'), 'I15 合成结果带同名标签（只包一次）')
    eq((sections.superpi_identity.match(/<superpi_identity>/g) ?? []).length, 1, 'I15 不重复嵌套标签')
    const promptText = Object.values(sections).join('\n')
    ok(promptText.indexOf('<superpi_identity>') > promptText.indexOf('<user_defined_rules>'), 'I15 身份段排在规则段之后（提示更靠末尾）')
  }

  /* ═════════════════════════════════════════════ 安装与加载 */

  {
    const { EXTENSION_FILES, rpcExtensionArgs } = await import('../src/runtime-extensions.mjs')
    const identityEntry = EXTENSION_FILES.find(file => file.name === 'superpi-identity.ts')
    ok(Boolean(identityEntry), 'I10 EXTENSION_FILES 登记 superpi-identity.ts')
    ok(identityEntry && identityEntry.tuiOnly !== true, 'I10 身份扩展非 TUI-only（RPC 与 TUI 共用）')
    const rulesIndex = EXTENSION_FILES.findIndex(file => file.name === 'superpi-rules.ts')
    const identityIndex = EXTENSION_FILES.findIndex(file => file.name === 'superpi-identity.ts')
    ok(rulesIndex >= 0 && identityIndex > rulesIndex, 'I14 安装顺序：身份扩展排在规则扩展之后')
    const agentDir = tempDir('superpi-identity-rpc-')
    const args = rpcExtensionArgs(root, agentDir)
    const paths = args.filter((_, index) => index % 2 === 1)
    ok(paths.some(target => target.endsWith('superpi-identity.ts')), 'I10 RPC --extension 列表包含 superpi-identity.ts')
    ok(!paths.some(target => target.endsWith('superpi-tui-output.ts')), 'I10 RPC 列表仍不含 tui-output')
  }

  {
    const indexSource = fs.readFileSync(path.join(root, 'index.js'), 'utf8')
    ok(indexSource.includes("{ rel: 'extensions/superpi-identity.ts', runtime: false }"), 'I11 SELF_FILES 登记 superpi-identity.ts')
  }

  {
    const agentDir = path.join(tempDir('superpi-identity-agent-'), 'agent')
    const { syncExtensionFiles } = await import('../src/runtime-extensions.mjs')
    syncExtensionFiles(root, path.join(agentDir, 'extensions'))
    const loaderPath = path.join(pi.packageDir, 'dist', 'core', 'extensions', 'loader.js')
    const loader = await import(pathToFileURL(loaderPath).href)
    const loaded = await loader.discoverAndLoadExtensions([], root, agentDir, undefined, loader.createExtensionRuntime())
    eq((loaded.errors ?? []).length, 0, 'I12 临时 agentDir 全部扩展零加载错误')
    const found = (loaded.extensions ?? []).find(entry => String(entry.path).includes('superpi-identity.ts'))
    ok(Boolean(found), 'I12 pi 加载器发现 superpi-identity.ts')
    ok(!found.error, 'I12 superpi-identity 加载无错误')
  }

  {
    const imports = Array.from(identitySource.matchAll(/from\s+'([^']+)'/g)).map(match => match[1])
    eq(imports.join(','), './superpi-brand.mjs', 'I13 只依赖同目录品牌模块')
    const code = identitySource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    ok(!/node_modules|\/dist\/|@earendil-works/.test(code), 'I13 代码无内部路径/第三方依赖')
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

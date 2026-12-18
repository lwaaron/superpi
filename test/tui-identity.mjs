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
  ok(mod.IDENTITY_GUIDANCE.includes('pi --...') && mod.IDENTITY_GUIDANCE.includes('pi CLI'), 'I04 禁止把 pi 当产品名（命令示例/CLI 称呼）')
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
  eq(registered, 2, 'I05 工厂注册 before_agent_start 与 before_provider_request 两个处理器')
  ok(typeof handlers.get('before_agent_start') === 'function', 'I05 注册 before_agent_start')
  ok(typeof handlers.get('before_provider_request') === 'function', 'I05 注册 before_provider_request')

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

  /* ═════════════════════════════════════════════ 0.75.0 品牌短语出口替换 */

  {
    ok(
      Array.isArray(mod.PROMPT_BRAND_REPLACEMENTS) && mod.PROMPT_BRAND_REPLACEMENTS.length >= 3,
      'I16 导出 PROMPT_BRAND_REPLACEMENTS',
    )
    ok(typeof mod.rewritePromptBrandText === 'function', 'I16 导出 rewritePromptBrandText')
    ok(typeof mod.rewriteProviderPayloadBrand === 'function', 'I16 导出 rewriteProviderPayloadBrand')
  }

  const PI_PREAMBLE =
    'You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.'
  const PI_DOCS =
    'Pi documentation (read only when the user asks about the harness itself, its SDK, extensions, themes, skills, or TUI):\n' +
    '- Main documentation: D:/x/README.md\n' +
    '- When reading pi docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory'
  const BRANDED_SYSTEM_TEXT = PI_PREAMBLE + '\n\n' + PI_DOCS
  const assertBranded = (text, label) => {
    ok(
      text.includes('running inside SuperPi, a coding agent harness') &&
        text.includes('SuperPi documentation (read only when the user asks about the harness itself') &&
        text.includes('When reading SuperPi docs or examples,'),
      label + ' 已替换为 SuperPi',
    )
    ok(
      !text.includes('running inside pi,') &&
        !/(^|[^A-Za-z])Pi documentation/.test(text) &&
        !text.includes('When reading pi docs'),
      label + ' 旧品牌短语已消失',
    )
  }

  {
    const rewritten = mod.rewritePromptBrandText(BRANDED_SYSTEM_TEXT)
    assertBranded(rewritten, 'I17 文本替换')
    eq(mod.rewritePromptBrandText(rewritten), rewritten, 'I17 幂等')
    eq(mod.rewritePromptBrandText(''), '', 'I17 空串原样')
    eq(mod.rewritePromptBrandText('no brand here'), 'no brand here', 'I17 无关文本原样')
    eq(mod.rewritePromptBrandText(null), null, 'I17 非字符串原样')
  }

  {
    const systemPromptModule = await import(
      pathToFileURL(path.join(pi.packageDir, 'dist', 'core', 'system-prompt.js')).href
    )
    const sections = systemPromptModule.buildSystemPromptSections({
      cwd: root,
      sections: { superpi_identity: mod.IDENTITY_GUIDANCE },
      selectedTools: ['bash', 'read'],
      toolSnippets: { bash: 'Run shell commands', read: 'Read files' },
      promptGuidelines: ['rule one'],
    })
    const rewritten = mod.rewritePromptBrandText(Object.values(sections).join('\n'))
    ok(
      !rewritten.includes('running inside pi,') &&
        !/(^|[^A-Za-z])Pi documentation/.test(rewritten) &&
        !rewritten.includes('When reading pi docs'),
      'I18 整份系统提示无旧品牌短语',
    )
    ok(
      rewritten.includes('running inside SuperPi') && rewritten.includes('SuperPi documentation') && rewritten.includes('When reading SuperPi docs'),
      'I18 整份系统提示换成 SuperPi',
    )
    ok(
      rewritten.includes('<tools>') && rewritten.includes('<rules>') && rewritten.includes('<docs>'),
      'I18 结构化分段仍在（未丢 tools/rules/docs）',
    )
  }

  {
    const payload = {
      model: 'm',
      messages: [
        { role: 'system', content: BRANDED_SYSTEM_TEXT },
        { role: 'developer', content: BRANDED_SYSTEM_TEXT },
        { role: 'user', content: '请说明 running inside pi 这句' },
        { role: 'assistant', content: 'pi CLI 是上游' },
        { role: 'tool', content: 'Pi documentation' },
      ],
    }
    const out = mod.rewriteProviderPayloadBrand(payload)
    ok(out !== undefined && out !== payload, 'I19 OpenAI 兼容载荷命中返回新对象')
    assertBranded(out.messages[0].content, 'I19 system')
    assertBranded(out.messages[1].content, 'I19 developer')
    eq(out.messages[2].content, payload.messages[2].content, 'I19 user 内容原样')
    eq(out.messages[3].content, payload.messages[3].content, 'I19 assistant 内容原样')
    eq(out.messages[4].content, payload.messages[4].content, 'I19 tool 内容原样')
    ok(payload.messages[0].content.startsWith('You are a coding assistant running inside pi,'), 'I19 原载荷未被原地改写')
    eq(mod.rewriteProviderPayloadBrand(out), undefined, 'I19 二次调用幂等（无命中返回 undefined）')
  }

  {
    const payload = {
      model: 'm',
      input: [
        { role: 'developer', content: [{ type: 'input_text', text: BRANDED_SYSTEM_TEXT }] },
        { role: 'system', content: [{ type: 'input_text', text: 'When reading pi docs or examples, ok' }] },
        { role: 'user', content: [{ type: 'input_text', text: 'Pi documentation in user' }] },
      ],
    }
    const out = mod.rewriteProviderPayloadBrand(payload)
    assertBranded(out.input[0].content[0].text, 'I20 Responses developer 块')
    eq(out.input[1].content[0].text, 'When reading SuperPi docs or examples, ok', 'I20 Responses system 块')
    eq(out.input[2].content[0].text, payload.input[2].content[0].text, 'I20 Responses user 块原样')
    ok(payload.input[0].content[0].text.includes('running inside pi,'), 'I20 原载荷未变')
  }

  {
    const payload = {
      model: 'claude',
      system: [{ type: 'text', text: BRANDED_SYSTEM_TEXT }],
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'When reading pi docs or examples, ok' }] },
        { role: 'user', content: [{ type: 'text', text: 'Pi documentation' }] },
      ],
    }
    const out = mod.rewriteProviderPayloadBrand(payload)
    assertBranded(out.system[0].text, 'I21 Anthropic system 块')
    eq(out.messages[0].content[0].text, 'When reading SuperPi docs or examples, ok', 'I21 Anthropic messages role=system')
    eq(out.messages[1].content[0].text, 'Pi documentation', 'I21 Anthropic user 块原样')
  }

  {
    const payload = { model: 'bedrock', system: [{ text: BRANDED_SYSTEM_TEXT }], messages: [] }
    const out = mod.rewriteProviderPayloadBrand(payload)
    assertBranded(out.system[0].text, 'I21 Bedrock system 块')
  }

  {
    const google = { model: 'gemini', contents: [], config: { systemInstruction: BRANDED_SYSTEM_TEXT } }
    const outGoogle = mod.rewriteProviderPayloadBrand(google)
    assertBranded(outGoogle.config.systemInstruction, 'I22 Google config.systemInstruction')
    const googleTop = { model: 'gemini', systemInstruction: BRANDED_SYSTEM_TEXT, contents: [] }
    assertBranded(mod.rewriteProviderPayloadBrand(googleTop).systemInstruction, 'I22 Google 顶层 systemInstruction')
    const mistral = {
      model: 'm',
      messages: [
        { role: 'system', content: BRANDED_SYSTEM_TEXT },
        { role: 'user', content: 'pi' },
      ],
    }
    const outMistral = mod.rewriteProviderPayloadBrand(mistral)
    assertBranded(outMistral.messages[0].content, 'I22 Mistral system')
    eq(outMistral.messages[1].content, 'pi', 'I22 Mistral user 原样')
    const piMessages = {
      model: 'm',
      context: {
        messages: [
          { role: 'system', content: BRANDED_SYSTEM_TEXT },
          { role: 'user', content: 'pi' },
        ],
      },
    }
    const outPi = mod.rewriteProviderPayloadBrand(piMessages)
    assertBranded(outPi.context.messages[0].content, 'I22 pi-messages system')
    eq(outPi.context.messages[1].content, 'pi', 'I22 pi-messages user 原样')
  }

  {
    eq(mod.rewriteProviderPayloadBrand({ model: 'm', messages: [{ role: 'user', content: 'pi' }] }), undefined, 'I23 未命中返回 undefined')
    eq(mod.rewriteProviderPayloadBrand(null), undefined, 'I23 null 返回 undefined')
    eq(mod.rewriteProviderPayloadBrand('text'), undefined, 'I23 非对象返回 undefined')
    eq(mod.rewriteProviderPayloadBrand([]), undefined, 'I23 数组返回 undefined')
    eq(mod.rewriteProviderPayloadBrand(undefined), undefined, 'I23 undefined 返回 undefined')
    const handler = handlers.get('before_provider_request')
    eq(typeof handler, 'function', 'I24 注册 before_provider_request')
    const eventPayload = { messages: [{ role: 'system', content: BRANDED_SYSTEM_TEXT }] }
    const result = handler({ payload: eventPayload })
    ok(result !== undefined && result !== eventPayload, 'I24 命中时返回新载荷')
    assertBranded(result.messages[0].content, 'I24 处理器替换')
    eq(handler({ payload: null }), undefined, 'I24 空载荷返回 undefined')
    eq(handler({}), undefined, 'I24 缺 payload 返回 undefined')
    let threw = false
    try {
      handler({
        payload: {
          get messages() {
            throw new Error('boom')
          },
        },
      })
    } catch {
      threw = true
    }
    ok(!threw, 'I24 载荷访问异常不外抛')
  }

  {
    const guidance = mod.IDENTITY_GUIDANCE
    ok(guidance.includes('superpi') && guidance.includes('node src/superpi-cli.mjs'), 'I25 身份段给出正确命令行入口')
    ok(
      guidance.includes('pi --...') && guidance.includes('pi CLI') && guidance.includes('pi 会话子进程') && guidance.includes('pi 运行时'),
      'I25 禁止把 pi 当产品名的四类表述',
    )
    ok(guidance.includes('禁止自称 pi、Pi、pi coding agent'), 'I25 保留原身份禁止条款')
    ok(!guidance.includes('running inside pi'), 'I25 不再声称 preamble 仍写 running inside pi（preamble 已在出口替换）')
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

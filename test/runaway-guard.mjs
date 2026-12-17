#!/usr/bin/env node
/**
 * 空转检测（runaway guard）的门禁（0.69.0）。
 *
 * 三层：
 *   ① 纯函数 —— 指纹（同动作 / 同结果 / 同错误族）与六信号；
 *   ② 策略 —— 轮询有进展不误报、跨阈值只提醒一次、提醒后阈值翻倍；
 *   ③ **真扩展** —— jiti 加载 `extensions/superpi-runaway-guard.ts`，喂假 `pi`，
 *      证明 `tool_result` 真的在观测、`context` 真的把提醒追加到请求末尾
 *      （且原有消息引用不变 —— append-only 才不击穿 thinking 前缀绑定）。
 *
 * 跑法：node test/runaway-guard.mjs
 * 需要 pi 运行时（jiti 从它那儿借）。**缺了直接失败，不 SKIP**。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolvePiRuntime } from '../src/pi-runtime.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.dirname(here)

let checks = 0
let failed = 0
function ok(condition, message) {
  checks += 1
  if (condition) return
  failed += 1
  console.error('FAIL: ' + message)
}
function eq(actual, expected, message) {
  const same = actual !== null && expected !== null && typeof actual === 'object' && typeof expected === 'object'
    ? JSON.stringify(actual) === JSON.stringify(expected)
    : actual === expected
  ok(same, `${message} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`)
}
function section(title) {
  console.log('')
  console.log('── ' + title)
}

const mod = await import(pathToFileURL(path.join(root, 'extensions', 'superpi-runaway-guard.mjs')).href)
const {
  RUNAWAY_SIGNALS,
  createRunawayGuard,
  stepFingerprints,
  normalizeRunawayOptions,
  buildRunawayReminder,
} = mod

const step = (toolName, input, text, isError = false) => ({
  toolName,
  input,
  content: [{ type: 'text', text: text ?? '' }],
  isError,
})

/* ═══════════════════════════════════════════ A. 指纹 */

section('A. 指纹：同动作 / 同结果 / 同错误族')

{
  const a1 = stepFingerprints(step('read', { path: 'a.txt' }, 'hello'))
  const a2 = stepFingerprints(step('read', { path: 'a.txt' }, 'hello'))
  const a3 = stepFingerprints(step('read', { path: 'b.txt' }, 'hello'))
  eq(a1.actionKey, a2.actionKey, '同工具同参数 → 同 actionKey')
  eq(a1.resultKey, a2.resultKey, '同结果文本 → 同 resultKey')
  ok(a1.actionKey !== a3.actionKey, '参数不同 → actionKey 不同')
  eq(a1.resultKey, a3.resultKey, '结果文本相同 → resultKey 相同（与参数无关）')

  const k1 = stepFingerprints(step('read', { path: 'x' }, 'a', false))
  eq(k1.errorFamilyKey, null, '非错误 → errorFamilyKey 为 null')
  const e1 = stepFingerprints(step('read', { path: 'a' }, 'Error: file 1 not found', true))
  const e2 = stepFingerprints(step('read', { path: 'b' }, 'Error: file 22 not found', true))
  const e3 = stepFingerprints(step('bash', { command: 'x' }, 'Error: file 1 not found', true))
  ok(e1.errorFamilyKey !== null, '错误 → errorFamilyKey 非空')
  eq(e1.errorFamilyKey, e2.errorFamilyKey, '同族错误（仅数字不同）→ errorFamilyKey 相同')
  ok(e1.errorFamilyKey !== e3.errorFamilyKey, '不同工具 → errorFamilyKey 不同')

  const o1 = stepFingerprints(step('read', { a: 1, b: 2 }, 'x'))
  const o2 = stepFingerprints(step('read', { b: 2, a: 1 }, 'x'))
  eq(o1.actionKey, o2.actionKey, '对象键顺序不影响 actionKey')

  eq(typeof normalizeRunawayOptions({ remindAfter: 1 }).remindAfter, 'number', '选项归一化可用')
  ok(normalizeRunawayOptions({}).remindAfter >= normalizeRunawayOptions({}).observeAfter, '提醒阈值 >= 观测阈值')
}

/* ═══════════════════════════════════════════ B. 六信号 */

section('B. 六信号：各自命中')

// 1. exact_action_repeat：A(r1), B(r2), A(r1) —— 同动作+同结果再次出现（不连续）。
{
  const g = createRunawayGuard()
  g.observe(step('read', { path: 'a' }, 'r1'))
  g.observe(step('read', { path: 'b' }, 'r2'))
  const out = g.observe(step('read', { path: 'a' }, 'r1'))
  ok(out.signals.includes(RUNAWAY_SIGNALS.EXACT_ACTION_REPEAT), 'B1 exact_action_repeat 命中（' + JSON.stringify(out.signals) + '）')
}

// 2. polling_repeat：同一动作连续返回同一结果。
{
  const g = createRunawayGuard()
  g.observe(step('bash', { command: 'make' }, 'same'))
  g.observe(step('bash', { command: 'make' }, 'same'))
  const out = g.observe(step('bash', { command: 'make' }, 'same'))
  ok(out.signals.includes(RUNAWAY_SIGNALS.POLLING_REPEAT), 'B2 polling_repeat 命中')
  ok(typeof out.reminder === 'string' && out.reminder.includes('轮询'), 'B2 提醒文案指向轮询空转')
}

// 3. unchanged_progress_repeat：不同动作、结果连续不变。
{
  const g = createRunawayGuard()
  g.observe(step('read', { path: 'a' }, 'same-output'))
  g.observe(step('read', { path: 'b' }, 'same-output'))
  const out = g.observe(step('read', { path: 'c' }, 'same-output'))
  ok(out.signals.includes(RUNAWAY_SIGNALS.UNCHANGED_PROGRESS_REPEAT), 'B3 unchanged_progress_repeat 命中')
  ok(typeof out.reminder === 'string' && out.reminder.includes('结果没有变化'), 'B3 提醒文案指向无进展')
}

// 4. exact_result_repeat：结果重复但**不连续**（r1,r2,r1,r2,r1）—— 不触发 unchanged（不连续）。
{
  const g = createRunawayGuard()
  const results = ['r1', 'r2', 'r1', 'r2', 'r1']
  let last = null
  for (let i = 0; i < results.length; i += 1) {
    last = g.observe(step('read', { path: 'unique-' + i }, results[i]))
  }
  ok(last.signals.includes(RUNAWAY_SIGNALS.EXACT_RESULT_REPEAT), 'B4 exact_result_repeat 命中')
  ok(typeof last.reminder === 'string' && last.reminder.includes('工具结果'), 'B4 提醒文案指向结果重复')
}

// 5. same_error_family：同族错误反复出现（动作与文本都不同）。
{
  const g = createRunawayGuard()
  g.observe(step('read', { path: 'a' }, 'Error: file 1 not found', true))
  g.observe(step('read', { path: 'b' }, 'Error: file 2 not found', true))
  const out = g.observe(step('read', { path: 'c' }, 'Error: file 3 not found', true))
  ok(out.signals.includes(RUNAWAY_SIGNALS.SAME_ERROR_FAMILY), 'B5 same_error_family 命中')
  ok(typeof out.reminder === 'string' && out.reminder.includes('同一类错误'), 'B5 提醒文案指向错误族')
}

// 6. abab_action_cycle：A,B,A,B,A,B（结果全不同，避免其它信号干扰）。
{
  const g = createRunawayGuard()
  const actions = ['a', 'b', 'a', 'b', 'a', 'b']
  let last = null
  for (let i = 0; i < actions.length; i += 1) {
    last = g.observe(step('read', { path: actions[i] }, 'result-' + i))
  }
  ok(last.signals.includes(RUNAWAY_SIGNALS.ABAB_ACTION_CYCLE), 'B6 abab_action_cycle 命中')
  ok(typeof last.reminder === 'string' && last.reminder.includes('A/B'), 'B6 提醒文案指向 A/B 循环')
}

/* ═══════════════════════════════════════════ C. 不误报 / 退避 / 重置 */

section('C. 轮询有进展不误报；提醒后退避；重置')

// C1. 同动作 5 次但结果每次不同（游标前进）→ 不提醒、无信号。
{
  const g = createRunawayGuard()
  let anyReminder = false
  let anySignal = false
  for (let i = 0; i < 5; i += 1) {
    const out = g.observe(step('bash', { command: 'tail log' }, 'line ' + i))
    if (out.reminder !== null) anyReminder = true
    if (out.signals.length > 0) anySignal = true
  }
  eq(anyReminder, false, 'C1 结果在变（有效轮询）不提醒')
  eq(anySignal, false, 'C1 结果在变（有效轮询）不产生信号')
}

// C2. 退避：第 3 步提醒一次 → 阈值翻倍到 6 → 第 4~8 步不再提醒 → 第 9 步再提醒。
{
  const g = createRunawayGuard()
  const remindersAt = []
  for (let i = 1; i <= 9; i += 1) {
    const out = g.observe(step('bash', { command: 'make' }, 'same'))
    if (out.reminder !== null) remindersAt.push(i)
  }
  eq(remindersAt, [3, 9], 'C2 提醒出现在第 3、9 步（阈值 3 → 6）')
  eq(g.snapshot().reminders, 2, 'C2 共提醒 2 次')
  eq(g.snapshot().stepIndex, 9, 'C2 步数计数正确')
}

// C3. 重置后从头计数。
{
  const g = createRunawayGuard()
  g.observe(step('bash', { command: 'make' }, 'same'))
  g.observe(step('bash', { command: 'make' }, 'same'))
  g.observe(step('bash', { command: 'make' }, 'same'))
  g.reset()
  eq(g.snapshot().reminders, 0, 'C3 reset 后提醒计数清零')
  eq(g.snapshot().stepIndex, 0, 'C3 reset 后步数清零')
  const out = g.observe(step('bash', { command: 'make' }, 'same'))
  eq(out.reminder, null, 'C3 reset 后第一步不提醒')
}

// C4. 文案包含 system-reminder 包裹（模型能识别它不是用户的话）。
{
  const text = buildRunawayReminder(RUNAWAY_SIGNALS.POLLING_REPEAT)
  ok(text.startsWith('<system-reminder>') && text.endsWith('</system-reminder>'), 'C4 提醒被 system-reminder 包裹')
}

/* ═══════════════════════════════════════════ D. 真扩展 */

section('D. 真扩展：tool_result 观测 + context 末尾追加提醒')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'superpi-runaway-'))
const guardFile = path.join(tmp, 'context-guard.json')
fs.writeFileSync(guardFile, JSON.stringify({ runawayGuard: true }), 'utf8')
const previousGuardEnv = process.env.SUPERPI_CONTEXT_GUARD
process.env.SUPERPI_CONTEXT_GUARD = guardFile

const pi = resolvePiRuntime({ pluginRoot: root })
let extensionModule = null
if (!pi.cliPath || !pi.packageDir) {
  console.error('')
  console.error('FAIL[preflight] pi 运行时不可用 —— 扩展层（superpi-runaway-guard.ts）无法加载')
  console.error('  修法：npm run test:runtime')
  console.error('')
  process.exit(1)
} else {
  const findJitiEntry = startDir => {
    let dir = path.resolve(startDir)
    for (let depth = 0; depth < 8; depth += 1) {
      const target = path.join(dir, 'node_modules', 'jiti', 'lib', 'jiti.mjs')
      if (fs.existsSync(target)) return target
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return ''
  }
  const jitiPath = findJitiEntry(pi.packageDir)
  if (jitiPath === '') {
    console.error('')
    console.error('FAIL[preflight] 找不到 jiti —— 扩展层（superpi-runaway-guard.ts）无法加载')
    console.error('')
    process.exit(1)
  }
  const { createJiti } = await import(pathToFileURL(jitiPath).href)
  const extensionFile = path.join(root, 'extensions', 'superpi-runaway-guard.ts')
  const jiti = createJiti(extensionFile, { interopDefault: true, moduleCache: false })
  extensionModule = await jiti.import(extensionFile)
}

if (extensionModule !== null) {
  const entry = extensionModule.default
  eq(typeof entry, 'function', 'D1 扩展默认导出是函数')

  const handlers = {}
  entry({ on: (name, fn) => { handlers[name] = fn }, registerCommand: () => {} })
  eq(typeof handlers.tool_result, 'function', 'D2 订阅了 tool_result')
  eq(typeof handlers.context, 'function', 'D3 订阅了 context')
  eq(typeof handlers.agent_start, 'function', 'D4 订阅了 agent_start（重置）')

  const ev = (text) => ({ toolName: 'bash', input: { command: 'make' }, content: [{ type: 'text', text }], isError: false })
  const m1 = { role: 'user', content: [{ type: 'text', text: 'hi' }] }
  const m2 = { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }

  // 三次相同 → 跨阈值，下一次 context 追加提醒。
  await handlers.tool_result(ev('same'), {})
  await handlers.tool_result(ev('same'), {})
  eq(await handlers.context({ messages: [m1, m2] }, {}), undefined, 'D5 未跨阈值时 context 不动')
  await handlers.tool_result(ev('same'), {})
  const out = await handlers.context({ messages: [m1, m2] }, {})
  ok(out !== null && Array.isArray(out.messages), 'D6 跨阈值后 context 返回 { messages }')
  eq(out.messages.length, 3, 'D7 追加了一条提醒消息')
  ok(out.messages[0] === m1 && out.messages[1] === m2, 'D8 原有消息引用不变（append-only，不改前缀）')
  ok(out.messages[2].content[0].text.includes('<system-reminder>'), 'D9 提醒被 system-reminder 包裹')

  // 一次性：下一次 context 不再带提醒。
  eq(await handlers.context({ messages: [m1, m2] }, {}), undefined, 'D10 提醒只出现一次（不写历史）')

  // agent_start 重置。
  await handlers.agent_start({}, {})
  await handlers.tool_result(ev('same'), {})
  await handlers.tool_result(ev('same'), {})
  eq(await handlers.context({ messages: [m1, m2] }, {}), undefined, 'D11 agent_start 后重新计数')

  // 开关关闭：不观测。
  fs.writeFileSync(guardFile, JSON.stringify({ runawayGuard: false }), 'utf8')
  await handlers.agent_start({}, {})
  for (let i = 0; i < 5; i += 1) await handlers.tool_result(ev('same'), {})
  eq(await handlers.context({ messages: [m1, m2] }, {}), undefined, 'D12 runawayGuard=false 时不提醒')

  // 异常输入不抛。
  fs.writeFileSync(guardFile, JSON.stringify({ runawayGuard: true }), 'utf8')
  await handlers.agent_start({}, {})
  eq(await handlers.tool_result(null, {}), undefined, 'D13 异常 tool_result 不抛')
  eq(await handlers.context({ messages: null }, {}), undefined, 'D14 异常 context 不抛')
}

try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
if (previousGuardEnv === undefined) delete process.env.SUPERPI_CONTEXT_GUARD
else process.env.SUPERPI_CONTEXT_GUARD = previousGuardEnv

if (failed === 0) {
  console.log('')
  console.log('PASS (' + String(checks) + ' checks)')
  process.exit(0)
}
console.error('')
console.error('FAIL (' + String(failed) + '/' + String(checks) + ')')
process.exit(1)

#!/usr/bin/env node
/**
 * 模型能力（thinking 前缀绑定）的门禁（0.68.0）。
 *
 * 两层：
 *   ① 纯函数 —— `hasThinkingPrefixBinding` 的官方列表 / 显式声明 / 归一化；
 *   ② 裁剪器 —— `planContextWindow(..., { thinkingPrefixBinding: true })` 的两条策略：
 *      没超预算零改动；超预算后改动点之后的 thinking 全部移除、之前的保留。
 *
 * 为什么必须有 ②：能力判断对了但裁剪器没用上，等于没做 —— 官方（preserved-thinking/
 * prefix-checks）写明「改动更早的消息会让它之后的 thinking 失效，可能 400」。
 *
 * 跑法：node test/model-capabilities.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

const caps = await import(pathToFileURL(path.join(root, 'extensions', 'superpi-model-capabilities.mjs')).href)
const guard = await import(pathToFileURL(path.join(root, 'extensions', 'superpi-context-guard.mjs')).href)
const { hasThinkingPrefixBinding, normalizeModelId, isPreservedThinkingModelId, PREFIX_BINDING_MODEL_TOKENS } = caps
const { planContextWindow, DEFAULT_GUARD_SETTINGS, normalizeGuardSettings, estimateMessagesTokens } = guard

/* ═══════════════════════════════════════════ A. 能力事实 */

section('A. hasThinkingPrefixBinding：官方列表 + 显式声明')

// 官方列表（2026-12）逐条为真，覆盖直连 / 网关 / Bedrock / 带日期后缀的 id 形态。
for (const token of PREFIX_BINDING_MODEL_TOKENS) {
  ok(hasThinkingPrefixBinding({ id: 'claude-' + token }) === true, '官方模型 claude-' + token + ' 为真')
}
ok(hasThinkingPrefixBinding({ id: 'anthropic/claude-opus-5-5' }) === true, '带 provider 前缀为真')
ok(hasThinkingPrefixBinding({ id: 'us.anthropic.claude-sonnet-5-5-v1:0' }) === true, 'Bedrock 形态为真')
ok(hasThinkingPrefixBinding({ id: 'claude-opus-5-5-20260101' }) === true, '带日期后缀为真')

// 不在列表：不凭猜测改变策略。
for (const id of ['claude-opus-5', 'claude-sonnet-4-5', 'gpt-4o', 'deepseek-chat', 'gemini-2.5-pro', '']) {
  eq(hasThinkingPrefixBinding({ id }), false, '非列表模型 ' + (id || '(空)') + ' 为假')
}
eq(hasThinkingPrefixBinding(undefined), false, 'undefined 为假')
eq(hasThinkingPrefixBinding(null), false, 'null 为假')

// 显式声明优先（未来模型 / 网关不必改本文件）。
eq(hasThinkingPrefixBinding({ id: 'claude-opus-5-5', thinkingPrefixBinding: false }), false, '显式 false 覆盖推断')
eq(hasThinkingPrefixBinding({ id: 'gpt-4o', thinkingPrefixBinding: true }), true, '显式 true 覆盖推断')
eq(hasThinkingPrefixBinding({ id: 'x', capabilities: { thinking_prefix_binding: true } }), true, 'capabilities 表声明为真')
eq(hasThinkingPrefixBinding({ id: 'claude-opus-5-5', capabilities: { thinking_prefix_binding: false } }), false, 'capabilities 表声明为假')

eq(normalizeModelId('us.anthropic.claude-opus-5-5-v1:0'), 'us-anthropic-claude-opus-5-5-v1-0', 'id 归一化')
eq(isPreservedThinkingModelId('CLAUDE-OPUS-5-5'), true, 'id 匹配大小写不敏感')

/* ═══════════════════════════════════════════ B. 裁剪策略 */

section('B. planContextWindow：前缀绑定模型的两条策略')

function bigImage(index) {
  return {
    role: 'toolResult', toolCallId: 'img' + String(index), toolName: 'read',
    content: [
      { type: 'text', text: 'Read image file ' + String(index) },
      { type: 'image', data: 'A'.repeat(400000), mimeType: 'image/png' },
    ],
  }
}
function bigTool(index) {
  return {
    role: 'toolResult', toolCallId: 'tool' + String(index), toolName: 'bash',
    content: [{ type: 'text', text: 'line of output ' + String(index) + '\n' + 'z'.repeat(6000) }],
  }
}
function turn(index) {
  return [
    { role: 'user', content: [{ type: 'text', text: '第 ' + String(index) + ' 轮任务' }] },
    { role: 'assistant', content: [{ type: 'text', text: '开始' }, { type: 'thinking', thinking: 'w'.repeat(2000) }] },
    bigImage(index),
    bigTool(index),
    { role: 'assistant', content: [{ type: 'text', text: '第 ' + String(index) + ' 轮结论' }] },
  ]
}
const countThinking = messages => messages.reduce((sum, message) =>
  sum + (Array.isArray(message.content) ? message.content.filter(block => block?.type === 'thinking').length : 0), 0)

const manyTurns = []
for (let i = 0; i < 40; i += 1) manyTurns.push(...turn(i))
const windowTokens = 100000
const settings = normalizeGuardSettings({ enabled: true, targetRatio: 0.5, keepRecentTurns: 2, keepRecentMessages: 20 })
const budget = windowTokens * settings.targetRatio
ok(estimateMessagesTokens(manyTurns, settings) > budget, '构造的前置条件：原始消息超预算')

// B1. 没超预算 → 零改动（哪怕本轮图片超限额）。
{
  const lightSettings = normalizeGuardSettings({
    enabled: true, targetRatio: 0.5, keepRecentTurns: 2, keepRecentMessages: 20, keepRecentImagesPerTurn: 2,
  })
  const light = [{ role: 'user', content: [{ type: 'text', text: '看这几张图' }] }]
  for (let i = 0; i < 3; i += 1) {
    light.push({
      role: 'toolResult', toolCallId: 'light' + i, toolName: 'read',
      content: [{ type: 'image', data: 'A'.repeat(3000), mimeType: 'image/png' }],
    })
  }
  const before = estimateMessagesTokens(light, lightSettings)
  ok(before <= budget, 'B1 前置：该输入未超预算（' + before + ' <= ' + Math.floor(budget) + '）')
  ok(3 > lightSettings.keepRecentImagesPerTurn, 'B1 前置：本轮图片确实超限额')
  const out = planContextWindow(light, { windowTokens, settings: lightSettings, thinkingPrefixBinding: true })
  eq(out.messages, light, 'B1 没超预算时原样返回（同一数组引用，零改动）')
  eq(out.stats.prefixCheckThinkingDropped, 0, 'B1 没裁剪就不移除 thinking')
  eq(countThinking(out.messages), countThinking(light), 'B1 thinking 一张不少')
}

// B2. 超预算 → 改动点之后 thinking 全部移除、之前保留。
{
  const out = planContextWindow(manyTurns, { windowTokens, settings, thinkingPrefixBinding: true })
  eq(out.stats.trimmed, true, 'B2 超预算时发生裁剪')
  ok(out.stats.prefixCheckThinkingDropped > 0, 'B2 记录了被移除的 thinking 条数（' + out.stats.prefixCheckThinkingDropped + '）')

  let firstChanged = -1
  for (let i = 0; i < Math.min(manyTurns.length, out.messages.length); i += 1) {
    if (manyTurns[i] !== out.messages[i]) { firstChanged = i; break }
  }
  ok(firstChanged !== -1, 'B2 确实改动了消息')

  let thinkingAfter = 0
  for (let i = firstChanged; i < out.messages.length; i += 1) thinkingAfter += countThinking([out.messages[i]])
  eq(thinkingAfter, 0, 'B2 改动点之后不再有 thinking（官方：remove the kept turns\' thinking）')

  let thinkingBefore = 0
  for (let i = 0; i < firstChanged; i += 1) thinkingBefore += countThinking([out.messages[i]])
  eq(thinkingBefore, countThinking(manyTurns.slice(0, firstChanged)), 'B2 改动点之前的 thinking 全部保留')
}

// B3. 非前缀绑定模型：行为与改造前一致（无条件的图片占位仍然生效，prefixCheck 计数为 0）。
{
  const out = planContextWindow(manyTurns, { windowTokens, settings })
  eq(out.stats.prefixCheckThinkingDropped, 0, 'B3 非前缀绑定模型不移除失效 thinking')
  ok(out.stats.stages.images > 0, 'B3 非前缀绑定模型仍按原顺序先裁图片')
  ok(out.stats.after <= budget, 'B3 仍在预算内')
}

// B4. 幂等：对已裁剪结果再跑（前缀绑定）不再变化。
{
  const once = planContextWindow(manyTurns, { windowTokens, settings, thinkingPrefixBinding: true })
  const twice = planContextWindow(once.messages, { windowTokens, settings, thinkingPrefixBinding: true })
  eq(twice.stats.after, once.stats.after, 'B4 幂等：再跑不变化')
  eq(twice.stats.prefixCheckThinkingDropped, 0, 'B4 已无 thinking 可移除')
}

// B5. 默认设置下 prefixCheck 字段存在（统计形状稳定）。
{
  eq(typeof DEFAULT_GUARD_SETTINGS.targetRatio, 'number', 'B5 默认设置可用')
  const empty = planContextWindow([], { windowTokens, settings })
  eq(empty.stats.prefixCheckThinkingDropped, 0, 'B5 空输入统计含 prefixCheckThinkingDropped')
}

/* ═══════════════════════════════════════════ 收尾 */

if (failed === 0) {
  console.log('')
  console.log('PASS (' + String(checks) + ' checks)')
  process.exit(0)
}
console.error('')
console.error('FAIL (' + String(failed) + '/' + String(checks) + ')')
process.exit(1)

/**
 * 空转检测（runaway guard）的纯模型层（0.69.0）。
 *
 * 只回答一件事：**这一串工具调用是不是在原地打转**。
 * 不碰 pi 事件、不写盘、不调模型 —— 接线在 `superpi-runaway-guard.ts`。
 *
 * ---------------------------------------------------------------------------
 * 六个信号（全部由「工具名 + 参数 + 结果文本」机械算出，不做语义猜测）
 *
 *   exact_action_repeat        同一个动作（工具名 + 参数）在本次运行内重复出现
 *   polling_repeat             同一个动作**连续**返回同一个结果（轮询空转）
 *   exact_result_repeat        同一个结果在本次运行内重复出现
 *   same_error_family          同一类错误反复出现（首行归一化后比较）
 *   unchanged_progress_repeat  连续几步的结果没有变化（动作可以不同）
 *   abab_action_cycle          两个动作 A/B 交替循环
 *
 * 为什么区分「轮询」与「打转」：
 *   同样是重复调用，读构建日志、等后台任务完成是有效轮询（结果在变），
 *   而反复跑同一条命令拿同一份输出才是打转。`polling_repeat` 只在**结果也没变**时计。
 *
 * 阈值与退避（与 minimax runaway-guard 同一思想，独立实现）：
 *   - 观测阈值 2：同一信号出现 2 次即进入 `signals`（给观测/测试看），但不打扰模型；
 *   - 提醒阈值 3：跨过阈值的那一步返回一次 `reminder`；
 *   - 退避：提醒一次后该信号的阈值翻倍（3 → 6 → 12 …，封顶 48），
 *     同一轮里不会反复唠叨；被忽略只会让间隔变长，而不是加大音量。
 */

import { createHash } from 'node:crypto'

export const RUNAWAY_SIGNALS = Object.freeze({
  EXACT_ACTION_REPEAT: 'exact_action_repeat',
  POLLING_REPEAT: 'polling_repeat',
  EXACT_RESULT_REPEAT: 'exact_result_repeat',
  SAME_ERROR_FAMILY: 'same_error_family',
  UNCHANGED_PROGRESS_REPEAT: 'unchanged_progress_repeat',
  ABAB_ACTION_CYCLE: 'abab_action_cycle',
})

export const DEFAULT_RUNAWAY_OPTIONS = Object.freeze({
  observeAfter: 2,
  remindAfter: 3,
  maxRemindAfter: 48,
  maxFingerprintBytes: 4096,
  maxMapSize: 200,
})

const clamp = (value, min, max, fallback) => {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

export function normalizeRunawayOptions(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const base = DEFAULT_RUNAWAY_OPTIONS
  const observeAfter = Math.round(clamp(source.observeAfter, 2, 100, base.observeAfter))
  const remindAfter = Math.round(clamp(source.remindAfter, observeAfter, 1000, Math.max(observeAfter, base.remindAfter)))
  const maxRemindAfter = Math.round(clamp(source.maxRemindAfter, remindAfter, 10000, Math.max(remindAfter, base.maxRemindAfter)))
  return {
    observeAfter,
    remindAfter,
    maxRemindAfter,
    maxFingerprintBytes: Math.round(clamp(source.maxFingerprintBytes, 256, 1024 * 1024, base.maxFingerprintBytes)),
    maxMapSize: Math.round(clamp(source.maxMapSize, 16, 5000, base.maxMapSize)),
  }
}

function hash16(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

/** 稳定序列化（对象键排序），超过预算直接截断 —— 指纹只需要「像不像」，不需要全文。 */
function stableStringify(value, maxBytes) {
  const seen = new Set()
  const walk = input => {
    if (input === null || typeof input !== 'object') return input
    if (seen.has(input)) return '[cyclic]'
    seen.add(input)
    if (Array.isArray(input)) return input.map(walk)
    const out = {}
    for (const key of Object.keys(input).sort()) out[key] = walk(input[key])
    return out
  }
  let text
  try {
    text = JSON.stringify(walk(value)) ?? 'null'
  } catch {
    text = String(value)
  }
  return text.length > maxBytes ? text.slice(0, maxBytes) : text
}

/**
 * 一步（一次 tool_result）的三个指纹：
 *   actionKey      工具名 + 参数
 *   resultKey      工具名 + 结果文本
 *   errorFamilyKey 仅当 isError：错误首行去掉数字、压空白后的小写形态
 */
export function stepFingerprints(step, maxBytes = DEFAULT_RUNAWAY_OPTIONS.maxFingerprintBytes) {
  const toolName = typeof step?.toolName === 'string' ? step.toolName : ''
  const actionKey = hash16(toolName + '\u0000' + stableStringify(step?.input ?? null, maxBytes))
  const content = Array.isArray(step?.content) ? step.content : []
  const text = content.map(block => (typeof block?.text === 'string' ? block.text : String(block?.type ?? ''))).join('\n')
  const resultKey = hash16(toolName + '\u0000' + text.slice(0, maxBytes))
  let errorFamilyKey = null
  if (step?.isError === true) {
    const firstLine = (text.split('\n').find(line => line.trim() !== '') ?? '').trim().slice(0, 160)
    const normalized = firstLine.replace(/\d+/g, '#').replace(/\s+/g, ' ').toLowerCase()
    errorFamilyKey = hash16(toolName + '\u0000' + normalized)
  }
  return { actionKey, resultKey, errorFamilyKey }
}

/** 某一信号的提醒文案。提醒是「一次性的系统提醒」，不是用户消息。 */
export function buildRunawayReminder(signal) {
  const label = {
    [RUNAWAY_SIGNALS.EXACT_ACTION_REPEAT]: '同一个工具调用在重复出现',
    [RUNAWAY_SIGNALS.POLLING_REPEAT]: '同一个调用连续返回相同结果（疑似轮询空转）',
    [RUNAWAY_SIGNALS.EXACT_RESULT_REPEAT]: '相同的工具结果在重复出现',
    [RUNAWAY_SIGNALS.SAME_ERROR_FAMILY]: '同一类错误在反复出现',
    [RUNAWAY_SIGNALS.UNCHANGED_PROGRESS_REPEAT]: '连续几步的结果没有变化',
    [RUNAWAY_SIGNALS.ABAB_ACTION_CYCLE]: '两个动作在 A/B 交替循环',
  }[signal] ?? '检测到重复模式'
  return [
    '<system-reminder>',
    '检测到可能的空转：' + label + '。',
    '不要重复同样的动作：换一种做法（换参数 / 缩小范围 / 换工具），或直接向用户说明具体阻塞。',
    '</system-reminder>',
  ].join('\n')
}

/** 候选信号的优先级：错误类 > ABAB > 轮询 > 无进展 > 结果重复 > 动作重复。 */
const SIGNAL_PRIORITY = Object.freeze([
  RUNAWAY_SIGNALS.SAME_ERROR_FAMILY,
  RUNAWAY_SIGNALS.ABAB_ACTION_CYCLE,
  RUNAWAY_SIGNALS.POLLING_REPEAT,
  RUNAWAY_SIGNALS.UNCHANGED_PROGRESS_REPEAT,
  RUNAWAY_SIGNALS.EXACT_RESULT_REPEAT,
  RUNAWAY_SIGNALS.EXACT_ACTION_REPEAT,
])

function freshState() {
  return {
    stepIndex: 0,
    /** actionKey → { count, lastResultKey }：只有「结果与上次同动作相同」才累加（游标前进算真进展）。 */
    actionCounts: new Map(),
    resultCounts: new Map(),
    errorCounts: new Map(),
    lastActionKey: null,
    lastResultKey: null,
    pollStreak: 0,
    unchangedStreak: 0,
    recentActions: [],
    ababKey: null,
    ababCount: 0,
    /** 全局提醒阈值：每提醒一次翻倍（封顶），提醒后计数清零重建。 */
    threshold: 0,
    reminders: 0,
  }
}

export function createRunawayGuard(options = {}) {
  const opts = normalizeRunawayOptions(options)
  let state = freshState()
  state.threshold = opts.remindAfter

  const bump = (map, key) => {
    const next = (map.get(key) ?? 0) + 1
    map.set(key, next)
    if (map.size > opts.maxMapSize) map.delete(map.keys().next().value)
    return next
  }

  const observeAbab = actionKey => {
    state.recentActions.push(actionKey)
    if (state.recentActions.length > 4) state.recentActions.shift()
    if (state.recentActions.length < 4) return 0
    const [a, b, c, d] = state.recentActions
    if (a !== c || b !== d || a === b) {
      state.ababKey = null
      return 0
    }
    const key = a + '|' + b
    if (state.ababKey === key) return 0
    state.ababKey = key
    state.ababCount += 1
    return 1
  }

  /** 提醒之后：计数清零重建，阈值翻倍（封顶）。同一 episode 不会每步都提醒。 */
  const clearDetectionCounts = () => {
    state.actionCounts.clear()
    state.resultCounts.clear()
    state.errorCounts.clear()
    state.lastActionKey = null
    state.lastResultKey = null
    state.pollStreak = 0
    state.unchangedStreak = 0
    state.recentActions = []
    state.ababKey = null
    state.ababCount = 0
  }

  /**
   * 观测一步。返回 `{ signals, reminder }`：
   *   signals  当前已达到观测阈值的信号名（去重、按优先级排序）
   *   reminder 仅当某个信号跨过提醒阈值时为文案，否则 null
   */
  function observe(step) {
    const { actionKey, resultKey, errorFamilyKey } = stepFingerprints(step, opts.maxFingerprintBytes)
    state.stepIndex += 1

    // exact_action_repeat 只在「结果与上一次同动作相同」时累加 —— 结果在变是有效轮询（游标前进）。
    const previous = state.actionCounts.get(actionKey)
    const actionCount = previous !== undefined && previous.lastResultKey === resultKey ? previous.count + 1 : 1
    state.actionCounts.set(actionKey, { count: actionCount, lastResultKey: resultKey })
    if (state.actionCounts.size > opts.maxMapSize) state.actionCounts.delete(state.actionCounts.keys().next().value)

    const resultCount = bump(state.resultCounts, resultKey)
    const errorCount = errorFamilyKey === null ? 0 : bump(state.errorCounts, errorFamilyKey)

    state.pollStreak = state.lastActionKey === actionKey && state.lastResultKey === resultKey ? state.pollStreak + 1 : 1
    state.unchangedStreak = state.lastResultKey !== null && state.lastResultKey === resultKey ? state.unchangedStreak + 1 : 1
    observeAbab(actionKey)

    state.lastActionKey = actionKey
    state.lastResultKey = resultKey

    const counts = new Map([
      [RUNAWAY_SIGNALS.SAME_ERROR_FAMILY, errorCount],
      [RUNAWAY_SIGNALS.ABAB_ACTION_CYCLE, state.ababCount],
      [RUNAWAY_SIGNALS.POLLING_REPEAT, state.pollStreak],
      [RUNAWAY_SIGNALS.UNCHANGED_PROGRESS_REPEAT, state.unchangedStreak],
      [RUNAWAY_SIGNALS.EXACT_RESULT_REPEAT, resultCount],
      [RUNAWAY_SIGNALS.EXACT_ACTION_REPEAT, actionCount],
    ])

    const signals = SIGNAL_PRIORITY.filter(signal => {
      const count = counts.get(signal) ?? 0
      return count >= (signal === RUNAWAY_SIGNALS.ABAB_ACTION_CYCLE ? 1 : opts.observeAfter)
    })

    let reminder = null
    for (const signal of SIGNAL_PRIORITY) {
      const count = counts.get(signal) ?? 0
      if (count >= state.threshold) {
        reminder = buildRunawayReminder(signal)
        state.reminders += 1
        state.threshold = Math.min(opts.maxRemindAfter, state.threshold * 2)
        clearDetectionCounts()
        break
      }
    }
    return { signals, reminder }
  }

  function reset() {
    state = freshState()
    state.threshold = opts.remindAfter
  }

  function snapshot() {
    return { stepIndex: state.stepIndex, reminders: state.reminders }
  }

  return { observe, reset, snapshot }
}

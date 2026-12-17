/**
 * superpi-runaway-guard.ts —— 把空转检测接到 pi 的 `tool_result` / `context` 事件上（0.69.0）。
 *
 * 装法：`npm run superpi:editor`（与输入框、规则、上下文守卫一起装到 `<piAgentDir>/extensions/`）
 *
 * ---------------------------------------------------------------------------
 * 为什么提醒走 `context` 事件、且只追加到末尾
 *
 *   - `context` 在**每次 LLM 调用前**触发，返回值只决定这一次请求发什么（不写历史）。
 *     所以提醒是「一次性的」：模型看到一次，下一轮不再出现 —— 不会在历史里堆积。
 *   - 只 `messages.slice()` 后 `push` 一条，**不改任何已有消息**：
 *     官方（preserved-thinking/prefix-checks）规定 thinking block 绑定它之前的全部内容，
 *     改更早的消息会让 thinking 失效；追加在末尾则不会。
 *   - 与 `superpi-context-guard` 的裁剪互不依赖：两个扩展都监听 `context`，pi 依次调用，
 *     各自返回自己的结果（一个裁剪、一个追加提醒）。
 *
 * ---------------------------------------------------------------------------
 * 观测边界
 *
 *   - `agent_start` / `session_start` / `session_switch` 清空状态 —— 空转是「一次任务运行内」
 *     的概念，跨任务累计会把正常的重复动作误判成打转。
 *   - 开关与其它守卫行为同一份设置文件（`~/.superpi/context-guard.json` 的 `runawayGuard`，
 *     默认开）。一个决策一个真源，不另起一份配置。
 *   - 任何异常都吞掉：检测失效最多是「没有提醒」，绝不能让一轮对话因为它失败。
 */

import { createRunawayGuard } from './superpi-runaway-guard.mjs'
import {
  DEFAULT_GUARD_SETTINGS,
  normalizeGuardSettings,
  readGuardSettingsSync,
} from './superpi-context-guard.mjs'

export default function runawayGuardExtension(pi) {
  const settingsCache = {
    path: '',
    mtimeMs: 0,
    size: 0,
    settings: normalizeGuardSettings(DEFAULT_GUARD_SETTINGS),
  }
  const guard = createRunawayGuard()
  /** 跨阈值那一步产生的提醒，等下一次 `context` 时追加到请求末尾。 */
  let pendingReminder = null

  const reset = () => {
    guard.reset()
    pendingReminder = null
  }
  pi.on('agent_start', reset)
  pi.on('session_start', reset)
  pi.on('session_switch', reset)

  pi.on('tool_result', (event, _ctx) => {
    try {
      if (readGuardSettingsSync({ cache: settingsCache }).runawayGuard !== true) return undefined
      const outcome = guard.observe({
        toolName: event?.toolName,
        input: event?.input,
        content: event?.content,
        isError: event?.isError === true,
      })
      if (outcome !== null && outcome.reminder !== null) pendingReminder = outcome.reminder
      return undefined
    } catch {
      return undefined
    }
  })

  pi.on('context', (event, _ctx) => {
    try {
      if (pendingReminder === null) return undefined
      const messages = Array.isArray(event?.messages) ? event.messages : null
      if (messages === null) return undefined
      const reminder = pendingReminder
      pendingReminder = null
      return { messages: [...messages, { role: 'user', content: [{ type: 'text', text: reminder }] }] }
    } catch {
      return undefined
    }
  })
}

/**
 * 模型能力事实（0.68.0）—— 「这个模型有没有某条能力」的唯一真源。
 *
 * 为什么单独成模块而不是散在 context-guard 里写 if：
 *   能力是 provider 的客观规则，策略（拿它做什么）是 context-guard 的事。
 *   把两者混在一处，下一处要判断同一个能力时就会再抄一份，两份必然漂移。
 *
 * 目前只有一条能力：**thinking 前缀绑定**（Anthropic「preserved thinking」）。
 *
 * 官方规则（platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks）：
 *   - 跑 prefix check 的模型：Claude Fable 5.2 / Mythos 5.2 / Fable 5.1 / Mythos 5.1 /
 *     Opus 5.5 / Sonnet 5.5 / Haiku 5.5（2026-12 官方列表）。
 *   - 每个 thinking block 的签名里记着「它之前的内容」（system、tools、每一条更早消息）的指纹。
 *     **改动其中任何一项（哪怕一个词）**，该 block 就过不了 prefix check；
 *     失败可能是 400，也可能被 API 静默丢弃（取决于模型与账号）。
 *   - thinking block 必须是「连续的一段」：可以丢最旧的、最新的、全部，**不能丢中间的**。
 *   - 官方修法：裁剪/摘要旧轮次后，**移除被保留轮次的 thinking**。
 *
 * 判据优先级：显式声明 > 官方列表匹配。显式声明让未来模型 / 网关 / Bedrock 不必改本文件。
 */

/** 官方「preserved thinking」模型 id 片段（规范化后的小写连字符串）。 */
export const PREFIX_BINDING_MODEL_TOKENS = Object.freeze([
  'fable-5-2',
  'mythos-5-2',
  'fable-5-1',
  'mythos-5-1',
  'opus-5-5',
  'sonnet-5-5',
  'haiku-5-5',
])

/**
 * 把任意来源的 model id 归一成「小写、连字符分隔」的字符串。
 * 覆盖：`claude-opus-5-5`、`anthropic/claude-opus-5-5`、Bedrock 的
 * `us.anthropic.claude-opus-5-5-v1:0`、带日期后缀的 `claude-sonnet-5-5-20260101`。
 */
export function normalizeModelId(id) {
  if (typeof id !== 'string') return ''
  return id.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/** 该 id 是否属于官方「preserved thinking」模型列表。 */
export function isPreservedThinkingModelId(id) {
  const normalized = normalizeModelId(id)
  if (normalized === '') return false
  return PREFIX_BINDING_MODEL_TOKENS.some(token => normalized.includes(token))
}

/**
 * 模型是否对 thinking 做前缀绑定（prefix check）。
 *
 * 优先级：
 *   1. `model.thinkingPrefixBinding`（布尔）—— 模型配置可显式声明，覆盖推断；
 *   2. `model.capabilities.thinking_prefix_binding`（布尔）—— 兼容能力表写法；
 *   3. 官方列表匹配 `model.id`。
 * 未知 / 缺字段 → false（不凭猜测改变裁剪策略）。
 */
export function hasThinkingPrefixBinding(model) {
  if (model === null || typeof model !== 'object') return false
  if (typeof model.thinkingPrefixBinding === 'boolean') return model.thinkingPrefixBinding
  const capabilities = model.capabilities
  if (capabilities !== null && typeof capabilities === 'object' &&
      typeof capabilities.thinking_prefix_binding === 'boolean') {
    return capabilities.thinking_prefix_binding
  }
  return isPreservedThinkingModelId(model.id)
}

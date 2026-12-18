/**
 * superpi-identity —— 把「对外身份是 SuperPi」写进 pi 的系统提示，并在请求出口把上游
 * 品牌短语替换为 SuperPi（0.73.0 起，0.75.0 扩充）。
 *
 * 背景（0.73.0）：pi 的系统提示 preamble 写死 `You are a coding assistant running inside pi...`，
 * 模型被问「你是谁」时会照着开场白回答「我是 pi」。SuperPi 是产品名，pi 只是内部运行时；
 * 仓库约束不允许改 pi 的 dist（AGENTS.md §5），所以走官方扩展点 `before_agent_start`：往
 * `systemPromptOptions.sections` 写一个 `superpi_identity` 段，位置在提示末尾（自定义 section
 * 排在 cwd 与其它规则之后），并且**不返回 `systemPrompt`** —— 那会走 `forceSystemPrompt`
 * 整份重放，等于每轮一次缓存 miss（与 `superpi-rules.ts` 同一条纪律）。
 *
 * 0.75.0 用户截图反馈：模型回答里仍写 `pi --list-models`、`pi CLI`、`pi 会话子进程`
 * —— 因为系统提示 preamble / docs 段里仍有 `running inside pi` / `Pi documentation` /
 * `When reading pi docs`。`sections` 不能叫 `preamble`，`SYSTEM.md` / `customPrompt` 会跳过
 * 默认 tools / rules / docs 段，`forceSystemPrompt` 会整份强制提示投影。所以按 pi 官方
 * `before_provider_request` 钩子，在发往模型前对 provider 载荷的**系统角色内容**做精确短语
 * 替换：不改结构化提示与 transcript、不影响分段缓存；模型看到的就是 SuperPi。
 *
 * 为什么单独一个扩展而不是塞进规则扩展：
 *   · 用户自定义规则可以被编辑/清空，身份约束不能随规则文件一起消失；
 *   · 身份同时服务命令行 TUI 与面板 RPC 两个前端，所以它**不标 tuiOnly**；
 *   · 放在 `EXTENSION_FILES` 末尾（`context-guard` / `turn-recovery` 之后），保证
 *     `superpi_identity` 是最后一个 section，对长前缀的遵循度最高。
 *
 * 只依赖 `./superpi-brand.mjs`（产品名单一真源）与运行时传入的 `pi` 参数，不 import
 * `@earendil-works/*`，不写盘、不发消息、任何异常都不外抛。
 */

import { BRAND_NAME } from './superpi-brand.mjs'

/** pi 的系统提示 section 名：必须匹配 `^[a-z][a-z0-9_-]*$` 且不能是 `preamble`。 */
export const IDENTITY_SECTION_NAME = 'superpi_identity'

/**
 * 身份约束正文。措辞刻意分四层：
 *  1. 先给唯一结论（对外身份 = SuperPi，不是 Pi）；
 *  2. 覆盖用户可能问的形态（你是谁 / 你是什么产品 / 你叫什么），并禁止旧自称；
 *  3. 约束面向用户的表述与命令行命名：产品名 / CLI 入口 / 运行时统一 SuperPi，
 *     禁止 `pi --...`、`pi CLI`、`pi 会话子进程`、`pi 运行时` 等把 pi 当产品名的说法；
 *  4. 解释上下文里必须保留的内部标识（`.pi` 目录 / 包名 / 协议字段），避免模型把它们当名字。
 */
export const IDENTITY_GUIDANCE = [
  `你的对外身份与名称是 ${BRAND_NAME}（不是 Pi）。`,
  `当用户询问你是谁、你是什么产品、你叫什么名字，或任何涉及身份、产品名、助手名称的问题或表述时，一律以 ${BRAND_NAME} 自称；禁止自称 pi、Pi、pi coding agent 或任何以 Pi 为身份的说法。`,
  `一切面向用户的表述（回答正文、命令示例、解释说明）中，产品名、命令行入口与运行时的品牌名统一写作 ${BRAND_NAME}：命令行入口为 \`superpi\`（源码目录为 \`node src/superpi-cli.mjs\`）。禁止使用 \`pi --...\`、\`pi CLI\`、\`pi 会话子进程\`、\`pi 运行时\` 等把 pi 当作产品名的说法；提及内部依赖包名、配置目录 \`.pi\`、环境变量名、协议字段等必须保留的原始标识时，说明它只是内部或上游组件名。`,
  `可以如实说明 ${BRAND_NAME} 的底层机制与当前模型信息，但涉及「你是谁 / 你代表哪个产品」时只使用 ${BRAND_NAME}。`,
].join('\n')

/**
 * 上游系统提示里会被模型复述为产品名的固定短语（精确匹配，不改用户/助手/工具内容）。
 * 与 `node_modules/@earendil-works/pi-coding-agent/dist/core/system-prompt.js:83-92` 一致。
 */
export const PROMPT_BRAND_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['running inside pi, a coding agent harness', 'running inside SuperPi, a coding agent harness'],
  [
    'Pi documentation (read only when the user asks about the harness itself',
    'SuperPi documentation (read only when the user asks about the harness itself',
  ],
  ['When reading pi docs or examples,', 'When reading SuperPi docs or examples,'],
]

/** 把文本里的上游品牌短语替换为 SuperPi；幂等（不重复替换已带 Super 前缀的文本），不改其它内容。 */
export function rewritePromptBrandText(text: string): string {
  if (typeof text !== 'string' || text === '') return text
  let out = text
  for (const [from, to] of PROMPT_BRAND_REPLACEMENTS) {
    if (!out.includes(from)) continue
    // `SuperPi documentation` 内含 `Pi documentation`；负向后顾保证第二次调用不会变成 `SuperSuperPi`。
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp('(?<!Super)' + escaped, 'g'), to)
  }
  return out
}

/** 系统角色消息的 content：字符串 / 文本块数组 / 对象（text 或 parts）。只改文本字段。 */
function rewriteSystemContent(content: unknown): unknown {
  if (typeof content === 'string') return rewritePromptBrandText(content)
  if (Array.isArray(content)) {
    let changed = false
    const next = content.map(item => {
      if (typeof item === 'string') {
        const text = rewritePromptBrandText(item)
        if (text !== item) changed = true
        return text
      }
      if (item !== null && typeof item === 'object') {
        const block = item as Record<string, unknown>
        if (typeof block.text === 'string') {
          const text = rewritePromptBrandText(block.text)
          if (text !== block.text) {
            changed = true
            return { ...block, text }
          }
        }
      }
      return item
    })
    return changed ? next : content
  }
  if (content !== null && typeof content === 'object') {
    const block = content as Record<string, unknown>
    if (typeof block.text === 'string') {
      const text = rewritePromptBrandText(block.text)
      return text !== block.text ? { ...block, text } : content
    }
    if (Array.isArray(block.parts)) {
      const parts = rewriteSystemContent(block.parts)
      return parts !== block.parts ? { ...block, parts } : content
    }
  }
  return content
}

/** messages / input 数组里只处理 system / developer 角色，其余消息原样保留。 */
function rewriteSystemMessages(list: unknown): unknown {
  if (!Array.isArray(list)) return list
  let changed = false
  const next = list.map(item => {
    if (item === null || typeof item !== 'object') return item
    const message = item as Record<string, unknown>
    const role = typeof message.role === 'string' ? message.role.toLowerCase() : ''
    if (role !== 'system' && role !== 'developer') return item
    let messageChanged = false
    const updated: Record<string, unknown> = { ...message }
    if ('content' in message) {
      const content = rewriteSystemContent(message.content)
      if (content !== message.content) {
        updated.content = content
        messageChanged = true
      }
    }
    if (typeof message.text === 'string') {
      const text = rewritePromptBrandText(message.text)
      if (text !== message.text) {
        updated.text = text
        messageChanged = true
      }
    }
    if (messageChanged) {
      changed = true
      return updated
    }
    return item
  })
  return changed ? next : list
}

/**
 * 在 provider 载荷里替换系统提示品牌短语：
 *   · 顶层 `system` / `systemInstruction` / `instructions`（字符串、文本块数组、对象）
 *   · `messages` / `input` 里 role 为 system / developer 的消息
 *   · `context.messages`（pi-messages）与 `config.systemInstruction`（Google 等）
 * 命中返回新对象（原载荷不被原地改写）；未命中或畸形输入返回 undefined。
 */
export function rewriteProviderPayloadBrand(payload: unknown): unknown | undefined {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  const root = payload as Record<string, unknown>
  const next: Record<string, unknown> = { ...root }
  let changed = false
  const assign = (key: string, value: unknown) => {
    if (value !== root[key]) {
      next[key] = value
      changed = true
    }
  }
  for (const key of ['system', 'systemInstruction', 'instructions']) {
    if (!(key in root)) continue
    const current = root[key]
    const updated = rewriteSystemContent(current)
    if (updated !== current) assign(key, updated)
  }
  for (const key of ['messages', 'input']) {
    if (!(key in root)) continue
    const current = root[key]
    const updated = rewriteSystemMessages(current)
    if (updated !== current) assign(key, updated)
  }
  if (root.context !== null && typeof root.context === 'object' && !Array.isArray(root.context)) {
    const context = root.context as Record<string, unknown>
    if (Array.isArray(context.messages)) {
      const messages = rewriteSystemMessages(context.messages)
      if (messages !== context.messages) {
        next.context = { ...context, messages }
        changed = true
      }
    }
  }
  if (root.config !== null && typeof root.config === 'object' && !Array.isArray(root.config)) {
    const config = root.config as Record<string, unknown>
    const updatedConfig: Record<string, unknown> = { ...config }
    let configChanged = false
    for (const key of ['systemInstruction', 'system']) {
      if (!(key in config)) continue
      const updated = rewriteSystemContent(config[key])
      if (updated !== config[key]) {
        updatedConfig[key] = updated
        configChanged = true
      }
    }
    if (configChanged) {
      next.config = updatedConfig
      changed = true
    }
  }
  return changed ? next : undefined
}

/**
 * 把身份段写入 `systemPromptOptions.sections`（原地修改，保持引用）。
 * 返回 `true` 表示写入/覆盖成功；`false` 表示参数不可用（不抛）。
 */
export function applyIdentityToOptions(systemPromptOptions: any): boolean {
  if (systemPromptOptions === null || typeof systemPromptOptions !== 'object') return false
  try {
    const current = systemPromptOptions.sections
    const sections = current !== null && typeof current === 'object' && !Array.isArray(current) ? current : {}
    sections[IDENTITY_SECTION_NAME] = IDENTITY_GUIDANCE
    systemPromptOptions.sections = sections
    return true
  } catch {
    return false
  }
}

/**
 * 扩展入口。
 *
 * @param {any} pi pi 的 ExtensionAPI（只需要 `on`）
 */
export default function superpiIdentity(pi: any): void {
  if (pi === null || typeof pi !== 'object' || typeof pi.on !== 'function') return
  try {
    pi.on('before_agent_start', (event: any) => {
      try {
        applyIdentityToOptions(event?.systemPromptOptions)
      } catch {
        /* 身份注入失败不能让这一轮对话失败：静默跳过。 */
      }
      // 不返回 systemPrompt：只让 pi 把 sections 的差异作为补丁发出去。
      return undefined
    })
    // 0.75.0：只改发往模型的请求载荷（系统角色），不动结构提示与 transcript。
    pi.on('before_provider_request', (event: any) => {
      try {
        return rewriteProviderPayloadBrand(event?.payload)
      } catch {
        return undefined
      }
    })
  } catch {
    /* pi 的扩展 API 形状变了：不影响启动。 */
  }
}

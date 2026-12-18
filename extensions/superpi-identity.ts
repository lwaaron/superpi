/**
 * superpi-identity —— 把「对外身份是 SuperPi」写进 pi 的系统提示（0.73.0）。
 *
 * 背景：pi 的系统提示 preamble 写死 `You are a coding assistant running inside pi, a
 * coding agent harness.`，模型被问「你是谁」时会照着开场白回答「我是 pi」。SuperPi
 * 是产品名，pi 只是内部运行时；但仓库约束不允许改 pi 的 dist（AGENTS.md §5），所以
 * 走 pi 官方扩展点 `before_agent_start`：往 `systemPromptOptions.sections` 写一个
 * `superpi_identity` 段，位置在提示末尾（自定义 section 排在 cwd 与其它规则之后），
 * 并且**不返回 `systemPrompt`** —— 那会走 `forceSystemPrompt` 整份重放，等于每轮
 * 一次缓存 miss（与 `superpi-rules.ts` 同一条纪律）。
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
 * 身份约束正文。措辞刻意分三层：
 *  1. 先给唯一结论（对外身份 = SuperPi，不是 Pi）；
 *  2. 覆盖用户可能问的形态（你是谁 / 你是什么产品 / 你叫什么），并禁止旧自称；
 *  3. 解释上下文里为什么还会出现 pi（preamble / 文档 / `.pi` 目录 / RPC），避免
 *     模型为了「忠于系统提示」而在解释里又改口称自己是 pi。
 */
export const IDENTITY_GUIDANCE = [
  `你的对外身份与名称是 ${BRAND_NAME}（不是 Pi）。`,
  `当用户询问你是谁、你是什么产品、你叫什么名字，或任何涉及身份、产品名、助手名称的问题或表述时，一律以 ${BRAND_NAME} 自称；禁止自称 pi、Pi、pi coding agent 或任何以 Pi 为身份的说法。`,
  `上下文其它段落（包括开场白里的 running inside pi、Pi 文档路径、配置目录 .pi、RPC 协议名等）中的 pi 仅指内部运行时或历史组件名，不改变你的对外身份，也不得把内部运行时名当作你的名字。`,
  `可以如实说明 ${BRAND_NAME} 的底层机制与当前模型信息，但涉及「你是谁 / 你代表哪个产品」时只使用 ${BRAND_NAME}。`,
].join('\n')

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
  } catch {
    /* pi 的扩展 API 形状变了：不影响启动。 */
  }
}

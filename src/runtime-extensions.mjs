import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { BRAND_NAME, KEEP_CONFIG_DIR, readBrand } from '../extensions/superpi-brand.mjs'
import { SESSION_CONTROL_FILE } from '../extensions/superpi-session-controls.mjs'

const AGENT_DIR = '_CODING_AGENT_DIR'
const SESSION_DIR = '_CODING_AGENT_SESSION_DIR'
const BRAND_ENV_PREFIX = BRAND_NAME.toUpperCase()
const DEEPSEEK_CHAT_DEFAULTS = {
  supportsDeveloperRole: false,
  maxTokensField: 'max_tokens',
  requiresReasoningContentOnAssistantMessages: true,
  supportsStore: false,
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Ordered by local imports, so these files can also be loaded from Pi's discovery directory.
export const EXTENSION_FILES = [
  ['brand-module', 'superpi-brand.mjs'],
  ['text-bytes-module', 'superpi-text-bytes.mjs'],
  ['turn-verdict-module', 'superpi-turn-verdict.mjs'],
  ['context-guard-module', 'superpi-context-guard.mjs'],
  // 模型能力模块（0.68.0）必须在 context-guard 扩展**之前**：扩展顶层 import 它。
  ['model-capabilities-module', 'superpi-model-capabilities.mjs'],
  ['clipboard-module', 'superpi-clipboard.mjs'],
  // editor 与 tui-output 是 **TUI-only**（第三个字段 true）：只影响 pi 的交互界面，
  // RPC 子进程（面板用）不加载它们 —— `rpcExtensionArgs` 按这个标记排除。
  ['editor', 'superpi-editor.ts', true],
  ['text-integrity', 'superpi-text-integrity.ts'],
  ['rules-module', 'superpi-rules.mjs'],
  ['rules', 'superpi-rules.ts'],
  ['modalities-module', 'superpi-modalities.mjs'],
  ['context-guard', 'superpi-context-guard.ts'],
  // 空转检测（0.69.0）：模块必须在扩展之前（扩展顶层 import 它）。
  ['runaway-guard-module', 'superpi-runaway-guard.mjs'],
  ['runaway-guard', 'superpi-runaway-guard.ts'],
  ['modalities', 'superpi-modalities.ts'],
  ['turn-recovery', 'superpi-turn-recovery.ts'],
  ['ask-user', 'superpi-ask-user.ts'],
  ['verification', 'superpi-verification.mjs'],
  ['review', 'superpi-review.mjs'],
  ['delivery', 'superpi-delivery.ts'],
  // verifier 模块必须排在 verifier 扩展**之前**：扩展在顶层就 import 它，
  // 顺序颠倒会重演 0.15.3 的「resetMeterMemo is not a function」——
  // 那时是模块还没落盘，扩展先被加载。
  ['verifier-module', 'superpi-verifier.mjs'],
  ['verifier', 'superpi-verifier.ts'],
  ['session-controls-protocol', 'superpi-session-controls.mjs'],
  ['session-controls', SESSION_CONTROL_FILE],
  // 0.73.0：SuperPi 身份约束（对外身份是 SuperPi 而非 Pi）。非 TUI-only ——
  // 面板 RPC 与命令行 TUI 都要用它，所以排在所有 before_agent_start 扩展之后，
  // 确保 `superpi_identity` 是系统提示最末一个 section。
  ['identity', 'superpi-identity.ts'],
  // 0.71.0：命令行窗口的 shell 输出预览（最多两行）。TUI-only；它 import
  // ./superpi-editor.ts 的时长格式化（单一真源），所以排在 editor 之后。
  ['tui-output', 'superpi-tui-output.ts', true],
].map(([label, name, tuiOnly]) => ({
  label, name, source: 'extensions/' + name, ...(tuiOnly === true ? { tuiOnly: true } : {}),
}))

/** Resolve SuperPi's paths and project them onto the variable names the selected CLI reads. */
export function runtimeSessionOptions({ packageDir, env = process.env, home = os.homedir(), cwd = process.cwd() } = {}) {
  let config
  if (packageDir) {
    try { config = readBrand(path.join(packageDir, 'package.json')) } catch { /* stock Pi */ }
  }
  const app = typeof config?.name === 'string' && config.name !== '' ? config.name.toUpperCase() : 'PI'
  const envOverrides = {}
  for (const suffix of [AGENT_DIR, SESSION_DIR]) {
    const value = env[BRAND_ENV_PREFIX + suffix] || env[app + suffix] || env['PI' + suffix]
    if (value) envOverrides[app + suffix] = value
  }
  const custom = envOverrides[app + AGENT_DIR]
  let agentDir = path.join(home, config?.configDir || KEEP_CONFIG_DIR, 'agent')
  if (custom === '~') agentDir = home
  else if (custom) agentDir = /^[~][\\/]/.test(custom) ? path.join(home, custom.slice(2)) : path.resolve(cwd, custom)
  return { agentDir, sessionDir: envOverrides[app + SESSION_DIR] ?? '', envOverrides }
}

export function runtimeAgentDir(options) {
  return runtimeSessionOptions(options).agentDir
}

/** Complete explicitly declared DeepSeek Chat Completions settings before Pi loads the profile. */
export function prepareModelCompatibility(agentDir) {
  const file = path.join(agentDir, 'models.json')
  let temp
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile()) return { updated: 0, reason: 'models.json is not a regular file' }
    const source = fs.readFileSync(file)
    let document
    try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source)) } catch {
      return { updated: 0, reason: 'models.json requires valid UTF-8 JSON' }
    }
    if (!isObject(document?.providers)) return { updated: 0 }
    let updated = 0
    for (const provider of Object.values(document.providers)) {
      if (!Array.isArray(provider?.models) || (provider.compat !== undefined && !isObject(provider.compat))) continue
      for (const model of provider.models) {
        if (!isObject(model) || (model.type !== undefined && model.type !== 'chat') ||
          (model.api ?? provider.api) !== 'openai-completions' || typeof model.id !== 'string' ||
          (model.compat !== undefined && !isObject(model.compat))) continue
        const override = provider.modelOverrides?.[model.id]?.compat
        if (override !== undefined && !isObject(override)) continue
        const effective = { ...provider.compat, ...model.compat, ...override }
        if (effective.thinkingFormat !== 'deepseek') continue
        const defaults = Object.entries(DEEPSEEK_CHAT_DEFAULTS).filter(([key]) => !Object.hasOwn(effective, key))
        if (defaults.length === 0) continue
        model.compat = { ...model.compat, ...Object.fromEntries(defaults) }
        updated += 1
      }
    }
    if (updated === 0) return { updated }
    temp = file + '.' + randomUUID() + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(document, null, 2) + '\n', { flag: 'wx', mode: stat.mode & 0o777 })
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(source)) {
      return { updated: 0, reason: 'models.json changed during preparation' }
    }
    fs.renameSync(temp, file)
    temp = undefined
    return { updated }
  } catch (error) {
    if (error?.code === 'ENOENT' && !temp) return { updated: 0 }
    return { updated: 0, reason: 'could not prepare models.json (' + (error?.code ?? 'error') + ')' }
  } finally {
    if (temp) try { fs.rmSync(temp, { force: true }) } catch { /* The model file is still the source of truth. */ }
  }
}

function readInstalled(file) {
  try { return fs.readFileSync(file) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function extensionFilesAt(root, dir) {
  return EXTENSION_FILES.map(entry => {
    const source = path.join(root, entry.source)
    const target = path.join(dir, entry.name)
    const from = readInstalled(source)
    const to = readInstalled(target)
    return {
      label: entry.label, source, target, sourceExists: from !== null, targetExists: to !== null,
      identical: from !== null && to !== null && from.equals(to), tuiOnly: entry.tuiOnly === true,
    }
  })
}

export function syncExtensionFiles(root, dir) {
  const files = extensionFilesAt(root, dir)
  const missing = files.find(file => !file.sourceExists)
  if (missing) throw new Error('SuperPi extension missing from package: ' + missing.source)
  fs.mkdirSync(dir, { recursive: true })
  for (const file of files) {
    if (file.identical) continue
    if (file.targetExists) fs.copyFileSync(file.target, file.target + '.bak')
    const temp = path.join(dir, '.' + path.basename(file.target) + '.' + randomUUID() + '.tmp')
    try {
      fs.copyFileSync(file.source, temp)
      fs.renameSync(temp, file.target)
    } finally {
      fs.rmSync(temp, { force: true })
    }
  }
  return files
}

/** Use the same paths as TUI discovery. Pi deduplicates explicit and discovered paths. */
export function rpcExtensionArgs(root, agentDir) {
  return syncExtensionFiles(root, path.join(agentDir, 'extensions'))
    .filter(file => !file.tuiOnly && file.target.endsWith('.ts'))
    .flatMap(file => ['--extension', file.target])
}

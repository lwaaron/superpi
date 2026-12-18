#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BRAND_NAME } from '../extensions/superpi-brand.mjs'
import { preparePiRuntime, resolvePiRuntime } from './pi-runtime.mjs'
import { prepareModelCompatibility, runtimeSessionOptions, syncExtensionFiles } from './runtime-extensions.mjs'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const runtime = resolvePiRuntime({ pluginRoot })

if (runtime.cliPath === '') {
  console.error(BRAND_NAME + ' runtime not found. Install it or set SUPERPI_CLI_PATH.')
  process.exitCode = 1
} else {
  try { preparePiRuntime(runtime) } catch (error) {
    console.warn(BRAND_NAME + ' could not configure the CLI name: ' + String(error?.message ?? error))
  }
  const { agentDir, envOverrides } = runtimeSessionOptions({ packageDir: runtime.packageDir })
  Object.assign(process.env, envOverrides)
  /**
   * 上游版本检查关闭（0.71.0）。
   *
   * pi 1.5.2 是固定基线（已二次开发、不再从上游升级），而 pi 的 `Update Available`
   * 通知在 `InteractiveMode.showNewVersionNotification()` 里**无条件**带一行
   * `Changelog: https://pi.dev/changelog` 并提示 `Run SuperPi update` —— 既与
   * 「不再从上游升级」矛盾，pi 也没有单独隐藏那一行的扩展点。官方开关是环境变量
   * `PI_SKIP_VERSION_CHECK`（`docs/environment-variables.md`：Disable the pi.dev
   * latest-version request）：在加载 pi 入口前设好，`checkForNewPiVersion()` 直接返回
   * undefined，整块通知（含 `Changelog:` 行）不再出现。显式非空值保持原样。
   */
  if (!process.env.PI_SKIP_VERSION_CHECK) process.env.PI_SKIP_VERSION_CHECK = '1'
  /**
   * 插件根目录（0.73.0）：命令行窗口里的 `New session` 按钮要新开一个同目录的
   * SuperPi 会话窗口，而安装到 `<agentDir>/extensions/` 的扩展自身不知道仓库位置。
   * 启动入口是唯一知道 `pluginRoot` 的地方，所以在加载 pi 之前写进环境，由扩展读取
   * 后拼出 `tools/launch-both.ps1 -NoWeb -Resume new -WorkDir <cwd>`。显式非空值保留。
   */
  if (!process.env.SUPERPI_PLUGIN_ROOT) process.env.SUPERPI_PLUGIN_ROOT = pluginRoot

  // The Windows launcher uses this when the caller explicitly skips installation.
  const skipSync = process.argv[2] === '--superpi-skip-extension-sync'
  if (skipSync) process.argv.splice(2, 1)
  const separator = process.argv.indexOf('--', 2)
  const flags = process.argv.slice(2, separator === -1 ? undefined : separator)
  const metadataOnly = flags.some(flag => ['--help', '-h', '--version', '-v'].includes(flag))
  if (!metadataOnly) {
    const compatibility = prepareModelCompatibility(agentDir)
    if (compatibility.reason) console.warn(BRAND_NAME + ' could not prepare model compatibility: ' + compatibility.reason)
  }
  if (!skipSync && !metadataOnly && !flags.some(flag => ['--no-extensions', '-ne'].includes(flag))) {
    try { syncExtensionFiles(pluginRoot, path.join(agentDir, 'extensions')) } catch (error) {
      console.warn(BRAND_NAME + ' could not sync extensions: ' + String(error?.message ?? error))
    }
  }

  process.argv[1] = runtime.cliPath
  await import(pathToFileURL(runtime.cliPath).href)
}

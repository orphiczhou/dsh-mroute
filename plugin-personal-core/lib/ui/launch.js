/**
 * 浮窗进程管理：复用本机已缓存的 Electron（大肥鱼 orb 下载的那份），
 * 不随插件分发 244MB 运行时；找不到时只 warn，不影响 Host 工具。
 *
 * 纪律：
 * - 启动子进程必须删掉 ELECTRON_RUN_AS_NODE（DSH 桌面宿主本身带这个标记），
 *   否则 Windows 会把 Electron 当 Node 启动，窗口永远不出现。
 * - URL 里带一次性 token，禁止写日志。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HELPER_MAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helper.cjs')

/** 在常见位置找 Electron；env 优先，便于测试/换版本。 */
export function resolveElectronBinary(env = process.env, platform = process.platform) {
  const candidates = []
  if (typeof env.DSH_PERSONAL_CORE_ELECTRON === 'string' && env.DSH_PERSONAL_CORE_ELECTRON !== '') {
    candidates.push(env.DSH_PERSONAL_CORE_ELECTRON)
  }
  const orbRuntime = path.join(os.homedir(), '.dsh', 'dsh-orb', 'electron-runtime')
  candidates.push(path.join(orbRuntime, platform === 'win32' ? 'electron.exe' : 'electron'))
  // 少数环境把 orb 的运行时放在 DSH_HOME 下。
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '') {
    candidates.push(path.join(env.DSH_HOME, 'dsh-orb', 'electron-runtime', platform === 'win32' ? 'electron.exe' : 'electron'))
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      // ignore
    }
  }
  return undefined
}

function cleanEnv(extra) {
  const env = { ...process.env, ...extra }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

/**
 * 启动浮窗。返回 { child, stop }；不等待窗口 ready（页面由 Host 路由提供）。
 * @param {object} options
 * @param {string} options.binary
 * @param {string} options.url
 * @param {string} options.userData
 * @param {boolean} [options.alwaysOnTop]
 * @param {number} [options.width]
 * @param {number} [options.height]
 */
export function spawnHelper(options) {
  if (!options?.binary || !existsSync(options.binary)) {
    throw new Error('找不到 Electron 运行时：先安装 dsh-orb（会下载 Electron），或设置 DSH_PERSONAL_CORE_ELECTRON 指向 electron 可执行文件')
  }
  if (typeof options.url !== 'string' || options.url === '') throw new Error('浮窗 URL 为空')
  try {
    mkdirSync(options.userData, { recursive: true })
  } catch {
    // 目录不可写时交给 Electron 自己报错，不阻断注册。
  }
  const child = spawn(options.binary, [
    `--user-data-dir=${options.userData}`,
    HELPER_MAIN,
  ], {
    env: cleanEnv({
      DSH_PC_UI_URL: options.url,
      DSH_PC_UI_PROFILE: options.userData,
      DSH_PC_UI_WIDTH: String(options.width ?? 420),
      DSH_PC_UI_HEIGHT: String(options.height ?? 720),
      DSH_PC_UI_ALWAYS_ON_TOP: options.alwaysOnTop === false ? '0' : '1',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  // 只透传不含 token 的日志；URL 一律不打印。
  const log = (chunk) => {
    const text = String(chunk)
    if (!text.trim()) return
    if (text.includes(options.url)) return
    process.stderr.write(`[personal-core ui] ${text}`)
  }
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', log)
  child.stderr?.on('data', log)
  let stopped = false
  return {
    child,
    stop() {
      if (stopped) return
      stopped = true
      try { child.kill() } catch { /* ignore */ }
    },
  }
}

export { HELPER_MAIN }

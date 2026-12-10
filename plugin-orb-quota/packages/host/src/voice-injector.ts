/**
 * WeChat voice-input injector for P2.3a (ported from
 * plugin-personal-core/lib/voice/injector.js, MIT, see NOTICE.md).
 *
 * One instance owns one resident PowerShell child running injector.ps1.
 * Commands are queued serially so a start and a stop can never interleave.
 * `start` sends Ctrl+Win down and HOLDS it; `stop` releases. Every failure
 * path releases the keys (script `finally`, stdin close, then kill), so a
 * crash can never leave the Win key stuck. Windows only; never touches audio
 * or transcript text.
 */

import { spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DEFAULT_TIMEOUT_MS = 8_000
const QUIT_TIMEOUT_MS = 2_000
// P2.3a task order: try pwsh 7 first, then the Windows-built-in PowerShell 5.1.
const SHELLS = ['pwsh', 'powershell'] as const

/** Packaged script, copied next to the built host entry by `scripts/copy-injector.mjs`. */
const BUNDLED_INJECTOR_SCRIPT = fileURLToPath(new URL('./injector.ps1', import.meta.url))

/** Default injector script, next to the personal-core checkout this was designed against. */
export const DEFAULT_INJECTOR_SCRIPT = 'D:\\Codes\\DSH小插件\\plugin-personal-core\\lib\\voice\\injector.ps1'

/**
 * Resolve the injector script path: `PERSONAL_CORE_VOICE_INJECTOR` env first,
 * then the script shipped inside this package, then the known local checkout.
 */
export function resolveInjectorScript(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.PERSONAL_CORE_VOICE_INJECTOR
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return existsSync(BUNDLED_INJECTOR_SCRIPT) ? BUNDLED_INJECTOR_SCRIPT : DEFAULT_INJECTOR_SCRIPT
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : String(error)
}

/**
 * Wait for a child to exit; a dead child resolves immediately.
 * @returns true when the child exited, false when the timeout ran out.
 */
function waitForExit(child: ChildProcess | undefined, timeoutMs: number): Promise<boolean> {
  if (child === undefined) return Promise.resolve(true)
  if (child.exitCode !== null && child.exitCode !== undefined) return Promise.resolve(true)
  if (child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      child.removeListener('exit', onExit)
      resolve(false)
    }, timeoutMs)
    function onExit(): void {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(true)
    }
    child.once('exit', onExit)
  })
}

interface InjectorOptions {
  readonly scriptPath: string
  readonly log?: (message: string) => void
  /** Test seam: replaces child_process.spawn. */
  readonly spawn?: typeof spawnProcess
  /** Test seam: replaces process.platform. */
  readonly platform?: NodeJS.Platform
  /** Test seam: replaces the script-existence check. */
  readonly scriptExists?: (path: string) => boolean
  readonly timeoutMs?: number
}

interface Pending {
  resolve: (line: string) => void
  reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

interface ReadyWaiter {
  resolve(): void
  reject(error: Error): void
}

/** State snapshot of the resident injector child. */
export interface InjectorStatus {
  readonly running: boolean
  readonly held: boolean
  readonly childPid: number | null
}

export class VoiceInjector {
  private readonly scriptPath: string
  private readonly log: (message: string) => void
  private readonly spawn: typeof spawnProcess
  private readonly platform: NodeJS.Platform
  private readonly timeoutMs: number
  private readonly scriptExists: (path: string) => boolean
  private child: ChildProcess | undefined
  private held = false
  private disposed = false
  private disposing = false
  private recoverNextSpawn = false
  private buffer = ''
  private pending: Pending | undefined
  private readyWaiter: ReadyWaiter | undefined
  private readyPromise: Promise<void> | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: InjectorOptions) {
    if (typeof options.scriptPath !== 'string' || options.scriptPath.trim() === '') {
      throw new TypeError('VoiceInjector 需要 scriptPath（injector.ps1 的绝对路径）')
    }
    this.scriptPath = options.scriptPath
    this.log = typeof options.log === 'function' ? options.log : () => {}
    this.spawn = options.spawn ?? spawnProcess
    this.platform = options.platform ?? process.platform
    this.timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
    this.scriptExists = options.scriptExists ?? existsSync
  }

  /** Current state; `held` only means something while the child lives. */
  status(): InjectorStatus {
    const child = this.child
    const running = child !== undefined && child.exitCode === null
    return { running, held: running ? this.held : false, childPid: running && child.pid !== undefined ? child.pid : null }
  }

  /** Push-to-talk press: ensures the child is READY, then sends VOICE|start. Idempotent. */
  async start(): Promise<{ held: boolean; changed: boolean }> {
    this.assertUsable()
    return this.enqueue(async () => {
      if (this.held) return { held: true, changed: false }
      await this.sendLine('VOICE|start', 'start')
      this.held = true
      return { held: true, changed: true }
    })
  }

  /** Push-to-talk release: sends VOICE|stop. Idempotent and never spawns a child just to stop. */
  async stop(): Promise<{ held: boolean; changed: boolean }> {
    this.assertUsable()
    return this.enqueue(async () => {
      if (!this.held) return { held: false, changed: false }
      await this.sendLine('VOICE|stop', 'stop')
      this.held = false
      return { held: false, changed: true }
    })
  }

  /**
   * Release everything: best-effort stop, QUIT, wait, kill. Never throws, so it
   * is safe in a `finally` / plugin dispose chain.
   */
  async dispose(): Promise<void> {
    if (this.disposed || this.disposing) return
    this.disposing = true
    const child = this.child
    if (child === undefined) {
      this.disposing = false
      this.disposed = true
      return
    }
    if (this.held) {
      try {
        await this.enqueue(async () => {
          if (!this.held) return
          try {
            await this.sendLine('VOICE|stop', 'stop')
            this.held = false
          } catch (error) {
            this.log(`语音注入器 dispose 释放按键失败：${messageOf(error)}`)
          }
        })
      } catch (error) {
        this.log(`语音注入器 dispose 释放按键失败：${messageOf(error)}`)
      }
    }
    try {
      await this.enqueue(async () => {
        // The child may have exited meanwhile; never spawn one just to quit.
        if (this.child === undefined) return
        await this.sendLine('QUIT')
      })
    } catch (error) {
      this.log(`语音注入器 QUIT 失败：${messageOf(error)}`)
    }
    if (!await waitForExit(child, QUIT_TIMEOUT_MS)) {
      try {
        child.kill()
      } catch (error) {
        this.log(`语音注入器 kill 失败：${messageOf(error)}`)
      }
    }
    this.child = undefined
    this.held = false
    this.disposing = false
    this.disposed = true
  }

  // ---- internals ----

  private assertUsable(): void {
    if (this.platform !== 'win32') {
      throw new Error(`语音注入器仅支持 Windows（当前平台：${String(this.platform)}）`)
    }
    if (this.disposed) {
      throw new Error('语音注入器已释放，请创建新的实例')
    }
  }

  /** Serial queue: a failed task still lets the next one run. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** Ensure the child exists and has reported READY (queue tasks only). */
  private async ensureChild(): Promise<void> {
    this.assertUsable()
    if (this.child !== undefined) return
    if (this.readyPromise === undefined) {
      this.readyPromise = this.spawnAnyShell().finally(() => {
        this.readyPromise = undefined
      })
    }
    await this.readyPromise
  }

  private async spawnAnyShell(): Promise<void> {
    if (!this.scriptExists(this.scriptPath)) {
      throw new Error(`找不到语音注入器脚本：${this.scriptPath}`)
    }
    const failures: string[] = []
    for (const shell of SHELLS) {
      try {
        await this.spawnShell(shell)
        return
      } catch (error) {
        failures.push(`${shell}：${messageOf(error)}`)
        this.resetChildState()
      }
    }
    throw new Error(`无法启动语音注入器（${failures.join('；')}）`)
  }

  private spawnShell(shell: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env }
      if (this.recoverNextSpawn) env.PC_VOICE_RECOVER = '1'
      let child: ChildProcess
      try {
        child = this.spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env })
      } catch (error) {
        reject(new Error(`启动 ${shell} 失败：${messageOf(error)}`))
        return
      }
      this.child = child
      this.buffer = ''
      let settled = false
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.readyWaiter = undefined
        if (error !== undefined) {
          this.resetChildState()
          reject(error)
          return
        }
        this.recoverNextSpawn = false
        resolve()
      }
      const timer = setTimeout(() => {
        // Detach the hung child before finish() clears state, so it is not dropped.
        const hung = this.child === child ? child : undefined
        if (hung !== undefined) {
          this.child = undefined
          this.readyWaiter = undefined
          this.held = false
          this.recoverNextSpawn = true
        }
        finish(new Error(`${shell} 未在 ${this.timeoutMs}ms 内报告 READY`))
        if (hung !== undefined) this.releaseChildProcess(hung, '启动超时')
      }, this.timeoutMs)
      this.readyWaiter = {
        resolve: () => finish(),
        reject: (error) => finish(error),
      }
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => this.onData(chunk))
      child.stderr?.setEncoding('utf8')
      child.on('error', (error: Error) => {
        finish(new Error(`${shell} 启动失败：${messageOf(error)}`))
      })
      child.on('exit', (code, signal) => this.onExit(child, code, signal))
    })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      this.onLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  private onLine(rawLine: string): void {
    const line = rawLine.trim()
    if (line === '') return
    // READY only appears at startup; command replies are OK|... / ERR|... / BYE.
    if (line.startsWith('READY')) {
      this.readyWaiter?.resolve()
      return
    }
    const pending = this.pending
    if (pending === undefined) {
      this.log(`语音注入器未知输出：${line.slice(0, 200)}`)
      return
    }
    this.pending = undefined
    clearTimeout(pending.timer)
    pending.resolve(line)
  }

  /**
   * Send one protocol line and await one reply line (queue tasks only).
   * @param expected expected OK payload; omit to accept OK|* / BYE.
   */
  private async sendLine(line: string, expected?: string): Promise<string> {
    await this.ensureChild()
    const child = this.child
    if (child === undefined) {
      throw new Error('语音注入器子进程不可用')
    }
    const stdin = child.stdin
    if (stdin === undefined || stdin === null || !stdin.writable) {
      throw new Error('语音注入器输入管道不可用')
    }
    const label = line === 'QUIT' ? '退出' : line
    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined
        this.abandonChild(`命令超时：${label}`)
        reject(new Error(`语音注入器命令超时（${this.timeoutMs}ms）：${label}`))
      }, this.timeoutMs)
      this.pending = { resolve, reject, timer }
      try {
        stdin.write(`${line}\n`, (error) => {
          if (error === undefined || error === null) return
          clearTimeout(timer)
          this.pending = undefined
          reject(new Error(`语音注入器写入失败：${messageOf(error)}`))
        })
      } catch (error) {
        clearTimeout(timer)
        this.pending = undefined
        reject(new Error(`语音注入器写入失败：${messageOf(error)}`))
      }
    })
    return this.parse(reply, expected)
  }

  private parse(reply: string, expected: string | undefined): string {
    const parts = reply.split('|')
    const code = parts[0]
    const detail = parts.slice(1).join('|')
    if (code === 'ERR') {
      throw new Error(`语音注入器命令失败：${detail !== '' ? detail : '未知错误'}`)
    }
    if (expected === undefined) {
      if (code === 'OK' || code === 'BYE') return detail
      throw new Error(`语音注入器返回意外响应：${reply.slice(0, 200)}`)
    }
    if (code !== 'OK') {
      throw new Error(`语音注入器返回意外响应：${reply.slice(0, 200)}`)
    }
    if (detail !== expected) {
      throw new Error(`语音注入器响应不匹配：期望 ${expected}，实际 ${detail !== '' ? detail : '(空)'}`)
    }
    return detail
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    const isCurrent = this.child === child
    const waiter = isCurrent ? this.readyWaiter : undefined
    if (isCurrent) {
      const wasHeld = this.held
      this.resetChildState()
      if (wasHeld) {
        this.log('语音注入器在按住状态下退出：下次启动会补发按键释放')
      }
    }
    waiter?.reject(new Error(`语音注入器启动失败：子进程退出（code=${code}${signal !== null ? `，signal=${signal}` : ''}）`))
    if (isCurrent && !this.disposed) {
      this.log(`语音注入器退出（code=${code}${signal !== null ? `，signal=${signal}` : ''}）`)
    }
  }

  /** Clear child state; a death while held marks the next spawn for key-up recovery. */
  private resetChildState(): void {
    this.child = undefined
    this.buffer = ''
    this.readyWaiter = undefined
    if (this.held) {
      this.held = false
      this.recoverNextSpawn = true
    }
    this.rejectPending(new Error('语音注入器子进程已退出'))
  }

  private rejectPending(error: Error): void {
    const pending = this.pending
    if (pending === undefined) return
    this.pending = undefined
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  /** Abandon the child: close stdin so the script's finally releases keys; kill after 1s. */
  private abandonChild(reason: string): void {
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    this.held = false
    this.recoverNextSpawn = true
    this.releaseChildProcess(child, reason)
  }

  private releaseChildProcess(child: ChildProcess, reason: string): void {
    this.log(`放弃语音注入器子进程：${reason}；下次启动会补发按键释放`)
    try {
      child.stdin?.end()
    } catch (error) {
      this.log(`关闭语音注入器 stdin 失败：${messageOf(error)}`)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already exited */
      }
    }, 1_000)
    timer.unref()
  }
}

const WECHAT_PROCESS_NAMES = ['WeChat.exe', 'Weixin.exe']

/** True when a WeChat desktop process is running (either executable generation). */
export async function wechatRunning(exec: typeof execFile = execFile, timeoutMs = 3_000): Promise<boolean> {
  for (const name of WECHAT_PROCESS_NAMES) {
    const found = await new Promise<boolean>((resolve) => {
      execFile('tasklist', ['/FO', 'CSV', '/FI', `IMAGENAME eq ${name}`], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
        if (error !== undefined && error !== null) {
          resolve(false)
          return
        }
        resolve(String(stdout).toLowerCase().includes(name.toLowerCase()))
      })
    })
    if (found) return true
  }
  return false
}

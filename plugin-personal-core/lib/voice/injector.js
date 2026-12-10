/**
 * VoiceInjector：常驻 PowerShell 注入器（lib/voice/injector.ps1）的 Node 管理器。
 *
 * 设计要点：
 * - 单例式进程：一个实例只养一个 pwsh/powershell 子进程；进程死了下次 start 自动重启。
 * - 串行队列：start/stop/dispose 全部排队执行，避免「start 与 stop 的响应错位」。
 * - 状态机：只有收到 OK|start 才置 held=true，只有收到 OK|stop 才置 held=false；
 *   重复 start/stop 在 held 状态上短路，不会重复按键。
 * - 超时 8s：任何命令超时都 reject（不静默），并优雅放弃子进程（关 stdin 让 PS 的
 *   finally 释放按键，1s 后仍未退出才 kill）。
 * - 崩溃恢复：子进程在 held=true 时意外退出，下次拉起会带 PC_VOICE_RECOVER=1，
 *   由脚本在 READY 之前补发 key-up，避免卡键。
 * - 仅 Windows；不接触音频/转写内容，也不写用户路径（脚本路径由调用方传入）。
 */
import { spawn as spawnProcess } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'

const DEFAULT_TIMEOUT_MS = 8000
const QUIT_TIMEOUT_MS = 2000
// Windows 自带 PowerShell 5.1 一定存在；pwsh 7 是可选的第二选择。
const SHELLS = ['powershell', 'pwsh']

const messageOf = (error) => (error && error.message ? error.message : String(error))

/**
 * 等子进程退出；已退出/被 kill 的立即返回 true。
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} true=已退出，false=超时仍在
 */
function waitForExit(child, timeoutMs) {
  if (!child) return Promise.resolve(true)
  if (child.exitCode !== null && child.exitCode !== undefined) return Promise.resolve(true)
  if (child.signalCode) return Promise.resolve(true)
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      child.removeListener('exit', onExit)
      resolve(false)
    }, timeoutMs)
    function onExit() {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(true)
    }
    child.once('exit', onExit)
  })
}

export class VoiceInjector {
  /**
   * @param {object} options
   * @param {string} options.scriptPath injector.ps1 的绝对路径
   * @param {(message: string) => void} [options.log] 诊断日志（不含音频/转写内容）
   * @param {Function} [options.spawn] 仅测试用：替换 child_process.spawn
   * @param {string} [options.platform] 仅测试用：替换 process.platform
   * @param {number} [options.timeoutMs] 命令/启动超时，默认 8000
   */
  constructor({ scriptPath, log = () => {}, spawn = spawnProcess, platform = process.platform, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (!scriptPath || typeof scriptPath !== 'string') {
      throw new TypeError('VoiceInjector 需要 scriptPath（injector.ps1 的绝对路径）')
    }
    this.scriptPath = scriptPath
    this.log = typeof log === 'function' ? log : () => {}
    this.spawn = spawn
    this.platform = platform
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS

    this.child = undefined
    this.held = false
    this.disposed = false
    this.disposing = false
    this.recoverNextSpawn = false
    this.buffer = ''
    this.stderrTail = ''
    this.pending = undefined
    this.readyWaiter = undefined
    this.readyPromise = undefined
    this.queue = Promise.resolve()
  }

  /** 当前状态快照。held 只有在子进程存活时才有意义。 */
  status() {
    const child = this.child
    const running = Boolean(child && child.exitCode === null)
    return {
      running,
      held: running ? this.held : false,
      childPid: running ? child.pid : null,
    }
  }

  /** 按住说话：确保子进程就绪后发 VOICE|start。重复调用不重复按键。 */
  async start() {
    this.#assertUsable()
    return this.#enqueue(async () => {
      if (this.held) return { held: true, changed: false }
      await this.#sendLine('VOICE|start', 'start')
      this.held = true
      return { held: true, changed: true }
    })
  }

  /** 松开：发 VOICE|stop。未按住时直接成功（幂等），也不会为它拉起子进程。 */
  async stop() {
    this.#assertUsable()
    return this.#enqueue(async () => {
      if (!this.held) return { held: false, changed: false }
      await this.#sendLine('VOICE|stop', 'stop')
      this.held = false
      return { held: false, changed: true }
    })
  }

  /**
   * 预热：拉起子进程并跑一次 PING，不注入任何按键。
   *
   * 首次启动要付 PowerShell 冷启动 + Add-Type 编译（实测 READY 约 2.6s），
   * 空闲时先付掉，真正的 Alt 点按才不会被冷启动拖到松开之后。失败只记日志
   * （下次 start 会重新拉起），不抛错、不改变 held。
   */
  async prewarm() {
    this.#assertUsable()
    return this.#enqueue(async () => {
      try {
        await this.#ensureChild()
        await this.#sendLine('PING', 'PONG')
        return { ready: true }
      } catch (error) {
        this.log(`语音注入器预热失败：${messageOf(error)}`)
        return { ready: false }
      }
    })
  }

  /**
   * 释放资源：尽力 stop → QUIT → 等退出 → 超时 kill；之后不再拉起。
   * 该方法不抛错（失败只记日志），便于放在 finally 里。
   */
  async dispose() {
    if (this.disposed || this.disposing) return
    this.disposing = true
    const child = this.child
    if (!child) {
      this.disposing = false
      this.disposed = true
      return
    }

    if (this.held) {
      try {
        await this.#enqueue(async () => {
          if (!this.held) return
          try {
            await this.#sendLine('VOICE|stop', 'stop')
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
      await this.#enqueue(async () => {
        // 子进程在这期间已经退出时不要再拉起一个新进程。
        if (!this.child) return
        await this.#sendLine('QUIT')
      })
    } catch (error) {
      this.log(`语音注入器 QUIT 失败：${messageOf(error)}`)
    }

    const exited = await waitForExit(child, QUIT_TIMEOUT_MS)
    if (!exited) {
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

  // ---- 内部实现 ----

  #assertUsable() {
    if (this.platform !== 'win32') {
      throw new Error(`语音注入器仅支持 Windows（当前平台：${this.platform}）`)
    }
    if (this.disposed) {
      throw new Error('语音注入器已释放，请创建新的实例')
    }
  }

  /** 串行队列：前一个任务失败也继续执行下一个。 */
  #enqueue(task) {
    const run = this.queue.then(task, task)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  /** 确保子进程存在且已 READY（仅可在队列任务内调用）。 */
  async #ensureChild() {
    this.#assertUsable()
    if (this.child) return
    if (!this.readyPromise) {
      this.readyPromise = this.#spawnAnyShell().finally(() => {
        this.readyPromise = undefined
      })
    }
    await this.readyPromise
  }

  async #spawnAnyShell() {
    if (!fs.existsSync(this.scriptPath)) {
      throw new Error(`找不到语音注入器脚本：${this.scriptPath}`)
    }
    const failures = []
    for (const shell of SHELLS) {
      try {
        await this.#spawnShell(shell)
        return
      } catch (error) {
        failures.push(`${shell}：${messageOf(error)}`)
        this.#resetChildState()
      }
    }
    throw new Error(`无法启动语音注入器（${failures.join('；')}）`)
  }

  #spawnShell(shell) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env }
      if (this.recoverNextSpawn) env.PC_VOICE_RECOVER = '1'

      let child
      try {
        child = this.spawn(
          shell,
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env },
        )
      } catch (error) {
        reject(new Error(`启动 ${shell} 失败：${messageOf(error)}`))
        return
      }

      this.child = child
      this.buffer = ''
      this.stderrTail = ''

      let settled = false
      const finish = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.readyWaiter = undefined
        if (error) {
          this.#resetChildState()
          reject(error)
          return
        }
        this.recoverNextSpawn = false
        resolve()
      }

      const timer = setTimeout(() => {
        // 先把超时的子进程脱钩，finish() 的状态清理才不会把它丢掉。
        const hung = this.child === child ? child : undefined
        if (hung) {
          this.child = undefined
          this.readyWaiter = undefined
          this.held = false
          this.recoverNextSpawn = true
        }
        finish(new Error(`${shell} 未在 ${this.timeoutMs}ms 内报告 READY`))
        if (hung) this.#releaseChildProcess(hung, '启动超时')
      }, this.timeoutMs)

      this.readyWaiter = {
        resolve: () => finish(),
        reject: (error) => finish(error),
      }

      child.stdout?.setEncoding?.('utf8')
      child.stdout?.on('data', (chunk) => this.#onData(chunk))
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on('data', (chunk) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-2000)
      })

      child.on('error', (error) => {
        finish(new Error(`${shell} 启动失败：${messageOf(error)}`))
      })
      child.on('exit', (code, signal) => this.#onExit(child, code, signal))
    })
  }

  #onData(chunk) {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      this.#onLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  #onLine(rawLine) {
    const line = rawLine.trim()
    if (line === '') return

    // READY 只在启动阶段出现；命令响应是 OK|... / ERR|... / BYE。
    if (line === 'READY|1' || line.startsWith('READY')) {
      const waiter = this.readyWaiter
      if (waiter) waiter.resolve()
      return
    }

    const pending = this.pending
    if (!pending) {
      this.log(`语音注入器未知输出：${line.slice(0, 200)}`)
      return
    }
    this.pending = undefined
    clearTimeout(pending.timer)
    pending.resolve(line)
  }

  /**
   * 发一条命令并等一行响应（仅可在队列任务内调用）。
   * @param {string} line 已限定的协议命令
   * @param {string} [expected] 期望的 OK 载荷；省略时接受 OK|* / BYE
   */
  async #sendLine(line, expected) {
    await this.#ensureChild()
    const child = this.child
    if (!child || !child.stdin || !child.stdin.writable) {
      throw new Error('语音注入器输入管道不可用')
    }
    const label = line === 'QUIT' ? '退出' : line === 'PING' ? '心跳' : line
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined
        this.#abandonChild(`命令超时：${label}`)
        reject(new Error(`语音注入器命令超时（${this.timeoutMs}ms）：${label}`))
      }, this.timeoutMs)

      this.pending = { resolve, reject, timer }

      try {
        child.stdin.write(`${line}\n`, (error) => {
          if (!error) return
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

    return this.#parse(reply, expected)
  }

  #parse(reply, expected) {
    const text = String(reply)
    const parts = text.split('|')
    const code = parts[0]
    const detail = parts.slice(1).join('|')

    if (code === 'ERR') {
      throw new Error(`语音注入器命令失败：${detail || '未知错误'}`)
    }
    if (expected === undefined) {
      if (code === 'OK' || code === 'BYE') return detail
      throw new Error(`语音注入器返回意外响应：${text.slice(0, 200)}`)
    }
    if (code !== 'OK') {
      throw new Error(`语音注入器返回意外响应：${text.slice(0, 200)}`)
    }
    if (detail !== expected) {
      throw new Error(`语音注入器响应不匹配：期望 ${expected}，实际 ${detail || '(空)'}`)
    }
    return detail
  }

  #onExit(child, code, signal) {
    const isCurrent = this.child === child
    // 先取 waiter：resetChildState 会清掉它。
    const waiter = isCurrent ? this.readyWaiter : undefined
    if (isCurrent) {
      const wasHeld = this.held
      this.#resetChildState()
      if (wasHeld) {
        this.log('语音注入器在按住状态下退出：下次启动会补发按键释放')
      }
    }

    if (waiter) {
      waiter.reject(new Error(`语音注入器启动失败：子进程退出（code=${code}${signal ? `，signal=${signal}` : ''}）`))
    }

    if (isCurrent && !this.disposed) {
      this.log(`语音注入器退出（code=${code}${signal ? `，signal=${signal}` : ''}）`)
    }
  }

  /** 清空子进程相关状态；若退出时仍按住，标记下次拉起需补发释放。 */
  #resetChildState() {
    this.child = undefined
    this.buffer = ''
    this.readyWaiter = undefined
    if (this.held) {
      this.held = false
      this.recoverNextSpawn = true
    }
    this.#rejectPending(new Error('语音注入器子进程已退出'))
  }

  #rejectPending(error) {
    const pending = this.pending
    if (!pending) return
    this.pending = undefined
    clearTimeout(pending.timer)
    pending.reject(error)
  }

  /**
   * 放弃当前子进程：先关 stdin 让脚本的 finally 释放按键并自然退出，
   * 1s 后仍未退出才 kill（kill 不会执行 finally，所以只作最后手段）。
   */
  #abandonChild(reason) {
    const child = this.child
    if (!child) return
    this.child = undefined
    this.held = false
    this.recoverNextSpawn = true
    this.#releaseChildProcess(child, reason)
  }

  /** 关 stdin 让脚本自行释放并退出；1s 后仍在才 kill（kill 不会执行 finally）。 */
  #releaseChildProcess(child, reason) {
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
        /* 已经退出 */
      }
    }, 1000)
    if (typeof timer.unref === 'function') timer.unref()
  }
}

export default VoiceInjector

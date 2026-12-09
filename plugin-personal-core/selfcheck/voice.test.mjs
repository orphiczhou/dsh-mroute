/**
 * P2.3a 语音注入器自检。
 *
 * - VoiceInjector 状态机用假 spawn（不真起 PowerShell、不真按键）；
 * - injector.ps1 协议真跑一次 Windows PowerShell（会真实按下并立刻释放 Ctrl+Win，
 *   只持续毫秒级，不聚焦任何窗口）；
 * - createVoiceGesture 纯模块用短延迟计时验证。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { VoiceInjector } from '../lib/voice/injector.js'
import { createVoiceGesture, isVoiceGestureCode } from '../lib/voice/voice-gesture.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT_PATH = path.join(here, '..', 'lib', 'voice', 'injector.ps1')

/** 假子进程工厂：记录写入的命令，并按 reply 规则回显协议行。 */
function createFakeSpawn({ reply = defaultReply, ready = true } = {}) {
  const children = []

  function fakeSpawn(command, args, options) {
    const child = new EventEmitter()
    child.pid = 5000 + children.length
    child.exitCode = null
    child.signalCode = null
    child.command = command
    child.args = args
    child.spawnOptions = options
    child.writes = []
    child.stdinEnded = false
    child.killed = false
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    child.stderr = new EventEmitter()
    child.stderr.setEncoding = () => {}
    child.stdin = {
      writable: true,
      write(text, callback) {
        const line = String(text).replace(/\r?\n$/, '')
        child.writes.push(line)
        setImmediate(() => {
          const output = reply(child, line)
          if (output) child.stdout.emit('data', `${output}\r\n`)
        })
        if (typeof callback === 'function') setImmediate(() => callback())
        return true
      },
      end() {
        child.stdinEnded = true
      },
    }
    child.kill = () => {
      child.killed = true
    }
    children.push(child)
    if (ready) setImmediate(() => child.stdout.emit('data', 'READY|1\r\n'))
    return child
  }

  return { spawn: fakeSpawn, children }
}

function defaultReply(child, line) {
  if (line === 'PING') return 'OK|PONG'
  if (line === 'VOICE|start') return 'OK|start'
  if (line === 'VOICE|stop') return 'OK|stop'
  if (line === 'QUIT') {
    setImmediate(() => {
      child.exitCode = 0
      child.emit('exit', 0, null)
    })
    return 'BYE'
  }
  return 'ERR|unknown command'
}

function makeInjector(overrides = {}, fakeOptions = {}) {
  const fake = createFakeSpawn(fakeOptions)
  const logs = []
  const injector = new VoiceInjector({
    scriptPath: SCRIPT_PATH,
    spawn: fake.spawn,
    platform: 'win32',
    timeoutMs: 2000,
    log: (message) => logs.push(message),
    ...overrides,
  })
  return { injector, fake, logs }
}

// ---------------------------------------------------------------- injector 状态机

test('start/stop 发对应命令且幂等，status 同步', async () => {
  const { injector, fake } = makeInjector()

  assert.deepEqual(injector.status(), { running: false, held: false, childPid: null })
  await injector.start()
  assert.equal(fake.children.length, 1)
  assert.deepEqual(fake.children[0].writes, ['VOICE|start'])
  assert.equal(injector.status().held, true)
  assert.equal(injector.status().running, true)
  assert.equal(injector.status().childPid, fake.children[0].pid)

  await injector.start()
  assert.deepEqual(fake.children[0].writes, ['VOICE|start'], '重复 start 不应重复发命令')

  await injector.stop()
  assert.deepEqual(fake.children[0].writes, ['VOICE|start', 'VOICE|stop'])
  assert.equal(injector.status().held, false)

  await injector.stop()
  assert.deepEqual(fake.children[0].writes, ['VOICE|start', 'VOICE|stop'], '重复 stop 不应重复发命令')
})

test('非 Windows 平台 start/stop 直接报中文错误且不起进程', async () => {
  const { injector, fake } = makeInjector({ platform: 'darwin' })
  await assert.rejects(() => injector.start(), /语音注入器仅支持 Windows（当前平台：darwin）/)
  assert.equal(fake.children.length, 0)
})

test('脚本不存在时报「找不到语音注入器脚本」', async () => {
  const missing = path.join(here, 'no-such-injector.ps1')
  const { injector } = makeInjector({ scriptPath: missing })
  await assert.rejects(() => injector.start(), /找不到语音注入器脚本/)
})

test('spawn 抛错时逐个 shell 重试并把失败原因聚合上报', async () => {
  const attempts = []
  const injector = new VoiceInjector({
    scriptPath: SCRIPT_PATH,
    platform: 'win32',
    log: () => {},
    timeoutMs: 500,
    spawn(command) {
      attempts.push(command)
      const error = new Error('ENOENT')
      error.code = 'ENOENT'
      throw error
    },
  })
  await assert.rejects(() => injector.start(), /无法启动语音注入器/)
  assert.deepEqual(attempts, ['powershell', 'pwsh'], '应按顺序尝试 powershell 与 pwsh')
})

test('ERR 响应转成中文异常，held 保持 false', async () => {
  const { injector } = makeInjector({}, {
    reply: (child, line) => {
      if (line === 'VOICE|start') return 'ERR|unknown command'
      return defaultReply(child, line)
    },
  })
  await assert.rejects(() => injector.start(), /语音注入器命令失败：unknown command/)
  assert.equal(injector.status().held, false)
  await injector.dispose()
})

test('OK 载荷不匹配时报「响应不匹配」', async () => {
  const { injector } = makeInjector({}, {
    reply: (child, line) => (line === 'QUIT' ? defaultReply(child, line) : 'OK|start'),
  })
  await injector.start()
  await assert.rejects(() => injector.stop(), /语音注入器响应不匹配：期望 stop，实际 start/)
  await injector.dispose()
})

test('命令超时 reject 并优雅放弃子进程（关 stdin 等它自己退出）', async () => {
  const { injector, fake } = makeInjector({ timeoutMs: 60 }, { reply: () => '' })
  await assert.rejects(() => injector.start(), /语音注入器命令超时（60ms）/)
  assert.equal(injector.status().running, false)
  assert.equal(fake.children[0].stdinEnded, true, '超时后应先关 stdin，让脚本 finally 释放按键')
  await injector.dispose()
})

test('按住状态下子进程退出：状态复位，下次拉起带 PC_VOICE_RECOVER=1 补发释放', async () => {
  const { injector, fake, logs } = makeInjector()
  await injector.start()
  const first = fake.children[0]
  first.exitCode = 1
  first.emit('exit', 1, null)

  assert.deepEqual(injector.status(), { running: false, held: false, childPid: null })
  assert.ok(logs.some((line) => line.includes('按住状态下退出')), '应记录「按住状态下退出」')

  await injector.start()
  assert.equal(fake.children.length, 2)
  assert.equal(fake.children[1].spawnOptions.env.PC_VOICE_RECOVER, '1')
  assert.deepEqual(fake.children[1].writes, ['VOICE|start'])
  await injector.dispose()
})

test('dispose 先 stop 再 QUIT，之后拒绝复用', async () => {
  const { injector, fake } = makeInjector()
  await injector.start()
  await injector.dispose()

  const child = fake.children[0]
  assert.deepEqual(child.writes, ['VOICE|start', 'VOICE|stop', 'QUIT'])
  assert.deepEqual(injector.status(), { running: false, held: false, childPid: null })
  await injector.dispose() // 幂等、不抛
  await assert.rejects(() => injector.start(), /语音注入器已释放/)
})

test('未按住时 dispose 直接 QUIT，不额外发 stop', async () => {
  const { injector, fake } = makeInjector()
  await injector.start()
  await injector.stop()
  await injector.dispose()
  assert.deepEqual(fake.children[0].writes, ['VOICE|start', 'VOICE|stop', 'QUIT'])
})

// ---------------------------------------------------------------- injector.ps1 协议真跑

function openProtocol() {
  const child = spawn(
    'powershell',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  )
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  let buffer = ''
  let stderrTail = ''
  const waiters = []
  const listeners = []
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))

  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '').trim()
      buffer = buffer.slice(index + 1)
      if (line !== '') {
        for (const listener of [...listeners]) listener(line)
        const waiter = waiters.shift()
        if (waiter) waiter(line)
      }
      index = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000)
  })

  const send = (line, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`等待 ${line} 响应超时；stderr=${stderrTail.trim()}`))
      }, timeoutMs)
      waiters.push((reply) => {
        clearTimeout(timer)
        resolve(reply)
      })
      child.stdin.write(`${line}\n`)
    })

  const waitLine = (prefix, timeoutMs = 20000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
        reject(new Error(`等待 ${prefix} 超时；stderr=${stderrTail.trim()}`))
      }, timeoutMs)
      const listener = (line) => {
        if (!line.startsWith(prefix)) return
        clearTimeout(timer)
        const index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
        resolve(line)
      }
      listeners.push(listener)
    })

  return { child, send, waitLine, exited }
}

test('injector.ps1 协议真跑：READY→PING→start→stop→unknown→QUIT', { skip: process.platform !== 'win32' }, async () => {
  const protocol = openProtocol()
  const { child } = protocol
  try {
    const ready = await protocol.waitLine('READY')
    assert.equal(ready, 'READY|1')

    assert.equal(await protocol.send('PING'), 'OK|PONG')

    // 真实按下 Ctrl+Win 后立刻释放（毫秒级），不聚焦任何窗口。
    assert.equal(await protocol.send('VOICE|start'), 'OK|start')
    assert.equal(await protocol.send('VOICE|stop'), 'OK|stop')
    assert.equal(await protocol.send('VOICE|start'), 'OK|start')
    assert.equal(await protocol.send('VOICE|stop'), 'OK|stop')

    assert.equal(await protocol.send('BOGUS|whatever'), 'ERR|unknown command')

    assert.equal(await protocol.send('QUIT'), 'BYE')
    const exit = await protocol.exited
    assert.deepEqual(exit, { code: 0, signal: null })
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
    child.stdin.end()
  }
})

test('injector.ps1 是 UTF-8 BOM + 扫描码常量（Windows PowerShell 5.1 兼容回归）', () => {
  const source = fs.readFileSync(SCRIPT_PATH, 'utf8')
  assert.ok(source.startsWith('\uFEFF'), 'PS 5.1 按 ANSI 读取无 BOM 脚本会把中文注释解析坏，必须保留 BOM')
  assert.match(source, /SCAN_LEFT_CTRL\s*=\s*0x1D/)
  assert.match(source, /SCAN_LEFT_WIN\s*=\s*0x5B/)
  assert.match(source, /SendInput/)
  for (const token of ['PING', 'VOICE|start', 'VOICE|stop', 'QUIT', 'READY|1']) {
    assert.ok(source.includes(token), `脚本应包含协议记号 ${token}`)
  }
})

// ---------------------------------------------------------------- 手势模块

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('isVoiceGestureCode 只认右 Ctrl / 右 Alt', () => {
  assert.equal(isVoiceGestureCode('ControlRight'), true)
  assert.equal(isVoiceGestureCode('AltRight'), true)
  assert.equal(isVoiceGestureCode('ControlLeft'), false)
  assert.equal(isVoiceGestureCode('AltLeft'), false)
  assert.equal(isVoiceGestureCode('KeyA'), false)
  assert.equal(isVoiceGestureCode(undefined), false)
})

test('右 Ctrl 按住超过延迟才触发 onStart，松开触发 onStop', async () => {
  const calls = []
  const gesture = createVoiceGesture({
    cancelDelayMs: 10,
    onStart: () => calls.push('start'),
    onStop: () => calls.push('stop'),
  })

  gesture.keydown({ code: 'ControlRight' })
  assert.equal(gesture.isPending(), true)
  assert.equal(gesture.isActive(), false)
  await sleep(60)
  assert.equal(gesture.isActive(), true)
  assert.deepEqual(calls, ['start'])

  gesture.keyup({ code: 'ControlRight' })
  assert.equal(gesture.isActive(), false)
  assert.deepEqual(calls, ['start', 'stop'])
})

test('等待期内松开或按下其他键都取消触发', async () => {
  const calls = []
  const gesture = createVoiceGesture({ cancelDelayMs: 30, onStart: () => calls.push('start'), onStop: () => calls.push('stop') })

  gesture.keydown({ code: 'ControlRight' })
  gesture.keyup({ code: 'ControlRight' })
  await sleep(80)
  assert.deepEqual(calls, [])

  gesture.keydown({ code: 'AltRight' })
  gesture.keydown({ code: 'KeyK' })
  await sleep(80)
  assert.deepEqual(calls, [], '组合键路过右修饰键不应触发')
  assert.equal(gesture.isPending(), false)
})

test('auto-repeat 的 keydown 不会重开计时', async () => {
  const calls = []
  const gesture = createVoiceGesture({ cancelDelayMs: 20, onStart: () => calls.push('start'), onStop: () => {} })
  gesture.keydown({ code: 'ControlRight' })
  gesture.keydown({ code: 'ControlRight', repeat: true })
  await sleep(60)
  gesture.keydown({ code: 'ControlRight', repeat: true })
  assert.deepEqual(calls, ['start'])
  assert.equal(gesture.isActive(), true)
})

test('按住右 Ctrl 时再按右 Alt 不重复触发；松开任一右修饰键都结束', async () => {
  const calls = []
  const gesture = createVoiceGesture({ cancelDelayMs: 10, onStart: () => calls.push('start'), onStop: () => calls.push('stop') })
  gesture.keydown({ code: 'ControlRight' })
  await sleep(40)
  gesture.keydown({ code: 'AltRight' })
  assert.deepEqual(calls, ['start'])
  gesture.keyup({ code: 'AltRight' })
  assert.deepEqual(calls, ['start', 'stop'])
})

test('blur：等待中取消，按住中结束', async () => {
  const calls = []
  const gesture = createVoiceGesture({ cancelDelayMs: 30, onStart: () => calls.push('start'), onStop: () => calls.push('stop') })
  gesture.keydown({ code: 'ControlRight' })
  gesture.blur()
  await sleep(80)
  assert.deepEqual(calls, [])

  gesture.keydown({ code: 'AltRight' })
  await sleep(80)
  assert.deepEqual(calls, ['start'])
  gesture.blur()
  assert.deepEqual(calls, ['start', 'stop'])
})

test('dispose 会结束按住状态并忽略后续事件', async () => {
  const calls = []
  const gesture = createVoiceGesture({ cancelDelayMs: 10, onStart: () => calls.push('start'), onStop: () => calls.push('stop') })
  gesture.keydown({ code: 'ControlRight' })
  await sleep(40)
  gesture.dispose()
  assert.deepEqual(calls, ['start', 'stop'])
  assert.equal(gesture.isActive(), false)

  gesture.keydown({ code: 'ControlRight' })
  gesture.keyup({ code: 'ControlRight' })
  gesture.blur()
  await sleep(40)
  assert.deepEqual(calls, ['start', 'stop'])
})

test('onStart 抛错或异步拒绝都交给 onError，不打断状态机', async () => {
  const errors = []
  let throwOnce = true
  const gesture = createVoiceGesture({
    cancelDelayMs: 10,
    onError: (error) => errors.push(error.message),
    onStart: () => {
      if (throwOnce) {
        throwOnce = false
        throw new Error('同步炸')
      }
      return Promise.reject(new Error('异步炸'))
    },
    onStop: () => {},
  })

  gesture.keydown({ code: 'ControlRight' })
  await sleep(40)
  gesture.keyup({ code: 'ControlRight' })

  gesture.keydown({ code: 'ControlRight' })
  await sleep(40)
  gesture.keyup({ code: 'ControlRight' })
  await sleep(20)
  assert.deepEqual(errors, ['同步炸', '异步炸'])
})

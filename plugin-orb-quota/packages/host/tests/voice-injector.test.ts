import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DEFAULT_INJECTOR_SCRIPT, resolveInjectorScript, VoiceInjector, type InjectorOptions } from '../src/voice-injector.ts'

class FakeStdin {
  writable = true
  lines: string[] = []
  ended = false
  write(line: string, callback?: (error?: Error | null) => void): boolean {
    this.lines.push(line)
    callback?.(null)
    return true
  }
  end(): void { this.ended = true }
}

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  pid = 4242
  stdin = new FakeStdin()
  stdout: EventEmitter & { setEncoding(): void } = Object.assign(new EventEmitter(), { setEncoding: () => {} })
  stderr: EventEmitter & { setEncoding(): void } = Object.assign(new EventEmitter(), { setEncoding: () => {} })
  killed = false
  kill(): boolean { this.killed = true; return true }
}

type ReplyFn = (child: FakeChild, line: string) => void

function injectorWith(reply?: ReplyFn, timeoutMs = 2_000): { injector: VoiceInjector; children: FakeChild[] } {
  const children: FakeChild[] = []
  const options: InjectorOptions = {
    scriptPath: 'C:\\injector.ps1',
    platform: 'win32',
    timeoutMs,
    log: () => {},
    scriptExists: () => true,
    spawn: ((_shell, args) => {
      assert.equal(args.includes('-ExecutionPolicy'), true, 'the script runs with Bypass')
      const child = new FakeChild()
      children.push(child)
      queueMicrotask(() => {
        child.stdout.emit('data', 'READY\n')
        if (reply === undefined) return
        const original = child.stdin.write.bind(child.stdin)
        child.stdin.write = (line: string, callback?: (error?: Error | null) => void) => {
          const ok = original(line, callback)
          const command = line.trim()
          if (command !== 'QUIT') queueMicrotask(() => reply(child, command))
          return ok
        }
      })
      return child
    }) as InjectorOptions['spawn'],
  }
  return { injector: new VoiceInjector(options), children }
}

describe('voice injector script resolution', () => {
  it('prefers PERSONAL_CORE_VOICE_INJECTOR and falls back to the local checkout', () => {
    assert.equal(resolveInjectorScript({ PERSONAL_CORE_VOICE_INJECTOR: ' D:\\elsewhere\\injector.ps1 ' }), 'D:\\elsewhere\\injector.ps1')
    assert.equal(resolveInjectorScript({}), DEFAULT_INJECTOR_SCRIPT)
    assert.equal(resolveInjectorScript({ PERSONAL_CORE_VOICE_INJECTOR: '   ' }), DEFAULT_INJECTOR_SCRIPT)
  })
})

describe('voice injector protocol', () => {
  it('sends start/stop and holds the keys between them', async () => {
    const { injector, children } = injectorWith((child, line) => {
      child.stdout.emit('data', `OK|${line.split('|')[1]}\n`)
    })
    assert.deepEqual(await injector.start(), { held: true, changed: true })
    assert.deepEqual(await injector.start(), { held: true, changed: false })
    assert.deepEqual(await injector.stop(), { held: false, changed: true })
    assert.deepEqual(await injector.stop(), { held: false, changed: false })
    assert.equal(children.length, 1, 'one resident child for the whole exchange')
    assert.deepEqual(children[0].stdin.lines, ['VOICE|start\n', 'VOICE|stop\n'])
    const status = injector.status()
    assert.equal(status.running, true)
    assert.equal(status.held, false)
    assert.equal(status.childPid, 4242)
  })

  it('surfaces injector ERR replies as Chinese errors', async () => {
    const { injector } = injectorWith((child) => {
      child.stdout.emit('data', 'ERR|微信窗口未聚焦\n')
    })
    await assert.rejects(injector.start(), /微信窗口未聚焦/)
  })

  it('reports an unexpected reply shape', async () => {
    const { injector } = injectorWith((child) => {
      child.stdout.emit('data', 'WHAT|start\n')
    })
    await assert.rejects(injector.start(), /意外响应/)
  })

  it('refuses non-Windows platforms and disposed injectors', async () => {
    const injector = new VoiceInjector({ scriptPath: 'C:\\x.ps1', platform: 'linux' })
    await assert.rejects(injector.start(), /仅支持 Windows/)
    const win = new VoiceInjector({ scriptPath: 'C:\\x.ps1', platform: 'win32' })
    await win.dispose()
    await assert.rejects(win.start(), /已释放/)
  })

  it('abandons a child that never answers and does not leak held state', async () => {
    const { injector, children } = injectorWith(undefined, 30)
    await assert.rejects(injector.start(), /命令超时/)
    assert.equal(children[0].stdin.ended, true, 'stdin closed so the script finally releases keys')
    assert.deepEqual(injector.status(), { running: false, held: false, childPid: null })
  })

  it('serializes commands: a second start waits for the first', async () => {
    let release: (() => void) | undefined
    const { injector, children } = injectorWith((child, line) => {
      if (line === 'VOICE|start') {
        release = () => { child.stdout.emit('data', 'OK|start\n') }
        return
      }
      child.stdout.emit('data', `OK|${line.split('|')[1]}\n`)
    })
    const first = injector.start()
    const second = injector.stop()
    await new Promise((resolve) => setTimeout(resolve, 10))
    release?.()
    assert.deepEqual(await first, { held: true, changed: true })
    assert.deepEqual(await second, { held: false, changed: true })
    assert.equal(children.length, 1)
  })

  it('marks the next spawn for key-up recovery when the child dies while held', async () => {
    const { injector, children } = injectorWith((child, line) => {
      child.stdout.emit('data', `OK|${line.split('|')[1]}\n`)
    })
    await injector.start()
    children[0].exitCode = 1
    children[0].emit('exit', 1, null)
    assert.deepEqual(injector.status(), { running: false, held: false, childPid: null })
    // A later start spawns a fresh child; PC_VOICE_RECOVER is applied by the real
    // injector.js, here only the respawn is observable.
    await injector.start()
    assert.equal(children.length, 2)
  })
})

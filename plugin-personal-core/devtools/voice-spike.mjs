#!/usr/bin/env node
/**
 * P2.3a 语音注入器真机 spike（不进发布包，devtools/ 不在 package.json files 内）。
 *
 * 验什么：
 *  A. 管理器层（lib/voice/injector.js）：start → 独立 PowerShell 进程用 GetAsyncKeyState
 *     采样左 Ctrl(0xA2)/左 Win(0x5B) → stop → 再采样；幂等、复用进程、dispose 后退出。
 *  B. 脚本层退出路径（绕过管理器的 stop-first，直接驱动 injector.ps1）：
 *     B1 按住状态下发 QUIT；B2 按住状态下关闭 stdin（EOF）。两者都必须释放按键。
 *  采样用独立进程，是为了让「按键确实处于按下状态」由注入器之外的第三方观察者证明，
 *  而不是注入器自报。
 *
 * 运行：cd plugin-personal-core && node devtools/voice-spike.mjs
 * 退出码：0 = 全部断言通过；1 = 有断言失败或异常。
 *
 * 注意：spike 会真实按下并释放 Ctrl+Win（全局按键），请勿在运行期间使用键盘；
 * 可能短暂弹出开始菜单。spike 不聚焦任何窗口，更不会尝试对微信说话。
 * 未覆盖：真实 Ctrl+C（CTRL_C_EVENT 会波及同控制台的宿主进程，故不自动发送），
 * 见 docs/11-voice-injector-spike.md「未验证项」。
 */

import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { VoiceInjector } from '../lib/voice/injector.js'

const SCRIPT_PATH = fileURLToPath(new URL('../lib/voice/injector.ps1', import.meta.url))
const PS_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH]

/** 在独立 PowerShell 进程里连续采样 3 次按键状态（VK_LCONTROL / VK_LWIN）。 */
const SAMPLER = `
$sig = @'
using System;
using System.Runtime.InteropServices;
public static class WvSpikeKey {
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
}
'@
Add-Type -TypeDefinition $sig
for ($i = 1; $i -le 3; $i++) {
  $ctrl = [WvSpikeKey]::GetAsyncKeyState(0xA2) -band 0x8000
  $win  = [WvSpikeKey]::GetAsyncKeyState(0x5B) -band 0x8000
  $ctrlText = if ($ctrl) { 'DOWN' } else { 'UP' }
  $winText  = if ($win)  { 'DOWN' } else { 'UP' }
  Write-Output ('SAMPLE|' + $i + '|ctrl=' + $ctrlText + '|win=' + $winText)
  Start-Sleep -Milliseconds 120
}
`

function sample() {
  const result = spawnSync(
    'powershell',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SAMPLER],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 },
  )
  if (result.status !== 0) {
    throw new Error(`采样进程失败（code=${result.status}）：${(result.stderr || '').trim()}`)
  }
  const rows = String(result.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('SAMPLE|'))
    .map((line) => {
      const [, index, ctrlField, winField] = line.split('|')
      return {
        index: Number(index),
        ctrl: ctrlField.replace(/^ctrl=/, ''),
        win: winField.replace(/^win=/, ''),
        raw: line,
      }
    })
  if (rows.length !== 3) {
    throw new Error(`采样进程没返回 3 行 SAMPLE（收到 ${rows.length} 行）：${JSON.stringify(result.stdout)}`)
  }
  return rows
}

function allDown(rows) {
  return rows.every((row) => row.ctrl === 'DOWN' && row.win === 'DOWN')
}

function allUp(rows) {
  return rows.every((row) => row.ctrl === 'UP' && row.win === 'UP')
}

const failures = []
const results = []

function check(label, ok, detail) {
  results.push({ label, ok, detail })
  if (!ok) failures.push(label)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`)
}

function printSamples(title, rows) {
  console.log(`\n[${title}] 独立进程 GetAsyncKeyState 采样：`)
  for (const row of rows) console.log(`  ${row.raw}`)
}

/** 绕过管理器直接驱动 injector.ps1，用于验证脚本自身的退出路径。 */
function openDirect() {
  const child = spawn('powershell', PS_ARGS, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  let buffer = ''
  const waiters = []
  const listeners = []
  let stderrTail = ''

  function dispatch(line) {
    for (const listener of [...listeners]) listener(line)
    const waiter = waiters.shift()
    if (waiter) waiter.resolve(line)
  }

  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '').trim()
      buffer = buffer.slice(index + 1)
      if (line !== '') dispatch(line)
      index = buffer.indexOf('\n')
    }
  })
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-2000)
  })

  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })

  function send(line, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const waiter = waiters.shift()
        if (waiter) waiter.reject(new Error(`直连脚本等待 ${line} 响应超时`))
        reject(new Error(`直连脚本等待 ${line} 响应超时（${timeoutMs}ms）；stderr=${stderrTail.trim()}`))
      }, timeoutMs)
      waiters.push({
        resolve: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      child.stdin.write(`${line}\n`)
    })
  }

  return {
    child,
    exited,
    send,
    /** 等待某个前缀的未请求行（READY / BYE 等）。 */
    waitForLine(prefix, timeoutMs = 15000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const index = listeners.indexOf(listener)
          if (index >= 0) listeners.splice(index, 1)
          reject(new Error(`直连脚本等待 ${prefix} 超时（${timeoutMs}ms）；stderr=${stderrTail.trim()}`))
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
    },
    stderr: () => stderrTail,
  }
}

async function waitExit(exitedPromise, timeoutMs) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs)
  })
  const result = await Promise.race([exitedPromise, timeout])
  clearTimeout(timer)
  return result
}

async function directCase(name, action) {
  const direct = openDirect()
  let exited = false
  try {
    await direct.waitForLine('READY')
    await direct.send('VOICE|start', 15000).then((reply) => {
      check(`[${name}] start 响应` , reply === 'OK|start', reply)
    })
    const down = sample()
    printSamples(`${name} · 按住中`, down)
    check(`[${name}] 按住中采样为 DOWN`, allDown(down), down.map((row) => `${row.ctrl}/${row.win}`).join(','))

    await action(direct)
    const exitResult = await waitExit(direct.exited, 15000)
    exited = exitResult !== 'timeout'
    check(`[${name}] 退出（超时前）`, exited, JSON.stringify(exitResult))
    if (exited) {
      check(`[${name}] 退出码 0`, exitResult.code === 0, `code=${exitResult.code} signal=${exitResult.signal}`)
    }

    const up = sample()
    printSamples(`${name} · 退出后`, up)
    check(`[${name}] 退出后采样为 UP`, allUp(up), up.map((row) => `${row.ctrl}/${row.win}`).join(','))
  } finally {
    if (!exited) {
      try {
        direct.child.kill()
      } catch {
        /* 已退出 */
      }
      // 兜底：脚本没退出时按键可能还按着，直接放掉本进程能放的部分（无 API，仅提示）。
      console.log(`[${name}] 警告：直连脚本未按预期退出，已 kill`)
    }
    try {
      direct.child.stdin?.end()
    } catch {
      /* ignore */
    }
  }
}

const injector = new VoiceInjector({
  scriptPath: SCRIPT_PATH,
  log: (message) => console.log(`[injector] ${message}`),
})

let exitCode = 1
try {
  console.log('注意：spike 会真实按下/释放 Ctrl+Win（全局按键），请勿在此期间使用键盘。\n')

  // ---- A. 管理器层 ----
  await injector.start()
  const heldStatus = injector.status()
  console.log('[status]', JSON.stringify(heldStatus))
  check('VOICE|start 后 running=true 且 held=true', heldStatus.running === true && heldStatus.held === true, JSON.stringify(heldStatus))

  await injector.start()
  const againStatus = injector.status()
  check('重复 start 幂等（进程未重建）', againStatus.childPid === heldStatus.childPid, `pid ${heldStatus.childPid} → ${againStatus.childPid}`)

  const downSamples = sample()
  printSamples('管理器 · 按住中', downSamples)
  check('按住中 3 次采样均为 DOWN', allDown(downSamples), downSamples.map((row) => `${row.ctrl}/${row.win}`).join(','))

  await injector.stop()
  const stoppedStatus = injector.status()
  check('VOICE|stop 后 held=false', stoppedStatus.held === false, JSON.stringify(stoppedStatus))

  const upSamples = sample()
  printSamples('管理器 · 释放后', upSamples)
  check('释放后 3 次采样均为 UP', allUp(upSamples), upSamples.map((row) => `${row.ctrl}/${row.win}`).join(','))

  await injector.stop()
  await injector.start()
  const secondHeld = injector.status()
  check('重复 stop 幂等、再次 start 仍 running', secondHeld.held === true && secondHeld.running === true, JSON.stringify(secondHeld))
  await injector.stop()
  const afterSecondStop = sample()
  printSamples('管理器 · 第二次释放后', afterSecondStop)
  check('第二次 stop 后采样均为 UP', allUp(afterSecondStop), afterSecondStop.map((row) => `${row.ctrl}/${row.win}`).join(','))

  const pidBeforeQuit = injector.status().childPid
  await injector.dispose()
  const afterDispose = injector.status()
  check('dispose 后 running=false', afterDispose.running === false, JSON.stringify(afterDispose))
  check('dispose 后 childPid 已清空', afterDispose.childPid === null, `quit 前 pid=${pidBeforeQuit}，之后 pid=${afterDispose.childPid}`)

  const afterQuitSamples = sample()
  printSamples('管理器 · QUIT 后', afterQuitSamples)
  check('QUIT 后采样均为 UP', allUp(afterQuitSamples), afterQuitSamples.map((row) => `${row.ctrl}/${row.win}`).join(','))

  // ---- B. 脚本层退出路径（绕过管理器的 stop-first）----
  console.log('\n=== B1 直连脚本：按住状态下 QUIT ===')
  await directCase('B1 QUIT', async (direct) => {
    const byeLine = direct.waitForLine('BYE')
    const reply = await direct.send('QUIT', 15000)
    check('[B1 QUIT] QUIT 响应为 BYE', reply === 'BYE', String(reply))
    check('[B1 QUIT] 观察到 BYE 行', (await byeLine) === 'BYE', 'BYE')
  })

  console.log('\n=== B2 直连脚本：按住状态下关闭 stdin（EOF）===')
  await directCase('B2 EOF', async (direct) => {
    direct.child.stdin.end()
  })

  exitCode = failures.length === 0 ? 0 : 1
} catch (error) {
  console.error('\n[FATAL]', error instanceof Error ? error.stack || error.message : String(error))
  exitCode = 1
} finally {
  // 任何失败路径都先把按键放掉，避免把用户键盘卡在按下状态。
  try {
    await injector.dispose()
  } catch (error) {
    console.error('[FATAL] dispose 失败：', error instanceof Error ? error.message : String(error))
    exitCode = 1
  }
}

console.log(`\n断言汇总：通过 ${results.filter((row) => row.ok).length}/${results.length}` +
  (failures.length ? `；失败：${failures.join(' | ')}` : ''))
process.exit(exitCode)

/**
 * P6 语音链路回归（纯逻辑，不发真实按键、不读真实剪贴板）。
 *
 * 覆盖三件在本轮修复里新发生的语义：
 * 1. helper 侧点按判读（`createTapDetector`）：Alt 只在松开且按住 ≤500ms 时
 *    才合成一次 start，按下边沿不动作；失焦按下不算点按。
 * 2. 停止后的落字等待（`settleVoiceStop`）：Ctrl 松开要等文字稳定再提交；Alt /
 *    麦克风只把文字留在输入框（insert-only），不提交；等待超时走剪贴板兜底。
 * 3. 接线：helper 不再发送 alt-down 的按下沿、shell 的 start/stop 会先展开并
 *    聚焦输入框、send 路径清掉旧的 insert-only 窗口。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTapDetector } from '../lib/voice/voice-gesture.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const shellSource = readFileSync(path.join(root, 'dist', 'helper', 'assets', 'shell.js'), 'utf8')
const mainSource = readFileSync(path.join(root, 'dist', 'helper', 'lib', 'main.js'), 'utf8')

function extractBlock(source, start, end) {
  const from = source.indexOf(start)
  assert.notEqual(from, -1, `missing marker: ${start}`)
  const to = source.indexOf(end, from)
  assert.notEqual(to, -1, `missing marker: ${end}`)
  return source.slice(from + start.length, to)
}

const settleSource = extractBlock(
  shellSource,
  '// P6 VOICE-STOP-SETTLE-START',
  '// P6 VOICE-STOP-SETTLE-END'
)
const settleVoiceStop = new Function(`
  const VOICE_SETTLE_MS = 2500
  const VOICE_SEND_SETTLE_MS = 120
  const VOICE_STOP_POLL_MS = 60
  ${settleSource}
  return settleVoiceStop
`)()

/** 假时钟：sleep 只推进 now，不真的等。 */
function fakeClock() {
  let now = 0
  return {
    now: () => now,
    sleep: (ms) => {
      now += ms
      return Promise.resolve()
    },
    get t() {
      return now
    },
  }
}

test('Alt 点按：按下不动作，按住 ≤500ms 松开才 start', () => {
  const tap = createTapDetector()
  assert.deepEqual(tap.press(1000), { start: false }, '按下边沿不能触发录音')
  assert.equal(tap.isPressed(), true)
  assert.deepEqual(tap.release(1400), { start: true })
  assert.equal(tap.isPressed(), false)
})

test('Alt 点按：按住超过 500ms 视为长按，不触发录音', () => {
  const tap = createTapDetector()
  tap.press(1000)
  assert.deepEqual(tap.release(1501), { start: false })
})

test('Alt 点按：失焦时的按下不算点按；reset 后松开也不触发', () => {
  const tap = createTapDetector()
  tap.press(1000, false)
  assert.equal(tap.isPressed(), false)
  assert.deepEqual(tap.release(1100), { start: false })

  tap.press(2000)
  tap.reset()
  assert.deepEqual(tap.release(2100), { start: false })
})

test('Alt 点按：没有 press 的 release（例如轮询起点）不触发', () => {
  const tap = createTapDetector()
  assert.deepEqual(tap.release(1000), { start: false })
})

test('Ctrl 松开：文字稳定 settleMs 后才提交（微信分片落字不截断）', async () => {
  const clock = fakeClock()
  let calls = 0
  let submits = 0
  const outcome = await settleVoiceStop({
    send: true,
    baseline: '',
    timeoutMs: 1000,
    settleMs: 20,
    pollMs: 10,
    now: clock.now,
    sleep: clock.sleep,
    readText: () => {
      calls += 1
      if (calls === 1) return ''
      if (calls === 2) return '你好'
      return '你好世界'
    },
    recover: async () => false,
    submit: async () => {
      submits += 1
    },
  })
  assert.equal(outcome, 'sent')
  assert.equal(submits, 1)
  assert.ok(clock.t >= 30, '提交前必须等文字稳定两个 poll')
})

test('Alt / 麦克风停止：文字落进输入框即返回 inserted，绝不提交', async () => {
  const clock = fakeClock()
  let submits = 0
  const outcome = await settleVoiceStop({
    send: false,
    baseline: '',
    timeoutMs: 1000,
    settleMs: 20,
    pollMs: 10,
    now: clock.now,
    sleep: clock.sleep,
    readText: () => '一段口述文字',
    recover: async () => false,
    submit: async () => {
      submits += 1
    },
  })
  assert.equal(outcome, 'inserted')
  assert.equal(submits, 0)
})

test('Ctrl 松开：一直没拿到文字时走剪贴板兜底，兜底成功才提交', async () => {
  const clock = fakeClock()
  let submits = 0
  const outcome = await settleVoiceStop({
    send: true,
    baseline: '',
    timeoutMs: 50,
    settleMs: 20,
    pollMs: 10,
    now: clock.now,
    sleep: clock.sleep,
    readText: () => '',
    recover: async () => true,
    submit: async () => {
      submits += 1
    },
  })
  assert.equal(outcome, 'recovered')
  assert.equal(submits, 1)
})

test('停止等待可被取消：切会话 / 关面板后不再提交', async () => {
  const clock = fakeClock()
  let submits = 0
  const outcome = await settleVoiceStop({
    send: true,
    baseline: '',
    timeoutMs: 1000,
    pollMs: 10,
    now: clock.now,
    sleep: clock.sleep,
    readText: () => '迟到文字',
    recover: async () => false,
    submit: async () => {
      submits += 1
    },
    isCancelled: () => true,
  })
  assert.equal(outcome, 'cancelled')
  assert.equal(submits, 0)
})

test('接线：helper 只在 Alt 松开边沿发 alt-down，按下边沿不再发事件', () => {
  assert.match(mainSource, /import \{ createTapDetector \} from "\.\.\/\.\.\/\.\.\/lib\/voice\/voice-gesture\.js"/)
  assert.match(mainSource, /const altTap = createTapDetector\(\{ maxTapMs: 500 \}\)/)
  assert.match(mainSource, /if \(alt && !altDown\) altTap\.press/)
  assert.match(mainSource, /if \(!alt && altDown\) \{[\s\S]{0,240}?altTap\.release\([\s\S]{0,240}?key: "alt", down: true/)
  assert.doesNotMatch(mainSource, /key: "alt",\s*down: alt/)
})

test('接线：start 先展开并聚焦输入框，再用超时包住 host 请求', () => {
  const start = extractBlock(shellSource, 'async function startVoice() {', '\n  async function stopVoice')
  assert.match(start, /voiceInsertOnlyUntil = 0/)
  assert.match(start, /await focusComposer\(\)/)
  assert.match(start, /withVoiceTimeout\(api\.voiceStart\(\), VOICE_START_TIMEOUT_MS\)/)
  const focus = extractBlock(shellSource, 'async function focusComposer() {', '\n  function withVoiceTimeout')
  assert.match(focus, /await setExpanded\(true\)/)
  assert.match(focus, /prompt\.focus\(\)/)
})

test('接线：stop 先聚焦再释放热键，Ctrl 松开走 send、Alt/麦克风走 insert-only', () => {
  const stop = extractBlock(shellSource, 'async function stopVoice(options) {', '\n  /**\n   * P3 B1/M2')
  assert.match(stop, /const send = options\?\.send === true/)
  assert.match(stop, /const wantFocus = options\?\.focus === true/)
  assert.match(stop, /if \(wantFocus\) await focusComposer\(\)/)
  assert.ok(
    stop.indexOf('await focusComposer()') < stop.indexOf('await api.voiceStop()'),
    'expand/focus must happen before the injector releases Ctrl+Win'
  )
  assert.match(stop, /send,\n\s*isCancelled: \(\) => cycle !== voiceCycle \|\| pageClosed\(\)/)
  assert.match(stop, /submit: \(\) => submitComposer\(\)/)
  assert.match(stop, /if \(send\) \{\s*voiceInsertOnlyUntil = 0/)
  assert.match(stop, /voiceInsertOnlyUntil = Date\.now\(\) \+ VOICE_INSERT_ONLY_MS/)
})

test('接线：Ctrl 松开（stop-send）先吞尾随 Enter 再显式 send，Alt 停止把 focus 传进 stop', () => {
  const action = extractBlock(shellSource, "if (action === 'stop-send') {", '\n  }\n\n  // P3 F10 MENU-GEOMETRY-START')
  assert.match(action, /voiceInsertOnlyUntil = Date\.now\(\) \+ VOICE_INSERT_ONLY_MS/)
  assert.doesNotMatch(action, /voiceInsertOnlyUntil = 0/)
  assert.match(action, /void stopVoice\(\{ clipboard: true, send: true, focus: true \}\)/)
  const outside = extractBlock(shellSource, 'function stopVoiceFromOutside(', '\n  async function recoverFromClipboard')
  assert.match(outside, /void stopVoice\(\{ clipboard: true, focus \}\)/)
})

test('接线：Alt 停止仍是 insert-only，单次 Enter 只吞一次', () => {
  const action = extractBlock(shellSource, "if (action === 'stop-insert') {", "if (action === 'stop-send')")
  assert.match(action, /stopVoiceFromOutside\(\{ focus: true \}\)/)
  assert.match(shellSource, /consumeInsertOnlyEnter\(voiceInsertOnlyUntil/)
  assert.match(shellSource, /const VOICE_STOP_POLL_MS = 60/)
})

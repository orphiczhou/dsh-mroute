/**
 * P3 / R9 语音手势内核单测（纯模块，假时钟，无 DOM / 无定时器）。
 *
 * 覆盖契约：VOICE_TAP_MS、createVoiceGesture({now}) 的 down/up/reset 与
 * 四种 action（start / stop-insert / stop-send / ignore），含交叉 source 锁定、
 * reset、连续两轮、快速双按等边界。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { VOICE_TAP_MS, createVoiceGesture, externalStopAction, consumeInsertOnlyEnter } from '../lib/voice/voice-gesture.js'

const actions = (gesture, ...calls) => calls.map(([method, source]) => gesture[method](source).action)

test('VOICE_TAP_MS 固定导出为 400', () => {
  assert.equal(VOICE_TAP_MS, 400)
})

test('alt 单按开始，再按停止并插入（start → stop-insert）', () => {
  const gesture = createVoiceGesture()
  assert.deepEqual(gesture.down('alt'), { action: 'start' })
  assert.equal(gesture.state().recording, 'alt')
  assert.deepEqual(gesture.down('alt'), { action: 'stop-insert' })
  assert.equal(gesture.state().recording, null)
})

test('alt 抬起不动作：录音继续，直到第二次 down 才停止', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('alt').action, 'start')
  assert.equal(gesture.up('alt').action, 'ignore')
  assert.equal(gesture.up('alt').action, 'ignore')
  assert.equal(gesture.state().recording, 'alt', 'Alt 抬起后录音必须继续')
  assert.equal(gesture.down('alt').action, 'stop-insert')
})

test('control 按住开始、松开发送（start → stop-send）', () => {
  const gesture = createVoiceGesture()
  assert.deepEqual(gesture.down('control'), { action: 'start' })
  assert.equal(gesture.state().recording, 'control')
  assert.deepEqual(gesture.up('control'), { action: 'stop-send' })
  assert.equal(gesture.state().recording, null)
})

test('control 抬起无 down 不动作（含连续两次抬起）', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.up('control').action, 'ignore')
  assert.equal(gesture.up('control').action, 'ignore')
  assert.equal(gesture.state().recording, null)
})

test('交叉 source：control 录音中 alt down/up 全部忽略，control up 仍发送', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('control').action, 'start')
  assert.equal(gesture.down('alt').action, 'ignore', '同一次录音锁定 source')
  assert.equal(gesture.up('alt').action, 'ignore')
  assert.equal(gesture.state().recording, 'control')
  assert.equal(gesture.down('control').action, 'ignore', '重复 control down 忽略')
  assert.equal(gesture.up('control').action, 'stop-send')
})

test('交叉 source：alt 录音中 control down/up 全部忽略，alt 再按仍 stop-insert', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('alt').action, 'start')
  assert.equal(gesture.down('control').action, 'ignore')
  assert.equal(gesture.up('control').action, 'ignore')
  assert.equal(gesture.state().recording, 'alt')
  assert.equal(gesture.up('alt').action, 'ignore')
  assert.equal(gesture.down('alt').action, 'stop-insert')
})

test('reset 从 alt 录音复位：下一次 alt down 重新 start，不会误判 stop-insert', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('alt').action, 'start')
  gesture.reset()
  assert.deepEqual(gesture.state(), { recording: null, startedAt: null })
  assert.equal(gesture.down('alt').action, 'start')
})

test('reset 从 control 录音复位：随后 control up 变忽略', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('control').action, 'start')
  gesture.reset()
  assert.equal(gesture.up('control').action, 'ignore')
  assert.equal(gesture.down('control').action, 'start', 'reset 后可重新开始')
})

test('reset 在空闲态幂等，不影响后续手势', () => {
  const gesture = createVoiceGesture()
  gesture.reset()
  gesture.reset()
  assert.equal(gesture.down('alt').action, 'start')
  assert.equal(gesture.down('alt').action, 'stop-insert')
})

test('连续两轮 alt：每轮都是 start + stop-insert', () => {
  const gesture = createVoiceGesture()
  assert.deepEqual(actions(gesture, ['down', 'alt'], ['down', 'alt'], ['down', 'alt'], ['down', 'alt']), [
    'start',
    'stop-insert',
    'start',
    'stop-insert',
  ])
})

test('快速 alt 双按（down/up/down/up）只产生 start + stop-insert', () => {
  const gesture = createVoiceGesture()
  const result = actions(
    gesture,
    ['down', 'alt'],
    ['up', 'alt'],
    ['down', 'alt'],
    ['up', 'alt'],
  )
  assert.deepEqual(result, ['start', 'ignore', 'stop-insert', 'ignore'])
  assert.equal(gesture.state().recording, null)
  assert.equal(gesture.up('alt').action, 'ignore')
  assert.equal(gesture.up('control').action, 'ignore')
})

test('control 重复 down 忽略；up 只产生一次 stop-send', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('control').action, 'start')
  assert.equal(gesture.down('control').action, 'ignore')
  assert.equal(gesture.down('control').action, 'ignore')
  assert.equal(gesture.up('control').action, 'stop-send')
  assert.equal(gesture.up('control').action, 'ignore', '第二次 up 已无录音')
})

test('未知 source 一律 ignore 且不改变既有录音状态', () => {
  const gesture = createVoiceGesture()
  assert.equal(gesture.down('meta').action, 'ignore')
  assert.equal(gesture.up(undefined).action, 'ignore')
  assert.equal(gesture.state().recording, null)

  assert.equal(gesture.down('alt').action, 'start')
  assert.equal(gesture.down('meta').action, 'ignore')
  assert.equal(gesture.up('meta').action, 'ignore')
  assert.equal(gesture.state().recording, 'alt', '非法 source 不应打断录音')
  assert.equal(gesture.down('alt').action, 'stop-insert')
})

test('now 注入被用于记录开始时间，两个实例状态互不影响', () => {
  let tick = 1000
  const first = createVoiceGesture({ now: () => (tick += 10) })
  const second = createVoiceGesture({ now: () => 42 })

  assert.equal(first.down('control').action, 'start')
  assert.deepEqual(first.state(), { recording: 'control', startedAt: 1010 })
  assert.deepEqual(second.state(), { recording: null, startedAt: null })

  assert.equal(second.down('alt').action, 'start')
  assert.deepEqual(second.state(), { recording: 'alt', startedAt: 42 })
  assert.equal(first.up('control').action, 'stop-send')
  assert.equal(second.state().recording, 'alt')
})

test('不传参数时返回新的 down/up/reset 状态机（非旧 keydown API）', () => {
  const gesture = createVoiceGesture()
  assert.equal(typeof gesture.down, 'function')
  assert.equal(typeof gesture.up, 'function')
  assert.equal(typeof gesture.reset, 'function')
  assert.equal(gesture.keydown, undefined)
})

test('externalStopAction：未录音未忙 → ignore，录音或忙 → stop-insert', () => {
  assert.equal(externalStopAction({ active: false, busy: false }), 'ignore')
  assert.equal(externalStopAction({ active: true, busy: false }), 'stop-insert')
  assert.equal(externalStopAction({ active: false, busy: true }), 'stop-insert')
  assert.equal(externalStopAction({ active: true, busy: true }), 'stop-insert')
  // 缺省入参视为未录音：失焦时不能凭空打断主进程。
  assert.equal(externalStopAction(), 'ignore')
})

test('consumeInsertOnlyEnter：过期不吞 Enter，有效期内只吞一次', () => {
  const deadline = 10_000
  const first = consumeInsertOnlyEnter(deadline, 9_000)
  assert.deepEqual(first, { swallow: true, deadline: 0 })
  // 同一窗口第二次 Enter 必须放行，否则连按 Enter 会被永久吞掉。
  assert.deepEqual(consumeInsertOnlyEnter(first.deadline, 9_001), { swallow: false, deadline: 0 })
  // 过期/缺省 deadline 都放行。
  assert.deepEqual(consumeInsertOnlyEnter(deadline, 10_000), { swallow: false, deadline: 0 })
  assert.deepEqual(consumeInsertOnlyEnter(0, 5), { swallow: false, deadline: 0 })
  assert.deepEqual(consumeInsertOnlyEnter(undefined, 5), { swallow: false, deadline: 0 })
})

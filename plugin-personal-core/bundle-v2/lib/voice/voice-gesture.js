/**
 * 语音手势内核（P3 / R9）：右 Alt 点按切换、右 Ctrl 按住说话。
 *
 * 纯模块：ESM，不读 DOM、不启动任何定时器、不做 I/O、无全局副作用；
 * 时间只从调用方注入的 `now` 取（默认 `() => Date.now()`，模块自身不主动读系统时钟）。
 *
 * ── P3 固定契约（ui-layout 依赖，勿改签名与语义）────────────────────────────
 *   import { VOICE_TAP_MS, createVoiceGesture } from '../../../lib/voice/voice-gesture.js'
 *   const gesture = createVoiceGesture({ now = () => Date.now() })
 *   gesture.down('control' | 'alt')  // 右 Ctrl / 右 Alt 按下边沿
 *   gesture.up('control' | 'alt')    // 右 Ctrl / 右 Alt 抬起边沿
 *   gesture.reset()                  // 外部停止录音后同步复位（返回 void）
 *   // down / up 返回 { action: 'start' | 'stop-insert' | 'stop-send' | 'ignore' }
 *
 * `VOICE_TAP_MS = 400` 是渲染层共用的点按判读/提示时长常量（例如「点按开始」提示、
 * 防抖窗口）；本状态机本身**不按时间分类**——Alt 的切换只发生在 down 边沿。
 *
 * 事件映射（activeSource = 本次录音锁定的来源；同一次录音只认一个 source）：
 *
 *   | 当前状态      | 事件            | 返回 action   | 下一状态        |
 *   |---------------|-----------------|---------------|-----------------|
 *   | 空闲          | down('alt')     | start         | alt 录音        |
 *   | alt 录音      | down('alt')     | stop-insert   | 空闲            |
 *   | alt 录音      | up('alt')       | ignore        | alt 录音（继续）|
 *   | 空闲          | down('control') | start         | control 录音    |
 *   | control 录音  | down('control') | ignore        | control 录音    |
 *   | alt 录音      | down('control') | ignore        | alt 录音        |
 *   | control 录音  | down('alt')     | ignore        | control 录音    |
 *   | control 录音  | up('control')   | stop-send     | 空闲            |
 *   | 其它任意组合  | up(...)         | ignore        | 不变            |
 *   | 任意          | reset()         | —（void）     | 空闲            |
 *
 * 语义要点：
 * - `start`：渲染层开录音（原 startVoice）；`stop-insert`：停录后把文字填入输入框、
 *   **不发送**；`stop-send`：停录并走原自动发送路径。
 * - Alt 是「点按切换」：down 开/关，up 永远 ignore（不产生第二次动作）。
 * - Control 是「按住」：down 开，up 停并发送；重复 down / 交叉 source 的 down 均 ignore。
 * - 未知 source（不是 'control' / 'alt'）一律 ignore，不抛错、不改变状态。
 * - `reset()` 用于 Space/Esc/失焦/麦克风按钮等**外部**停止录音的路径；reset 后模块
 *   回到空闲，不会把下一次 Alt down 误判成 stop-insert。
 *
 * 辅助只读接口 `state()` 返回 `{ recording, startedAt }`（start 时由注入的 `now` 记录），
 * 供渲染层做提示/调试；不属于固定契约，调用方可忽略。
 */

/** 渲染层共用的点按判读/提示时长（毫秒）。 */
export const VOICE_TAP_MS = 400

const VALID_SOURCES = new Set(['control', 'alt'])

const startAction = () => ({ action: 'start' })
const stopInsertAction = () => ({ action: 'stop-insert' })
const stopSendAction = () => ({ action: 'stop-send' })
const ignoreAction = () => ({ action: 'ignore' })

/**
 * P3 状态机（纯函数式，事件驱动）。
 * @param {{ now?: () => number }} [options]
 */
function createTapGesture({ now } = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now()

  /** @type {'control' | 'alt' | null} */
  let recording = null
  /** @type {number | null} */
  let startedAt = null

  /**
   * 按下边沿。
   * @param {'control' | 'alt'} source
   * @returns {{action: 'start' | 'stop-insert' | 'stop-send' | 'ignore'}}
   */
  function down(source) {
    if (!VALID_SOURCES.has(source)) return ignoreAction()

    if (source === 'alt') {
      if (recording === 'alt') {
        // 同一次 Alt 录音的第二次按下：停止并插入，不发送。
        recording = null
        startedAt = null
        return stopInsertAction()
      }
      if (recording === 'control') return ignoreAction() // 同一次录音锁定 source
      recording = 'alt'
      startedAt = clock()
      return startAction()
    }

    // control：按住说话，只在空闲时开始；重复按下与交叉 source 一律忽略。
    if (recording !== null) return ignoreAction()
    recording = 'control'
    startedAt = clock()
    return startAction()
  }

  /**
   * 抬起边沿。
   * @param {'control' | 'alt'} source
   * @returns {{action: 'start' | 'stop-insert' | 'stop-send' | 'ignore'}}
   */
  function up(source) {
    if (!VALID_SOURCES.has(source)) return ignoreAction()
    // Alt 抬起永远不动作（切换发生在 down）。
    if (source === 'alt') return ignoreAction()
    if (recording !== 'control') return ignoreAction()
    recording = null
    startedAt = null
    return stopSendAction()
  }

  /** 外部停止录音后的同步复位；返回 void。 */
  function reset() {
    recording = null
    startedAt = null
  }

  /** 只读辅助：当前录音来源与开始时间（startedAt 来自注入的 now）。 */
  function state() {
    return { recording, startedAt }
  }

  return { down, up, reset, state }
}

/* ────────────────────────────────────────────────────────────────────────────
 * 兼容层：P2.3 的按键事件手势 API（keydown/keyup/blur/dispose + onStart/onStop）。
 *
 * `selfcheck/voice.test.mjs`（P2.3a 既有用例，不属 P3 语音内核的独占文件）仍断言这组
 * 导出与「120ms 取消延迟」语义。为满足「全量自检不引入新失败」，保留原实现，并在
 * `createVoiceGesture` 里按 options 形状分流：
 *   - 传入 onStart / onStop / onError / cancelDelayMs 任一 → 旧按键事件手势（仅兼容）；
 *   - 其它（含 {} 与 { now }）→ P3 的 down/up/reset 状态机（唯一产品路径）。
 * 新 UI 禁止使用旧分支；将来删除兼容层时，需先迁移/移除 voice.test.mjs 的对应断言。
 * ──────────────────────────────────────────────────────────────────────────── */

const GESTURE_CODES = new Set(['ControlRight', 'AltRight'])
const LEGACY_OPTION_KEYS = ['cancelDelayMs', 'onStart', 'onStop', 'onError']

/** 是否为手势键（右 Ctrl / 右 Alt）。旧 API 兼容导出。 */
export function isVoiceGestureCode(code) {
  return GESTURE_CODES.has(code)
}

function isLegacyGestureOptions(options) {
  if (!options || typeof options !== 'object') return false
  return LEGACY_OPTION_KEYS.some((key) => key in options)
}

function createKeyGesture({ onStart = () => {}, onStop = () => {}, onError, cancelDelayMs = 120 } = {}) {
  const delay = Number.isFinite(cancelDelayMs) && cancelDelayMs >= 0 ? cancelDelayMs : 120
  const report = typeof onError === 'function' ? onError : () => {}

  let active = false
  let pending = false
  let timer
  let disposed = false

  /** 调用回调；同步异常与异步拒绝都走 onError，不让异常打断状态机。 */
  function invoke(callback) {
    try {
      const result = callback()
      if (result && typeof result.then === 'function') {
        result.then(undefined, report)
      }
    } catch (error) {
      report(error)
    }
  }

  function clearTimer() {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  function cancelPending() {
    if (!pending) return
    pending = false
    clearTimer()
  }

  function startNow() {
    if (!pending || disposed) return
    pending = false
    timer = undefined
    active = true
    invoke(onStart)
  }

  function stopNow() {
    if (!active) return
    active = false
    invoke(onStop)
  }

  function keydown(event) {
    if (disposed) return
    const code = event?.code

    if (isVoiceGestureCode(code)) {
      if (event?.repeat) return
      if (active || pending) return
      pending = true
      timer = setTimeout(startNow, delay)
      return
    }

    // 等待期内按下任何其他键 → 视为组合键/误触，取消本次手势。
    if (pending) cancelPending()
  }

  function keyup(event) {
    if (disposed) return
    if (!isVoiceGestureCode(event?.code)) return

    if (pending) {
      cancelPending()
      return
    }
    stopNow()
  }

  function blur() {
    if (disposed) return
    if (pending) {
      cancelPending()
      return
    }
    stopNow()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    const wasActive = active
    active = false
    pending = false
    clearTimer()
    // 卸载时若正在「按住」，必须补一次 onStop，否则注入器会一直按着 Ctrl+Win。
    if (wasActive) invoke(onStop)
  }

  return {
    keydown,
    keyup,
    blur,
    dispose,
    isActive: () => active,
    isPending: () => pending,
  }
}

/**
 * 创建语音手势状态机。
 *
 * 新 UI 请只传 `{ now }`（或不传），使用 `down/up/reset`；传入旧按键事件回调
 * （onStart/onStop/onError/cancelDelayMs）会返回兼容旧测试的 keydown 手势对象。
 *
 * @param {{ now?: () => number } | { onStart?: Function, onStop?: Function, onError?: Function, cancelDelayMs?: number }} [options]
 * @returns {{
 *   down: (source: 'control' | 'alt') => {action: 'start' | 'stop-insert' | 'stop-send' | 'ignore'},
 *   up: (source: 'control' | 'alt') => {action: 'start' | 'stop-insert' | 'stop-send' | 'ignore'},
 *   reset: () => void,
 *   state: () => {recording: 'control' | 'alt' | null, startedAt: number | null},
 * } | {
 *   keydown: (event: {code?: string, repeat?: boolean}) => void,
 *   keyup: (event: {code?: string}) => void,
 *   blur: () => void,
 *   dispose: () => void,
 *   isActive: () => boolean,
 *   isPending: () => boolean,
 * }}
 */
export function createVoiceGesture(options = {}) {
  if (isLegacyGestureOptions(options)) return createKeyGesture(options)
  return createTapGesture(options)
}

/**
 * P6 点按判读器（helper 侧，给右 Alt 用）。
 *
 * 为什么不在按下边沿就发 start：注入器首次启动要等 PowerShell 冷启动（实测
 * READY 约 2.6s），一次快速点按的按下边沿发出 start 后，松开边沿立刻发 stop，
 * WeChat 的语音球还没出现就被停掉了。所以 helper 只在**松开且按住时长 ≤
 * maxTapMs**时合成一次 `{ key: 'alt', down: true }`：点按完成、物理 Alt 已松开，
 * 注入 Ctrl+Win 时不会因为多按着一个 Alt 而让 WeChat 的热键组合失配。
 *
 * 纯模块：时间由调用方注入（`press(now)` / `release(now)`），不读时钟、无定时器。
 */
export function createTapDetector({ maxTapMs = 500 } = {}) {
  const limit = Number.isFinite(maxTapMs) && maxTapMs > 0 ? maxTapMs : 500
  let pressedAt = null

  /** 按下：只记时间，不产生动作。 */
  function press(now = Date.now(), focused = true) {
    if (focused !== true) {
      pressedAt = null
      return { start: false }
    }
    pressedAt = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
    return { start: false }
  }

  /** 松开：点按（按住 ≤ maxTapMs）才产生 start。 */
  function release(now = Date.now(), focused = true) {
    const start = pressedAt !== null && focused === true &&
      typeof now === 'number' && Number.isFinite(now) && now - pressedAt <= limit
    pressedAt = null
    return { start }
  }

  function reset() {
    pressedAt = null
  }

  function isPressed() {
    return pressedAt !== null
  }

  return { press, release, reset, isPressed }
}

/**
 * P3 B1（失焦真停录）：外部打断（窗口 blur / visibilitychange=hidden / 切会话 /
 * 收面板）该做什么。
 *
 * 宿主在失焦时会合成一次 key-up，但本状态机对 alt-up 边沿**按设计 ignore**（见文件
 * 顶部映射表），单靠 `reset()` 只会清掉手势状态、不会真的停止录音——注入器的
 * Ctrl+Win 仍按着。所以只有「真的走一次 stop 路径」才能保证释放；空闲时则是幂等
 * no-op，重复的 blur / visibilitychange 不会产生多余的 stop 调用。
 *
 * @param {{active?: boolean, busy?: boolean}} [state]  渲染层当前的录音状态
 * @returns {'stop-insert' | 'ignore'}
 */
export function externalStopAction({ active = false, busy = false } = {}) {
  return active === true || busy === true ? 'stop-insert' : 'ignore'
}

/**
 * P3 M2（insert-only 语义）：insert 停止后的一次性 Enter 消耗。
 *
 * 停止后 3s 内若文字还在落字（微信输入法等），紧随其后的 Enter 不能提交；窗口被
 * 第一次命中的 Enter 消耗掉，第二次按 Enter 正常发送。deadline 为 0 / 非数字 /
 * 已过期时一律放行。
 *
 * @param {number} deadline  epoch ms；0 表示窗口未开启
 * @param {number} [now]
 * @returns {{swallow: boolean, deadline: number}} deadline 归零表示窗口已消耗
 */
export function consumeInsertOnlyEnter(deadline, now = Date.now()) {
  if (!(typeof deadline === 'number' && deadline > now)) return { swallow: false, deadline: 0 }
  return { swallow: true, deadline: 0 }
}

export default createVoiceGesture

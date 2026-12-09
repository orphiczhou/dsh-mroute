/**
 * 右 Ctrl / 右 Alt 按住说话手势（纯模块，不依赖 DOM / Electron）。
 *
 * 用法（UI 层在浮球或聊天窗获得焦点时绑定）：
 *   const gesture = createVoiceGesture({ onStart, onStop })
 *   window.addEventListener('keydown', gesture.keydown)
 *   window.addEventListener('keyup', gesture.keyup)
 *   window.addEventListener('blur', gesture.blur)
 *   // 卸载时：window.removeEventListener(...); gesture.dispose()
 *
 * 语义（第一版只在有焦点的窗口内监听，不做全局钩子）：
 * - 按下右 Ctrl 或右 Alt（非 auto-repeat）后等 cancelDelayMs（默认 120ms）再 onStart，
 *   避免用户只是组合键路过右修饰键时误触发；
 * - 等待期内按下任何其他键（左右 Ctrl/Alt 之外的键）→ 取消，不触发；
 * - 等待期内松开右 Ctrl/Alt → 取消；
 * - 已激活后松开右 Ctrl/Alt → onStop；
 * - blur（窗口失焦）→ 等待中取消、已激活则 onStop（安全兜底，避免按键卡住）；
 * - dispose() 清理计时与状态；若当时已激活，会调用一次 onStop（安全兜底）。
 *
 * 本模块不调用 preventDefault，是否拦截按键由 UI 层决定；Space/Esc 停止也由 UI 层处理。
 *
 * 补充约定：等待期内再按另一个右修饰键（ControlRight ↔ AltRight）不算「其他键」，
 * 不会取消，也不会重开计时——用户同时按住两个右修饰键时行为与按住一个一致。
 */

const GESTURE_CODES = new Set(['ControlRight', 'AltRight'])

/** 是否为手势键（右 Ctrl / 右 Alt）。 */
export function isVoiceGestureCode(code) {
  return GESTURE_CODES.has(code)
}

/**
 * @param {object} options
 * @param {() => void | Promise<void>} [options.onStart] 手势成立（开始按住说话）
 * @param {() => void | Promise<void>} [options.onStop] 手势结束（松开/失焦/卸载）
 * @param {(error: unknown) => void} [options.onError] onStart/onStop 抛错或 Promise 拒绝时回调
 * @param {number} [options.cancelDelayMs] 触发前延迟，默认 120ms
 * @returns {{
 *   keydown: (event: {code?: string, repeat?: boolean}) => void,
 *   keyup: (event: {code?: string}) => void,
 *   blur: () => void,
 *   dispose: () => void,
 *   isActive: () => boolean,
 *   isPending: () => boolean,
 * }}
 */
export function createVoiceGesture({ onStart = () => {}, onStop = () => {}, onError, cancelDelayMs = 120 } = {}) {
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

export default createVoiceGesture

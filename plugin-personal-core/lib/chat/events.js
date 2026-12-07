/**
 * 聊天事件归一（P1.1 聊天半）：
 * 把 `ctx.sessions.get(id).snapshotEvents()` 的原始事件折成页面气泡 + 运行态。
 *
 * 设计纪律：
 * - `normalizeEvent` 是纯函数，transcript 只持有水位/气泡，不 import 宿主内部模块，可离线单测。
 * - 只认六类事件：user/message、assistant/message、tool/call、tool/result、turn/start、turn/end；
 *   未知事件只推水位、不产气泡（宿主未来加事件不会把页面弄乱）。
 * - watermark 只前进：任何事件（含被忽略的）都推进水位，保证同一个事件只消费一次。
 * - 不判断意图、不组装工具卡、不碰 DOM；工具结果按 call id 合并回调用气泡。
 */

/** 页面最多保留的气泡数（长会话只显示最近一段；服务端裁剪，页面不做历史分页）。 */
export const MAX_MESSAGES = 120

/** content（string | block[]）中的文本块拼接；非文本块忽略，块间用换行分隔。 */
export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

function callIdOf(data) {
  if (!data || typeof data !== 'object') return ''
  const value = data.toolCallId ?? data.callId ?? data.id
  return typeof value === 'string' && value !== '' ? value : ''
}

function toolNameOf(data) {
  const value = data?.name ?? data?.toolName
  return typeof value === 'string' && value !== '' ? value : '工具'
}

function resultTextOf(content, error) {
  const text = textOf(content)
  if (text !== '') return text
  if (error && typeof error === 'object') {
    const name = typeof error.name === 'string' && error.name !== '' ? error.name : 'Error'
    const code = error.code === undefined ? 'unknown' : String(error.code)
    return `${name}: ${code}`
  }
  return ''
}

/**
 * 单个事件 → 气泡或运行态。返回 null 表示忽略（但仍由 transcript 推进水位）。
 * @param {{type?: string, seq?: number, data?: unknown}} event
 * @returns {{message?: object, running?: boolean} | null}
 */
export function normalizeEvent(event) {
  const type = typeof event?.type === 'string' ? event.type : ''
  const data = event?.data ?? {}
  const seq = Number(event?.seq)
  if (!Number.isFinite(seq)) return null

  if (type === 'user/message') {
    // 只把真正的用户输入当用户气泡；子会话完成回执等 source.kind 不是 'user' 的通知不进聊天窗。
    const source = data?.source
    if (source && typeof source.kind === 'string' && source.kind !== 'user') return null
    const text = textOf(data?.content)
    if (text.trim() === '') return null
    return { message: { seq, role: 'user', text } }
  }

  if (type === 'assistant/message') {
    const text = textOf(data?.message?.content)
    if (text.trim() === '') return null
    return { message: { seq, role: 'assistant', text } }
  }

  if (type === 'tool/call') {
    return {
      message: {
        seq,
        role: 'tool',
        kind: 'call',
        name: toolNameOf(data),
        call_id: callIdOf(data),
        status: 'running',
        text: '',
      },
    }
  }

  if (type === 'tool/result') {
    const failed = data?.message?.isError === true || data?.isError === true || data?.error !== undefined
    return {
      message: {
        seq,
        role: 'tool',
        kind: 'result',
        name: toolNameOf(data),
        call_id: callIdOf(data),
        status: failed ? 'error' : 'ok',
        text: resultTextOf(data?.message?.content ?? data?.content, data?.error),
      },
    }
  }

  if (type === 'turn/start') return { running: true }
  if (type === 'turn/end') return { running: false }
  return null
}

/**
 * 会话事件流 → 气泡列表 + 运行态。
 * `reset(id)` 换会话时清空（水位归零 → 下一次 ingest 重放该会话历史，页面就能看到最近对话）。
 */
export function createTranscript({ maxMessages = MAX_MESSAGES } = {}) {
  const limit = Number.isInteger(maxMessages) && maxMessages > 0 ? maxMessages : MAX_MESSAGES
  let sessionId = null
  let watermark = 0
  let running = false
  let messages = []
  const callIndex = new Map()

  function trim() {
    while (messages.length > limit) {
      const dropped = messages.shift()
      if (dropped?.role === 'tool' && dropped.call_id !== '' && callIndex.get(dropped.call_id) === dropped) {
        callIndex.delete(dropped.call_id)
      }
    }
  }

  function apply(message) {
    // 工具结果合并回同一 call id 的调用气泡；找不到调用（水位之前的历史）才单独成行。
    if (message.role === 'tool' && message.kind === 'result' && message.call_id !== '') {
      const existing = callIndex.get(message.call_id)
      if (existing) {
        existing.status = message.status
        existing.text = message.text
        if (existing.name === '工具' && message.name !== '工具') existing.name = message.name
        return
      }
    }
    messages.push(message)
    if (message.role === 'tool' && message.call_id !== '') callIndex.set(message.call_id, message)
    trim()
  }

  return {
    get sessionId() { return sessionId },
    get watermark() { return watermark },
    get running() { return running },
    reset(nextSessionId = null) {
      sessionId = typeof nextSessionId === 'string' && nextSessionId !== '' ? nextSessionId : null
      watermark = 0
      running = false
      messages = []
      callIndex.clear()
    },
    setRunning(value) {
      running = value === true
    },
    /** 只消费 seq > watermark 的新事件；返回本次新增/忽略条数（调试用）。 */
    ingest(events) {
      if (!Array.isArray(events)) return { added: 0, skipped: 0 }
      let added = 0
      let skipped = 0
      for (const event of events) {
        const seq = Number(event?.seq)
        if (!Number.isFinite(seq) || seq <= watermark) continue
        watermark = seq
        const normalized = normalizeEvent(event)
        if (!normalized) {
          skipped += 1
          continue
        }
        if (typeof normalized.running === 'boolean') running = normalized.running
        if (normalized.message) {
          apply(normalized.message)
          added += 1
        }
      }
      return { added, skipped }
    },
    snapshot() {
      return {
        session_id: sessionId,
        running,
        messages: messages.map((message) => ({ ...message })),
      }
    },
  }
}

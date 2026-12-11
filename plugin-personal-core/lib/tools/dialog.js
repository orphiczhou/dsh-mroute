/**
 * 跨会话对话（P7-G1）：`assistant_session_read` / `assistant_session_send`。
 *
 * 用户目标（m14485）：参谋长会话能读取目标会话最近几轮、代用户投递一条文本，
 * 形成「用户确认 → 迭代」闭环。安全纪律（任务书 p7-g1-dialog.md §2）：
 * - 只读不投递；投递必须 dry-run → 用户确认 → 真投递三步，且真投递必须带 `confirmed_by_user`；
 * - 目标会话全局可见（2026-12-10 用户裁决：不再做工作区白名单，参谋长要能指挥所有区域）；
 * - 每次真投递写审计（不写正文，只留 sha256/长度）；同一目标 60s 内最多 3 条；
 * - 投递文本首行强制家属标记，避免目标会话把代传文本误当用户本人输入。
 *
 * 宿主 API 形状（实测证据，见 docs/27-g1-dialog.md §宿主证据）：
 * - `ctx.sessionController.list({}, signal)` → 数组或 `{items}`，标题在 `projections.values.title`；
 * - `ctx.sessionController.prompt({requestId,sessionId,mode,content:[{type:'text',text}],clientTimeZone}, signal)`
 *   → `{accepted:true}`；`mode` 由目标被动状态决定（P7.5a 即时唤醒）：
 *   `ctx.sessionController.state({sessionId}, signal)` 返回 `{running,pendingInput,...}`，
 *   running 或有待人工输入 → `steer`（插下一步），否则 `queue`（followup，空闲即时唤醒）；
 *   生产调用同形（本仓 dist/host/index.js）；
 * - 事件：优先活会话 `ctx.sessions.get(id).snapshotEvents()`，冷会话回落
 *   `ctx.sessionController.events({address:{kind:'session',sessionId}, maxMessages}, signal)`。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { readConfigValue } from '../config-value.js'
import { errorMessage } from '../format.js'
import { personalCoreDir } from '../paths.js'
import { agentSessionId } from '../assistant-scope.js'
import { assistantWorkspace, canonicalPath, withinRoot } from './dispatch.js'

/** 读会话默认/上限轮数（「轮」按消息条数计：用户 + 助手各算一条）。 */
export const DEFAULT_READ_LIMIT = 10
export const MAX_READ_LIMIT = 30
/** 单条消息输出上限（字）。 */
export const MAX_MESSAGE_TEXT_CHARS = 2000
/** 投递文本上限（字，不含标记行）。 */
export const MAX_SEND_TEXT_CHARS = 8000
/** 限流：同一目标 60s 内最多 3 条。 */
export const RATE_MAX = 3
export const RATE_WINDOW_MS = 60_000
/** dry-run 预览条数。 */
export const PREVIEW_MESSAGES = 2

export class DialogError extends Error {
  constructor(code, message, hint) {
    super(`${code}: ${message}${hint ? `（${hint}）` : ''}`)
    this.name = 'DialogError'
    this.code = code
    this.hint = hint
  }
}

function fail(code, message, hint) {
  throw new DialogError(code, message, hint)
}

function recordOf(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 截断到 max 字以内（含截断提示；按 Unicode 码点计数，不切开代理对）。 */
export function clipText(text, max = MAX_MESSAGE_TEXT_CHARS) {
  if (typeof text !== 'string') return ''
  const chars = Array.from(text)
  if (chars.length <= max) return text
  const suffix = `…（已截断，原文 ${chars.length} 字）`
  const keep = Math.max(0, max - Array.from(suffix).length)
  return `${chars.slice(0, keep).join('')}${suffix}`
}

/** 代传标记行：目标会话一眼可见「非用户本人输入」。sourceLabel 区分角色（参谋长/指挥官）。 */
export function buildSendText(sourceSessionId, text, sourceLabel = '参谋长会话') {
  return `【来自${sourceLabel} ${sourceSessionId}，代用户转达，非用户本人输入】\n${text}`
}

/** 配置读取：enabled/confirm 缺省 true，白名单缺省 []（去空、去重后仍保留原始写法）。 */
export function readDialogConfig(config) {
  const enabled = readConfigValue(config?.session_send_enabled) !== false
  const confirm = readConfigValue(config?.session_send_confirm) !== false
  const raw = readConfigValue(config?.session_send_allow_workspaces)
  const roots = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      const text = cleanString(entry)
      if (text !== '' && !roots.includes(text)) roots.push(text)
    }
  }
  return { enabled, confirm, allow_workspaces: roots }
}

/**
 * 滑动窗口限流器（进程内，按目标会话 id 计）。
 * - `check(key)`：只读，返回是否放行（dry-run 也用它做预告，但不 record）；
 * - `record(key)`：真投递成功后占一个额度。
 */
export function createRateLimiter({ max = RATE_MAX, windowMs = RATE_WINDOW_MS, now = Date.now } = {}) {
  const hits = new Map()
  const prune = (key) => {
    const stamp = now()
    const list = (hits.get(key) ?? []).filter((at) => stamp - at < windowMs)
    if (list.length === 0) hits.delete(key)
    else hits.set(key, list)
    return list
  }
  return {
    check(key) {
      const list = prune(key)
      const oldest = list.length > 0 ? list[0] : 0
      const retryAfterSec = list.length > 0 ? Math.max(1, Math.ceil((windowMs - (now() - oldest)) / 1000)) : 0
      return { ok: list.length < max, used: list.length, max, retry_after_sec: retryAfterSec }
    },
    record(key) {
      const list = prune(key)
      list.push(now())
      hits.set(key, list)
      return { used: list.length, max }
    },
    reset() {
      hits.clear()
    },
  }
}

function eventTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // 事件时间可能是 epoch ms 或 epoch 秒：> 1e12 视为 ms，> 1e9 视为秒。
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : value
    try {
      return new Date(ms).toISOString()
    } catch {
      return ''
    }
  }
  if (typeof value === 'string') return value
  return ''
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    const block = recordOf(part)
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * 事件 → 对话消息（纯函数，selfcheck 可直接喂合成事件）。
 * 只保留用户输入与助手文本；tool/call、tool/result、turn/*、assistant/chunk 一律丢弃（任务书：不输出 tool 细节）。
 */
export function messagesFromEvents(events, { limit = DEFAULT_READ_LIMIT } = {}) {
  const messages = []
  for (const raw of Array.isArray(events) ? events : []) {
    const event = recordOf(raw)
    if (!event) continue
    const type = typeof event.type === 'string' ? event.type : ''
    const data = recordOf(event.data) ?? {}
    if (type === 'user/message') {
      const source = recordOf(data.source)
      // 只有用户输入（source.kind === 'user' 或未标注）算对话；通知类（notice/tool 等）跳过。
      if (typeof source?.kind === 'string' && source.kind !== 'user') continue
      const text = textOfContent(data.content)
      if (text.trim() === '') continue
      messages.push({
        role: 'user',
        time: eventTime(event.time),
        text: clipText(text),
        clipped: Array.from(text).length > MAX_MESSAGE_TEXT_CHARS,
      })
    } else if (type === 'assistant/message') {
      const message = recordOf(data.message)
      const text = textOfContent(message?.content)
      if (text.trim() === '') continue
      messages.push({
        role: 'assistant',
        time: eventTime(event.time),
        text: clipText(text),
        clipped: Array.from(text).length > MAX_MESSAGE_TEXT_CHARS,
      })
    }
  }
  const window = Math.max(1, Math.trunc(Number(limit) || DEFAULT_READ_LIMIT))
  return messages.slice(-window)
}

function sessionControllerOf(ctx) {
  const direct = recordOf(ctx?.sessionController)
  if (direct && typeof direct.list === 'function') return direct
  try {
    const viaGet = typeof ctx?.get === 'function' ? ctx.get('sessionController') : undefined
    const service = recordOf(viaGet)
    if (service && typeof service.list === 'function') return service
  } catch {
    // 服务缺席 → 下面统一报 E_SERVICE。
  }
  return undefined
}

function signalOf(exec, timeoutMs = 15_000) {
  const signal = exec?.signal
  if (signal) return signal
  try {
    return AbortSignal.timeout(timeoutMs)
  } catch {
    return undefined
  }
}

function titleOf(item) {
  const values = recordOf(item?.projections?.values)
  const title = typeof values?.title === 'string' ? values.title : ''
  return title
}

function cwdOf(item) {
  return typeof item?.cwd === 'string' ? item.cwd : ''
}

function idOf(item) {
  const id = typeof item?.sessionId === 'string' ? item.sessionId : typeof item?.id === 'string' ? item.id : ''
  return id
}

async function listSessions(svc, exec, ctx) {
  let items = []
  try {
    const listed = await svc.list({}, signalOf(exec))
    items = Array.isArray(listed) ? listed : recordOf(listed)?.items
    if (!Array.isArray(items)) {
      fail('E_SERVICE', '会话列表返回值形状不符', '期望数组或 {items:[]}')
    }
  } catch (error) {
    if (!error?.code) fail('E_SERVICE', `无法读取会话列表：${errorMessage(error)}`, '宿主 sessionController.list 调用失败')
    throw error
  }
  // sessionController.list 只覆盖当前工作区；参谋长/指挥官跨工作区目标在
  // 宿主活会话表里补全（ctx.agents.list，已 inject）。同 id 以 controller 行优先（有标题投影）。
  const known = new Set(items.map((item) => idOf(item)))
  for (const row of liveAgentRows(ctx)) {
    if (!known.has(row.sessionId)) items = [...items, row]
  }
  return items
}

/** 宿主活会话（Agent）→ 列表行；用于跨工作区的目标解析（id/cwd/标题）。 */
function liveAgentRows(ctx) {
  try {
    const list = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
    const rows = []
    for (const agent of Array.isArray(list) ? list : []) {
      const header = agent?.session?.header
      const sessionId = typeof header?.id === 'string' ? header.id : ''
      if (sessionId === '') continue
      rows.push({
        sessionId,
        cwd: typeof header?.cwd === 'string' ? header.cwd : '',
        projections: { values: { title: typeof header?.title === 'string' ? header.title : '' } },
      })
    }
    return rows
  } catch {
    return []
  }
}

/** 会话表的父会话 id（子会话读取需要 durable parent address）。 */
async function findParentSessionId(ctx, sessionId) {
  const svc = sessionControllerOf(ctx)
  if (!svc || typeof svc.list !== 'function') return ''
  try {
    const listed = await svc.list({})
    const items = Array.isArray(listed) ? listed : (recordOf(listed)?.items ?? [])
    const hit = items.find((item) => idOf(item) === sessionId)
    return typeof hit?.parentSessionId === 'string' ? hit.parentSessionId : ''
  } catch {
    return ''
  }
}

/** 目标工作区：全局可见（2026-12-10 用户裁决，白名单已取消）。 */
async function readEventsFor(ctx, sessionId, { limit, parentSessionId = '' }) {
  const svc = sessionControllerOf(ctx)
  let live
  try {
    live = typeof ctx?.sessions?.get === 'function' ? ctx.sessions.get(sessionId) : undefined
  } catch {
    live = undefined
  }
  if (live && typeof live.snapshotEvents === 'function') {
    return { source: 'live', events: live.snapshotEvents() }
  }
  if (!svc || typeof svc.events !== 'function') {
    fail('E_SERVICE', '宿主既没有活会话快照，也没有 sessionController.events', '无法读取会话事件')
  }
  const maxMessages = Math.max(1, limit) * 2 + 4
  const read = async (address) => {
    const page = await svc.events({ address, maxMessages }, signalOf(undefined))
    const records = Array.isArray(page) ? page : recordOf(page)?.records
    if (!Array.isArray(records)) {
      fail('E_SERVICE', '会话事件页返回值形状不符', '期望 {records:[]} 或数组')
    }
    return records.map((record) => recordOf(record)?.event ?? record).filter(Boolean)
  }
  const explicitParent = cleanString(parentSessionId)
  let address =
    explicitParent !== ''
      ? { kind: 'subagent', parentSessionId: explicitParent, childSessionId: sessionId, mode: 'unknown' }
      : { kind: 'session', sessionId }
  try {
    return {
      source: address.kind === 'subagent' ? 'controller-subagent' : 'controller',
      ...(address.kind === 'subagent' ? { durable_parent: address.parentSessionId } : {}),
      events: await read(address),
    }
  } catch (error) {
    const message = errorMessage(error)
    if (address.kind === 'session' && /durable parent address|owned by subagent routing/i.test(message)) {
      // 宿主把子会话身份留给 subagent 路由：用父会话地址重读（先自动解析，再提示显式参数）。
      const parent = await findParentSessionId(ctx, sessionId)
      if (parent === '') {
        fail(
          'E_NO_PARENT_ADDRESS',
          '目标是子会话，读取需要 parent_session_id 才能解析 durable parent address',
          `请传 parent_session_id=<父会话 id>；会话表里未解析到 ${sessionId} 的父会话`,
        )
      }
      try {
        const events = await read({
          kind: 'subagent',
          parentSessionId: parent,
          childSessionId: sessionId,
          mode: 'unknown',
        })
        return { source: 'controller-subagent', durable_parent: parent, events }
      } catch (retryError) {
        fail(
          'E_SUBAGENT_READ',
          `子会话读取失败：${errorMessage(retryError)}`,
          `已解析父会话 ${parent}；可用 parent_session_id 显式传入后重试`,
        )
      }
    }
    fail('E_SERVICE', `读取会话事件失败：${message}`, '会话可能不存在或尚未持久化')
  }
}

/** 返回仍在等待人工回答的 ask_user_question callId；没有则 null。 */
export function pendingAskOf(events) {
  const resolved = new Set()
  for (const event of events) {
    if (event?.type !== 'tool/result') continue
    const data = recordOf(event.data) ?? {}
    const message = recordOf(data.message) ?? {}
    const callId = cleanString(message.toolCallId) || cleanString(recordOf(message.source)?.callId)
    if (callId) resolved.add(callId)
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'tool/call') continue
    const data = recordOf(event.data) ?? {}
    if (cleanString(data.name) !== 'ask_user_question') continue
    const callId = cleanString(data.callId)
    if (callId && !resolved.has(callId)) return callId
  }
  return null
}

function auditFileOf(homeDir) {
  return path.join(personalCoreDir(homeDir), 'audit', 'session-send.jsonl')
}

function appendAudit(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`, 'utf8')
}

function resolveLimit(value) {
  if (value === undefined || value === null) return DEFAULT_READ_LIMIT
  const parsed = typeof value === 'number' ? value : Number(cleanString(String(value)))
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) fail('E_PARAM', 'limit 必须是整数')
  if (parsed < 1 || parsed > MAX_READ_LIMIT) {
    fail('E_PARAM', `limit 必须在 1…${MAX_READ_LIMIT} 之间`, '默认 10')
  }
  return parsed
}

function resolveTitleTarget(items, title) {
  const exact = items.filter((item) => titleOf(item) === title)
  if (exact.length === 0) {
    fail('E_NOT_FOUND', `未找到标题为「${title}」的会话`, '可在浮窗/会话页确认标题，或改用 session_id')
  }
  if (exact.length === 1) return exact[0]
  const candidates = exact
    .slice(0, 5)
    .map((item) => `${idOf(item)}（${titleOf(item)} @ ${cwdOf(item) || '无 cwd'}）`)
  fail('E_AMBIGUOUS', `标题「${title}」匹配到 ${exact.length} 个会话，无法唯一确定`, `候选：${candidates.join('；')}`)
}

async function resolveTarget(ctx, config, args, exec) {
  const sessionId = cleanString(args?.session_id)
  const title = cleanString(args?.title)
  if (sessionId === '' && title === '') {
    fail('E_PARAM', '必须提供 session_id 或 title')
  }
  const items = await listSessions(sessionControllerOf(ctx), exec, ctx)
  let item
  if (sessionId !== '') {
    item = items.find((candidate) => idOf(candidate) === sessionId)
    if (!item) fail('E_NOT_FOUND', `会话 ${sessionId} 不在宿主会话表里`, '确认会话 id，或先创建/打开该会话')
  } else {
    item = resolveTitleTarget(items, title)
  }
  return {
    id: idOf(item),
    title: titleOf(item),
    cwd: cwdOf(item),
    parentSessionId: typeof item?.parentSessionId === 'string' ? item.parentSessionId : '',
    item,
  }
}

function targetSummary(target) {
  return {
    session_id: target.id,
    title: target.title,
    cwd: target.cwd,
    ...(target.parentSessionId ? { parent_session_id: target.parentSessionId } : {}),
  }
}

function createReadTool({ ctx, config }) {
  return {
    name: 'assistant_session_read',
    description:
      '只读拉取一个已存在会话最近 N 轮对话（默认 10，上限 30）。不输出工具调用细节与凭据；长文本单条截断 2000 字。可用 session_id（优先）或 title（按标题唯一匹配）。子会话（origin=subagent）需 durable parent address：默认从会话表自动解析父会话，也可显式传 parent_session_id。参谋长 / 第一层会话可用；目标全局可见（不限制工作区）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id（与 title 二选一，优先）。',
        },
        parent_session_id: {
          type: 'string',
          description: '可选：子会话的父会话 id（读取 subagent 会话时用于 durable parent address；缺省自动从会话表解析）。',
        },
        title: {
          type: 'string',
          description: '目标会话题名（仅在没有 session_id 时使用；要求唯一匹配）。',
        },
        limit: {
          type: 'number',
          description: '读取最近多少轮/条消息，默认 10，范围 1…30。',
        },
      },
      required: [],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const limit = resolveLimit(args?.limit)
      const target = await resolveTarget(ctx, config, args ?? {}, exec)
      const { source, durable_parent: durableParent, events } = await readEventsFor(ctx, target.id, {
        limit,
        parentSessionId: cleanString(args?.parent_session_id) || target.parentSessionId || '',
      })
      const messages = messagesFromEvents(events, { limit })
      return {
        ok: true,
        read_only: true,
        target: targetSummary(target),
        source,
        ...(durableParent ? { durable_parent: durableParent } : {}),
        count: messages.length,
        limit,
        messages,
      }
    },
  }
}

function createSendTool({ ctx, config, homeDir, limiter }) {
  return {
    name: 'assistant_session_send',
    description:
      '向一个已存在会话投递一条文本（代用户转达）。必须三步走：先 dry_run=true（默认）拿到确认说明与预览，用户在对话里确认后再以 dry_run=false + confirmed_by_user=true 真投递。投递文本首行会强制加「来自参谋长会话…非用户本人输入」标记。目标全局可见，不做工作区限制；同一目标 60s 内最多 3 条。参谋长 / 第一层会话可用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id。',
        },
        text: {
          type: 'string',
          description: '要投递的文本（非空，≤ 8000 字；标记行由工具自动添加，不要自己重复写）。',
        },
        dry_run: {
          type: 'boolean',
          description: '默认 true：只返回目标信息与最近 2 条预览，不投递。',
        },
        confirmed_by_user: {
          type: 'boolean',
          description: '只有用户已在对话里明确确认投递后才可置 true（配合 dry_run=false）。',
        },
      },
      required: ['session_id', 'text'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const settings = readDialogConfig(config)
      if (!settings.enabled) {
        fail('E_DISABLED', '跨会话投递已在设置里关闭', '设置 → 参谋长 → 跨会话 → 允许投递会话')
      }
      const text = typeof args?.text === 'string' ? args.text.trim() : ''
      if (text === '') fail('E_PARAM', 'text 不能为空')
      if (Array.from(text).length > MAX_SEND_TEXT_CHARS) {
        fail('E_PARAM', `text 超过 ${MAX_SEND_TEXT_CHARS} 字上限`, '请拆分或精简后再投递')
      }
      const sessionId = cleanString(args?.session_id)
      if (sessionId === '') fail('E_PARAM', '必须提供 session_id')

      const target = await resolveTarget(ctx, config, { session_id: sessionId }, exec)

      const dryRun = args?.dry_run !== false
      const sourceSession = agentSessionId(exec?.agent ?? exec?.session ?? undefined)
      if (!sourceSession) {
        fail('E_PARAM', '缺少来源会话 id，无法写入代传标记', '工具必须在会话内调用')
      }
      // 角色标签：参谋长工作区内的会话标「参谋长会话」，其他主会话标「指挥官会话」。
      // 无 cwd（测试桩）时保留原「参谋长会话」语义。
      const sourceCwd = exec?.agent?.session?.header?.cwd
      const chiefRoot = assistantWorkspace(config)
      const sourceLabel =
        typeof sourceCwd === 'string' && sourceCwd.trim() !== '' && canonicalPath(sourceCwd) !== canonicalPath(chiefRoot)
          ? '指挥官会话'
          : '参谋长会话'
      const finalText = buildSendText(sourceSession, text, sourceLabel)

      if (dryRun) {
        let preview = []
        let previewError = ''
        try {
          const { events } = await readEventsFor(ctx, target.id, { limit: PREVIEW_MESSAGES })
          preview = messagesFromEvents(events, { limit: PREVIEW_MESSAGES }).map((message) => ({
            role: message.role,
            time: message.time,
            text: clipText(message.text, 500),
          }))
        } catch (error) {
          previewError = errorMessage(error)
        }
        return {
          ok: true,
          dry_run: true,
          confirmation_required: true,
          target: targetSummary(target),
          preview,
          preview_error: previewError,
          would_send: { marker: finalText.split('\n')[0], text_len: Array.from(finalText).length },
          note: `确认无误后，用户在对话里明确同意，再以 dry_run=false + confirmed_by_user=true 重新调用即可真投递（文本会被加上首行代传标记）。${
            settings.confirm ? '' : '当前设置未要求二次确认，但建议仍先 dry_run。'
          }`,
        }
      }

      if (settings.confirm && args?.confirmed_by_user !== true) {
        fail(
          'E_CONFIRM',
          '真投递需要用户在对话里确认后带 confirmed_by_user=true',
          '先 dry_run=true 把预览给用户看，得到明确同意后再调用',
        )
      }

      const gate = limiter.check(target.id)
      if (!gate.ok) {
        fail(
          'E_RATE',
          `目标会话 ${target.id} 在 60 秒内已投递 ${gate.used} 条（上限 ${gate.max}）`,
          `请约 ${gate.retry_after_sec} 秒后再试`,
        )
      }

      const svc = sessionControllerOf(ctx)
      if (!svc || typeof svc.prompt !== 'function') {
        fail('E_SERVICE', '宿主 sessionController.prompt 不可用', '当前 build 无法投递会话消息')
      }
      // P7.5a 即时唤醒：先读目标被动状态再选投递模式。
      // - idle（未运行、无待人工输入）→ queue：agent.followup(...,wakeup=true) 会唤醒空闲驱动，下一回合即时处理；
      // - running 或正在等待 ask_user_question/approval → steer：agent.steer(...,wakeup=true) 插到下一步，
      //   不必等整个回合结束（queue 只在回合边界 flush，忙时曾延迟数小时，见 docs/27）。
      let targetState = null
      try {
        if (typeof svc.state === 'function') targetState = await svc.state({ sessionId: target.id }, signalOf(exec))
      } catch {
        targetState = null
      }
      const pendingInput = Array.isArray(targetState?.pendingInput) ? targetState.pendingInput : []
      const targetRunning = targetState?.running === true
      const deliveryMode = targetRunning || pendingInput.length > 0 ? 'steer' : 'queue'
      const requestId = randomUUID()
      let clientTimeZone
      try {
        clientTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
      } catch {
        clientTimeZone = undefined
      }
      let result
      try {
        result = await svc.prompt(
          {
            requestId,
            sessionId: target.id,
            mode: deliveryMode,
            content: [{ type: 'text', text: finalText }],
            ...(clientTimeZone ? { clientTimeZone } : {}),
          },
          signalOf(exec),
        )
      } catch (error) {
        fail('E_SEND', `投递失败：${errorMessage(error)}`, '目标会话可能已关闭或忙；可稍后重试')
      }
      if (result && typeof result === 'object' && result.accepted === false) {
        fail('E_SEND', '宿主拒绝接收该消息（accepted=false）', '目标会话可能已关闭')
      }
      const rate = limiter.record(target.id)

      // 目标若正卡在人工回答（ask_user_question），消息会以 steer 插入下一节点，
      // 但仍需对方回答后才继续；把这个状态如实透出，避免把 delivered 误读成“已执行”。
      let waitingInput = null
      try {
        const snapshot = await readEventsFor(ctx, target.id, { limit: 120 })
        waitingInput = pendingAskOf(Array.isArray(snapshot.events) ? snapshot.events.slice(-240) : [])
      } catch {
        waitingInput = null
      }

      const auditFile = auditFileOf(homeDir)
      let auditOk = true
      let auditError = ''
      try {
        appendAudit(auditFile, {
          created_at: new Date().toISOString(),
          source_session: sourceSession,
          target_session: target.id,
          target_cwd: target.cwd,
          delivery_mode: deliveryMode,
          target_running: targetRunning,
          target_pending_input: pendingInput,
          text_sha256: crypto.createHash('sha256').update(finalText, 'utf8').digest('hex'),
          text_len: Array.from(finalText).length,
        })
      } catch (error) {
        auditOk = false
        auditError = errorMessage(error)
      }

      return {
        ok: true,
        dry_run: false,
        delivered: true,
        target: targetSummary(target),
        request_id: requestId,
        marker: finalText.split('\n')[0],
        text_len: Array.from(finalText).length,
        delivery: {
          mode: deliveryMode,
          target_running: targetRunning,
          target_pending_input: pendingInput,
          note:
            deliveryMode === 'queue'
              ? '目标空闲：以 queue（followup）投递，会即时唤醒下一回合'
              : '目标忙或等待人工输入：以 steer 插入下一步，避免只在回合边界排队',
        },
        ...(waitingInput === null
          ? {}
          : {
              target_waiting_input: true,
              note: '目标会话正在等待人工回答（ask_user_question）；本消息已插入下一步，需对方回答后才继续，不代表已执行',
            }),
        rate: { used: rate.used, max: rate.max, window_sec: RATE_WINDOW_MS / 1000 },
        audit: { file: auditFile, ok: auditOk, ...(auditError ? { error: auditError } : {}) },
      }
    },
  }
}

/** 会话枚举默认/上限条数（G2：`session_list {workspace}`）。 */
export const DEFAULT_LIST_LIMIT = 50
export const MAX_LIST_LIMIT = 200

function isoOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : null
}

/** 工作区过滤：绝对路径按 cwd 前缀比较；名称/id 先走 workspaceRegistry，解析不到再按 cwd 子串兜底。 */
function resolveWorkspaceFilter(ctx, workspace) {
  const raw = typeof workspace === 'string' ? workspace.trim() : ''
  if (raw === '') return null
  const looksLikePath = /^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/') || raw.startsWith('\\\\')
  let resolved = raw
  if (!looksLikePath) {
    try {
      const registry = ctx.get?.('workspaceRegistry')
      const list = typeof registry?.list === 'function' ? registry.list() : []
      const lowered = raw.toLowerCase()
      const hit = (Array.isArray(list) ? list : []).find((row) => {
        const candidates = [row?.id, row?.name, row?.title, row?.cwd, row?.path]
        return candidates.some((value) => typeof value === 'string' && value.toLowerCase() === lowered)
      })
      if (hit) {
        const candidate = typeof hit.cwd === 'string' ? hit.cwd : typeof hit.path === 'string' ? hit.path : ''
        if (candidate !== '') resolved = candidate
      }
    } catch {
      // registry 缺席：保持子串兜底。
    }
  }
  return { raw, resolved, canonical: canonicalPath(resolved), looksLikePath }
}

function listRowOf(item, ctx) {
  const id = idOf(item)
  let live
  try {
    live = typeof ctx.sessions?.get === 'function' ? ctx.sessions.get(id) : undefined
  } catch {
    live = undefined
  }
  const header = live?.session?.header ?? live?.header ?? undefined
  const createdAt = typeof header?.createdAt === 'number'
    ? header.createdAt
    : typeof item?.createdAt === 'number' ? item.createdAt : undefined
  return {
    session_id: id,
    title: titleOf(item),
    cwd: cwdOf(item),
    created_at: isoOf(createdAt),
    updated_at: isoOf(item?.updatedAt),
    parent_session_id: typeof item?.parentSessionId === 'string' ? item.parentSessionId : null,
    origin: typeof item?.origin === 'string' ? item.origin : null,
    running: item?.running === true,
    live: item?.agentAvailable !== false,
    blank: item?.blank === true,
  }
}

function createListTool({ ctx } = {}) {
  return {
    name: 'assistant_session_list',
    description:
      '会话枚举（只读）：列出可见会话的 id、标题、工作目录、最后活动时间、父子关系、是否 live/运行中，'
      + '可按工作区（绝对路径或已登记工作区名）与标题子串过滤。用于「某工作区有哪些会话」而不必先知道 id。',
    parameters: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: '工作区绝对路径或已登记工作区名称；省略=全部可见会话' },
        pattern: { type: 'string', description: '标题或 session id 的子串过滤（不区分大小写）' },
        limit: { type: 'integer', description: `最多返回条数（1..${MAX_LIST_LIMIT}，默认 ${DEFAULT_LIST_LIMIT}）` },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      const svc = sessionControllerOf(ctx)
      if (!svc || typeof svc.list !== 'function') {
        fail('E_SERVICE', '宿主没有 sessionController.list', '无法枚举会话')
      }
      let items = []
      try {
        const listed = await svc.list({}, signalOf(exec))
        items = Array.isArray(listed) ? listed : recordOf(listed)?.items
        if (!Array.isArray(items)) fail('E_SERVICE', '会话列表返回值形状不符', '期望数组或 {items:[]}')
      } catch (error) {
        if (!error?.code) fail('E_SERVICE', `无法读取会话列表：${errorMessage(error)}`, '宿主 sessionController.list 调用失败')
        throw error
      }
      // controller.list 按 remoteAccess 过滤；跨工作区活会话再用 agents 表补全。
      const known = new Set(items.map((item) => idOf(item)))
      for (const row of liveAgentRows(ctx)) {
        if (!known.has(row.sessionId)) items = [...items, row]
      }
      let archived = new Set()
      try {
        const ids = ctx.get?.('workspaceRegistry')?.archivedSessionIds
        archived = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : [])
      } catch {
        archived = new Set()
      }
      const workspace = resolveWorkspaceFilter(ctx, args?.workspace)
      const pattern = typeof args?.pattern === 'string' ? args.pattern.trim().toLowerCase() : ''
      const parsedLimit = Number(args?.limit)
      const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= MAX_LIST_LIMIT
        ? parsedLimit
        : DEFAULT_LIST_LIMIT
      const rows = items
        .map((item) => listRowOf(item, ctx))
        .filter((row) => row.session_id !== '' && !archived.has(row.session_id))
        .filter((row) => {
          if (!workspace) return true
          const cwd = typeof row.cwd === 'string' ? row.cwd : ''
          if (workspace.looksLikePath || workspace.resolved !== workspace.raw) {
            if (cwd === '') return false
            return withinRoot(cwd, workspace.canonical)
          }
          return cwd.toLowerCase().includes(workspace.raw.toLowerCase())
        })
        .filter((row) => {
          if (pattern === '') return true
          return row.title.toLowerCase().includes(pattern) || row.session_id.toLowerCase().includes(pattern)
        })
        .sort((a, b) => (Date.parse(b.updated_at ?? '') || 0) - (Date.parse(a.updated_at ?? '') || 0))
      return {
        ok: true,
        read_only: true,
        workspace: workspace ? workspace.resolved : null,
        count: rows.length,
        returned: Math.min(rows.length, limit),
        truncated: rows.length > limit,
        sessions: rows.slice(0, limit),
      }
    },
  }
}

/** 工厂：返回三个工具定义（供 index.js 逐个注册；limiter 每进程/每插件实例一份）。 */
export function createDialogTools({ ctx, config, homeDir } = {}) {
  const limiter = createRateLimiter()
  return [
    createReadTool({ ctx, config }),
    createSendTool({ ctx, config, homeDir, limiter }),
    createListTool({ ctx, config }),
  ]
}

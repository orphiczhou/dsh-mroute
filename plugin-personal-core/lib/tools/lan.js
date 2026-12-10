/**
 * assistant_lan — 局域网 DSH 集群调度（P4-C）。
 *
 * 分工（见 docs/19-p4-lan.md）：
 * - 只读 op（status / tasks / nodes）走 A 节点上 `plugin-lan-status` 已有的
 *   `GET /status?refresh=1`、`GET /health`（无鉴权，LAN 明文只读）。
 * - 写口 op（submit / cancel / watch）走 `plugin-lan-scheduler` A 侧新增的
 *   `POST /tasks`、`GET /tasks/<id>`、`POST /tasks/<id>/cancel`
 *   （`x-lan-token` 鉴权；端口默认 3093，见 plugin-lan-scheduler/docs/03-http-write-api.md）。
 *
 * 安全边界：
 * - 默认 `allow_write=false`：只有显式配置 + token 存在才发写请求。
 * - token 优先取 `lan.token_ref`（经 `ctx.credentials` 解析的凭据引用名），
 *   取不到才回落明文 `lan.token`（已弃用，返回会带 `token_source:"plaintext"` 警告）；
 *   token 只放进 `x-lan-token` 请求头；不写日志、不回显、不进错误信息。
 * - 只允许私网 http 地址（10./172.16-31./192.168./127.0.0.1），拒绝 userinfo、
 *   query/hash、非 http 协议与重定向（redirect:'error'）。
 * - prompt 上限 20000 字符；响应体上限 256KB。
 *
 * 本文件只做「请求形状 + 结果渲染」，不复制 A 侧调度逻辑；协调者仍是
 * `plugin-lan-scheduler` 的单写者台账（journal 为真源）。
 */
import { randomUUID } from 'node:crypto'
import { readConfigValue } from '../config-value.js'
import { clamp, line } from '../format.js'

const TOOL_NAME = 'assistant_lan'
const DEFAULT_BASE_URL = 'http://192.168.3.23:3091'
const DEFAULT_WRITE_PORT = 3093
const DEFAULT_READ_TIMEOUT_MS = 5000
const DEFAULT_WRITE_TIMEOUT_MS = 15000
const MAX_PROMPT_CHARS = 20000
const MAX_BODY_BYTES = 256 * 1024
const MAX_WAIT_SEC = 600
const DEFAULT_WAIT_SEC = 60
// A 侧全局限流 10 次/分（含 submit/watch 等所有写口请求）；watch 轮询必须留余量。
const POLL_MS = 8000
const MAX_TASK_ROWS = 20
const MAX_TITLE_CHARS = 120
const OPS = ['status', 'tasks', 'submit', 'watch', 'cancel', 'nodes']
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled'])
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

/** 四个 LAN 节点：默认值只是「部署事实快照」，可在设置页 lan.nodes 覆盖。 */
const DEFAULT_NODES = [
  { id: 'a', label: 'dsh-a', baseUrl: 'http://192.168.3.23:3091', coordinator: true },
  { id: 'b', label: 'dsh-b', baseUrl: 'http://192.168.3.23:3092' },
  { id: 'c', label: 'dsh-c', baseUrl: 'http://192.168.3.21:3091' },
  { id: 'd', label: 'dsh-d', baseUrl: 'http://192.168.3.24:3091' },
]

function lanError(code, message, meta) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  if (meta) error.meta = meta
  return error
}

/** 私网 IPv4 字面量（含 127.0.0.1）；不解析 DNS、不接受 localhost。 */
export function isPrivateHost(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase()
  if (host === '127.0.0.1') return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const parts = match.slice(1).map(Number)
  if (parts.some((n) => n > 255)) return false
  const [a, b] = parts
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/** 校验并归一化节点地址；返回 `http://host[:port]`（不保留路径）。 */
export function normalizeBaseUrl(raw, field = 'lan.base_url') {
  const text = String(raw ?? '').trim()
  if (!text) {
    throw lanError('E_URL', `${field} 不能为空：设置页「局域网调度」填协调者地址，如 ${DEFAULT_BASE_URL}`)
  }
  let url
  try {
    url = new URL(text)
  } catch {
    throw lanError('E_URL', `${field} 不是合法 URL：${text}（示例 ${DEFAULT_BASE_URL}）`)
  }
  if (url.protocol !== 'http:') {
    throw lanError('E_URL', `${field} 只支持 http://（LAN 明文，本版不接 https）：${text}`)
  }
  if (url.username || url.password) {
    throw lanError('E_URL', `${field} 不允许内嵌用户名/密码：请把 token 放「局域网调度 → token」字段`)
  }
  if (url.search || url.hash) {
    throw lanError('E_URL', `${field} 不要带 query/hash：${text}`)
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw lanError('E_URL', `${field} 只填 host[:port]，不要带路径：${text}`)
  }
  if (!isPrivateHost(url.hostname)) {
    throw lanError(
      'E_URL',
      `${field} 必须是私网地址（10./172.16-31./192.168./127.0.0.1），收到 ${url.hostname}`,
    )
  }
  return `${url.protocol}//${url.host}`
}

function nestedRecord(value) {
  const raw = readConfigValue(value)
  if (raw && typeof raw === 'object' && typeof raw.get !== 'function') return raw
  return {}
}

function defined(value) {
  return value !== undefined && value !== null && value !== ''
}

/**
 * 读取配置（每次 execute 现读，设置页改动即时生效）。
 * 嵌套 `lan.{...}` 优先，扁平 `lan_*` 兜底（lead 接线时两种都可用）。
 */
export function resolveLanConfig(config) {
  const group = nestedRecord(config?.lan)
  const pick = (key, flatKey) => {
    if (defined(group[key])) return group[key]
    const flat = flatKey ? readConfigValue(config?.[flatKey]) : undefined
    return defined(flat) ? flat : undefined
  }

  const enabledRaw = pick('enabled', 'lan_enabled')
  const allowWriteRaw = pick('allow_write', 'lan_allow_write')
  const tokenRaw = pick('token', 'lan_token')
  const tokenRefRaw = pick('token_ref', 'lan_token_ref')
  const baseRaw = pick('base_url', 'lan_coordinator_url') ?? pick('url', undefined)
  const writeBaseRaw = pick('write_base_url', 'lan_write_base_url')
  const readTimeoutRaw = pick('timeout_ms', 'lan_timeout_ms')
  const writeTimeoutRaw = pick('write_timeout_ms', 'lan_write_timeout_ms')

  const nodesRaw = pick('nodes', 'lan_nodes')
  const nodes = Array.isArray(nodesRaw) && nodesRaw.length > 0
    ? nodesRaw.map((node, index) => {
      const record = node && typeof node === 'object' ? node : {}
      const id = String(record.id ?? '').trim().toLowerCase() || String(index + 1)
      return {
        id,
        label: String(record.label ?? `dsh-${id}`),
        baseUrl: normalizeBaseUrl(record.baseUrl ?? record.base_url ?? record.url, `lan.nodes[${id}]`),
        coordinator: record.coordinator === true,
      }
    })
    : DEFAULT_NODES.map((node) => ({ ...node }))

  const baseUrl = normalizeBaseUrl(baseRaw ?? DEFAULT_BASE_URL)
  return {
    enabled: enabledRaw === undefined ? true : enabledRaw !== false,
    allowWrite: allowWriteRaw === true,
    token: typeof tokenRaw === 'string' ? tokenRaw : '',
    tokenRef: typeof tokenRefRaw === 'string' ? tokenRefRaw.trim() : '',
    baseUrl,
    // 写口在 A 的独立端口（默认 3093），与只读面板 3091 分离；换端口用 lan.write_base_url。
    writeBaseUrl: writeBaseRaw
      ? normalizeBaseUrl(writeBaseRaw, 'lan.write_base_url')
      : deriveWriteBase(baseUrl),
    readTimeoutMs: clamp(Math.trunc(Number(readTimeoutRaw)) || DEFAULT_READ_TIMEOUT_MS, 500, 60000),
    writeTimeoutMs: clamp(Math.trunc(Number(writeTimeoutRaw)) || DEFAULT_WRITE_TIMEOUT_MS, 1000, 120000),
    nodes,
  }
}

/** 用只读基址的 host 拼出写口基址（默认端口 3093）。`baseUrl` 已过 normalizeBaseUrl。 */
function deriveWriteBase(baseUrl) {
  const url = new URL(baseUrl)
  return `http://${url.hostname}:${DEFAULT_WRITE_PORT}`
}

/**
 * 从凭据服务解析 token_ref。兼容 `get`（任务书命名）与 `resolve`（本 build 的
 * `@deepseek-ai/dsh-credentials` 实际方法；返回值可能是 `{value}` 或字符串）。
 * 任何异常都视为「取不到」，交由调用方回落明文 token。
 */
async function credentialToken(credentials, ref) {
  if (!credentials || ref === '') return undefined
  for (const method of ['get', 'resolve']) {
    if (typeof credentials[method] !== 'function') continue
    try {
      const returned = await credentials[method](ref)
      const value = typeof returned === 'string' ? returned : returned?.value
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    } catch {
      // 换下一个方法；都失败 → 当作取不到。
    }
  }
  return undefined
}

/**
 * 解析顺序：`lan.token_ref` → ctx.credentials → 明文 `lan.token`（deprecated 回落）
 * → 缺失（沿用 E_TOKEN_MISSING 提示）。
 * @returns {Promise<{token: string, source: 'credential'|'plaintext'|'missing', ref?: string, fallback?: boolean}>}
 */
export async function resolveLanToken(cfg, ctx, deps = {}) {
  const ref = typeof cfg?.tokenRef === 'string' ? cfg.tokenRef.trim() : ''
  let credentials = deps.credentials
  if (credentials === undefined) {
    try { credentials = ctx?.credentials ?? ctx?.get?.('credentials') } catch { credentials = undefined }
  }
  if (ref !== '') {
    const resolved = await credentialToken(credentials, ref)
    if (resolved !== undefined) return { token: resolved, source: 'credential', ref }
    if (typeof cfg?.token === 'string' && cfg.token !== '') {
      return { token: cfg.token, source: 'plaintext', ref, fallback: true }
    }
    return { token: '', source: 'missing', ref }
  }
  if (typeof cfg?.token === 'string' && cfg.token !== '') return { token: cfg.token, source: 'plaintext' }
  return { token: '', source: 'missing' }
}

/** 明文 token 回落时在工具返回里加一条 warning（不含 token 本身）。 */
function withTokenWarning(text, cfg) {
  if (cfg?.tokenSource !== 'plaintext') return text
  return `${text}\n⚠ token_source: "plaintext" —— lan.token 明文已弃用；建议改用 lan.token_ref（ctx.credentials 凭据引用）`
}

function findNode(cfg, rawId, fallbackId = 'a') {
  const id = String(rawId ?? fallbackId).trim().toLowerCase() || fallbackId
  const node = cfg.nodes.find((item) => item.id === id)
  if (!node) {
    const known = cfg.nodes.map((item) => item.id).join('|')
    throw lanError('E_ARGS', `未知节点 node=${rawId}：可选 ${known}（设置页 lan.nodes 可自定义）`)
  }
  return node
}

function countChars(text) {
  return [...String(text)].length
}

function firstLine(text) {
  return String(text).split(/\r?\n/u).map((part) => part.trim()).find(Boolean) ?? ''
}

function truncate(text, max) {
  const chars = [...String(text ?? '')]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}

function payloadDetail(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const parts = []
  if (payload.error) parts.push(String(payload.error))
  if (payload.status) parts.push(`status=${payload.status}`)
  if (payload.message) parts.push(String(payload.message).slice(0, 200))
  return parts.length > 0 ? `（${truncate(parts.join(' · '), 240)}）` : ''
}

/** HTTP 状态 → E_* 错误（不复读响应体里的 prompt —— A 侧本来就不返回）。 */
export function httpError(status, payload, action = '请求') {
  const detail = payloadDetail(payload)
  const meta = { status }
  if (status === 401 || status === 403) {
    return lanError(
      'E_AUTH',
      `${action}被拒绝（HTTP ${status}）：设置页「局域网调度」lan.token 与 A 节点环境变量 LAN_SCHED_TOKEN 不一致或未配置${detail}`,
      meta,
    )
  }
  if (status === 404) {
    return lanError('E_NOT_FOUND', `${action}：对象不存在（HTTP 404），检查 task_id 是否拼错${detail}`, meta)
  }
  if (status === 409) {
    return lanError(
      'E_CONFLICT',
      `${action}：状态冲突（HTTP 409）——任务已终态，或同一 task_id 已存在不同内容${detail}`,
      meta,
    )
  }
  if (status === 429) {
    // retryAfterSec 用于 watch 在限流窗口内退避续等，避免一次 429 就中断。
    if (payload && typeof payload.retryAfterSec === 'number') meta.retryAfterSec = payload.retryAfterSec
    return lanError('E_RATE_LIMIT', `${action}：被 A 侧限流（HTTP 429，上限 10 次/分），稍后重试${detail}`, meta)
  }
  if (status === 405 || status === 501) {
    return lanError(
      'E_UNSUPPORTED',
      `${action}：A 侧插件未实现该路由（HTTP ${status}）——需部署新版 plugin-lan-scheduler，见 docs/19-p4-lan.md${detail}`,
      meta,
    )
  }
  if (status === 413) {
    return lanError('E_PROMPT_TOO_LONG', `${action}：请求体超过 A 侧上限（HTTP 413）${detail}`, meta)
  }
  if (status === 400 || status === 422) {
    return lanError('E_ARGS', `${action}：A 侧校验未通过（HTTP ${status}）${detail}`, meta)
  }
  return lanError('E_OFFLINE', `${action}失败（HTTP ${status}）：A 节点 DSH 异常或写口未部署${detail}`, meta)
}

/**
 * 单个 JSON 请求：AbortController 控超时，redirect:'error' 禁跟随，
 * 响应 ≤256KB，非 JSON 不抛（交给调用方判断形状）。
 */
async function requestJson(deps, { url, method = 'GET', timeoutMs, headers, body }) {
  const controller = new AbortController()
  let timedOut = false
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      try { controller.abort() } catch { /* noop */ }
      reject(lanError('E_TIMEOUT', `请求超时（${timeoutMs}ms）：${method} ${url}——A 节点可能离线、地址不通，或写口未部署`, { url }))
    }, timeoutMs)
    timer.unref?.()
  })

  let response
  try {
    response = await Promise.race([
      deps.fetchImpl(url, {
        method,
        headers: { accept: 'application/json', ...headers },
        body,
        signal: controller.signal,
        redirect: 'error',
      }),
      timeout,
    ])
  } catch (error) {
    if (error?.code === 'E_TIMEOUT') throw error
    if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      throw lanError('E_TIMEOUT', `请求超时（${timeoutMs}ms）：${method} ${url}——A 节点可能离线或地址不通`, { url })
    }
    const reason = truncate(error?.cause?.code ?? error?.code ?? error?.message ?? String(error), 200)
    throw lanError(
      'E_OFFLINE',
      `连不上 ${url}（${reason}）：确认 A 节点 DSH 在跑、地址端口正确、防火墙放行；或设置页「局域网调度」改 base_url`,
      { url },
    )
  } finally {
    if (timer) clearTimeout(timer)
  }

  let text = ''
  try {
    text = await response.text()
  } catch (error) {
    const reason = truncate(error?.code ?? error?.message ?? String(error), 200)
    throw lanError('E_OFFLINE', `读取响应失败（${reason}）：${method} ${url}`, { url })
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    throw lanError('E_OFFLINE', `响应超过 ${MAX_BODY_BYTES} 字节上限：${method} ${url}（A 侧 /status 异常？）`, { url })
  }

  let payload = null
  if (text.trim() !== '') {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = { raw: truncate(text, 300) }
    }
  }
  return { ok: response.ok === true, status: Number(response.status), payload, text }
}

function ensureOk(result, action) {
  if (result.ok) return result
  throw httpError(result.status, result.payload, action)
}

async function fetchStatus(cfg, deps) {
  const url = `${cfg.baseUrl}/status?refresh=1`
  const result = await requestJson(deps, { url, timeoutMs: cfg.readTimeoutMs })
  ensureOk(result, '读取 LAN 状态')
  const payload = result.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw lanError('E_OFFLINE', `A 节点 /status 返回的不是 JSON 对象：${truncate(result.text, 120)}`)
  }
  if (payload.ok === false) {
    throw lanError('E_OFFLINE', `A 节点 /status 报错：${truncate(String(payload.error ?? 'unknown'), 200)}`)
  }
  return payload
}

function taskCounts(taskSection) {
  const counts = taskSection?.counts && typeof taskSection.counts === 'object' ? taskSection.counts : {}
  const running = Array.isArray(taskSection?.running) ? taskSection.running.length : 0
  const total = Number.isFinite(Number(taskSection?.total)) ? Number(taskSection.total) : 0
  return {
    total,
    running: Number.isFinite(Number(counts.running)) ? Number(counts.running) : running,
    queued: Number.isFinite(Number(counts.queued)) ? Number(counts.queued) : 0,
    failed: Number.isFinite(Number(counts.failed)) ? Number(counts.failed) : 0,
    succeeded: Number.isFinite(Number(counts.succeeded)) ? Number(counts.succeeded) : 0,
  }
}

function renderStatus(payload, cfg) {
  const nodes = Array.isArray(payload.nodes) ? payload.nodes : []
  const rows = nodes.map((node) => {
    const up = node?.online === true
    const counts = taskCounts(node?.tasks)
    const heartbeat = up
      ? (node?.generatedAt ?? payload.generatedAt ?? '—')
      : (node?.error ?? '离线')
    const latency = Number.isFinite(Number(node?.latencyMs)) ? ` 延迟 ${Number(node.latencyMs)}ms` : ''
    return `- ${node?.label ?? node?.instanceId ?? '?'} ${up ? '✅ up' : '❌ down'} 任务 ${counts.total}（运行 ${counts.running}）最后心跳 ${heartbeat}${latency}`
  })
  const summary = payload.summary && typeof payload.summary === 'object' ? payload.summary : {}
  const online = Number(summary.online ?? nodes.filter((node) => node?.online === true).length)
  const total = Number(summary.nodes ?? nodes.length)
  const out = [
    `${line(`局域网 ${online}/${total} 在线（协调者 ${cfg.baseUrl}，生成于 ${payload.generatedAt ?? '—'}）`)}`,
    ...rows,
    line(
      '',
      `汇总：会话 ${summary.sessions ?? '—'} · 运行任务 ${summary.runningTasks ?? '—'} · 任务总数 ${summary.totalTasks ?? '—'}`,
    ),
  ]
  if (!cfg.allowWrite) {
    out.push('提示：当前只读（allow_write=false）；要派活需在设置页「局域网调度」开启 allow_write 并填 token。')
  }
  return out.join('\n')
}

function taskRow(task, { withTitle = true } = {}) {
  const id = task?.id ?? '?'
  const status = task?.status ?? 'unknown'
  const worker = task?.workerId ?? task?.targetInstanceId ?? '—'
  const title = withTitle && task?.title ? ` ${truncate(task.title, 60)}` : ''
  const updated = task?.updatedAt ?? task?.createdAt ?? '—'
  return `- ${id}${title} · ${status} · worker=${worker} · 更新 ${updated}`
}

function renderTasks(payload, { limit }) {
  const tasks = payload.tasks && typeof payload.tasks === 'object' ? payload.tasks : null
  if (!tasks) {
    throw lanError('E_UNSUPPORTED', 'A 节点 /status 缺少 tasks 段（lan-status 版本过旧或该节点不是协调者）')
  }
  const running = Array.isArray(tasks.running) ? tasks.running : []
  const queued = running.filter((task) => task?.status === 'queued' || task?.status === 'dispatching')
  const active = running.filter((task) => task?.status === 'running')
  const recent = Array.isArray(tasks.recent) ? tasks.recent : []
  const done = recent.filter((task) => TERMINAL_STATUSES.has(task?.status))
  const section = (title, rows, emptyText) => line(
    `${title}（${rows.length}）`,
    ...(rows.length === 0 ? [`  ${emptyText}`] : rows.slice(0, limit).map((task) => taskRow(task))),
    rows.length > limit ? `  …还有 ${rows.length - limit} 条（分页上限 ${limit}）` : '',
  )
  return [
    section('队列 / 派发中', queued, '（空）'),
    '',
    section('运行中', active, '（空）'),
    '',
    section('已完成', done, '（空）'),
    '',
    `台账：${tasks.stateFile ?? '—'} · seq=${tasks.seq ?? '—'} · 总计 ${tasks.total ?? '—'}`,
  ].join('\n')
}

function renderTask(task) {
  const summary = task?.summary ? String(task.summary) : ''
  const error = task?.lastError ? String(task.lastError) : ''
  return line(
    `任务 ${task?.id ?? '?'} · ${task?.status ?? 'unknown'}`,
    `标题：${task?.title ?? '—'}`,
    `worker：${task?.workerId ?? '—'} · 尝试 ${task?.attempts ?? 0}/${task?.maxAttempts ?? '—'}`,
    `创建 ${task?.createdAt ?? '—'} · 更新 ${task?.updatedAt ?? '—'} · 完成 ${task?.finishedAt ?? '—'}`,
    summary ? `摘要：${truncate(summary, 500)}` : '',
    error ? `错误：${truncate(error, 500)}` : '',
  )
}

/** submit 的 task 归一化：对象或纯字符串；返回 A 侧 POST /tasks 的 body。 */
export function normalizeTask(raw, { node = 'a' } = {}) {
  let task = raw
  if (typeof task === 'string') task = { prompt: task }
  if (!task || typeof task !== 'object' || Array.isArray(task)) {
    throw lanError('E_ARGS', 'submit 需要 task：对象 {id?,title?,prompt,worker?,timeout_sec?}，或纯字符串（等价 {prompt}）')
  }
  const prompt = typeof task.prompt === 'string' ? task.prompt : ''
  if (prompt.trim() === '') {
    throw lanError('E_ARGS', 'submit.task.prompt 不能为空：写清要 A 集群干的活（一次一个动作，别塞多步清单）')
  }
  const promptChars = countChars(prompt)
  if (promptChars > MAX_PROMPT_CHARS) {
    throw lanError(
      'E_PROMPT_TOO_LONG',
      `prompt 超长：${promptChars} 字符 > 上限 ${MAX_PROMPT_CHARS}（A 侧 body 上限 64KB）`,
    )
  }

  let id = typeof task.id === 'string' ? task.id.trim() : ''
  if (id !== '' && !TASK_ID_PATTERN.test(id)) {
    throw lanError('E_ARGS', `task.id 非法（${id}）：只允许字母数字开头、字母数字._:- 且 ≤64 字符`)
  }
  if (id === '') id = `pc-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`

  const rawTitle = typeof task.title === 'string' && task.title.trim() !== '' ? task.title.trim() : firstLine(prompt)
  const title = truncate(rawTitle || '(untitled)', MAX_TITLE_CHARS)

  let worker = typeof task.worker === 'string' ? task.worker.trim() : ''
  if (worker === '') {
    const nodeId = String(node ?? 'a').trim().toLowerCase()
    worker = nodeId !== '' && nodeId !== 'a' ? `dsh-${nodeId}` : ''
  }
  if (worker !== '' && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(worker)) {
    throw lanError('E_ARGS', `task.worker 非法（${worker}）：只允许字母数字开头、字母数字._:- 且 ≤64 字符`)
  }

  let timeoutSec
  if (task.timeout_sec !== undefined && task.timeout_sec !== null && task.timeout_sec !== '') {
    const value = Number(task.timeout_sec)
    if (!Number.isFinite(value) || value <= 0 || value > 86400) {
      throw lanError('E_ARGS', `task.timeout_sec 非法（${task.timeout_sec}）：要求 1..86400 秒`)
    }
    timeoutSec = Math.trunc(value)
  }

  const body = { id, title, prompt }
  if (worker !== '') body.worker = worker
  if (timeoutSec !== undefined) body.timeout_sec = timeoutSec
  return body
}

function writeGate(cfg, op) {
  if (!cfg.allowWrite) {
    throw lanError(
      'E_WRITE_DISABLED',
      `${op} 是写操作，但 allow_write=false（默认只读）：设置页「局域网调度」把 lan.allow_write 设为 true，并填 lan.token_ref（凭据引用，推荐）或 lan.token（明文，已弃用）`,
    )
  }
  if (cfg.token === '') {
    throw lanError(
      'E_TOKEN_MISSING',
      `${op} 需要写口 token：设置页「局域网调度」lan.token_ref 填凭据名（如 LAN_SCHED_TOKEN，值由 ctx.credentials 提供），或 lan.token 填 A 节点环境变量 LAN_SCHED_TOKEN 的值`,
    )
  }
}

function authHeaders(cfg) {
  return { 'content-type': 'application/json', 'x-lan-token': cfg.token }
}

async function opStatus(cfg, deps) {
  const payload = await fetchStatus(cfg, deps)
  return renderStatus(payload, cfg)
}

async function opTasks(cfg, deps, args) {
  const limit = clamp(Math.trunc(Number(args?.limit)) || MAX_TASK_ROWS, 1, MAX_TASK_ROWS)
  const payload = await fetchStatus(cfg, deps)
  return renderTasks(payload, { limit })
}

async function opNodes(cfg, deps) {
  const results = await Promise.all(cfg.nodes.map(async (node) => {
    const started = deps.now()
    try {
      const result = await requestJson(deps, { url: `${node.baseUrl}/health`, timeoutMs: cfg.readTimeoutMs })
      ensureOk(result, `读取节点 ${node.id} 健康状态`)
      return { node, up: result.payload?.ok !== false, payload: result.payload, latencyMs: deps.now() - started }
    } catch (error) {
      return { node, up: false, error, latencyMs: deps.now() - started }
    }
  }))
  const rows = results.map(({ node, up, payload, error, latencyMs }) => line(
    `- ${node.label}（${node.id}）${up ? '✅ up' : '❌ down'} ${node.baseUrl}${up ? ` · ${latencyMs}ms` : ''}`,
    up
      ? [
        payload?.instanceId ? `  instanceId=${payload.instanceId}` : '',
        payload?.role ? `role=${payload.role}` : '',
        payload?.pid ? `pid=${payload.pid}` : '',
        payload?.uptimeSec != null ? `uptime=${payload.uptimeSec}s` : '',
      ].filter(Boolean).join(' · ')
      : `  ${error?.code ?? 'E_OFFLINE'}: ${truncate(error?.message ?? String(error), 200)}`,
  ))
  return [line(`逐节点健康（${results.filter((item) => item.up).length}/${results.length} 在线）`), ...rows].join('\n')
}

async function opSubmit(cfg, deps, args) {
  writeGate(cfg, 'submit')
  const node = findNode(cfg, args?.node, 'a')
  const body = normalizeTask(args?.task, { node: node.id })
  const result = await requestJson(deps, {
    url: `${cfg.writeBaseUrl}/tasks`,
    method: 'POST',
    timeoutMs: cfg.writeTimeoutMs,
    headers: authHeaders(cfg),
    body: JSON.stringify(body),
  })
  ensureOk(result, '提交任务')
  const payload = result.payload ?? {}
  const taskId = payload.taskId ?? body.id
  return line(
    `已提交到协调者 ${cfg.writeBaseUrl}：taskId=${taskId} status=${payload.status ?? 'unknown'} duplicate=${payload.duplicate === true}`,
    `标题：${body.title}${body.worker ? ` · worker=${body.worker}` : ' · worker=任意空闲'}`,
    payload.dispatch ? `派发：${payload.dispatch}` : '',
    `下一步：assistant_lan op=watch task_id=${taskId} wait_sec=${DEFAULT_WAIT_SEC}`,
  )
}

async function fetchTask(cfg, deps, taskId) {
  const result = await requestJson(deps, {
    url: `${cfg.writeBaseUrl}/tasks/${encodeURIComponent(taskId)}`,
    timeoutMs: cfg.readTimeoutMs,
    headers: authHeaders(cfg),
  })
  ensureOk(result, `读取任务 ${taskId}`)
  const payload = result.payload ?? {}
  const task = payload.task ?? payload
  if (!task || typeof task !== 'object') {
    throw lanError('E_OFFLINE', `A 节点 /tasks/${taskId} 返回形状异常：${truncate(result.text, 120)}`)
  }
  return task
}

async function opWatch(cfg, deps, args) {
  writeGate(cfg, 'watch')
  const taskId = typeof args?.task_id === 'string' ? args.task_id.trim() : ''
  if (taskId === '') throw lanError('E_ARGS', 'watch 需要 task_id（submit 的返回值里有）')
  const rawWait = args?.wait_sec
  const waitSec = clamp(
    rawWait === undefined || rawWait === null || rawWait === ''
      ? DEFAULT_WAIT_SEC
      : (Math.trunc(Number(rawWait)) || 0),
    0,
    MAX_WAIT_SEC,
  )
  const deadline = deps.now() + waitSec * 1000
  let task = null
  for (;;) {
    try {
      task = await fetchTask(cfg, deps, taskId)
    } catch (error) {
      // 429 不是终态：按 A 侧给的 retryAfterSec 退避后继续等，避免轮询自身把限流打爆。
      if (error?.code !== 'E_RATE_LIMIT') throw error
      const left = deadline - deps.now()
      if (left <= 0) throw error
      const hinted = Number(error?.meta?.retryAfterSec)
      const retryMs = clamp(Number.isFinite(hinted) && hinted > 0 ? hinted * 1000 : 10000, 2000, 30000)
      await deps.sleep(Math.min(retryMs, left))
      continue
    }
    if (TERMINAL_STATUSES.has(task?.status)) return renderTask(task)
    const remaining = deadline - deps.now()
    if (remaining <= 0) {
      throw lanError(
        'E_TIMEOUT',
        `等待 ${waitSec}s 后任务 ${taskId} 仍为 ${task?.status ?? 'unknown'}：可稍后再 watch（任务在 A 的 journal 里不会丢）`,
      )
    }
    await deps.sleep(Math.min(POLL_MS, remaining))
  }
}

async function opCancel(cfg, deps, args) {
  writeGate(cfg, 'cancel')
  const taskId = typeof args?.task_id === 'string' ? args.task_id.trim() : ''
  if (taskId === '') throw lanError('E_ARGS', 'cancel 需要 task_id')
  const result = await requestJson(deps, {
    url: `${cfg.writeBaseUrl}/tasks/${encodeURIComponent(taskId)}/cancel`,
    method: 'POST',
    timeoutMs: cfg.writeTimeoutMs,
    headers: authHeaders(cfg),
    body: JSON.stringify({ reason: 'cancelled by personal-core assistant_lan' }),
  })
  ensureOk(result, `取消任务 ${taskId}`)
  const payload = result.payload ?? {}
  return line(
    `已取消：taskId=${taskId} status=${payload.status ?? 'cancelled'}`,
    `核对：assistant_lan op=tasks（已完成段应出现 ${taskId} · cancelled）`,
  )
}

function normalizeArgs(args) {
  if (Array.isArray(args)) {
    const [ctx, config, deps] = args
    return { ctx, config: config ?? {}, deps: deps ?? {} }
  }
  const input = args && typeof args === 'object' ? args : {}
  return { ctx: input.ctx, config: input.config ?? {}, deps: input.deps ?? {} }
}

/**
 * 工具工厂（与 index.js 预留的 `createLanTool(deps)` 调用签名一致）。
 * @param {object} ctx   宿主插件上下文（本工具只读配置，不直接用它做 IO）
 * @param {object} config 插件配置（`lan` 分组或扁平 `lan_*`）
 * @param {object} [injected] 测试注入口：{ fetchImpl, sleep, now }
 */
export function createLanTool(...input) {
  // 兼容两种调用：createLanTool(deps)（index.js 预留）与 createLanTool(ctx, config, deps)。
  const parsed = normalizeArgs(input.length === 1 && !Array.isArray(input[0]) ? input[0] : input)
  const { ctx, config, deps } = parsed
  const runtime = {
    fetchImpl: deps.fetchImpl ?? ((...fetchArgs) => globalThis.fetch(...fetchArgs)),
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
    })),
    now: deps.now ?? (() => Date.now()),
  }
  if (deps.credentials !== undefined) runtime.credentials = deps.credentials

  return {
    name: TOOL_NAME,
    description: [
      '局域网 DSH 集群调度：查看四节点状态/任务，或把任务派给 A 协调者（dsh-a）由它调度 LAN 上的空闲 DSH 会话执行。',
      'op=status 四节点 up/down+任务数与最后心跳；op=tasks 队列/运行/完成（limit≤20）；op=nodes 逐节点 /health；',
      'op=submit 提交任务（task={id?,title?,prompt,worker?,timeout_sec?} 或纯字符串 prompt；node=b|c|d 映射 worker=dsh-x，缺省让协调者选）；',
      'op=watch 轮询任务直到终态（wait_sec≤600，每 8s 一次并自适应 429 退避）；op=cancel 取消未终态任务。',
      '写口 op 需设置页「局域网调度」allow_write=true 且有 token；token 只走 x-lan-token 头，不会回显。',
    ].join(''),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: {
          type: 'string',
          enum: OPS,
          description: 'status=总览 | tasks=任务列表 | submit=派活 | watch=等结果 | cancel=取消 | nodes=逐节点健康',
        },
        node: {
          type: 'string',
          enum: ['a', 'b', 'c', 'd'],
          description: '节点：submit 时 b/c/d 表示派给 dsh-b/c/d 的空闲会话（a=让协调者任选）；nodes 时只影响展示顺序',
        },
        task: {
          type: 'object',
          additionalProperties: true,
          description: 'submit 必填：{id?,title?,prompt,worker?,timeout_sec?}；也接受纯字符串（等价 {prompt}）',
          properties: {
            id: { type: 'string', description: '可选：调用方指定 id（重试幂等；同 id 同内容返回 duplicate）' },
            title: { type: 'string', description: '可选：标题，缺省取 prompt 首行（≤120 字符）' },
            prompt: { type: 'string', description: '必填：交给 worker 的完整指令（≤20000 字符，一次一个动作）' },
            worker: { type: 'string', description: '可选：指定 worker，如 dsh-c（缺省由协调者挑空闲）' },
            timeout_sec: { type: 'number', description: '可选：租约/超时秒数 1..86400' },
          },
        },
        task_id: { type: 'string', description: 'watch / cancel 必填：submit 返回的 taskId' },
        wait_sec: { type: 'number', description: `watch 最长等待秒数（0..${MAX_WAIT_SEC}，缺省 ${DEFAULT_WAIT_SEC}）` },
        limit: { type: 'number', description: `tasks 每段最多条数（1..${MAX_TASK_ROWS}，缺省 ${MAX_TASK_ROWS}）` },
      },
      required: ['op'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args) {
      const cfg = resolveLanConfig(config)
      if (!cfg.enabled) {
        throw lanError('E_DISABLED', '局域网调度已关闭（设置页「局域网调度」lan.enabled=false）')
      }
      // token 解析：token_ref（ctx.credentials）优先，明文 token 仅回落。
      const auth = await resolveLanToken(cfg, ctx, runtime)
      cfg.token = auth.token
      cfg.tokenSource = auth.source
      const op = String(args?.op ?? '').trim().toLowerCase()
      if (op === '') throw lanError('E_ARGS', `op 必填：${OPS.join('|')}`)
      let text
      switch (op) {
        case 'status': text = await opStatus(cfg, runtime); break
        case 'tasks': text = await opTasks(cfg, runtime, args); break
        case 'nodes': text = await opNodes(cfg, runtime); break
        case 'submit': text = await opSubmit(cfg, runtime, args); break
        case 'watch': text = await opWatch(cfg, runtime, args); break
        case 'cancel': text = await opCancel(cfg, runtime, args); break
        default:
          throw lanError('E_ARGS', `未知 op=${op}：可选 ${OPS.join('|')}`)
      }
      return withTokenWarning(text, cfg)
    },
  }
}

export { DEFAULT_BASE_URL, DEFAULT_NODES, MAX_PROMPT_CHARS, MAX_WAIT_SEC, POLL_MS, TOOL_NAME }

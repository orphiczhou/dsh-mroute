/**
 * LAN scheduler HTTP write API（A 侧 / coordinator 侧，P4-C）。
 *
 * 与 `sched_*` 工具同进程、共用同一个 LanScheduler 实例（台账单写者不变）。
 * 独立 `node:http` 监听，默认 `192.168.3.23:3093`（避开只读面板 3091/3092 与
 * DSH 3081/网关 3095）。只有显式开启（`config.httpApi.enabled` 或
 * `LAN_SCHED_HTTP=1`）且设置了 `LAN_SCHED_TOKEN` 才会启动——token 缺失时
 * `start()` 直接拒绝监听（fail-closed，不静默降级为无鉴权）。
 *
 * 路由：
 *   GET  /health                 免鉴权，仅进程/台账摘要
 *   POST /tasks                  提交任务（复用 scheduler.submit + dispatch）
 *   GET  /tasks/<id>             查询（**不返回 prompt 正文与 leaseToken**）
 *   POST /tasks/<id>/cancel      取消（复用 scheduler.cancel）
 *
 * 安全：x-lan-token 常量时间比较；body ≤64KB；prompt ≤20000 字符；10 次/分/IP；
 * 只绑私网；审计一行一请求（不含 prompt/token/query）；响应 no-store。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_WRITE_PORT = 3093
export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024
export const DEFAULT_RATE_LIMIT_PER_MIN = 10
export const MAX_PROMPT_CHARS = 20000
export const MAX_TASK_ID_LENGTH = 64

const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled'])
const DISPATCH_WAIT_MS = 10_000

function httpError(status, error, extra = {}) {
  return { status, error, ...extra }
}

export function isPrivateBindHost(host) {
  const text = String(host ?? '').trim().toLowerCase()
  if (text === '127.0.0.1' || text === '::1') return true
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text)
  if (!match) return false
  const parts = match.slice(1).map(Number)
  if (parts.some((n) => n > 255)) return false
  const [a, b] = parts
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** 常量时间比较（先 sha256 定长，规避长度侧信道）。 */
export function constantTimeTokenEqual(provided, expected) {
  const left = String(provided ?? '')
  const right = String(expected ?? '')
  const a = crypto.createHash('sha256').update(left, 'utf8').digest()
  const b = crypto.createHash('sha256').update(right, 'utf8').digest()
  return crypto.timingSafeEqual(a, b) && left.length === right.length
}

function countChars(text) {
  return [...String(text ?? '')].length
}

function truncate(text, max) {
  const chars = [...String(text ?? '')]
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}

function firstLine(text) {
  return String(text ?? '').split(/\r?\n/u).map((part) => part.trim()).find(Boolean) ?? ''
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let settled = false
    let size = 0
    const chunks = []
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        // 不在这里 destroy：先让 handler 回 413，再由 connection: close 收尾，
        // 否则客户端只会看到 ECONNRESET 而读不到错误体。
        fail(Object.assign(new Error('body-too-large'), { code: 'E_BODY_TOO_LARGE' }))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', fail)
  })
}

/** 只保留可公开字段：prompt 正文与 leaseToken 绝不出网。 */
export function publicTask(task) {
  if (!task || typeof task !== 'object') return null
  const { prompt, leaseToken, ...rest } = task
  return {
    ...rest,
    hasPrompt: typeof prompt === 'string' && prompt.length > 0,
    promptChars: typeof prompt === 'string' ? countChars(prompt) : 0,
    // 回读兼容：personal-core `assistant_lan op=watch` 读的是 task.summary
    // （台账把结果放在 result.summary），不提升这一层 watch 只显示状态、看不到回执摘要。
    summary: typeof task.result?.summary === 'string' ? task.result.summary : null,
  }
}

export function createWriteApi({
  scheduler,
  token = '',
  host = '192.168.3.23',
  port = DEFAULT_WRITE_PORT,
  logger,
  auditFile,
  rateLimitPerMin = DEFAULT_RATE_LIMIT_PER_MIN,
  bodyLimitBytes = DEFAULT_BODY_LIMIT_BYTES,
  now = () => Date.now(),
} = {}) {
  if (!scheduler || typeof scheduler.submit !== 'function') {
    throw new Error('createWriteApi requires a LanScheduler instance')
  }
  const startedAt = now()
  const hits = new Map()
  const resolvedAuditFile = auditFile
    ?? path.join(
      scheduler.stateFile ? path.dirname(scheduler.stateFile) : path.join(os.homedir(), '.dsh-lan-scheduler'),
      'http-write.audit.jsonl',
    )
  let server = null

  function allowRequest(ip) {
    const windowStart = now() - 60_000
    const recent = (hits.get(ip) ?? []).filter((stamp) => stamp > windowStart)
    if (recent.length >= rateLimitPerMin) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + 60_000 - now()) / 1000))
      hits.set(ip, recent)
      return { ok: false, retryAfterSec }
    }
    recent.push(now())
    hits.set(ip, recent)
    if (hits.size > 500) {
      for (const [key, stamps] of hits) {
        if (stamps.length === 0 || stamps[stamps.length - 1] <= windowStart) hits.delete(key)
      }
    }
    return { ok: true }
  }

  function audit(entry) {
    try {
      fs.mkdirSync(path.dirname(resolvedAuditFile), { recursive: true })
      fs.appendFileSync(resolvedAuditFile, `${JSON.stringify(entry)}\n`, 'utf8')
    } catch (error) {
      logger?.warn?.(`[lan-scheduler] write API audit failed: ${error?.message ?? error}`)
    }
  }

  function send(res, status, payload, headers = {}) {
    if (res.headersSent) return
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    })
    res.end(JSON.stringify(payload))
  }

  async function readJson(req) {
    let text
    try {
      text = await readBody(req, bodyLimitBytes)
    } catch (error) {
      if (error?.code === 'E_BODY_TOO_LARGE') throw httpError(413, 'body-too-large', { limitBytes: bodyLimitBytes })
      throw httpError(400, 'body-read-failed')
    }
    if (text.trim() === '') return {}
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not-an-object')
      return parsed
    } catch {
      throw httpError(400, 'invalid-json')
    }
  }

  async function handleSubmit(req, res) {
    const body = await readJson(req)
    const prompt = typeof body.prompt === 'string' ? body.prompt : ''
    if (prompt.trim() === '') throw httpError(400, 'prompt-required')
    if (countChars(prompt) > MAX_PROMPT_CHARS) {
      throw httpError(413, 'prompt-too-long', { maxChars: MAX_PROMPT_CHARS })
    }
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (id !== '' && !TASK_ID_PATTERN.test(id)) throw httpError(400, 'invalid-id')
    const worker = typeof body.worker === 'string' ? body.worker.trim() : ''
    if (worker !== '' && !TASK_ID_PATTERN.test(worker)) throw httpError(400, 'invalid-worker')
    let timeoutSec = null
    if (body.timeout_sec !== undefined && body.timeout_sec !== null && body.timeout_sec !== '') {
      const value = Number(body.timeout_sec)
      if (!Number.isFinite(value) || value <= 0 || value > 86400) throw httpError(400, 'invalid-timeout_sec')
      timeoutSec = Math.trunc(value)
    }
    const title = typeof body.title === 'string' && body.title.trim() !== ''
      ? truncate(body.title.trim(), 120)
      : truncate(firstLine(prompt) || '(untitled)', 120)

    if (id !== '') {
      const existing = scheduler.getTask(id)
      if (existing) {
        if (String(existing.prompt ?? '') !== prompt || String(existing.title ?? '') !== title) {
          return send(res, 409, { ok: false, error: 'task-id-conflict', taskId: id, status: existing.status })
        }
        return send(res, 200, { ok: true, taskId: id, status: existing.status, duplicate: true })
      }
    }

    const created = scheduler.submit({
      ...(id !== '' ? { id } : {}),
      title,
      prompt,
      targetInstanceId: worker !== '' ? worker : undefined,
      ownerInstanceId: 'lan-http',
      ownerSessionId: null,
      ...(timeoutSec !== null ? { leaseMs: timeoutSec * 1000 } : {}),
    })
    const taskId = created.task?.id ?? id
    const dispatchPromise = Promise.resolve()
      .then(() => scheduler.dispatch(taskId))
      .catch((error) => ({ ok: false, reason: `dispatch-error:${error?.message ?? error}` }))
    let dispatch = null
    let timer = null
    try {
      dispatch = await Promise.race([
        dispatchPromise,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, reason: 'dispatch-timeout' }), DISPATCH_WAIT_MS)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    const task = scheduler.getTask(taskId) ?? created.task
    return send(res, 201, {
      ok: true,
      taskId,
      status: task?.status ?? 'queued',
      duplicate: false,
      worker: task?.workerId ?? null,
      dispatch: dispatch?.ok === true ? 'delivered' : (dispatch?.reason ?? null),
    })
  }

  async function handleGetTask(res, id) {
    const task = scheduler.getTask(id)
    if (!task) return send(res, 404, { ok: false, error: 'not-found', taskId: id })
    return send(res, 200, { ok: true, task: publicTask(task) })
  }

  async function handleCancel(req, res, id) {
    const body = await readJson(req).catch(() => ({}))
    const reason = typeof body?.reason === 'string' && body.reason.trim() !== ''
      ? truncate(body.reason.trim(), 200)
      : 'cancelled via HTTP write API'
    const result = scheduler.cancel(id, reason)
    if (!result?.ok) {
      if (result?.reason === 'task-not-found') return send(res, 404, { ok: false, error: 'not-found', taskId: id })
      const status = scheduler.getTask(id)?.status ?? null
      return send(res, 409, {
        ok: false,
        error: 'task-terminal',
        taskId: id,
        status,
        reason: result?.reason ?? 'cancel-rejected',
      })
    }
    return send(res, 200, { ok: true, taskId: id, status: 'cancelled' })
  }

  async function handle(req, res) {
    const started = now()
    const ip = String(req.socket?.remoteAddress ?? 'unknown')
    let pathname = '/'
    let status = 500
    let reason = null
    let taskId = null
    try {
      let url
      try {
        url = new URL(req.url ?? '/', 'http://lan')
      } catch {
        status = 400
        return send(res, 400, { ok: false, error: 'bad-request' })
      }
      pathname = url.pathname
      const method = String(req.method ?? 'GET').toUpperCase()

      if (pathname === '/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          status = 405
          return send(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
        }
        status = 200
        const stats = typeof scheduler.stats === 'function' ? scheduler.stats() : {}
        return send(res, 200, {
          ok: true,
          role: 'lan-scheduler-write',
          pid: process.pid,
          uptimeSec: Math.max(0, Math.round((now() - startedAt) / 1000)),
          counts: stats.counts ?? null,
          workers: Array.isArray(stats.workers) ? stats.workers.length : null,
        })
      }

      const gate = allowRequest(ip)
      if (!gate.ok) {
        status = 429
        return send(res, 429, { ok: false, error: 'rate-limited', retryAfterSec: gate.retryAfterSec }, {
          'retry-after': String(gate.retryAfterSec),
        })
      }

      const provided = req.headers['x-lan-token']
      if (typeof provided !== 'string' || provided === '' || !constantTimeTokenEqual(provided, token)) {
        status = 401
        return send(res, 401, { ok: false, error: 'unauthorized' })
      }

      if (pathname === '/tasks' || pathname === '/tasks/') {
        if (method !== 'POST') {
          status = 405
          return send(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'POST' })
        }
        const result = await handleSubmit(req, res)
        status = res.statusCode
        return result
      }

      const cancelMatch = /^\/tasks\/([^/]+)\/cancel$/.exec(pathname)
      if (cancelMatch) {
        if (method !== 'POST') {
          status = 405
          return send(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'POST' })
        }
        taskId = decodeURIComponent(cancelMatch[1])
        await handleCancel(req, res, taskId)
        status = res.statusCode
        return undefined
      }

      const taskMatch = /^\/tasks\/([^/]+)$/.exec(pathname)
      if (taskMatch) {
        if (method !== 'GET' && method !== 'HEAD') {
          status = 405
          return send(res, 405, { ok: false, error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
        }
        taskId = decodeURIComponent(taskMatch[1])
        await handleGetTask(res, taskId)
        status = res.statusCode
        return undefined
      }

      status = 404
      return send(res, 404, { ok: false, error: 'not-found' })
    } catch (error) {
      const mapped = error && typeof error.status === 'number'
        ? error
        : { status: 500, error: 'internal-error' }
      status = mapped.status
      reason = mapped.error
      logger?.error?.(`[lan-scheduler] write API ${req.method} ${pathname} -> ${status} ${mapped.error}`)
      if (!res.headersSent) {
        const payload = { ok: false, error: mapped.error }
        if (mapped.limitBytes) payload.limitBytes = mapped.limitBytes
        if (mapped.maxChars) payload.maxChars = mapped.maxChars
        send(res, status, payload, status === 413 ? { connection: 'close' } : {})
        if (status === 413) res.once('finish', () => req.destroy())
      }
      return undefined
    } finally {
      audit({
        at: new Date(now()).toISOString(),
        ip,
        method: String(req.method ?? ''),
        path: pathname,
        status,
        ms: Math.max(0, now() - started),
        ...(taskId ? { taskId } : {}),
        ...(reason ? { reason } : {}),
      })
    }
  }

  return {
    get auditFile() { return resolvedAuditFile },
    get address() { return server ? server.address() : null },
    async start() {
      if (typeof token !== 'string' || token === '') {
        const error = new Error('LAN_SCHED_TOKEN is not set: refusing to start write API (fail-closed)')
        error.code = 'E_TOKEN_MISSING'
        throw error
      }
      if (!isPrivateBindHost(host)) {
        const error = new Error(`refusing to bind write API to non-private host: ${host}`)
        error.code = 'E_BIND_HOST'
        throw error
      }
      if (server) return server.address()
      server = http.createServer((req, res) => {
        handle(req, res).catch((error) => {
          try {
            send(res, 500, { ok: false, error: 'internal-error' })
          } catch {
            /* noop */
          }
          logger?.error?.(`[lan-scheduler] write API handler crashed: ${error?.message ?? error}`)
        })
      })
      server.requestTimeout = 20_000
      server.headersTimeout = 5_000
      server.keepAliveTimeout = 5_000
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server?.removeListener('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server?.removeListener('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, host)
      })
      logger?.info?.(`[lan-scheduler] write API listening on http://${host}:${port}`)
      return server.address()
    },
    async close() {
      if (!server) return
      const instance = server
      server = null
      await new Promise((resolve) => {
        instance.close(() => resolve())
        instance.closeAllConnections?.()
      })
    },
  }
}

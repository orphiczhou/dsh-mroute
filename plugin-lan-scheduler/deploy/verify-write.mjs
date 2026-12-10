#!/usr/bin/env node
/**
 * 3093 写口远程自检（任意机器执行；A 侧部署完成后跑这个）。
 *
 * 依次验证：/health 免鉴权 → 无 token 401 → 提交 → 回读（不泄 prompt/leaseToken）
 * → 取消（或已终态 409）→ 未知 id 404。token 只从 --token-file / 环境变量读取，
 * 永不打印、永不落盘；失败信息只含 URL 与状态码。
 *
 * 用法：
 *   LAN_SCHED_TOKEN=... node deploy/verify-write.mjs --base http://192.168.3.23:3093
 *   node deploy/verify-write.mjs --base http://192.168.3.23:3093 --token-file ~/.config/dsh-lan/scheduler.env
 *   可选：--worker dsh-c  --timeout-sec 60  --keep（不取消，留给 worker 执行）  --json
 *
 * 退出码：0 全通过；1 有断言失败；2 参数/token 缺失。
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'

const argv = process.argv.slice(2)
const arg = (name, fallback = undefined) => {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = argv[index + 1]
  return value !== undefined && !value.startsWith('--') ? value : true
}
const flag = (name) => argv.includes(`--${name}`)

const base = String(arg('base', 'http://192.168.3.23:3093')).replace(/\/+$/, '')
const worker = arg('worker', undefined)
const timeoutSec = Number(arg('timeout-sec', 120))
const keep = flag('keep')
const asJson = flag('json')

const checks = []
const log = (tag, text) => console.log(`${tag} ${text}`)
const fail = (label, detail) => {
  checks.push({ label, ok: false, detail })
  log('FAIL', `${label}${detail ? ` — ${detail}` : ''}`)
}
const pass = (label, detail) => {
  checks.push({ label, ok: true, detail })
  log('PASS', `${label}${detail ? ` — ${detail}` : ''}`)
}

async function loadToken() {
  const tokenFile = arg('token-file', undefined)
  if (typeof tokenFile === 'string' && tokenFile !== '') {
    const text = await readFile(tokenFile.replace(/^~(?=$|[\\/])/, homedir()), 'utf8')
    const line = text.split(/\r?\n/).find((entry) => entry.startsWith('LAN_SCHED_TOKEN='))
    if (!line) throw new Error(`token file ${tokenFile} has no LAN_SCHED_TOKEN= line`)
    return line.slice('LAN_SCHED_TOKEN='.length).trim()
  }
  const fromEnv = process.env.LAN_SCHED_TOKEN
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  throw new Error('no token: set LAN_SCHED_TOKEN or pass --token-file')
}

const token = await loadToken().catch((error) => {
  console.error(`[verify] ${error.message}`)
  process.exit(2)
})
if (token.length < 16) {
  console.error('[verify] token looks too short (<16 chars); refusing to run')
  process.exit(2)
}
log('INFO', `base=${base} token=<redacted:${token.length}ch>`)

const request = async (method, path, { headers = {}, body, timeoutMs = 15_000 } = {}) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* keep text */ }
  return { status: response.status, text, json, headers: Object.fromEntries(response.headers) }
}

const auth = { 'x-lan-token': token, 'content-type': 'application/json' }

// 0. 连通性
try {
  const health = await request('GET', '/health', { timeoutMs: 5_000 })
  if (health.status === 200 && health.json?.role === 'lan-scheduler-write') {
    pass('GET /health 200 role=lan-scheduler-write', `pid=${health.json?.pid ?? '?'} counts=${JSON.stringify(health.json?.counts ?? {})}`)
  } else {
    fail('GET /health', `status=${health.status} body=${health.text.slice(0, 160)}`)
  }
} catch (error) {
  fail('GET /health', `network error: ${error?.cause?.code ?? error?.name ?? error?.message}`)
  console.error('[verify] A 侧 3093 未监听或网络不通：先完成 install-on-a.sh。')
  process.exit(1)
}

// 1. fail-closed
try {
  const result = await request('POST', '/tasks', { body: JSON.stringify({ prompt: 'x' }) })
  if (result.status === 401) pass('POST /tasks without token -> 401')
  else fail('POST /tasks without token', `expected 401, got ${result.status}`)
} catch (error) {
  fail('POST /tasks without token', String(error?.message ?? error))
}

// 2. unknown id
try {
  const result = await request('GET', '/tasks/verify-write-unknown-id', { headers: auth })
  if (result.status === 404) pass('GET unknown id -> 404')
  else fail('GET unknown id', `expected 404, got ${result.status}`)
} catch (error) {
  fail('GET unknown id', String(error?.message ?? error))
}

// 3. submit
const marker = `verify-write-${Date.now().toString(36)}`
let taskId = null
try {
  const body = { title: `verify-write ${marker}`, prompt: `这是写口自检任务（PROMPT-${marker}）：只回一句 pong，不要做别的事。`, timeout_sec: Number.isFinite(timeoutSec) ? Math.min(86400, Math.max(1, Math.trunc(timeoutSec))) : 120 }
  if (typeof worker === 'string' && worker !== '') body.worker = worker
  const result = await request('POST', '/tasks', { headers: auth, body: JSON.stringify(body), timeoutMs: 20_000 })
  if (result.status === 201 || result.status === 200) {
    taskId = result.json?.taskId ?? null
    pass(`POST /tasks -> ${result.status}`, `taskId=${taskId} status=${result.json?.status} duplicate=${result.json?.duplicate} dispatch=${result.json?.dispatch ?? '-'}`)
  } else {
    fail('POST /tasks', `status=${result.status} body=${result.text.slice(0, 200)}`)
  }
} catch (error) {
  fail('POST /tasks', String(error?.message ?? error))
}

// 4. read back
if (taskId !== null) {
  try {
    const result = await request('GET', `/tasks/${encodeURIComponent(taskId)}`, { headers: auth })
    const task = result.json?.task
    if (result.status === 200) pass('GET /tasks/<id> 200', `status=${task?.status}`)
    else fail('GET /tasks/<id>', `status=${result.status}`)
    if (task?.hasPrompt === true) pass('task.hasPrompt=true')
    else fail('task.hasPrompt', String(task?.hasPrompt))
    if (task?.prompt === undefined) pass('response excludes prompt body')
    else fail('response excludes prompt body', 'prompt leaked')
    if (task?.leaseToken === undefined) pass('response excludes leaseToken')
    else fail('response excludes leaseToken', 'leaseToken leaked')
    if (!result.text.includes(token)) pass('response excludes token')
    else fail('response excludes token', 'token leaked')
    if (!result.text.includes(`PROMPT-${marker}`)) pass('response excludes prompt text')
    else fail('response excludes prompt text', `prompt marker found`)
  } catch (error) {
    fail('GET /tasks/<id>', String(error?.message ?? error))
  }

  // 5. cancel (unless --keep)
  if (!keep) {
    try {
      const result = await request('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`, { headers: auth, body: JSON.stringify({ reason: 'verify-write.mjs self-check' }) })
      if (result.status === 200) pass('POST /tasks/<id>/cancel -> 200', `status=${result.json?.status}`)
      else if (result.status === 409) pass('POST /tasks/<id>/cancel -> 409 task-terminal', `status=${result.json?.status}`)
      else fail('POST /tasks/<id>/cancel', `status=${result.status} body=${result.text.slice(0, 160)}`)
    } catch (error) {
      fail('POST /tasks/<id>/cancel', String(error?.message ?? error))
    }
  } else {
    log('INFO', '--keep given: task left for its worker')
  }
} else {
  log('INFO', 'no taskId: skipping read-back / cancel checks')
}

const passed = checks.filter((check) => check.ok).length
if (asJson) {
  console.log(JSON.stringify({ base, taskId, passed, total: checks.length, checks }, null, 2))
} else {
  log('RESULT', `${passed}/${checks.length} checks passed${passed === checks.length ? '' : ' — see FAIL lines above'}`)
}
process.exit(passed === checks.length ? 0 : 1)

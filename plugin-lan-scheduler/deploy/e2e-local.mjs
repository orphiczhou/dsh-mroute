#!/usr/bin/env node
/**
 * 本机端到端自检（不碰 A、不碰真实台账）。
 *
 * 目的：证明「personal-core assistant_lan 工具 → HTTP 写口 → LanScheduler 台账 →
 * worker 回执（ingest）→ 回读」这条链路在本机可跑通，进程内全部用临时目录与临时 token。
 *
 * 覆盖：
 *   1. GET /health（免鉴权，role=lan-scheduler-write）
 *   2. POST /tasks 无 token → 401（fail-closed）
 *   3. assistant_lan op=submit → 201，任务进入 running
 *   4. GET /tasks/<id> → 200，hasPrompt=true，且响应体不含 prompt 正文 / leaseToken
 *   5. 模拟 worker 回执 scheduler.ingest(attempt+leaseToken) → 台账 succeeded
 *   6. assistant_lan op=watch → 读到 succeeded + summary
 *   7. assistant_lan op=submit + op=cancel → cancelled
 *   8. GET 未知 id → 404；审计文件不含 token / prompt 正文
 *
 * 用法：node deploy/e2e-local.mjs
 * 退出码：0 全通过；1 有断言失败。不打印 token。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { LanScheduler } from '../lib/scheduler.js'
import { createWriteApi, DEFAULT_WRITE_PORT } from '../lib/http-write-api.js'
import { createLanTool } from '../../plugin-personal-core/lib/tools/lan.js'

const started = Date.now()
const checks = []
const log = (tag, text) => console.log(`${tag} ${text}`)
const mask = (value) => (typeof value === 'string' ? `<redacted:${value.length}ch>` : '<redacted>')

function expect(condition, label, detail) {
  checks.push({ label, ok: condition === true, detail })
  log(condition ? 'PASS' : 'FAIL', `${label}${detail ? ` — ${detail}` : ''}`)
  if (!condition) {
    throw new Error(`assertion failed: ${label}${detail ? ` (${detail})` : ''}`)
  }
}

const dir = await mkdtemp(path.join(tmpdir(), 'lan-sched-e2e-'))
const stateFile = path.join(dir, 'state.json')
const journalFile = path.join(dir, '.journal.jsonl')
const auditFile = path.join(dir, 'http-write.audit.jsonl')
const token = randomUUID().replaceAll('-', '')
const marker = `e2e-marker-${randomUUID().slice(0, 8)}`
log('INFO', `temp dir: ${dir}`)
log('INFO', `token: ${mask(token)}  (never printed)`)

const scheduler = new LanScheduler({
  stateFile,
  journalFile,
  interconnect: { async send(payload) { log('INFO', `interconnect.send -> ${payload.instanceId}/${payload.sessionId} (delivery=${payload.delivery})`); return { delivered: true, delivery: 'followup' } } },
  logger: { info() {}, warn() {}, error() {} },
  leaseMs: 60_000,
  maxAttempts: 2,
  dispatchTimeoutMs: 2_000,
})
scheduler.load()
const worker = scheduler.registerWorker({ instanceId: 'dsh-a-local', sessionId: 'sess-e2e-local', label: 'local-e2e' })
log('INFO', `worker registered: ${worker.id} (${worker.instanceId}/${worker.sessionId})`)

const writeApi = createWriteApi({ scheduler, token, host: '127.0.0.1', port: 0, auditFile, logger: { info() {}, warn() {}, error() {} } })
const address = await writeApi.start()
const port = address.port
const base = `http://127.0.0.1:${port}`
log('INFO', `write API on ${base} (default port is ${DEFAULT_WRITE_PORT}; 0 = ephemeral for the test)`)

const tool = createLanTool({
  config: { lan: { enabled: true, allow_write: true, token, base_url: base, write_base_url: base, timeout_ms: 5000, write_timeout_ms: 5000 } },
  deps: { fetchImpl: (...args) => globalThis.fetch(...args), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
})

const http = async (method, urlPath, { headers = {}, body } = {}) => {
  const response = await fetch(`${base}${urlPath}`, { method, headers, body })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* non-json */ }
  return { status: response.status, text, json, headers: Object.fromEntries(response.headers) }
}

// 1. health
{
  const result = await http('GET', '/health')
  expect(result.status === 200, 'health 200 without token', `status=${result.status}`)
  expect(result.json?.role === 'lan-scheduler-write', 'health role=lan-scheduler-write', String(result.json?.role))
  expect(result.json?.ok === true, 'health ok=true')
}
// 2. fail-closed without token
{
  const result = await http('POST', '/tasks', { body: JSON.stringify({ prompt: 'x' }) })
  expect(result.status === 401, 'POST /tasks without token -> 401', `status=${result.status}`)
}
// 3/4. submit via the real personal-core tool
let taskId
{
  const text = await tool.execute({ op: 'submit', task: { title: `${marker}-ok`, prompt: `只回一句 pong；PROMPT-${marker}`, worker: 'dsh-a-local', timeout_sec: 60 } })
  log('INFO', `assistant_lan submit ->\n${text}`)
  const match = /taskId=([^\s]+)/.exec(text)
  expect(match !== null, 'submit output contains taskId')
  taskId = match[1]
  expect(/running|queued|dispatching/.test(text), 'submit reports an active status', text.split('\n')[0])
  const raw = await http('GET', `/tasks/${encodeURIComponent(taskId)}`, { headers: { 'x-lan-token': token } })
  expect(raw.status === 200, 'GET /tasks/<id> 200', `status=${raw.status}`)
  expect(raw.json?.task?.hasPrompt === true, 'GET task hasPrompt=true')
  expect(raw.json?.task?.prompt === undefined, 'GET task does not return prompt field')
  expect(raw.json?.task?.leaseToken === undefined, 'GET task does not return leaseToken')
  expect(!raw.text.includes(`PROMPT-${marker}`), 'GET task body does not contain prompt text')
  expect(!raw.text.includes(token), 'GET task body does not contain token')
}
// 5. simulate the worker reply (the exact ledger path the A side will use)
{
  const task = scheduler.getTask(taskId)
  expect(typeof task?.leaseToken === 'string' && task.leaseToken !== '', 'task has a live leaseToken before ingest')
  const reply = scheduler.ingest({ taskId, attempt: task.attempts, leaseToken: task.leaseToken, status: 'succeeded', summary: `pong (${marker})`, files: [] })
  log('INFO', `scheduler.ingest -> ok=${reply.ok} status=${reply.task?.status}`)
  expect(reply.ok === true, 'ingest accepted with matching attempt+leaseToken')
  expect(reply.task?.status === 'succeeded', 'ledger status succeeded after ingest', String(reply.task?.status))
}
// 6. watch through the tool
{
  const text = await tool.execute({ op: 'watch', task_id: taskId, wait_sec: 10 })
  log('INFO', `assistant_lan watch ->\n${text}`)
  expect(/succeeded/.test(text), 'watch sees succeeded', text.split('\n')[0])
  expect(text.includes('pong'), 'watch carries the worker summary')
}
// 7. cancel path through the tool
{
  const text = await tool.execute({ op: 'submit', task: { title: `${marker}-cancel`, prompt: `sleep 60; ${marker}`, worker: 'dsh-a-local' } })
  const match = /taskId=([^\s]+)/.exec(text)
  expect(match !== null, 'second submit output contains taskId')
  const secondId = match[1]
  const cancelText = await tool.execute({ op: 'cancel', task_id: secondId })
  log('INFO', `assistant_lan cancel ->\n${cancelText}`)
  expect(/status=cancelled/.test(cancelText), 'cancel reports status=cancelled', cancelText.split('\n')[0])
  const raw = await http('GET', `/tasks/${encodeURIComponent(secondId)}`, { headers: { 'x-lan-token': token } })
  expect(raw.json?.task?.status === 'cancelled', 'GET confirms cancelled', String(raw.json?.task?.status))
}
// 8. 404 + audit hygiene
{
  const result = await http('GET', '/tasks/does-not-exist', { headers: { 'x-lan-token': token } })
  expect(result.status === 404, 'GET unknown id -> 404', `status=${result.status}`)
  const audit = await readFile(auditFile, 'utf8')
  const lines = audit.trim().split('\n').filter(Boolean)
  expect(lines.length >= 6, 'audit has one line per request', `lines=${lines.length}`)
  expect(!audit.includes(token), 'audit does not contain the token')
  expect(!audit.includes(`PROMPT-${marker}`), 'audit does not contain prompt text')
  log('INFO', `audit sample (first line): ${lines[0]}`)
}

await writeApi.close()
await rm(dir, { recursive: true, force: true })
log('INFO', `cleanup done in ${Date.now() - started}ms`)
log('RESULT', `${checks.filter((c) => c.ok).length}/${checks.length} checks passed`)
process.exit(0)

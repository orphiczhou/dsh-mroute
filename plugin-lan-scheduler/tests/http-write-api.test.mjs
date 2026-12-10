/**
 * A 侧 HTTP 写口测试（P4-C）：真实 socket + 假 scheduler 测契约，
 * 真实 LanScheduler 测 id/leaseMs 扩展。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { LanScheduler } from '../lib/scheduler.js'
import {
  constantTimeTokenEqual,
  createWriteApi,
  isPrivateBindHost,
  publicTask,
} from '../lib/http-write-api.js'

const TOKEN = 'tk-test-secret'
const silentLogger = { info() {}, warn() {}, error() {} }

function fakeScheduler() {
  const tasks = new Map()
  const calls = { submit: [], dispatch: [], cancel: [] }
  const scheduler = {
    stateFile: path.join(os.tmpdir(), `lan-write-api-${process.pid}`, 'state.json'),
    getTask(id) { return tasks.get(id) ?? null },
    submit(args) {
      calls.submit.push(args)
      const id = args.id ?? `t-${tasks.size + 1}`
      const task = {
        id,
        title: args.title,
        prompt: args.prompt,
        status: 'queued',
        attempts: 0,
        maxAttempts: 3,
        targetInstanceId: args.targetInstanceId ?? null,
        workerId: null,
        leaseToken: 'lt-must-not-leak',
        leaseMs: args.leaseMs ?? null,
        createdAt: '2026-12-09T18:00:00.000Z',
        updatedAt: '2026-12-09T18:00:00.000Z',
      }
      tasks.set(id, task)
      return { ok: true, duplicate: false, task }
    },
    async dispatch(id) {
      calls.dispatch.push(id)
      const task = tasks.get(id)
      if (task) {
        task.status = 'running'
        task.workerId = task.targetInstanceId ?? 'dsh-b'
      }
      return { ok: true, task: tasks.get(id) }
    },
    cancel(id, reason) {
      calls.cancel.push({ id, reason })
      const task = tasks.get(id)
      if (!task) return { ok: false, reason: 'task-not-found' }
      if (['succeeded', 'failed', 'cancelled'].includes(task.status)) {
        return { ok: false, reason: `task-terminal:${task.status}` }
      }
      task.status = 'cancelled'
      return { ok: true, task }
    },
    stats() { return { counts: { total: tasks.size, running: 0 }, workers: [] } },
  }
  return { scheduler, calls, tasks }
}

async function startApi(scheduler, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-write-api-http-'))
  const auditFile = path.join(dir, 'audit.jsonl')
  const api = createWriteApi({
    scheduler,
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    logger: silentLogger,
    auditFile,
    ...options,
  })
  const address = await api.start()
  return { api, base: `http://127.0.0.1:${address.port}`, auditFile, dir }
}

function request(base, pathname, { method = 'GET', token, body, rawBody } = {}) {
  const headers = {}
  if (token !== undefined) headers['x-lan-token'] = token
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body))
  if (payload !== undefined) headers['content-type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${pathname}`, { method, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(text) } catch { /* keep null */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

test('health 免 token，且不泄漏 token', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const res = await request(base, '/health')
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.role, 'lan-scheduler-write')
    assert.ok(!res.text.includes(TOKEN))
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
  } finally {
    await api.close()
  }
})

test('缺 token / 错 token 一律 401，且不回显 token', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const missing = await request(base, '/tasks/x')
    assert.equal(missing.status, 401)
    const wrong = await request(base, '/tasks/x', { token: 'tk-wrong' })
    assert.equal(wrong.status, 401)
    assert.equal(wrong.json.error, 'unauthorized')
    assert.ok(!wrong.text.includes(TOKEN))
    assert.ok(!wrong.text.includes('tk-wrong'))
  } finally {
    await api.close()
  }
})

test('POST /tasks：复用 scheduler.submit + dispatch，返回 taskId/status', async () => {
  const { scheduler, calls } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const res = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { id: 'pc-1', title: '跑测试', prompt: '在 B 上跑 npm test', worker: 'dsh-b', timeout_sec: 120 },
    })
    assert.equal(res.status, 201)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.taskId, 'pc-1')
    assert.equal(res.json.status, 'running')
    assert.equal(res.json.dispatch, 'delivered')
    assert.equal(res.json.duplicate, false)
    assert.equal(calls.submit.length, 1)
    const submitted = calls.submit[0]
    assert.equal(submitted.prompt, '在 B 上跑 npm test')
    assert.equal(submitted.title, '跑测试')
    assert.equal(submitted.targetInstanceId, 'dsh-b')
    assert.equal(submitted.leaseMs, 120000)
    assert.deepEqual(calls.dispatch, ['pc-1'])
    assert.ok(!res.text.includes('lt-must-not-leak'))
  } finally {
    await api.close()
  }
})

test('POST /tasks 不给 id 时自动生成：缺省 title 取 prompt 首行', async () => {
  const { scheduler, calls } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const res = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { prompt: '第一行标题\n第二行细节' },
    })
    assert.equal(res.status, 201)
    assert.equal(calls.submit[0].title, '第一行标题')
    assert.equal(calls.submit[0].targetInstanceId, undefined)
    assert.match(res.json.taskId, /^t-/)
  } finally {
    await api.close()
  }
})

test('POST /tasks 同 id 同内容幂等 200；同 id 异内容 409；不重复 submit', async () => {
  const { scheduler, calls } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const body = { id: 'pc-dup', title: '标题', prompt: '正文' }
    const first = await request(base, '/tasks', { method: 'POST', token: TOKEN, body })
    assert.equal(first.status, 201)
    const second = await request(base, '/tasks', { method: 'POST', token: TOKEN, body })
    assert.equal(second.status, 200)
    assert.equal(second.json.duplicate, true)
    assert.equal(calls.submit.length, 1)

    const conflict = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { id: 'pc-dup', title: '标题', prompt: '改过的正文' },
    })
    assert.equal(conflict.status, 409)
    assert.equal(conflict.json.error, 'task-id-conflict')
    assert.equal(calls.submit.length, 1)
  } finally {
    await api.close()
  }
})

test('POST /tasks 校验：prompt 必填、超长 413、非法 id/timeout 400', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const missing = await request(base, '/tasks', { method: 'POST', token: TOKEN, body: { title: 'x' } })
    assert.equal(missing.status, 400)
    assert.equal(missing.json.error, 'prompt-required')

    const tooLong = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { prompt: 'a'.repeat(70000) },
    })
    assert.equal(tooLong.status, 413)
    assert.equal(tooLong.json.error, 'body-too-large')

    const promptTooLong = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { prompt: '字'.repeat(20001) },
    })
    assert.equal(promptTooLong.status, 413)
    assert.equal(promptTooLong.json.error, 'prompt-too-long')

    const badId = await request(base, '/tasks', { method: 'POST', token: TOKEN, body: { id: '-bad', prompt: 'x' } })
    assert.equal(badId.status, 400)
    assert.equal(badId.json.error, 'invalid-id')

    const badTimeout = await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { prompt: 'x', timeout_sec: 0 },
    })
    assert.equal(badTimeout.status, 400)
    assert.equal(badTimeout.json.error, 'invalid-timeout_sec')

    const badJson = await request(base, '/tasks', { method: 'POST', token: TOKEN, rawBody: '{oops' })
    assert.equal(badJson.status, 400)
    assert.equal(badJson.json.error, 'invalid-json')
  } finally {
    await api.close()
  }
})

test('GET /tasks/<id> 只回公开字段：无 prompt 正文、无 leaseToken', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    await request(base, '/tasks', {
      method: 'POST',
      token: TOKEN,
      body: { id: 'pc-get', prompt: '标题行\n机密正文XYZ' },
    })
    const res = await request(base, '/tasks/pc-get', { token: TOKEN })
    assert.equal(res.status, 200)
    assert.equal(res.json.task.prompt, undefined)
    assert.equal(res.json.task.leaseToken, undefined)
    assert.equal(res.json.task.hasPrompt, true)
    assert.ok(res.json.task.promptChars > 0)
    assert.equal(res.json.task.title, '标题行')
    assert.ok(!res.text.includes('机密正文XYZ'))
    assert.ok(!res.text.includes('lt-must-not-leak'))

    const missing = await request(base, '/tasks/nope', { token: TOKEN })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error, 'not-found')
  } finally {
    await api.close()
  }
})

test('POST /tasks/<id>/cancel：运行中可取消；终态 409', async () => {
  const { scheduler, calls } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    await request(base, '/tasks', { method: 'POST', token: TOKEN, body: { id: 'pc-cancel', prompt: 'x' } })
    const first = await request(base, '/tasks/pc-cancel/cancel', { method: 'POST', token: TOKEN, body: { reason: '不需要了' } })
    assert.equal(first.status, 200)
    assert.equal(first.json.status, 'cancelled')
    assert.equal(calls.cancel.length, 1)
    assert.equal(calls.cancel[0].reason, '不需要了')

    const second = await request(base, '/tasks/pc-cancel/cancel', { method: 'POST', token: TOKEN })
    assert.equal(second.status, 409)
    assert.equal(second.json.error, 'task-terminal')

    const missing = await request(base, '/tasks/nope/cancel', { method: 'POST', token: TOKEN })
    assert.equal(missing.status, 404)
  } finally {
    await api.close()
  }
})

test('限流：超过 rateLimitPerMin 后 429 且带 retry-after', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler, { rateLimitPerMin: 2 })
  try {
    assert.equal((await request(base, '/tasks/a', { token: TOKEN })).status, 404)
    assert.equal((await request(base, '/tasks/a', { token: TOKEN })).status, 404)
    const limited = await request(base, '/tasks/a', { token: TOKEN })
    assert.equal(limited.status, 429)
    assert.equal(limited.json.error, 'rate-limited')
    assert.ok(Number(limited.headers['retry-after']) >= 1)
  } finally {
    await api.close()
  }
})

test('未知路由 404 / 方法不允许 405，且不暴露路由清单', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base } = await startApi(scheduler)
  try {
    const root = await request(base, '/', { token: TOKEN })
    assert.equal(root.status, 404)
    assert.equal(root.json.error, 'not-found')

    const wrongMethod = await request(base, '/tasks', { token: TOKEN })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.allow, 'POST')

    const headTask = await request(base, '/tasks/x', { method: 'POST', token: TOKEN })
    assert.equal(headTask.status, 405)
  } finally {
    await api.close()
  }
})

test('审计：一行一请求，含状态/耗时，不含 prompt 正文与 token', async () => {
  const { scheduler } = fakeScheduler()
  const { api, base, auditFile } = await startApi(scheduler)
  try {
    await request(base, '/health')
    await request(base, '/tasks', { method: 'POST', token: TOKEN, body: { prompt: 'TOP-SECRET-PROMPT' } })
    await request(base, '/tasks', { method: 'POST', token: 'wrong' })
    const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(lines.length, 3)
    assert.equal(lines[0].path, '/health')
    assert.equal(lines[0].status, 200)
    assert.equal(lines[1].path, '/tasks')
    assert.equal(lines[1].status, 201)
    assert.equal(typeof lines[1].ms, 'number')
    assert.equal(lines[2].status, 401)
    for (const line of lines) {
      assert.ok(!JSON.stringify(line).includes('TOP-SECRET-PROMPT'))
      assert.ok(!JSON.stringify(line).includes(TOKEN))
    }
  } finally {
    await api.close()
  }
})

test('fail-closed：空 token 拒绝启动；非私网 host 拒绝启动', async () => {
  const { scheduler } = fakeScheduler()
  const noToken = createWriteApi({ scheduler, token: '', host: '127.0.0.1', port: 0, logger: silentLogger })
  await assert.rejects(() => noToken.start(), (error) => error.code === 'E_TOKEN_MISSING')

  const badHost = createWriteApi({ scheduler, token: TOKEN, host: '203.0.113.5', port: 0, logger: silentLogger })
  await assert.rejects(() => badHost.start(), (error) => error.code === 'E_BIND_HOST')
})

test('常量时间比较与私网 host 判定', () => {
  assert.equal(constantTimeTokenEqual('abc', 'abc'), true)
  assert.equal(constantTimeTokenEqual('abc', 'abd'), false)
  assert.equal(constantTimeTokenEqual('', 'abc'), false)
  assert.equal(constantTimeTokenEqual('abc ', 'abc'), false)
  for (const host of ['10.0.0.1', '172.20.3.4', '192.168.3.23', '127.0.0.1']) {
    assert.equal(isPrivateBindHost(host), true, host)
  }
  for (const host of ['0.0.0.0', '8.8.8.8', '203.0.113.5', 'localhost', '']) {
    assert.equal(isPrivateBindHost(host), false, host)
  }
})

test('publicTask 剥离敏感字段', () => {
  const task = publicTask({ id: 't', prompt: '机密', leaseToken: 'lt', status: 'running' })
  assert.equal(task.prompt, undefined)
  assert.equal(task.leaseToken, undefined)
  assert.equal(task.hasPrompt, true)
  assert.equal(task.promptChars, 2)
  assert.equal(task.status, 'running')
  // 回读兼容：personal-core assistant_lan op=watch 读 task.summary
  assert.equal(publicTask({ id: 't', status: 'succeeded', result: { summary: 'done', files: [], error: null } }).summary, 'done')
  assert.equal(publicTask({ id: 't', status: 'running' }).summary, null)
})

test('真实 LanScheduler：显式 id 幂等 + per-task leaseMs 生效', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-sched-real-'))
  const nowValue = 1_700_000_000_000
  const scheduler = new LanScheduler({
    stateFile: path.join(dir, 'state.json'),
    interconnect: {
      send: async () => ({ delivered: true, delivery: 'followup' }),
    },
    logger: silentLogger,
    now: () => nowValue,
    dispatchTimeoutMs: 200,
  })
  scheduler.load()
  try {
    const created = scheduler.submit({ id: 'pc-real-1', title: 't', prompt: 'p', leaseMs: 5000 })
    assert.equal(created.duplicate, false)
    assert.equal(created.task.id, 'pc-real-1')
    assert.equal(created.task.leaseMs, 5000)

    const duplicate = scheduler.submit({ id: 'pc-real-1', title: 't', prompt: 'p' })
    assert.equal(duplicate.duplicate, true)
    assert.equal(duplicate.task.id, 'pc-real-1')

    scheduler.registerWorker({ instanceId: 'dsh-b', sessionId: 's-1' })
    const dispatched = await scheduler.dispatch('pc-real-1')
    assert.equal(dispatched.ok, true, JSON.stringify(dispatched))
    const task = scheduler.getTask('pc-real-1')
    assert.equal(task.status, 'running')
    assert.equal(Date.parse(task.leaseUntil), nowValue + 5000)

    // 默认 leaseMs（未指定）仍走构造参数
    const plain = scheduler.submit({ id: 'pc-real-2', title: 't2', prompt: 'p2' })
    assert.equal(plain.task.leaseMs, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

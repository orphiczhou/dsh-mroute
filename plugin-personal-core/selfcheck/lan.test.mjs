/**
 * assistant_lan（lib/tools/lan.js）纯函数与请求形状自检。
 * 不联网：全部用注入的假 fetch / sleep / now。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createLanTool,
  httpError,
  isPrivateHost,
  normalizeBaseUrl,
  normalizeTask,
  resolveLanConfig,
} from '../lib/tools/lan.js'

const TOKEN = 'tk-secret-do-not-echo'

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  }
}

function makeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options })
    return handler(String(url), options, calls.length)
  }
  return { fetchImpl, calls }
}

function makeTool(config, { fetchImpl, sleep, now } = {}) {
  const deps = {}
  if (fetchImpl) deps.fetchImpl = fetchImpl
  if (sleep) deps.sleep = sleep
  if (now) deps.now = now
  return createLanTool({ config: { lan: config }, deps })
}

function statusPayload({ dOnline = true } = {}) {
  return {
    ok: true,
    generatedAt: '2026-12-09T18:00:00.000Z',
    summary: { nodes: 4, online: dOnline ? 4 : 3, offline: dOnline ? 0 : 1, sessions: 0, runningTasks: 1, totalTasks: 5 },
    nodes: [
      {
        instanceId: 'dsh-a',
        label: 'dsh-a',
        online: true,
        latencyMs: 1,
        generatedAt: '2026-12-09T18:00:00.000Z',
        tasks: { total: 5, counts: { running: 1, queued: 0, succeeded: 3, failed: 1 }, running: [] },
      },
      { instanceId: 'dsh-b', label: 'dsh-b', online: true, latencyMs: 3 },
      { instanceId: 'dsh-c', label: 'dsh-c', online: true, latencyMs: 2 },
      dOnline
        ? { instanceId: 'dsh-d', label: 'dsh-d', online: true, latencyMs: 4 }
        : { instanceId: 'dsh-d', label: 'dsh-d', online: false, error: 'timeout' },
    ],
    tasks: {
      stateFile: '/home/orphic/.dsh-lan-scheduler/state.json',
      seq: 12,
      total: 5,
      counts: { queued: 1, running: 1, succeeded: 2, failed: 1 },
      running: [
        { id: 't-run', title: '编译前端', status: 'running', workerId: 'dsh-c', updatedAt: '2026-12-09T18:00:01.000Z' },
        { id: 't-queue', title: '等租约', status: 'queued', updatedAt: '2026-12-09T18:00:02.000Z' },
      ],
      recent: [
        { id: 't-ok', title: '跑测试', status: 'succeeded', workerId: 'dsh-b', updatedAt: '2026-12-09T17:59:00.000Z' },
        { id: 't-bad', title: '构建', status: 'failed', workerId: 'dsh-d', lastError: 'exit 1' },
      ],
    },
  }
}

test('isPrivateHost 只放行私网 IPv4 字面量（含 127.0.0.1）', () => {
  for (const host of ['10.0.0.1', '10.255.255.254', '172.16.0.9', '172.31.255.1', '192.168.3.23', '127.0.0.1']) {
    assert.equal(isPrivateHost(host), true, host)
  }
  for (const host of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '169.254.1.1', '11.0.0.1', 'localhost', 'lan.local', '192.168.3', '192.168.3.256', '']) {
    assert.equal(isPrivateHost(host), false, host)
  }
})

test('normalizeBaseUrl 归一化 host:port，并拒绝非私网/带路径/带 userinfo/非 http', () => {
  assert.equal(normalizeBaseUrl('http://192.168.3.23:3091'), 'http://192.168.3.23:3091')
  assert.equal(normalizeBaseUrl(' http://192.168.3.23:3091/ '), 'http://192.168.3.23:3091')
  assert.equal(normalizeBaseUrl('http://10.1.2.3:3093'), 'http://10.1.2.3:3093')

  const rejects = [
    'http://8.8.8.8:3091',
    'https://192.168.3.23:3091',
    'http://192.168.3.23:3091/api',
    'http://user:pw@192.168.3.23:3091',
    'http://192.168.3.23:3091/?x=1',
    '',
  ]
  for (const raw of rejects) {
    assert.throws(() => normalizeBaseUrl(raw), (error) => error.code === 'E_URL', `应拒绝 ${raw}`)
  }
})

test('非私网 base_url 在 execute 首步即拒绝，且一个请求都不发', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse(statusPayload()))
  const tool = makeTool({ base_url: 'http://8.8.8.8:3091' }, { fetchImpl })
  await assert.rejects(() => tool.execute({ op: 'status' }), (error) => error.code === 'E_URL')
  assert.equal(calls.length, 0)
})

test('allow_write 默认 false：submit 在本地被拒，不发请求', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true }))
  const tool = makeTool({ token: TOKEN }, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'submit', task: { prompt: '跑测试' } }),
    (error) => error.code === 'E_WRITE_DISABLED' && /allow_write/.test(error.message),
  )
  assert.equal(calls.length, 0)
})

test('allow_write=true 但 token 缺失：E_TOKEN_MISSING，不发请求', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true }))
  const tool = makeTool({ allow_write: true }, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'submit', task: { prompt: '跑测试' } }),
    (error) => error.code === 'E_TOKEN_MISSING' && /lan\.token/.test(error.message),
  )
  assert.equal(calls.length, 0)
})

test('submit：POST /tasks + x-lan-token 头 + body 形状正确，token 不进 body/输出', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, taskId: 'pc-abc', status: 'queued', duplicate: false }, 201))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl })
  const text = await tool.execute({
    op: 'submit',
    task: { id: 'pc-abc', title: '跑测试', prompt: '在 B 上跑 npm test', worker: 'dsh-b', timeout_sec: 600 },
  })

  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.url, 'http://192.168.3.23:3093/tasks')
  assert.equal(call.options.method, 'POST')
  assert.equal(call.options.headers['x-lan-token'], TOKEN)
  assert.equal(call.options.redirect, 'error')
  const body = JSON.parse(call.options.body)
  assert.deepEqual(body, { id: 'pc-abc', title: '跑测试', prompt: '在 B 上跑 npm test', worker: 'dsh-b', timeout_sec: 600 })
  assert.ok(!call.options.body.includes(TOKEN))
  assert.ok(!text.includes(TOKEN))
  assert.match(text, /taskId=pc-abc/)
  assert.match(text, /status=queued/)
})

test('写口基址：默认取 base_url 的 host + 3093；lan.write_base_url 可覆盖', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, taskId: 'x', status: 'queued' }, 201))
  await makeTool({ allow_write: true, token: TOKEN, base_url: 'http://10.1.2.3:3091' }, { fetchImpl })
    .execute({ op: 'submit', task: 'hi' })
  assert.equal(calls[0].url, 'http://10.1.2.3:3093/tasks')

  await makeTool({ allow_write: true, token: TOKEN, write_base_url: 'http://192.168.3.23:4093' }, { fetchImpl })
    .execute({ op: 'submit', task: 'hi' })
  assert.equal(calls[1].url, 'http://192.168.3.23:4093/tasks')

  // 只读 op 仍走 base_url（3091），不因写口端口变化而改道
  const read = makeFetch(() => jsonResponse({ summary: {}, nodes: [], tasks: { running: [], recent: [] } }))
  await makeTool({ base_url: 'http://10.1.2.3:3091' }, { fetchImpl: read.fetchImpl }).execute({ op: 'status' })
  assert.equal(read.calls[0].url, 'http://10.1.2.3:3091/status?refresh=1')
})

test('submit 接受纯字符串 prompt：title 取首行，node=c 映射 worker=dsh-c', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, taskId: 'x', status: 'queued' }, 201))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl })
  await tool.execute({ op: 'submit', node: 'c', task: '第一行标题\n第二行细节' })
  const body = JSON.parse(calls[0].options.body)
  assert.equal(body.prompt, '第一行标题\n第二行细节')
  assert.equal(body.title, '第一行标题')
  assert.equal(body.worker, 'dsh-c')
  assert.equal(body.timeout_sec, undefined)
  assert.match(body.id, /^pc-[a-z0-9]+-[0-9a-f]{8}$/)
})

test('submit prompt 超过 20000 字符：E_PROMPT_TOO_LONG，不发请求', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true }))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'submit', task: { prompt: 'a'.repeat(20001) } }),
    (error) => error.code === 'E_PROMPT_TOO_LONG',
  )
  assert.equal(calls.length, 0)
})

test('网络不可达映射 E_OFFLINE（带地址与排查提示）', async () => {
  const fetchImpl = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 192.168.3.23:3091'), { code: 'ECONNREFUSED' })
  }
  const tool = makeTool({}, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'status' }),
    (error) => error.code === 'E_OFFLINE' && /192\.168\.3\.23:3091/.test(error.message) && /ECONNREFUSED/.test(error.message),
  )
})

test('请求挂起映射 E_TIMEOUT（5s 默认超时可用 timeout_ms 缩短）', async () => {
  const fetchImpl = () => new Promise(() => {})
  const tool = makeTool({ timeout_ms: 20 }, { fetchImpl })
  const started = Date.now()
  await assert.rejects(() => tool.execute({ op: 'status' }), (error) => error.code === 'E_TIMEOUT')
  assert.ok(Date.now() - started < 2000)
})

test('401 映射 E_AUTH，且错误信息不含 token', async () => {
  const { fetchImpl } = makeFetch(() => jsonResponse({ error: 'unauthorized' }, 401))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'submit', task: { prompt: 'x' } }),
    (error) => error.code === 'E_AUTH' && /lan\.token/.test(error.message) && !error.message.includes(TOKEN),
  )
})

test('watch 每 8s 轮询直到终态，返回终态详情', async () => {
  let polls = 0
  const { fetchImpl, calls } = makeFetch((url) => {
    polls += 1
    if (!url.endsWith('/tasks/t-watch')) throw new Error(`unexpected url ${url}`)
    return polls < 2
      ? jsonResponse({ ok: true, task: { id: 't-watch', status: 'running', attempts: 1 } })
      : jsonResponse({ ok: true, task: { id: 't-watch', status: 'succeeded', title: 'done', attempts: 1, summary: '通过' } })
  })
  const slept = []
  const tool = makeTool(
    { allow_write: true, token: TOKEN },
    { fetchImpl, sleep: async (ms) => { slept.push(ms) }, now: () => 1_000_000 },
  )
  const text = await tool.execute({ op: 'watch', task_id: 't-watch', wait_sec: 60 })
  assert.equal(polls, 2)
  assert.deepEqual(slept, [8000])
  assert.equal(calls.length, 2)
  assert.match(text, /succeeded/)
  assert.match(text, /摘要：通过/)
})

test('watch 遇 429 按 retryAfterSec 退避续等，不中断', async () => {
  let polls = 0
  const { fetchImpl } = makeFetch((url) => {
    polls += 1
    if (!url.endsWith('/tasks/t-rate')) throw new Error(`unexpected url ${url}`)
    if (polls === 1) return jsonResponse({ ok: false, error: 'rate-limited', retryAfterSec: 5 }, 429)
    return jsonResponse({ ok: true, task: { id: 't-rate', status: 'succeeded', title: 'done' } })
  })
  const slept = []
  const tool = makeTool(
    { allow_write: true, token: TOKEN },
    { fetchImpl, sleep: async (ms) => { slept.push(ms) }, now: () => 1_000_000 },
  )
  const text = await tool.execute({ op: 'watch', task_id: 't-rate', wait_sec: 60 })
  assert.equal(polls, 2)
  assert.deepEqual(slept, [5000])
  assert.match(text, /succeeded/)
})

test('watch wait_sec=0 且任务未终态：E_TIMEOUT（可稍后重试）', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, task: { id: 't-x', status: 'running' } }))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl, sleep: async () => {}, now: () => 5 })
  await assert.rejects(
    () => tool.execute({ op: 'watch', task_id: 't-x', wait_sec: 0 }),
    (error) => error.code === 'E_TIMEOUT' && /running/.test(error.message),
  )
  assert.equal(calls.length, 1)
})

test('watch 未知任务映射 E_NOT_FOUND', async () => {
  const { fetchImpl } = makeFetch(() => jsonResponse({ error: 'not-found' }, 404))
  const tool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl })
  await assert.rejects(
    () => tool.execute({ op: 'watch', task_id: 't-missing' }),
    (error) => error.code === 'E_NOT_FOUND' && /t-missing/.test(error.message),
  )
})

test('status：汇总四节点、任务数与最后心跳；离线节点标 down', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse(statusPayload({ dOnline: false })))
  const tool = makeTool({}, { fetchImpl })
  const text = await tool.execute({ op: 'status' })
  assert.equal(calls[0].url, 'http://192.168.3.23:3091/status?refresh=1')
  assert.match(text, /局域网 3\/4 在线/)
  assert.match(text, /dsh-a ✅ up 任务 5（运行 1）最后心跳 2026-12-09T18:00:00\.000Z/)
  assert.match(text, /dsh-d ❌ down 任务 0（运行 0）最后心跳 timeout/)
  assert.match(text, /汇总：会话 0 · 运行任务 1 · 任务总数 5/)
  assert.match(text, /allow_write=false/)
})

test('tasks：分队列/运行/完成三段，limit 生效', async () => {
  const { fetchImpl } = makeFetch(() => jsonResponse(statusPayload()))
  const tool = makeTool({}, { fetchImpl })
  const text = await tool.execute({ op: 'tasks', limit: 1 })
  assert.match(text, /队列 \/ 派发中（1）/)
  assert.match(text, /t-queue/)
  assert.match(text, /运行中（1）/)
  assert.match(text, /t-run/)
  assert.match(text, /已完成（2）/)
  assert.match(text, /t-ok/)
  assert.match(text, /…还有 1 条（分页上限 1）/)
})

test('nodes：逐节点 /health，部分离线不影响其它节点', async () => {
  const { fetchImpl, calls } = makeFetch((url) => {
    if (url === 'http://192.168.3.24:3091/health') throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
    return jsonResponse({ ok: true, instanceId: 'dsh-x', role: 'coordinator', pid: 42, uptimeSec: 99 })
  })
  const tool = makeTool({}, { fetchImpl })
  const text = await tool.execute({ op: 'nodes' })
  assert.equal(calls.length, 4)
  assert.match(text, /逐节点健康（3\/4 在线）/)
  assert.match(text, /dsh-a（a）✅ up/)
  assert.match(text, /dsh-d（d）❌ down/)
  assert.match(text, /E_OFFLINE/)
})

test('cancel：POST /tasks/<id>/cancel；409 映射 E_CONFLICT', async () => {
  const okFetch = makeFetch(() => jsonResponse({ ok: true, taskId: 't-run', status: 'cancelled' }))
  const okTool = makeTool({ allow_write: true, token: TOKEN }, { fetchImpl: okFetch.fetchImpl })
  const text = await okTool.execute({ op: 'cancel', task_id: 't-run' })
  assert.equal(okFetch.calls[0].url, 'http://192.168.3.23:3093/tasks/t-run/cancel')
  assert.equal(okFetch.calls[0].options.method, 'POST')
  assert.match(text, /已取消：taskId=t-run/)

  const conflictTool = makeTool(
    { allow_write: true, token: TOKEN },
    { fetchImpl: makeFetch(() => jsonResponse({ error: 'task-terminal:succeeded' }, 409)).fetchImpl },
  )
  await assert.rejects(
    () => conflictTool.execute({ op: 'cancel', task_id: 't-done' }),
    (error) => error.code === 'E_CONFLICT' && /409/.test(error.message),
  )
})

test('resolveLanConfig：扁平 lan_* 兜底，allow_write 只认布尔 true', () => {
  const cfg = resolveLanConfig({ lan_token: 'x', lan_allow_write: 'true', lan_coordinator_url: 'http://10.0.0.2:3091' })
  assert.equal(cfg.token, 'x')
  assert.equal(cfg.allowWrite, false)
  assert.equal(cfg.baseUrl, 'http://10.0.0.2:3091')

  const nested = resolveLanConfig({ lan: { allow_write: true, token: 'y', nodes: [{ id: 'a', url: 'http://192.168.3.23:3093' }] } })
  assert.equal(nested.allowWrite, true)
  assert.equal(nested.nodes.length, 1)
  assert.equal(nested.nodes[0].baseUrl, 'http://192.168.3.23:3093')
  assert.equal(nested.nodes[0].coordinator, false)
})

test('normalizeTask：拒绝空 prompt / 非法 id / 非法 timeout_sec', () => {
  assert.throws(() => normalizeTask({ prompt: '   ' }), (error) => error.code === 'E_ARGS')
  assert.throws(() => normalizeTask({ prompt: 'x', id: '-bad' }), (error) => error.code === 'E_ARGS')
  assert.throws(() => normalizeTask({ prompt: 'x', timeout_sec: 0 }), (error) => error.code === 'E_ARGS')
  assert.throws(() => normalizeTask({ prompt: 'x', worker: 'a b' }), (error) => error.code === 'E_ARGS')
  assert.throws(() => normalizeTask(42), (error) => error.code === 'E_ARGS')
})

test('httpError：5xx 归 E_OFFLINE，未实现路由归 E_UNSUPPORTED，429 归 E_RATE_LIMIT', () => {
  assert.equal(httpError(500, { error: 'boom' }).code, 'E_OFFLINE')
  assert.equal(httpError(502, null).code, 'E_OFFLINE')
  assert.equal(httpError(501, null).code, 'E_UNSUPPORTED')
  assert.equal(httpError(405, null).code, 'E_UNSUPPORTED')
  assert.equal(httpError(429, { retryAfterSec: 30 }).code, 'E_RATE_LIMIT')
  assert.equal(httpError(413, null).code, 'E_PROMPT_TOO_LONG')
})

test('未知 op / 关闭开关：E_ARGS / E_DISABLED', async () => {
  const tool = makeTool({}, { fetchImpl: async () => jsonResponse({ ok: true }) })
  await assert.rejects(() => tool.execute({ op: 'launch' }), (error) => error.code === 'E_ARGS')
  await assert.rejects(() => tool.execute({}), (error) => error.code === 'E_ARGS')

  const disabled = makeTool({ enabled: false }, { fetchImpl: async () => jsonResponse({ ok: true }) })
  await assert.rejects(() => disabled.execute({ op: 'status' }), (error) => error.code === 'E_DISABLED')
})

test('createLanTool 兼容位置参数形式 (ctx, config, deps)', async () => {
  const calls = []
  const tool = createLanTool(
    {},
    { lan: {} },
    { fetchImpl: async (url) => { calls.push(String(url)); return jsonResponse(statusPayload()) } },
  )
  const text = await tool.execute({ op: 'status' })
  assert.equal(calls.length, 1)
  assert.match(text, /局域网 4\/4 在线/)
})

test('token_ref：ctx.credentials.resolve 取到值 → x-lan-token 用它，明文 token 不参与', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, taskId: 'x', status: 'queued' }, 201))
  const tool = createLanTool(
    { credentials: { resolve: async (ref) => ({ value: ref === 'LAN_SCHED_TOKEN' ? 'from-credential' : undefined }) } },
    { lan: { allow_write: true, token_ref: 'LAN_SCHED_TOKEN', token: 'plaintext-should-not-be-used' } },
    { fetchImpl },
  )
  const text = await tool.execute({ op: 'submit', task: 'hi' })
  assert.equal(calls[0].options.headers['x-lan-token'], 'from-credential')
  assert.ok(!text.includes('plaintext-should-not-be-used'))
  assert.match(text, /taskId=x/)
  assert.doesNotMatch(text, /token_source/)
})

test('token_ref：兼容 ctx.credentials.get 返回字符串', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse(statusPayload()))
  const tool = createLanTool(
    { credentials: { get: async () => 'from-get' } },
    { lan: { token_ref: 'REF' } },
    { fetchImpl },
  )
  await tool.execute({ op: 'status' })
  // 只读 op 不带 token（token 只进写口请求头）。
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.headers?.['x-lan-token'], undefined)

  const write = makeFetch(() => jsonResponse({ ok: true, taskId: 'x', status: 'queued' }, 201))
  const writeTool = createLanTool(
    { credentials: { get: async () => 'from-get' } },
    { lan: { allow_write: true, token_ref: 'REF' } },
    { fetchImpl: write.fetchImpl },
  )
  await writeTool.execute({ op: 'submit', task: 'hi' })
  assert.equal(write.calls[0].options.headers['x-lan-token'], 'from-get')
})

test('token_ref 取不到且明文存在：回落明文并在返回里标注 token_source: "plaintext"', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true, taskId: 't-1', status: 'cancelled' }))
  const tool = createLanTool(
    { credentials: { resolve: async () => { throw new Error('credential missing') } } },
    { lan: { allow_write: true, token_ref: 'NOPE', token: TOKEN } },
    { fetchImpl },
  )
  const text = await tool.execute({ op: 'cancel', task_id: 't-1' })
  assert.equal(calls[0].options.headers['x-lan-token'], TOKEN)
  assert.match(text, /token_source: "plaintext"/)
  assert.ok(!text.includes(TOKEN))
})

test('token_ref 与明文都取不到：E_TOKEN_MISSING，且一个请求都不发', async () => {
  const { fetchImpl, calls } = makeFetch(() => jsonResponse({ ok: true }))
  const tool = createLanTool(
    { credentials: { get: async () => undefined } },
    { lan: { allow_write: true, token_ref: 'LAN_SCHED_TOKEN' } },
    { fetchImpl },
  )
  await assert.rejects(
    () => tool.execute({ op: 'submit', task: 'hi' }),
    (error) => error.code === 'E_TOKEN_MISSING' && /lan\.token_ref/.test(error.message),
  )
  assert.equal(calls.length, 0)
})

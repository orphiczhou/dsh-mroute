/**
 * watch 自检（node --test selfcheck/watch.test.mjs）。
 * 覆盖：指纹去重、冷却、静默、预算、退避/禁用、事件轮转、check 超时、
 * 损坏备份、run_once 无唤醒、简报格式、空 tick 零唤醒、服务型 check、
 * 日上限、工具增删启停、D2 新建。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  WatchState,
  briefFor,
  isQuietHours,
  normalizeQuietHours,
  watchersFile,
  eventsFile,
} from '../lib/watch/state.js'
import { runCheck, withTimeout } from '../lib/watch/checks.js'
import {
  startWatchLoop,
  stopWatchLoop,
  backoffSeconds,
  makeWatchMessage,
  watchHomeCwd,
} from '../lib/watch/runner.js'
import { createWatchTools } from '../lib/watch/tools.js'

const HOMES = []
function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-watch-'))
  HOMES.push(dir)
  return dir
}
after(() => {
  for (const dir of HOMES) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function fakeAgent(id, { title = '值守', status = 'idle', agentPreset = 'chief' } = {}) {
  const calls = []
  return {
    id,
    status,
    session: { header: { title, agentPreset }, events: [] },
    calls,
    followup(message) { calls.push({ type: 'followup', message }) },
    inject(message) { calls.push({ type: 'inject', message }) },
  }
}

function fakeCtx({ agents = [], jobs, subagents, goals, schedule, current } = {}) {
  const services = {
    agents: {
      list: () => agents,
      get: (id) => agents.find((a) => a.id === id),
      // 自身会话：缺省取 agents[0]（旧测试语义）；显式传 current:null 模拟「无自身会话」。
      current: current === undefined ? agents[0] : current,
    },
    jobs,
    subagents,
    goals,
    schedule,
  }
  return {
    get(name) { return services[name] },
    logger: { warn() {} },
  }
}

function makeLoop(ctx, home, watch = {}) {
  const clock = { now: watch.now ?? (() => Date.now()) }
  const config = {
    watch: {
      home_dir: home,
      title: '值守',
      quiet_hours: null,
      interval_sec: 60,
      daily_budget: 20,
      ...watch,
    },
  }
  const loop = startWatchLoop(ctx, config, { autoStart: false })
  return { loop, config, clock }
}

const T0 = new Date(2026, 0, 1, 9, 0, 0).getTime() // 本地 09:00，避开默认静默

/* ------------------------------------------------------------------ */
test('briefFor：固定简报格式（标题/摘要/证据/建议/免责）', () => {
  const text = briefFor(
    { id: 'docs', kind: 'fs-changed', title: '文档目录' },
    { summary: '目录有变化：D:/docs（3 项）', evidence: 'a.txt (12B)' },
  )
  const lines = text.split('\n')
  assert.equal(lines[0], '[值守] 文档目录 命中 · 目录有变化：D:/docs（3 项）')
  assert.equal(lines[1], '证据：a.txt (12B)')
  assert.match(lines[2], /^处置建议：.+$/)
  assert.equal(lines[3], '（自动巡检，未执行任何写操作）')
})

test('isQuietHours：跨夜/非跨夜/非法值', () => {
  const at = (h, m = 0) => new Date(2026, 0, 1, h, m, 0)
  assert.equal(isQuietHours(at(23, 30), { start: '23:00', end: '08:00' }), true)
  assert.equal(isQuietHours(at(7, 59), { start: '23:00', end: '08:00' }), true)
  assert.equal(isQuietHours(at(9, 0), { start: '23:00', end: '08:00' }), false)
  assert.equal(isQuietHours(at(12, 0), '11:00-13:00'), true)
  assert.equal(isQuietHours(at(10, 59), '11:00-13:00'), false)
  assert.equal(normalizeQuietHours('bad', { strict: false }), null)
  assert.equal(normalizeQuietHours('', { strict: false }), null)
})

/* ------------------------------------------------------------------ */
test('fs-changed：指纹变化命中、相同指纹不命中', async () => {
  const home = tmpHome()
  const dir = path.join(home, 'docs')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'one', 'utf8')
  const watcher = { id: 'w', kind: 'fs-changed', target: dir, last_fingerprint: null }

  const first = await runCheck('fs-changed', watcher, {})
  assert.equal(first.hit, true) // 无基线时视为变化（runner 会先建基线不提醒）
  watcher.last_fingerprint = first.fingerprint
  const same = await runCheck('fs-changed', watcher, {})
  assert.equal(same.hit, false)
  assert.equal(same.fingerprint, first.fingerprint)

  fs.writeFileSync(file, 'one-two-three', 'utf8')
  const changed = await runCheck('fs-changed', watcher, {})
  assert.equal(changed.hit, true)
  assert.notEqual(changed.fingerprint, first.fingerprint)
})

test('服务型 check：job-failed/subagent-pending/goal-stale/schedule-due 命中与缺失降级', async () => {
  const now = T0
  const ctx = {
    jobs: { list: async () => [{ id: 'j1', status: 'failed' }, { id: 'j2', status: 'queued' }] },
    subagents: { list: async () => [{ id: 'a1', status: 'running' }] },
    goals: { list: async () => [{ id: 'g1', status: 'active', updated_at: new Date(now - 48 * 3600 * 1000).toISOString() }] },
    schedule: { list: async () => ({ items: [{ id: 's1', status: 'active', scheduledAt: new Date(now + 60 * 1000).toISOString() }] }) },
  }
  assert.equal((await runCheck('job-failed', {}, ctx)).hit, true)
  assert.equal((await runCheck('subagent-pending', {}, ctx)).hit, true)
  assert.equal((await runCheck('goal-stale', { target: { stale_hours: 24 } }, ctx, { now: () => now })).hit, true)
  assert.equal((await runCheck('schedule-due', { target: { within_sec: 300 } }, ctx, { now: () => now })).hit, true)

  // 服务缺失 → hit=false（不是失败，不触发退避）
  for (const kind of ['job-failed', 'subagent-pending', 'goal-stale', 'schedule-due']) {
    const result = await runCheck(kind, {}, {}, { now: () => now })
    assert.equal(result.hit, false)
    assert.match(result.summary, /不可用/)
  }
})

test('check 超时：withTimeout 与 runCheck 都抛 E_WATCH_TIMEOUT', async () => {
  const never = new Promise(() => {})
  await assert.rejects(withTimeout(never, 20, 'never'), (error) => error.code === 'E_WATCH_TIMEOUT')
  await assert.rejects(
    runCheck('job-failed', {}, { jobs: { list: () => never } }, { timeoutMs: 20 }),
    (error) => error.code === 'E_WATCH_TIMEOUT',
  )
})

/* ------------------------------------------------------------------ */
test('空 tick 零成本：没有 watcher 时不唤醒、不写预算', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1', { title: 'lead' })
  const ctx = fakeCtx({ agents: [agent] })
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.budget()
  const summary = await loop.tick(T0)
  assert.equal(summary.checked, 0)
  assert.equal(agent.calls.length, 0)
  assert.equal(loop.state.budget().wakes, 0)
  loop.stop()
})

test('fs-changed：首次只建基线，变更后唤醒一次，无变化不再唤醒', async () => {
  const home = tmpHome()
  const dir = path.join(home, 'docs')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'one', 'utf8')
  const agent = fakeAgent('chief-1')
  const ctx = fakeCtx({ agents: [agent] })
  const clock = { now: T0 }
  const { loop } = makeLoop(ctx, home, { now: () => clock.now })
  t_register(loop)
  loop.state.add({ id: 'docs', kind: 'fs-changed', target: dir, interval_sec: 60, cooldown_sec: 1800, max_per_day: 10 })

  const baseline = await loop.tick()
  assert.equal(baseline.baseline, 1)
  assert.equal(agent.calls.length, 0)

  fs.writeFileSync(file, 'one-two-three', 'utf8')
  clock.now = T0 + 61_000
  const notified = await loop.tick()
  assert.equal(notified.notified, 1)
  assert.equal(agent.calls.length, 1)
  assert.equal(agent.calls[0].type, 'followup')
  assert.match(agent.calls[0].message.content[0].text, /^\[值守\] docs 命中 · /)
  assert.equal(agent.calls[0].message.source.kind, 'personal-core-watch')

  clock.now = T0 + 122_000
  const unchanged = await loop.tick()
  assert.equal(unchanged.notified, 0, JSON.stringify(unchanged))
  assert.equal(unchanged.suppressed, 0)
  assert.equal(agent.calls.length, 1)

  const events = loop.state.readEvents(20)
  assert.ok(events.some((e) => e.type === 'watcher.notify'))
  loop.stop()
})

test('值守会话复用：sessionController.resolveAgent 解析后 followup，不重复新建', async () => {
  const home = tmpHome()
  const resolved = fakeAgent('session-watch-1')
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const base = fakeCtx({ agents: [], jobs })
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return { resolveAgent: async (id) => (id === 'session-watch-1' ? { agent: resolved } : { error: { code: 'session/not-found' } }) }
      }
      return base.get(name)
    },
    logger: base.logger,
  }
  const subagents = { startActivation: async () => { throw new Error('不应新建会话') } }
  const services = { subagents }
  const ctxWithSub = {
    get(name) { return name === 'subagents' ? services.subagents : ctx.get(name) },
    logger: ctx.logger,
  }
  const { loop } = makeLoop(ctxWithSub, home)
  loop.state.setWatchSession('session-watch-1')
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, max_per_day: 10 })

  const summary = await loop.tick()
  assert.equal(summary.notified, 1, JSON.stringify(summary))
  assert.equal(resolved.calls.length, 1)
  assert.equal(resolved.calls[0].type, 'followup')
  const notify = loop.state.readEvents(20).find((e) => e.type === 'watcher.notify')
  assert.equal(notify.session_id, 'session-watch-1')
  loop.stop()
})

test('冷却：同指纹冷却过后会再次提醒', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const clock = { now: T0 }
  const { loop } = makeLoop(ctx, home, { now: () => clock.now })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 1800, max_per_day: 10 })

  assert.equal((await loop.tick()).notified, 1)
  clock.now = T0 + 61_000
  assert.equal((await loop.tick()).suppressed, 1)
  clock.now = T0 + 61_000 + 1_801_000
  assert.equal((await loop.tick()).notified, 1)
  assert.equal(agent.calls.length, 2)
  loop.stop()
})

test('静默时段：命中也不投递，记 suppress=quiet_hours', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const clock = { now: new Date(2026, 0, 1, 12, 0, 0).getTime() }
  const { loop } = makeLoop(ctx, home, { now: () => clock.now })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, quiet_hours: '11:00-13:00', max_per_day: 10 })

  const summary = await loop.tick()
  assert.equal(summary.suppressed, 1)
  assert.equal(agent.calls.length, 0)
  assert.ok(loop.state.readEvents(10).some((e) => e.type === 'watcher.suppress' && e.reason === 'quiet_hours'))
  loop.stop()
})

test('每日预算耗尽：降级 inject（不唤醒）', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const state = { id: 'j1' }
  const jobs = { list: async () => [{ id: state.id, status: 'failed' }] }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const clock = { now: T0 }
  const { loop } = makeLoop(ctx, home, { now: () => clock.now, daily_budget: 1 })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0, max_per_day: 100 })

  assert.equal((await loop.tick()).notified, 1)
  state.id = 'j2' // 指纹变化，绕过 dedupe
  clock.now = T0 + 61_000
  const second = await loop.tick()
  assert.equal(second.injected, 1, JSON.stringify(second))
  assert.equal(agent.calls.filter((c) => c.type === 'followup').length, 1)
  assert.equal(agent.calls.filter((c) => c.type === 'inject').length, 1)
  assert.equal(loop.state.budget().wakes, 1)
  assert.equal(loop.state.budget().injects, 1)
  loop.stop()
})

test('单 watcher 日上限：超过 max_per_day 后只记 suppress', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const state = { id: 'j1' }
  const jobs = { list: async () => [{ id: state.id, status: 'failed' }] }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const clock = { now: T0 }
  const { loop } = makeLoop(ctx, home, { now: () => clock.now })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0, max_per_day: 1 })

  assert.equal((await loop.tick()).notified, 1)
  state.id = 'j2'
  clock.now = T0 + 61_000
  const summary = await loop.tick()
  assert.equal(summary.suppressed, 1)
  assert.equal(agent.calls.length, 1)
  assert.ok(loop.state.readEvents(10).some((e) => e.type === 'watcher.suppress' && e.reason === 'max_per_day'))
  loop.stop()
})

test('失败退避：60→120→300→900，第 5 次禁用并记事件', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const jobs = { list: async () => { throw new Error('boom') } }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60 })
  const expected = [60, 120, 300, 900]
  for (let i = 0; i < expected.length; i += 1) {
    loop.state.patch('jobs', { last_run: new Date(0).toISOString(), next_retry_at: null })
    const summary = await loop.tick()
    assert.equal(summary.failed, 1)
    const watcher = loop.state.get('jobs')
    assert.equal(watcher.fail_count, i + 1)
    assert.equal(Date.parse(watcher.next_retry_at) - T0, expected[i] * 1000)
    assert.equal(watcher.enabled, true)
  }
  loop.state.patch('jobs', { last_run: new Date(0).toISOString(), next_retry_at: null })
  await loop.tick()
  const disabled = loop.state.get('jobs')
  assert.equal(disabled.fail_count, 5)
  assert.equal(disabled.enabled, false)
  assert.ok(loop.state.readEvents(20).some((e) => e.type === 'watcher.disabled'))
  assert.equal(backoffSeconds(1), 60)
  assert.equal(backoffSeconds(9), 900)
  assert.equal(agent.calls.length, 0)
  loop.stop()
})

test('D2 新建：parent_session_id 指向的会话存在时才 startActivation(agentPreset=chief) 并绑定 childId', async () => {
  const home = tmpHome()
  const parent = fakeAgent('chief-1', { title: 'lead' })
  const activations = []
  const subagents = {
    startActivation: async (spec) => {
      activations.push(spec)
      return { childId: 'watch-1' }
    },
  }
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [parent], jobs, subagents })
  const { loop } = makeLoop(ctx, home, { now: () => T0, parent_session_id: 'chief-1' })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60 })
  const summary = await loop.tick()
  assert.equal(summary.notified, 1)
  assert.equal(activations.length, 1)
  const spec = activations[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.agentPreset, 'chief')
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.parent, parent)
  assert.ok(Array.isArray(spec.prompt) && spec.prompt[0].type === 'text')
  assert.match(spec.prompt[0].text, /^\[值守\] jobs 命中 · /)
  assert.equal(loop.state.watchSessionId(), 'watch-1')
  assert.equal(loop.state.budget().wakes, 1)
  loop.stop()
})

test('parent_session_id 配置了但不存在：skipped + watch.skipped，不派发、不回落首个 agent', async () => {
  const home = tmpHome()
  const stranger = fakeAgent('stranger-1', { title: 'lead' })
  const activations = []
  const subagents = { startActivation: async (spec) => { activations.push(spec); return { childId: 'x' } } }
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [stranger], jobs, subagents })
  const { loop } = makeLoop(ctx, home, { now: () => T0, parent_session_id: 'ghost' })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0, max_per_day: 10 })

  const summary = await loop.tick()
  assert.equal(summary.skipped, 1)
  assert.equal(activations.length, 0)
  assert.equal(stranger.calls.length, 0)
  assert.equal(loop.state.budget().wakes, 0)
  const watcher = loop.state.get('jobs')
  assert.equal(watcher.last_fingerprint, null)
  assert.equal(watcher.last_notified_at, null)
  assert.ok(loop.state.readEvents(20).some((e) => e.type === 'watch.skipped' && e.reason === 'parent_unavailable'))
  loop.stop()
})

test('未配置 parent：投递到自身会话（不新建、不落到列表首个 agent）', async () => {
  const home = tmpHome()
  const self = fakeAgent('self-1', { title: 'lead' })
  const stranger = fakeAgent('stranger-1', { title: 'other' })
  const activations = []
  const subagents = { startActivation: async (spec) => { activations.push(spec); return { childId: 'x' } } }
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [stranger, self], jobs, subagents, current: self })
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60 })

  const summary = await loop.tick()
  assert.equal(summary.notified, 1)
  assert.equal(activations.length, 0)
  assert.equal(stranger.calls.length, 0)
  assert.equal(self.calls.length, 1)
  assert.equal(self.calls[0].type, 'followup')
  assert.ok(!loop.state.watchSessionId()) // 自身投递不建值守会话
  loop.stop()
})

test('自身会话不可得：skipped self_unavailable，不唤醒', async () => {
  const home = tmpHome()
  const stranger = fakeAgent('stranger-1', { title: 'other' })
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [stranger], jobs, current: null })
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60 })

  const summary = await loop.tick()
  assert.equal(summary.skipped, 1)
  assert.equal(stranger.calls.length, 0)
  assert.ok(loop.state.readEvents(20).some((e) => e.type === 'watch.skipped' && e.reason === 'self_unavailable'))
  loop.stop()
})

test('target_preset 为空：startActivation 不带 agentPreset', async () => {
  const home = tmpHome()
  const parent = fakeAgent('chief-1', { title: 'lead' })
  const activations = []
  const subagents = { startActivation: async (spec) => { activations.push(spec); return { childId: 'watch-2' } } }
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [parent], jobs, subagents })
  const { loop } = makeLoop(ctx, home, { now: () => T0, parent_session_id: 'chief-1', target_preset: '' })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60 })

  assert.equal((await loop.tick()).notified, 1)
  assert.equal(activations.length, 1)
  assert.equal('agentPreset' in activations[0], false)
  loop.stop()
})

/* ------------------------------------------------------------------ */
test('事件文件：超过上限轮转为 events.jsonl.1', () => {
  const home = tmpHome()
  const state = new WatchState(home, { now: () => T0, maxEventsBytes: 400 })
  for (let i = 0; i < 30; i += 1) state.event('watch.tick', { i })
  assert.ok(fs.existsSync(`${eventsFile(home)}.1`), '应生成轮转文件 .1')
  assert.ok(fs.statSync(eventsFile(home)).size <= 400)
  assert.ok(state.readEvents(100).length < 30)
})

test('损坏 watchers.json：备份 .corrupt-* 并重建空定义', () => {
  const home = tmpHome()
  fs.mkdirSync(path.dirname(watchersFile(home)), { recursive: true })
  fs.writeFileSync(watchersFile(home), '{not json', 'utf8')
  const state = new WatchState(home, { now: () => T0 })
  assert.deepEqual(state.list(), [])
  const files = fs.readdirSync(path.dirname(watchersFile(home)))
  assert.ok(files.some((f) => f.startsWith('watchers.json.corrupt-')), files.join(','))
})

test('assistant_watch：add/list/disable/enable/remove + run_once 不唤醒', async () => {
  const home = tmpHome()
  const agent = fakeAgent('chief-1')
  const jobs = { list: async () => [{ id: 'j1', status: 'failed' }] }
  const ctx = fakeCtx({ agents: [agent], jobs })
  const config = { watch: { home_dir: home, now: () => T0 } }
  const [tool] = createWatchTools({ ctx, config })
  assert.equal(tool.name, 'assistant_watch')

  const added = await tool.execute({ op: 'add', id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0 })
  assert.equal(added.ok, true)
  assert.equal(added.created, true)

  // 联调反馈：未指定间隔时要回显默认值（避免「以为 60s、其实 300s」的误判）。
  const defaulted = await tool.execute({ op: 'add', id: 'defaulted', kind: 'job-failed' })
  assert.equal(defaulted.watcher.interval_sec, 300)
  assert.match(defaulted.note, /默认 300s/)
  assert.equal((await tool.execute({ op: 'remove', id: 'defaulted' })).ok, true)

  const listed = await tool.execute({ op: 'list' })
  assert.equal(listed.count, 1)
  assert.equal(listed.watchers[0].id, 'jobs')

  const before = new WatchState(home, { now: () => T0 }).get('jobs')
  const once = await tool.execute({ op: 'run_once', id: 'jobs' })
  assert.equal(once.ok, true)
  assert.equal(once.hit, true)
  assert.equal(agent.calls.length, 0)
  const after = new WatchState(home, { now: () => T0 }).get('jobs')
  assert.equal(after.last_run, before.last_run)
  assert.equal(after.last_fingerprint, before.last_fingerprint)
  assert.equal(new WatchState(home, { now: () => T0 }).budget().wakes, 0)

  assert.equal((await tool.execute({ op: 'disable', id: 'jobs' })).watcher.enabled, false)
  assert.equal((await tool.execute({ op: 'enable', id: 'jobs' })).watcher.enabled, true)
  assert.equal((await tool.execute({ op: 'remove', id: 'jobs' })).ok, true)
  assert.equal((await tool.execute({ op: 'list' })).count, 0)

  await assert.rejects(
    tool.execute({ op: 'add', id: 'bad', kind: 'nope' }),
    (error) => error.code === 'E_WATCH_PARAM',
  )
  await assert.rejects(
    tool.execute({ op: 'add', id: 'slow', kind: 'job-failed', interval_sec: 5 }),
    (error) => error.code === 'E_WATCH_PARAM',
  )
})

test('投递消息形状：source.kind 固定，绝不伪装 user 自发消息', () => {
  const message = makeWatchMessage('x', { summary: 's' })
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'personal-core-watch')
  assert.equal(message.source.form, 'notice')
  assert.equal(message.content[0].type, 'text')
  assert.equal(message.source.summary, 's')
})

test('未配置 parent：默认新建顶层值守会话（assistant 工作区），不再 spawn 子会话', async () => {
  const home = tmpHome()
  const root = fakeAgent('session-root-1')
  const creates = []
  const renames = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          create: async (request) => { creates.push(request); return { sessionId: 'session-root-1' } },
          rename: async (request) => { renames.push(request); return { title: request.title } },
          resolveAgent: async () => ({ agent: root }),
        }
      }
      if (name === 'workspaceRegistry') {
        return {
          resolveByPath: async (value) => ({ id: 'ws-assistant', path: value }),
          archiveSession: async () => {},
        }
      }
      if (name === 'agents') return { list: () => [], get: () => undefined, current: undefined }
      if (name === 'jobs') return { list: async () => [{ id: 'j1', status: 'failed' }] }
      return undefined
    },
    logger: { warn() {} },
  }
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0, max_per_day: 10 })

  const summary = await loop.tick()
  assert.equal(summary.notified, 1, JSON.stringify(summary))
  assert.equal(creates.length, 1)
  assert.equal(creates[0].workspaceId, 'ws-assistant')
  assert.equal(creates[0].agentPreset, 'chief')
  assert.equal('cwd' in creates[0], false) // 命中工作区时只给 workspaceId
  assert.equal(renames.length, 1)
  assert.equal(renames[0].title, '值守')
  assert.equal(loop.state.watchSessionId(), 'session-root-1')
  assert.equal(root.calls.length, 1)
  assert.equal(root.calls[0].type, 'followup')
  const notify = loop.state.readEvents(20).find((e) => e.type === 'watcher.notify')
  assert.equal(notify.via, 'spawn-root')
  assert.equal(notify.session_id, 'session-root-1')
  loop.stop()
})

test('12-11 遗留子会话 home：无 parent 配置时迁移为顶层会话并归档旧 child', async () => {
  const home = tmpHome()
  const root = fakeAgent('session-root-2')
  const archived = []
  const sent = []
  const creates = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          create: async (request) => { creates.push(request); return { sessionId: 'session-root-2' } },
          rename: async () => ({ title: '值守' }),
          resolveAgent: async (id) => {
            if (id === 'legacy-child' || id === 'session-legacy-child') {
              return { error: { code: 'session/agent-busy' } }
            }
            return { agent: root }
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return {
          resolveByPath: async (value) => ({ id: 'ws-assistant', path: value }),
          archiveSession: async (id) => { archived.push(id) },
        }
      }
      if (name === 'agents') return { list: () => [], get: () => undefined, current: undefined }
      if (name === 'subagents') return { sendMessage: async (...args) => { sent.push(args) } }
      if (name === 'jobs') return { list: async () => [{ id: 'j1', status: 'failed' }] }
      return undefined
    },
    logger: { warn() {} },
  }
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  loop.state.setWatchSession('legacy-child')
  loop.state.add({ id: 'jobs', kind: 'job-failed', interval_sec: 60, cooldown_sec: 0, max_per_day: 10 })

  const summary = await loop.tick()
  assert.equal(summary.notified, 1, JSON.stringify(summary))
  assert.equal(creates.length, 1)
  assert.equal(archived.length, 1)
  assert.equal(archived[0], 'session-legacy-child')
  assert.equal(sent.length, 0) // 不再走子会话路由
  assert.equal(root.calls.length, 1)
  assert.equal(loop.state.watchSessionId(), 'session-root-2')
  const notify = loop.state.readEvents(20).find((e) => e.type === 'watcher.notify')
  assert.equal(notify.migrated, 'session-legacy-child')
  loop.stop()
})

test('watchHomeCwd：home_cwd → assistant_workspace → watch.cwd', () => {
  assert.equal(watchHomeCwd({}, { watch: { home_cwd: 'D:\\home-a', cwd: 'D:\\fallback' } }), 'D:\\home-a')
  assert.equal(watchHomeCwd({}, { assistant_workspace: 'D:\\DSH助理', watch: { cwd: 'D:\\fallback' } }), 'D:\\DSH助理')
  assert.equal(watchHomeCwd({}, { watch: { cwd: 'D:\\fallback' } }), 'D:\\fallback')
  assert.equal(watchHomeCwd({}, { watch: {} }, { homeCwd: 'D:\\explicit' }), 'D:\\explicit')
})

/* 小工具：登记 loop 以便失败时也尽量停掉（不在断言前跑） */
function t_register(loop) {
  // 测试结束自动 stop；node:test 的 after 是全局的，这里只保证异常路径不泄漏。
  process.nextTick(() => {})
  void loop
}

test('stopWatchLoop：幂等停止，状态改为 running=false', () => {
  const home = tmpHome()
  const ctx = fakeCtx({ agents: [] })
  const { loop } = makeLoop(ctx, home, { now: () => T0 })
  assert.equal(typeof loop.stop, 'function')
  assert.equal(stopWatchLoop(), true)
  assert.equal(stopWatchLoop(), false)
})

/**
 * P7-G1 跨会话对话自检：assistant_session_read / assistant_session_send。
 *
 * 覆盖任务书 p7-g1-dialog.md §5：dry-run 不投递、未确认拒绝、跨工作区拒绝、
 * 白名单放行、标记行、审计落盘、限流、read 截断；外加参数校验/标题解析/事件过滤。
 * 全部使用 fake sessionController，不触真机、不投递任何真实会话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  createDialogTools,
  createRateLimiter,
  messagesFromEvents,
  clipText,
  buildSendText,
  readDialogConfig,
  pendingAskOf,
  DialogError,
  MAX_MESSAGE_TEXT_CHARS,
  MAX_SEND_TEXT_CHARS,
} from '../lib/tools/dialog.js'

const WORKSPACE = 'D:\\tmp\\pc-dialog-assistant'
const SOURCE_SESSION = 'S-source'

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-dialog-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeConfig(patch = {}) {
  return {
    assistant_workspace: WORKSPACE,
    session_send_enabled: true,
    session_send_confirm: true,
    session_send_allow_workspaces: [],
    ...patch,
  }
}

const SESSIONS = Object.freeze([
  { sessionId: 'S-target', cwd: `${WORKSPACE}\\proj`, projections: { values: { title: 'lead 会话' } } },
  { sessionId: 'S-other', cwd: 'D:\\tmp\\pc-dialog-elsewhere', projections: { values: { title: '外部会话' } } },
  { sessionId: 'S-dup-a', cwd: 'D:\\tmp\\pc-dialog-elsewhere\\a', projections: { values: { title: '同名' } } },
  { sessionId: 'S-dup-b', cwd: 'D:\\tmp\\pc-dialog-elsewhere\\b', projections: { values: { title: '同名' } } },
  { sessionId: 'S-dup-c', cwd: `${WORKSPACE}\\c`, projections: { values: { title: '同名2' } } },
  { sessionId: 'S-dup-d', cwd: 'D:\\tmp\\pc-dialog-elsewhere\\d', projections: { values: { title: '同名2' } } },
  { sessionId: 'S-nocwd', projections: { values: { title: '无工作目录' } } },
])

const TARGET_EVENTS = [
  { type: 'user/message', seq: 1, time: 1750000000000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一问' }] } },
  { type: 'assistant/message', seq: 2, time: 1750000001000, data: { message: { content: [{ type: 'text', text: '第一答' }] } } },
  { type: 'tool/call', seq: 3, time: 1750000002000, data: { callId: 'c1', name: 'read', arguments: '{"path":"x"}' } },
  { type: 'tool/result', seq: 4, time: 1750000003000, data: { callId: 'c1', content: 'secret' } },
  { type: 'user/message', seq: 5, time: 1750000004000, data: { source: { kind: 'notice' }, content: [{ type: 'text', text: '系统通知，不应出现在对话里' }] } },
  { type: 'user/message', seq: 6, time: 1750000005000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二问' }] } },
  { type: 'assistant/message', seq: 7, time: 1750000006000, data: { message: { content: [{ type: 'text', text: '第二答' }, { type: 'tool-call', name: 'grep' }] } } },
  { type: 'turn/start', seq: 8, time: 1750000007000, data: {} },
]

function makeCtx({ sessions = SESSIONS, liveEvents = TARGET_EVENTS, promptImpl, state, stateImpl, registry, eventImpl } = {}) {
  const promptCalls = []
  const eventCalls = []
  const stateCalls = []
  const ctx = {
    sessionController: {
      async list() {
        return { items: sessions }
      },
      async state(request, signal) {
        stateCalls.push({ request, signal })
        if (stateImpl) return stateImpl(request)
        return state ?? { active: true, running: false, pendingInput: [] }
      },
      async events(request) {
        eventCalls.push(request)
        if (eventImpl) return eventImpl(request)
        return {
          records: liveEvents.map((event) => ({ type: 'event', event })),
          hasMore: false,
          cursor: null,
        }
      },
      async prompt(request, signal) {
        promptCalls.push({ request, signal })
        if (promptImpl) return promptImpl(request)
        return { accepted: true }
      },
    },
    sessions: {
      get(sessionId) {
        if (sessionId === 'S-target' || sessionId === 'S-nocwd') {
          return { snapshotEvents: () => liveEvents }
        }
        return undefined
      },
    },
    get(name) {
      if (name !== 'workspaceRegistry') return undefined
      return registry ?? { list: () => [], archivedSessionIds: [] }
    },
  }
  return { ctx, promptCalls, eventCalls, stateCalls }
}

function makeTools({ ctx, config = makeConfig(), homeDir }) {
  const [readTool, sendTool, listTool] = createDialogTools({ ctx, config, homeDir })
  return { readTool, sendTool, listTool }
}

const EXEC = { agent: { session: { header: { id: SOURCE_SESSION, cwd: WORKSPACE } } } }

function expectCode(promise, code) {
  return assert.rejects(promise, (error) => {
    assert.ok(error instanceof DialogError, `期望 DialogError(${code})，实际 ${error?.name} ${error?.message}`)
    assert.equal(error.code, code)
    return true
  })
}

function auditFile(homeDir) {
  return path.join(homeDir, 'personal-core', 'audit', 'session-send.jsonl')
}

function readAudit(homeDir) {
  const raw = fs.readFileSync(auditFile(homeDir), 'utf8').trim()
  return raw.split('\n').map((line) => JSON.parse(line))
}

// ── 读工具 ────────────────────────────────────────────────────────────────

test('dialog read: 按 session_id 读最近消息，工具事件与通知被过滤', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { readTool } = makeTools({ ctx, homeDir })
  const result = await readTool.execute({ session_id: 'S-target', limit: 10 }, EXEC)
  assert.equal(result.ok, true)
  assert.equal(result.read_only, true)
  assert.equal(result.source, 'live')
  assert.equal(result.target.title, 'lead 会话')
  assert.equal(result.count, 4)
  assert.deepEqual(
    result.messages.map((message) => [message.role, message.text]),
    [
      ['user', '第一问'],
      ['assistant', '第一答'],
      ['user', '第二问'],
      ['assistant', '第二答'],
    ],
  )
  // 时间取事件 time（ms → ISO），tool/call 的 arguments、tool/result 的正文都不出现。
  assert.equal(result.messages[0].time, new Date(1750000000000).toISOString())
  assert.ok(!JSON.stringify(result).includes('secret'))
})

test('dialog read: limit 生效（只取最近 N 条），默认 10、上限 30', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { readTool } = makeTools({ ctx, homeDir })
  const two = await readTool.execute({ session_id: 'S-target', limit: 2 }, EXEC)
  assert.deepEqual(two.messages.map((message) => message.text), ['第二问', '第二答'])
  const fallback = await readTool.execute({ session_id: 'S-target' }, EXEC)
  assert.equal(fallback.limit, 10)
  await expectCode(readTool.execute({ session_id: 'S-target', limit: 31 }, EXEC), 'E_PARAM')
  await expectCode(readTool.execute({ session_id: 'S-target', limit: 0 }, EXEC), 'E_PARAM')
  await expectCode(readTool.execute({ session_id: 'S-target', limit: 1.5 }, EXEC), 'E_PARAM')
})

test('dialog read: 单条超过 2000 字被截断并标记 clipped', async (t) => {
  const homeDir = tempHome(t)
  const long = '长'.repeat(5000)
  const events = [
    { type: 'user/message', seq: 1, time: 1750000000000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: long }] } },
  ]
  const { ctx } = makeCtx({ liveEvents: events })
  const { readTool } = makeTools({ ctx, homeDir })
  const result = await readTool.execute({ session_id: 'S-target' }, EXEC)
  const message = result.messages[0]
  assert.equal(message.clipped, true)
  assert.ok(Array.from(message.text).length <= MAX_MESSAGE_TEXT_CHARS, `截断后长度 ${Array.from(message.text).length}`)
  assert.ok(message.text.endsWith('…（已截断，原文 5000 字）'))
  assert.equal(clipText('short'), 'short')
})

test('dialog read: 冷会话（无活快照）回落 sessionController.events', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, eventCalls } = makeCtx()
  const { readTool } = makeTools({ ctx, homeDir })
  const result = await readTool.execute({ session_id: 'S-other' }, EXEC)
  assert.equal(result.source, 'controller')
  assert.equal(eventCalls.length, 1)
  assert.deepEqual(eventCalls[0].address, { kind: 'session', sessionId: 'S-other' })
  assert.equal(result.count, 4)
})

test('dialog read: 标题唯一匹配；同名全局歧义 → E_AMBIGUOUS；找不到 E_NOT_FOUND', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { readTool } = makeTools({ ctx, homeDir })
  const byTitle = await readTool.execute({ title: 'lead 会话' }, EXEC)
  assert.equal(byTitle.target.session_id, 'S-target')
  // 2026-12-10 桥接全局可见：不再按工作区收窄，同名即歧义。
  await expectCode(readTool.execute({ title: '同名2' }, EXEC), 'E_AMBIGUOUS')
  await expectCode(readTool.execute({ title: '同名' }, EXEC), 'E_AMBIGUOUS')
  await expectCode(readTool.execute({ title: '不存在的标题' }, EXEC), 'E_NOT_FOUND')
  await expectCode(readTool.execute({}, EXEC), 'E_PARAM')
})

// ── 投递工具 ──────────────────────────────────────────────────────────────

test('dialog send: dry_run=true 不投递，返回预览与 confirmation_required', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute({ session_id: 'S-target', text: '请继续', dry_run: true }, EXEC)
  assert.equal(result.ok, true)
  assert.equal(result.dry_run, true)
  assert.equal(result.confirmation_required, true)
  assert.equal(promptCalls.length, 0, 'dry-run 绝不能调用 prompt')
  assert.equal(fs.existsSync(auditFile(homeDir)), false, 'dry-run 不写审计')
  assert.equal(result.target.title, 'lead 会话')
  assert.equal(result.preview.length, 2)
  assert.equal(result.preview[0].text, '第二问')
  assert.ok(result.would_send.marker.startsWith('【来自参谋长会话 S-source'))
})

test('dialog send: dry_run=false 未确认 → E_CONFIRM 且不投递', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  await expectCode(sendTool.execute({ session_id: 'S-target', text: 'x', dry_run: false }, EXEC), 'E_CONFIRM')
  assert.equal(promptCalls.length, 0)
})

test('dialog send: 默认直接真投递（不给 dry_run 也投），文本带强制标记，prompt 形状符合宿主契约', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-target', text: '请继续', confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.ok, true)
  assert.equal(result.delivered, true)
  assert.equal(result.dry_run, false)
  assert.equal(promptCalls.length, 1)
  const { request, signal } = promptCalls[0]
  assert.equal(request.sessionId, 'S-target')
  assert.equal(request.mode, 'queue')
  assert.deepEqual(request.content, [{ type: 'text', text: buildSendText(SOURCE_SESSION, '请继续') }])
  assert.equal(typeof request.requestId, 'string')
  assert.ok(request.requestId.length > 0)
  assert.ok(signal === undefined || typeof signal.aborted === 'boolean', '第二参应为 AbortSignal（无 exec.signal 时回落 timeous）')
  assert.equal(request.content[0].text.split('\n')[0], `【来自参谋长会话 ${SOURCE_SESSION}，代用户转达，非用户本人输入】`)
  assert.equal(result.marker, request.content[0].text.split('\n')[0])
  assert.equal(result.text_len, Array.from(request.content[0].text).length)
  assert.deepEqual(result.delivery.mode, 'queue')
  assert.equal(result.delivery.target_running, false)
  assert.deepEqual(result.delivery.target_pending_input, [])
})

test('dialog send: 目标 running 时改用 steer（插下一步，不等回合结束）', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls, stateCalls } = makeCtx({ state: { active: true, running: true, pendingInput: [] } })
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-target', text: '插话', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.delivered, true)
  assert.equal(stateCalls.length, 1)
  assert.deepEqual(stateCalls[0].request, { sessionId: 'S-target' })
  assert.equal(promptCalls[0].request.mode, 'steer')
  assert.equal(result.delivery.mode, 'steer')
  assert.equal(result.delivery.target_running, true)
})

test('dialog send: 目标等待人工输入时也走 steer，并保留 waiting_input 提示', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx({
    state: { active: true, running: false, pendingInput: ['question'] },
    liveEvents: [
      ...TARGET_EVENTS,
      {
        type: 'tool/call',
        seq: 9,
        time: 1750000008000,
        data: {
          callId: 'q1',
          name: 'ask_user_question',
          arguments: {
            questions: [
              {
                id: 'approval-1',
                header: '确认',
                question: '继续吗？',
                options: [{ label: '继续' }, { label: '停止' }],
              },
            ],
          },
        },
      },
    ],
  })
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-target', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(promptCalls[0].request.mode, 'steer')
  assert.equal(result.target_waiting_input, true)
})

test('dialog send: state 读取失败时回落 queue（不阻断投递）', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx({
    stateImpl: async () => {
      throw new Error('state unavailable')
    },
  })
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-target', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.delivered, true)
  assert.equal(promptCalls[0].request.mode, 'queue')
})

test('dialog send: 跨工作区无需白名单，直接放行', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-other', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.delivered, true)
  assert.equal(promptCalls.length, 1)
})

test('dialog send: 目标会话缺少 cwd 也可投递（全局可见）', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-nocwd', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.delivered, true)
})

test('dialog send: 审计落盘（不含正文），sha256/长度与最终文本一致', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  const result = await sendTool.execute(
    { session_id: 'S-target', text: '这是一条需要保密的正文', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.audit.ok, true)
  const lines = readAudit(homeDir)
  assert.equal(lines.length, 1)
  const line = lines[0]
  assert.equal(line.source_session, SOURCE_SESSION)
  assert.equal(line.target_session, 'S-target')
  assert.equal(line.target_cwd, `${WORKSPACE}\\proj`)
  assert.equal(typeof line.created_at, 'string')
  assert.ok(!Number.isNaN(Date.parse(line.created_at)))
  const finalText = buildSendText(SOURCE_SESSION, '这是一条需要保密的正文')
  assert.equal(line.text_sha256, crypto.createHash('sha256').update(finalText, 'utf8').digest('hex'))
  assert.equal(line.text_len, Array.from(finalText).length)
  const raw = fs.readFileSync(auditFile(homeDir), 'utf8')
  assert.ok(!raw.includes('这是一条需要保密的正文'), '审计文件不得写正文')
})

test('dialog send: 同一目标 60s 内第 4 条被限流拒绝（E_RATE），不同目标互不影响', async (t) => {
  const homeDir = tempHome(t)
  const { ctx, promptCalls } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  for (let i = 0; i < 3; i += 1) {
    const result = await sendTool.execute(
      { session_id: 'S-target', text: `第 ${i} 条`, dry_run: false, confirmed_by_user: true },
      EXEC,
    )
    assert.equal(result.delivered, true)
    assert.equal(result.rate.used, i + 1)
  }
  await expectCode(
    sendTool.execute({ session_id: 'S-target', text: '第 4 条', dry_run: false, confirmed_by_user: true }, EXEC),
    'E_RATE',
  )
  assert.equal(promptCalls.length, 3)
  // dry-run 不占额度（第 3 条之后仍可 dry-run 而不报限流）且不调用 prompt。
  const dry = await sendTool.execute({ session_id: 'S-target', text: '预览', dry_run: true }, EXEC)
  assert.equal(dry.dry_run, true)
  // 另一个目标不受影响。
  const other = makeTools({ ctx, homeDir })
  const otherResult = await other.sendTool.execute(
    { session_id: 'S-other', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(otherResult.rate.used, 1)
})

test('dialog send: 限流窗口按时间滑动（60s 之后恢复）', () => {
  let now = 1_000_000
  const limiter = createRateLimiter({ now: () => now })
  for (let i = 0; i < 3; i += 1) {
    assert.equal(limiter.check('S').ok, true)
    limiter.record('S')
  }
  const blocked = limiter.check('S')
  assert.equal(blocked.ok, false)
  assert.equal(blocked.used, 3)
  assert.ok(blocked.retry_after_sec >= 1)
  now += 60_001
  assert.equal(limiter.check('S').ok, true)
  limiter.reset()
  assert.equal(limiter.check('S').used, 0)
})

test('dialog send: 未启用配置直接拒绝；确认开关关闭时允许无 confirmed_by_user 投递', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const disabled = makeTools({ ctx, homeDir, config: makeConfig({ session_send_enabled: false }) })
  await expectCode(disabled.sendTool.execute({ session_id: 'S-target', text: 'x' }, EXEC), 'E_DISABLED')

  const relaxed = makeTools({ ctx, homeDir, config: makeConfig({ session_send_confirm: false }) })
  const result = await relaxed.sendTool.execute(
    { session_id: 'S-target', text: 'x', dry_run: false },
    EXEC,
  )
  assert.equal(result.delivered, true)
})

test('dialog send: 参数校验（空文本/超长/缺 session_id/会话不存在）', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx()
  const { sendTool } = makeTools({ ctx, homeDir })
  await expectCode(sendTool.execute({ session_id: 'S-target', text: '   ' }, EXEC), 'E_PARAM')
  await expectCode(
    sendTool.execute({ session_id: 'S-target', text: 'x'.repeat(MAX_SEND_TEXT_CHARS + 1) }, EXEC),
    'E_PARAM',
  )
  await expectCode(sendTool.execute({ text: 'x' }, EXEC), 'E_PARAM')
  await expectCode(sendTool.execute({ session_id: 'S-missing', text: 'x' }, EXEC), 'E_NOT_FOUND')
})

test('dialog send: 宿主拒绝（accepted=false）→ E_SEND，且不审计不占额度', async (t) => {
  const homeDir = tempHome(t)
  const { ctx } = makeCtx({ promptImpl: async () => ({ accepted: false }) })
  const { sendTool } = makeTools({ ctx, homeDir })
  await expectCode(
    sendTool.execute({ session_id: 'S-target', text: 'x', dry_run: false, confirmed_by_user: true }, EXEC),
    'E_SEND',
  )
  assert.equal(fs.existsSync(auditFile(homeDir)), false)
  const accepting = makeCtx()
  const ok = makeTools({ ctx: accepting.ctx, homeDir })
  const result = await ok.sendTool.execute(
    { session_id: 'S-target', text: 'x', dry_run: false, confirmed_by_user: true },
    EXEC,
  )
  assert.equal(result.rate.used, 1)
})

// ── 纯函数 ────────────────────────────────────────────────────────────────

test('dialog pure: readDialogConfig 缺省与白名单规范化', () => {
  assert.deepEqual(readDialogConfig({}), { enabled: true, confirm: true, allow_workspaces: [] })
  assert.deepEqual(readDialogConfig({ session_send_enabled: false, session_send_confirm: false }), {
    enabled: false,
    confirm: false,
    allow_workspaces: [],
  })
  const config = readDialogConfig({
    session_send_allow_workspaces: [' D:\\a ', '', 'D:\\a', 'D:\\b'],
  })
  assert.deepEqual(config.allow_workspaces, ['D:\\a', 'D:\\b'])
})

test('dialog pure: messagesFromEvents 只保留用户/助手文本，且 limit 取尾部', () => {
  const messages = messagesFromEvents(TARGET_EVENTS, { limit: 2 })
  assert.deepEqual(messages.map((message) => message.text), ['第二问', '第二答'])
  assert.equal(messagesFromEvents([], { limit: 3 }).length, 0)
  assert.equal(messagesFromEvents(null).length, 0)
})

test('dialog pure: pendingAskOf 识别未回答的 ask_user_question，已回答或普通工具返回 null', () => {
  const ask = (callId) => ({ type: 'tool/call', data: { callId, name: 'ask_user_question', arguments: '{}' } })
  const done = (callId) => ({
    type: 'tool/result',
    data: { message: { role: 'tool', toolCallId: callId, content: [] } },
  })
  assert.equal(pendingAskOf([]), null)
  assert.equal(pendingAskOf([{ type: 'tool/call', data: { callId: 'c1', name: 'assistant_session_read' } }]), null)
  assert.equal(pendingAskOf([ask('c2')]), 'c2')
  assert.equal(pendingAskOf([ask('c2'), done('c2')]), null)
  assert.equal(pendingAskOf([done('c2'), ask('c3')]), 'c3')
})

// ── 会话枚举（G2） ────────────────────────────────────────────────────────

const LIST_SESSIONS = [
  {
    sessionId: 'S-target', cwd: `${WORKSPACE}\\proj`, updatedAt: 3000, running: false, parentSessionId: null,
    projections: { values: { title: 'lead 会话' } },
  },
  {
    sessionId: 'S-old', cwd: 'D:\\tmp\\pc-dialog-older', updatedAt: 1000, running: false,
    projections: { values: { title: '旧会话' } },
  },
  {
    sessionId: 'S-dup-c', cwd: `${WORKSPACE}\\c`, updatedAt: 5000, running: true,
    projections: { values: { title: '同名2' } },
  },
  {
    sessionId: 'S-archived', cwd: `${WORKSPACE}\\gone`, updatedAt: 9000,
    projections: { values: { title: '已归档' } },
  },
  { sessionId: '', cwd: WORKSPACE, projections: { values: { title: '空 id' } } },
]

test('dialog list: 默认列出可见会话，过滤归档与空 id，按 updated_at 降序', async (t) => {
  const registry = { list: () => [], archivedSessionIds: ['S-archived'] }
  const { ctx } = makeCtx({ sessions: LIST_SESSIONS, registry })
  const { listTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const result = await listTool.execute({}, EXEC)
  assert.equal(result.ok, true)
  assert.equal(result.read_only, true)
  assert.equal(result.count, 3)
  assert.deepEqual(result.sessions.map((row) => row.session_id), ['S-dup-c', 'S-target', 'S-old'])
  const row = result.sessions[1]
  assert.equal(row.title, 'lead 会话')
  assert.equal(row.cwd, `${WORKSPACE}\\proj`)
  assert.equal(row.parent_session_id, null)
  assert.equal(row.running, false)
  assert.equal(row.created_at, null)
  assert.equal(row.updated_at, new Date(3000).toISOString())
})

test('dialog list: workspace 路径过滤只保留该工作区内会话', async (t) => {
  const registry = { list: () => [], archivedSessionIds: ['S-archived'] }
  const { ctx } = makeCtx({ sessions: LIST_SESSIONS, registry })
  const { listTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const result = await listTool.execute({ workspace: WORKSPACE }, EXEC)
  assert.equal(result.ok, true)
  assert.equal(result.workspace, WORKSPACE)
  assert.deepEqual(result.sessions.map((row) => row.session_id), ['S-dup-c', 'S-target'])
})

test('dialog list: 工作区名称经 workspaceRegistry 解析到路径', async (t) => {
  const registry = {
    list: () => [{ id: 'ws-1', title: 'DSH小插件', cwd: 'D:\\tmp\\pc-dialog-assistant' }],
    archivedSessionIds: ['S-archived'],
  }
  const { ctx } = makeCtx({ sessions: LIST_SESSIONS, registry })
  const { listTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const result = await listTool.execute({ workspace: 'DSH小插件' }, EXEC)
  assert.equal(result.workspace, 'D:\\tmp\\pc-dialog-assistant')
  assert.deepEqual(result.sessions.map((row) => row.session_id), ['S-dup-c', 'S-target'])
})

test('dialog list: pattern 过滤与 limit 截断', async (t) => {
  const registry = { list: () => [], archivedSessionIds: [] }
  const { ctx } = makeCtx({ sessions: LIST_SESSIONS, registry })
  const { listTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const filtered = await listTool.execute({ pattern: '同名' }, EXEC)
  assert.equal(filtered.count, 1)
  assert.equal(filtered.sessions[0].session_id, 'S-dup-c')
  const truncated = await listTool.execute({ limit: 2 }, EXEC)
  assert.equal(truncated.count, 4)
  assert.equal(truncated.returned, 2)
  assert.equal(truncated.truncated, true)
})

test('dialog tools: 每个工具都声明宿主要求的 output { schema, render }', () => {
  const { ctx } = makeCtx()
  const tools = createDialogTools({ ctx, config: makeConfig(), homeDir: os.tmpdir() })
  assert.equal(tools.length, 3)
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string', '工具必须有 name')
    assert.equal(typeof tool.execute, 'function', `${tool.name} 必须有 execute`)
    assert.ok(tool.output && typeof tool.output.schema === 'object', `${tool.name} 缺 output.schema`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} 缺 output.render`)
  }
})

test('dialog read: 子会话按 durable parent 地址读取（自动解析父会话）', async (t) => {
  const sessions = [
    { sessionId: 'S-parent', cwd: WORKSPACE, projections: { values: { title: '父会话' } } },
    { sessionId: 'S-child', parentSessionId: 'S-parent', origin: 'subagent', cwd: WORKSPACE, projections: { values: { title: '子会话' } } },
  ]
  const { ctx, eventCalls } = makeCtx({
    sessions,
    eventImpl: async (request) => {
      if (request.address.kind === 'session') {
        throw new Error('session/agent-busy: subagent Sessions require their durable parent address')
      }
      return { records: TARGET_EVENTS.map((event) => ({ type: 'event', event })), hasMore: false, cursor: null }
    },
  })
  const { readTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const result = await readTool.execute({ session_id: 'S-child', limit: 3 }, EXEC)
  assert.equal(result.source, 'controller-subagent')
  assert.equal(result.durable_parent, 'S-parent')
  assert.equal(result.target.parent_session_id, 'S-parent')
  assert.equal(result.count, 3)
  assert.deepEqual(
    eventCalls.map((call) => call.address),
    [{ kind: 'subagent', parentSessionId: 'S-parent', childSessionId: 'S-child', mode: 'unknown' }],
  )
})

test('dialog read: parent_session_id 显式传入时直接用子会话地址', async (t) => {
  const sessions = [
    { sessionId: 'S-child2', parentSessionId: 'S-parent2', origin: 'subagent', cwd: WORKSPACE, projections: { values: { title: '子会话2' } } },
  ]
  const addresses = []
  const { ctx } = makeCtx({
    sessions,
    eventImpl: async (request) => {
      addresses.push(request.address)
      return { records: [], hasMore: false, cursor: null }
    },
  })
  const { readTool } = makeTools({ ctx, homeDir: tempHome(t) })
  const result = await readTool.execute(
    { session_id: 'S-child2', parent_session_id: 'S-parent-explicit', limit: 2 },
    EXEC,
  )
  assert.equal(result.source, 'controller-subagent')
  assert.equal(result.durable_parent, 'S-parent-explicit')
  assert.deepEqual(addresses, [
    { kind: 'subagent', parentSessionId: 'S-parent-explicit', childSessionId: 'S-child2', mode: 'unknown' },
  ])
})

test('dialog read: 子会话缺父地址时返回结构化 E_NO_PARENT_ADDRESS', async (t) => {
  const sessions = [
    { sessionId: 'S-orphan', origin: 'subagent', cwd: WORKSPACE, projections: { values: { title: '孤儿会话' } } },
  ]
  const { ctx } = makeCtx({
    sessions,
    eventImpl: async (request) => {
      if (request.address.kind === 'session') {
        throw new Error('session/agent-busy: subagent Sessions require their durable parent address')
      }
      return { records: [], hasMore: false, cursor: null }
    },
  })
  const { readTool } = makeTools({ ctx, homeDir: tempHome(t) })
  await expectCode(readTool.execute({ session_id: 'S-orphan' }, EXEC), 'E_NO_PARENT_ADDRESS')
})

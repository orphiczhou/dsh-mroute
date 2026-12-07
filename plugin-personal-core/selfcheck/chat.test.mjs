/**
 * 聊天半（P1.1）离线自检：会话恢复/新建、投递参数、事件归一与水位、缺服务降级。
 * 只造假 ctx 与假会话，不碰宿主、不联网、不写真实 DSH_HOME（全部落 os.tmpdir）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createChatSession } from '../lib/chat/session.js'
import { createTranscript, normalizeEvent } from '../lib/chat/events.js'
import { chatSessionFile } from '../lib/paths.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(...dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不影响结论。
    }
  }
}

function savedSession(home, id) {
  fs.mkdirSync(path.dirname(chatSessionFile(home)), { recursive: true })
  fs.writeFileSync(chatSessionFile(home), JSON.stringify({ session_id: id }), 'utf8')
}

function readSaved(home) {
  return JSON.parse(fs.readFileSync(chatSessionFile(home), 'utf8'))
}

function fakeCtx(services = {}) {
  const map = new Map(Object.entries(services))
  return {
    get(name) {
      return map.get(name)
    },
    logger: { warn() {}, error() {}, info() {} },
  }
}

function event(seq, type, data = {}) {
  return { seq, type, data }
}

function userEvent(seq, text, kind = 'user') {
  return event(seq, 'user/message', { source: { kind, surface: 'desktop' }, content: [{ type: 'text', text }] })
}

function assistantEvent(seq, text) {
  return event(seq, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
}

test('ensureSession 新建：standard 预设 + 工作区登记 + 原子写 chat-session.json', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  const created = []
  const workspaceCalls = []
  const sessionController = {
    async resolveAgent() {
      throw new Error('新建路径不应调用 resolveAgent')
    },
    async create(args) {
      created.push(args)
      return { sessionId: 'S-new' }
    },
    async prompt() {},
  }
  const ctx = fakeCtx({
    sessionController,
    workspaceController: {
      async create(input) {
        workspaceCalls.push(input)
        return { workspace: { workspaceId: 'W-1' } }
      },
    },
  })
  const chat = createChatSession(ctx, { config: { assistant_workspace: workspace }, homeDir: home })
  try {
    assert.equal(chatSessionFile(home), path.join(home, 'personal-core', 'chat-session.json'))
    assert.equal(chat.status().session_id, null)
    assert.equal(await chat.ensureSession(), 'S-new')
    assert.equal(chat.status().session_id, 'S-new')
    assert.deepEqual(workspaceCalls, [{ path: workspace }])
    assert.deepEqual(created, [{ workspaceId: 'W-1', agentPreset: 'standard' }])
    const saved = readSaved(home)
    assert.equal(saved.session_id, 'S-new')
    assert.equal(typeof saved.created_at, 'string')
    // 幂等：已持有 session_id 不再新建。
    assert.equal(await chat.ensureSession(), 'S-new')
    assert.equal(created.length, 1)
  } finally {
    cleanup(home, workspace)
  }
})

test('已有 session_id 优先 resolveAgent 恢复，不新建会话', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  savedSession(home, 'S-old')
  const resolved = []
  const sessionController = {
    async resolveAgent(id) {
      resolved.push(id)
      return { agent: { id } }
    },
    async create() {
      throw new Error('恢复成功时不应新建')
    },
    async prompt() {},
  }
  const chat = createChatSession(fakeCtx({ sessionController }), {
    config: { assistant_workspace: workspace },
    homeDir: home,
  })
  try {
    assert.equal(await chat.ensureSession(), 'S-old')
    assert.deepEqual(resolved, ['S-old'])
  } finally {
    cleanup(home, workspace)
  }
})

test('恢复失败时新建会话并改写 chat-session.json', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  savedSession(home, 'S-gone')
  const created = []
  const sessionController = {
    async resolveAgent() {
      return { error: new Error('not found') }
    },
    async create(args) {
      created.push(args)
      return { sessionId: 'S-fresh' }
    },
    async prompt() {},
  }
  const ctx = fakeCtx({
    sessionController,
    workspaceController: { async create() { return { workspace: { workspaceId: 'W-2' } } } },
  })
  const chat = createChatSession(ctx, { config: { assistant_workspace: workspace }, homeDir: home })
  try {
    assert.equal(await chat.ensureSession(), 'S-fresh')
    assert.equal(created.length, 1)
    assert.equal(readSaved(home).session_id, 'S-fresh')
  } finally {
    cleanup(home, workspace)
  }
})

test('send 只投递：prompt 参数形状正确，空消息与超长消息被拒', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  savedSession(home, 'S-live')
  const prompts = []
  const sessionController = {
    async resolveAgent() {
      return { agent: {} }
    },
    async create() {
      throw new Error('已有会话时不应新建')
    },
    async prompt(options, signal) {
      prompts.push({ options, signal })
    },
  }
  const chat = createChatSession(fakeCtx({ sessionController }), {
    config: { assistant_workspace: workspace },
    homeDir: home,
  })
  try {
    const sent = await chat.send('  你好 参谋长  ')
    assert.equal(sent.sessionId, 'S-live')
    assert.equal(prompts.length, 1)
    const { options, signal } = prompts[0]
    assert.equal(options.sessionId, 'S-live')
    assert.equal(options.mode, 'queue')
    assert.deepEqual(options.content, [{ type: 'text', text: '你好 参谋长' }])
    assert.equal(typeof options.requestId, 'string')
    assert.ok(options.requestId.length >= 8)
    assert.ok(signal instanceof AbortSignal)
    assert.equal(chat.status().running, true)

    await assert.rejects(() => chat.send('   '), /消息不能为空/)
    await assert.rejects(() => chat.send('字'.repeat(8001)), /消息过长/)
    assert.equal(prompts.length, 1)
  } finally {
    cleanup(home, workspace)
  }
})

test('事件归一：用户/助手气泡、工具卡合并、turn 起止、非用户来源忽略', () => {
  const transcript = createTranscript()
  const result = transcript.ingest([
    userEvent(1, '早上好'),
    userEvent(2, '子会话已完成任务', 'subagent'),
    assistantEvent(3, '我在。'),
    event(4, 'assistant/message', {
      message: {
        content: [
          { type: 'text', text: '先说结论。' },
          { type: 'tool-call', name: 'x' },
          { type: 'text', text: '然后细节。' },
        ],
      },
    }),
    event(5, 'tool/call', { id: 'c1', name: 'assistant_brief', arguments: '{}' }),
    event(6, 'turn/start', {}),
    event(7, 'tool/result', { id: 'c1', message: { content: [{ type: 'text', text: '三件事' }] } }),
    event(8, 'session/title', { title: '标题' }),
    event(9, 'turn/end', { reason: { kind: 'completed' } }),
  ])
  const snapshot = transcript.snapshot()
  assert.equal(result.added, 5)
  assert.equal(result.skipped, 2)
  assert.deepEqual(snapshot.messages.map((message) => message.role), ['user', 'assistant', 'assistant', 'tool'])
  assert.equal(snapshot.messages[0].text, '早上好')
  assert.equal(snapshot.messages[1].text, '我在。')
  assert.equal(snapshot.messages[2].text, '先说结论。\n然后细节。')
  assert.equal(snapshot.messages[3].name, 'assistant_brief')
  assert.equal(snapshot.messages[3].call_id, 'c1')
  assert.equal(snapshot.messages[3].status, 'ok')
  assert.equal(snapshot.messages[3].text, '三件事')
  assert.equal(transcript.watermark, 9)
  assert.equal(snapshot.running, false)
})

test('工具失败结果合并为 error，并带错误文本', () => {
  const transcript = createTranscript()
  transcript.ingest([
    event(1, 'tool/call', { id: 'c9', name: 'assistant_run' }),
    event(2, 'tool/result', { id: 'c9', message: { isError: true, content: [] }, error: { name: 'E_TOOL', code: 'denied' } }),
  ])
  const messages = transcript.snapshot().messages
  assert.equal(messages.length, 1)
  assert.equal(messages[0].status, 'error')
  assert.equal(messages[0].text, 'E_TOOL: denied')
})

test('normalizeEvent 纯函数：字符串内容、空内容、非对象事件', () => {
  assert.equal(normalizeEvent(event(1, 'assistant/message', { message: { content: '纯文本' } })).message.text, '纯文本')
  assert.equal(normalizeEvent(event(2, 'user/message', { content: '无 source' })).message.text, '无 source')
  assert.equal(normalizeEvent(event(3, 'user/message', { source: { kind: 'subagent' }, content: 'x' })), null)
  assert.equal(normalizeEvent(event(4, 'assistant/message', { message: { content: [] } })), null)
  assert.equal(normalizeEvent(event(5, 'user/message', { content: [{ type: 'text', text: '   ' }] })), null)
  assert.equal(normalizeEvent({ type: 'user/message', data: {} }), null)
})

test('watermark 只消费新事件；reset 后重放历史', () => {
  const transcript = createTranscript()
  const log = [userEvent(1, 'a'), assistantEvent(2, 'b')]
  assert.equal(transcript.ingest(log).added, 2)
  assert.equal(transcript.ingest(log).added, 0, '同一批事件不得重复成气泡')
  log.push(userEvent(3, 'c'))
  assert.equal(transcript.ingest(log).added, 1)
  assert.equal(transcript.snapshot().messages.length, 3)

  transcript.reset('S-next')
  assert.equal(transcript.watermark, 0)
  assert.equal(transcript.snapshot().session_id, 'S-next')
  assert.deepEqual(transcript.snapshot().messages, [])
  assert.equal(transcript.ingest(log).added, 3)
  assert.equal(transcript.snapshot().messages.length, 3)
})

test('消息上限只保留最近 N 条', () => {
  const transcript = createTranscript({ maxMessages: 2 })
  transcript.ingest([userEvent(1, '1'), userEvent(2, '2'), userEvent(3, '3')])
  assert.deepEqual(transcript.snapshot().messages.map((message) => message.text), ['2', '3'])
})

test('缺少 sessionController：中文错误、不崩、不落盘', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  const chat = createChatSession(fakeCtx(), { config: { assistant_workspace: workspace }, homeDir: home })
  try {
    const status = chat.status()
    assert.equal(status.session_id, null)
    assert.equal(status.online, false)
    assert.equal(status.running, false)
    assert.match(status.error, /sessionController/)

    await assert.rejects(() => chat.send('你好'), /宿主缺少 sessionController 服务/)
    await assert.rejects(() => chat.ensureSession(), /宿主缺少 sessionController 服务/)

    const polled = await chat.poll()
    assert.equal(polled.session_id, null)
    assert.equal(polled.online, false)
    assert.deepEqual(polled.messages, [])
    assert.match(polled.error, /sessionController/)

    assert.equal(fs.existsSync(chatSessionFile(home)), false)
  } finally {
    cleanup(home, workspace)
  }
})

test('workspaceController 缺席时回退 workspaceRegistry.create + resolveByPath', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  const registryCalls = []
  const sessionController = {
    async resolveAgent() {
      return { error: new Error('none') }
    },
    async create(args) {
      return { sessionId: 'S-reg', args }
    },
    async prompt() {},
  }
  const registry = {
    async create(dir, title) {
      registryCalls.push(['create', dir, title])
    },
    async resolveByPath(dir) {
      registryCalls.push(['resolveByPath', dir])
      return { id: 'W-reg' }
    },
  }
  const chat = createChatSession(fakeCtx({ sessionController, workspaceRegistry: registry }), {
    config: { assistant_workspace: workspace },
    homeDir: home,
  })
  try {
    assert.equal(await chat.ensureSession(), 'S-reg')
    assert.deepEqual(registryCalls[0], ['create', workspace, '参谋长工作区'])
    assert.deepEqual(registryCalls[1], ['resolveByPath', workspace])
  } finally {
    cleanup(home, workspace)
  }
})

test('poll 反映在线/运行态，且二次 poll 不重复气泡', async () => {
  const home = tempDir('pc-chat-home-')
  const workspace = tempDir('pc-chat-ws-')
  savedSession(home, 'S-live')
  const events = [userEvent(1, '你好'), event(2, 'turn/start', {})]
  const sessions = {
    get(id) {
      return id === 'S-live' ? { snapshotEvents: () => events } : undefined
    },
  }
  const sessionController = {
    async resolveAgent() {
      return { agent: {} }
    },
    async create() {
      throw new Error('已有会话时不应新建')
    },
    async prompt() {},
  }
  const chat = createChatSession(fakeCtx({ sessionController, sessions }), {
    config: { assistant_workspace: workspace },
    homeDir: home,
  })
  try {
    assert.equal(await chat.ensureSession(), 'S-live')
    const first = await chat.poll()
    assert.equal(first.session_id, 'S-live')
    assert.equal(first.online, true)
    assert.equal(first.running, true)
    assert.equal(first.messages.length, 1)
    assert.equal(first.messages[0].text, '你好')

    const second = await chat.poll()
    assert.equal(second.messages.length, 1)

    events.push(event(3, 'turn/end', { reason: { kind: 'completed' } }))
    const third = await chat.poll()
    assert.equal(third.running, false)
    assert.equal(third.messages.length, 1)
  } finally {
    cleanup(home, workspace)
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createContinueTool } from '../lib/tools/run.js'

function makeProject(overrides = {}) {
  return {
    id: 'p_demo',
    title: '演示项目',
    path: 'D:/demo-project',
    goal: '',
    next: '',
    last_session_id: 'child-session-1',
    last_child_name: 'kid',
    ...overrides,
  }
}

function makeTool({ sendMessage, agents }) {
  const project = makeProject()
  const updates = []
  const ctx = {
    subagents: { sendMessage },
    get(name) {
      return name === 'agents' ? agents : undefined
    },
  }
  const projects = {
    get: () => project,
    active: () => project,
    update(id, patch) {
      updates.push({ id, patch })
    },
  }
  return { tool: createContinueTool({ ctx, config: {}, projects }), updates }
}

const caller = { id: 'caller-session' }
const exec = { agent: caller }

function unauthorizedError() {
  return Object.assign(new Error('subagent membership in the active tree could not be verified'), {
    code: 'UNAUTHORIZED',
  })
}

test('continue: 同树 sendMessage 成功时不触发恢复', async () => {
  let resumeCalled = false
  const sent = []
  const { tool, updates } = makeTool({
    sendMessage: async (agent, targetId, content, options) => {
      sent.push({ agent, targetId, content, options })
      return 'msg-1'
    },
    agents: {
      async resume() {
        resumeCalled = true
        return { agent: { followup() {} } }
      },
      get() {
        throw new Error('同树成功时不应调用 agents.get')
      },
    },
  })
  const text = await tool.execute({ message: '继续推进' }, exec)
  assert.match(text, /已发送给子会话 kid/)
  assert.match(text, /messageId=msg-1/)
  assert.equal(resumeCalled, false, '同树成功不触发 resume')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].targetId, 'child-session-1')
  assert.equal(sent[0].content[0].text, '继续推进')
  assert.equal(updates.length, 1)
})

test('continue: UNAUTHORIZED 后 resume + followup 降级成功', async () => {
  const delivered = []
  let resumeOptions
  const { tool, updates } = makeTool({
    sendMessage: async () => {
      throw unauthorizedError()
    },
    agents: {
      async resume(options) {
        resumeOptions = options
        return {
          agent: {
            followup(message) {
              delivered.push(message)
            },
          },
        }
      },
      get() {
        throw new Error('resume 成功后不应调用 agents.get')
      },
    },
  })
  const text = await tool.execute({ message: '跨会话继续' }, exec)
  assert.match(text, /已通过恢复会话继续（跨参谋长会话）/)
  assert.match(text, /mode=followup/)
  assert.equal(resumeOptions.resumeSessionId, 'child-session-1')
  assert.equal(delivered.length, 1)
  const message = delivered[0]
  assert.equal(message.role, 'user')
  assert.equal(message.content[0].type, 'text')
  assert.equal(message.content[0].text, '跨会话继续')
  assert.deepEqual(message.source, { kind: 'user' })
  assert.match(message.id, /^[0-9a-f-]{36}$/i)
  assert.equal(updates.length, 1)
})

test('continue: resume 失败且无活会话时报中文“无法继续”', async () => {
  const { tool, updates } = makeTool({
    sendMessage: async () => {
      throw unauthorizedError()
    },
    agents: {
      async resume() {
        throw new Error('cannot resume: session persistence is not configured')
      },
      get() {
        return undefined
      },
    },
  })
  await assert.rejects(tool.execute({ message: '继续' }, exec), /无法继续该子会话/)
  assert.equal(updates.length, 0)
})

test('continue: resume 不可用时通过 get 取活 Agent 并 steer 投递', async () => {
  const delivered = []
  const live = {
    steer(message) {
      delivered.push(message)
    },
  }
  const { tool } = makeTool({
    sendMessage: async () => {
      throw unauthorizedError()
    },
    agents: {
      async resume() {
        throw new Error('agent already live in another tree')
      },
      get(id) {
        assert.equal(id, 'child-session-1')
        return live
      },
    },
  })
  const text = await tool.execute({ message: '接着干' }, exec)
  assert.match(text, /已通过恢复会话继续（跨参谋长会话）/)
  assert.match(text, /mode=steer/)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].content[0].text, '接着干')
})

test('continue: 非跨树错误直接转译中文且不触发恢复', async () => {
  let resumeCalled = false
  const notFound = Object.assign(new Error('target not found'), { code: 'AGENT_NOT_FOUND' })
  const { tool } = makeTool({
    sendMessage: async () => {
      throw notFound
    },
    agents: {
      async resume() {
        resumeCalled = true
        return { agent: { followup() {} } }
      },
      get() {
        return undefined
      },
    },
  })
  await assert.rejects(tool.execute({ message: '继续' }, exec), /无法继续该子会话/)
  assert.equal(resumeCalled, false, '非授权错误不走恢复降级')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createDispatchTool,
  validateDispatchArgs,
  readDispatchConfig,
  DispatchError,
} from '../lib/tools/dispatch.js'

const AGENT = { session: { header: { cwd: 'D:\\tmp' } } }

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-dispatch-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeCtx(calls, { startError } = {}) {
  return {
    subagents: {
      async startActivation(spec) {
        if (startError) throw startError
        calls.push(spec)
        return {
          name: spec.name,
          childId: 'child-1',
          result: Promise.resolve('done'),
          dispose() {},
        }
      },
    },
  }
}

function makeConfig(dir, dispatch = {}) {
  return {
    assistant_workspace: dir,
    dispatch: {
      enabled: true,
      default_provider: '',
      default_model: '',
      default_reasoning_effort: 'high',
      allowed_models: [],
      max_depth: 2,
      timeout_sec: 900,
      allow_cwd_roots: [],
      require_description: false,
      ...dispatch,
    },
  }
}

function expectCode(promise, code) {
  return assert.rejects(promise, (error) => {
    assert.ok(error instanceof DispatchError || error?.code === code, `期望 ${code}，实际 ${error?.code || error}`)
    assert.equal(error.code, code)
    return true
  })
}

test('dispatch: provider/model 必须成对', async () => {
  assert.throws(() => validateDispatchArgs({ prompt: 'x', provider: 'p' }), (e) => e.code === 'E_PARAM')
  assert.throws(() => validateDispatchArgs({ prompt: 'x', model: 'm' }), (e) => e.code === 'E_PARAM')
  const ok = validateDispatchArgs({ prompt: 'x', provider: 'p', model: 'm' })
  assert.equal(ok.provider, 'p')
  assert.equal(ok.model, 'm')
})

test('dispatch: reasoning_effort 只接受 off|low|high|max', async () => {
  assert.throws(
    () => validateDispatchArgs({ prompt: 'x', provider: 'p', model: 'm', reasoning_effort: 'ultra' }),
    (e) => e.code === 'E_PARAM' && /off\|low\|high\|max/.test(e.message),
  )
  for (const effort of ['off', 'low', 'high', 'max']) {
    assert.equal(
      validateDispatchArgs({ prompt: 'x', provider: 'p', model: 'm', reasoning_effort: effort }).reasoningEffort,
      effort,
    )
  }
})

test('dispatch: allowed_models 非空时拒绝白名单外路由', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({
    ctx: makeCtx(calls),
    config: makeConfig(dir, { allowed_models: ['allowed/model'] }),
    projects: null,
  })
  await expectCode(
    tool.execute({ prompt: 'x', provider: 'other', model: 'model' }, { agent: AGENT }),
    'E_ROUTE_DENIED',
  )
  assert.equal(calls.length, 0)
  await tool.execute({ prompt: 'x', provider: 'allowed', model: 'model' }, { agent: AGENT })
  assert.equal(calls.length, 1)
})

test('dispatch: cwd 不存在返回 E_CWD', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({
    ctx: makeCtx([]),
    config: makeConfig(dir),
    projects: null,
  })
  await expectCode(
    tool.execute({ prompt: 'x', cwd: path.join(dir, 'missing-dir') }, { agent: AGENT }),
    'E_CWD',
  )
})

test('dispatch: cwd 越出允许根返回 E_CWD', async (t) => {
  const dir = tempDir(t)
  const outside = tempDir(t)
  const tool = createDispatchTool({
    ctx: makeCtx([]),
    config: makeConfig(dir, { allow_cwd_roots: [dir] }),
    projects: null,
  })
  await expectCode(
    tool.execute({ prompt: 'x', cwd: outside }, { agent: AGENT }),
    'E_CWD',
  )
})

test('dispatch: 禁用时返回 E_DISABLED 且不启动子会话', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({
    ctx: makeCtx(calls),
    config: makeConfig(dir, { enabled: false }),
    projects: null,
  })
  await expectCode(tool.execute({ prompt: 'x' }, { agent: AGENT }), 'E_DISABLED')
  assert.equal(calls.length, 0)
})

test('dispatch: 不传路由时继承父会话（不发送 agentOptions）', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({
    ctx: makeCtx(calls),
    config: makeConfig(dir),
    projects: null,
  })
  const result = await tool.execute({ prompt: 'x', description: '打杂' }, { agent: AGENT })
  assert.equal(result.ok, true)
  assert.equal(result.route, null)
  assert.equal(calls.length, 1)
  assert.equal('agentOptions' in calls[0], false)
  assert.equal(calls[0].agentPreset, 'chief')
})

test('dispatch: 显式路由使用配置默认思考等级并透传 agentOptions', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({
    ctx: makeCtx(calls),
    config: makeConfig(dir, { default_reasoning_effort: 'max' }),
    projects: null,
  })
  const result = await tool.execute(
    { prompt: 'x', provider: 'deepseek-official', model: 'deepseek-flash' },
    { agent: AGENT },
  )
  assert.deepEqual(result.route, {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    effort: 'max',
  })
  assert.deepEqual(calls[0].agentOptions, {
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'max',
  })
})

test('dispatch: 超长 prompt 返回 E_PARAM', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({ ctx: makeCtx([]), config: makeConfig(dir), projects: null })
  await expectCode(tool.execute({ prompt: 'x'.repeat(20001) }, { agent: AGENT }), 'E_PARAM')
})

test('dispatch: max_depth 超过 3 返回 E_PARAM', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({ ctx: makeCtx([]), config: makeConfig(dir), projects: null })
  await expectCode(tool.execute({ prompt: 'x', max_depth: 4 }, { agent: AGENT }), 'E_PARAM')
  const calls = []
  const okTool = createDispatchTool({ ctx: makeCtx(calls), config: makeConfig(dir), projects: null })
  await okTool.execute({ prompt: 'x', max_depth: 3 }, { agent: AGENT })
  assert.equal(calls[0].maxDepth, 3)
})

test('dispatch: output_schema 根不是 object 时拒绝', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({ ctx: makeCtx([]), config: makeConfig(dir), projects: null })
  await expectCode(
    tool.execute({ prompt: 'x', output_schema: { type: 'array', items: { type: 'string' } } }, { agent: AGENT }),
    'E_PARAM',
  )
  await expectCode(
    tool.execute({ prompt: 'x', output_schema: [] }, { agent: AGENT }),
    'E_PARAM',
  )
})

test('dispatch: startActivation 调用参数形状正确', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({ ctx: makeCtx(calls), config: makeConfig(dir), projects: null })
  const outputSchema = { type: 'object', properties: { summary: { type: 'string' } } }
  const result = await tool.execute(
    {
      prompt: '  做一件事  ',
      description: '调研',
      name: 'scout-1',
      provider: 'p',
      model: 'm',
      reasoning_effort: 'low',
      cwd: dir,
      output_schema: outputSchema,
      max_depth: 2,
      timeout_sec: 600,
    },
    { agent: AGENT },
  )
  assert.equal(result.ok, true)
  assert.equal(result.child, 'scout-1')
  assert.equal(result.cwd, fs.realpathSync.native(dir))
  assert.match(result.note, /权限上限/)
  const spec = calls[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.label, '调研')
  assert.equal(spec.name, 'scout-1')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '  做一件事  ' }])
  assert.equal(spec.parent, AGENT)
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.cwd, fs.realpathSync.native(dir))
  assert.equal(spec.agentPreset, 'chief')
  assert.deepEqual(spec.agentOptions, { provider: 'p', model: 'm', reasoningEffort: 'low' })
  assert.deepEqual(spec.outputSchema, outputSchema)
  assert.equal(spec.maxDepth, 2)
})

test('dispatch: name 按任务书字符集接受数字开头', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const tool = createDispatchTool({ ctx: makeCtx(calls), config: makeConfig(dir), projects: null })
  const result = await tool.execute({ prompt: 'x', name: '9-scout' }, { agent: AGENT })
  assert.equal(result.ok, true)
  assert.equal(result.child, '9-scout')
  assert.equal(calls[0].name, '9-scout')
})

test('dispatch: require_description=true 时缺 description 返回 E_PARAM', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({
    ctx: makeCtx([]),
    config: makeConfig(dir, { require_description: true }),
    projects: null,
  })
  await expectCode(tool.execute({ prompt: 'x' }, { agent: AGENT }), 'E_PARAM')
})

test('dispatch: 配置默认 provider/model 兜底，且只配一半时不生效', async (t) => {
  const dir = tempDir(t)
  const calls = []
  const full = createDispatchTool({
    ctx: makeCtx(calls),
    config: makeConfig(dir, { default_provider: 'p', default_model: 'm' }),
    projects: null,
  })
  const result = await full.execute({ prompt: 'x' }, { agent: AGENT })
  assert.deepEqual(result.route, { provider: 'p', model: 'm', effort: 'high' })
  assert.deepEqual(calls[0].agentOptions, { provider: 'p', model: 'm', reasoningEffort: 'high' })

  const partialCalls = []
  const partial = createDispatchTool({
    ctx: makeCtx(partialCalls),
    config: makeConfig(dir, { default_provider: 'p', default_model: '' }),
    projects: null,
  })
  await partial.execute({ prompt: 'x' }, { agent: AGENT })
  assert.equal('agentOptions' in partialCalls[0], false)
})

test('dispatch: 启动失败映射为 E_START', async (t) => {
  const dir = tempDir(t)
  const tool = createDispatchTool({
    ctx: makeCtx([], { startError: Object.assign(new Error('activation limit'), { code: 'ACTIVATION_LIMIT_REACHED' }) }),
    config: makeConfig(dir),
    projects: null,
  })
  await expectCode(tool.execute({ prompt: 'x' }, { agent: AGENT }), 'E_START')
})

test('dispatch: readDispatchConfig 对非法配置值回退默认', () => {
  const cfg = readDispatchConfig({
    dispatch: {
      enabled: 'yes',
      default_reasoning_effort: 'ultra',
      max_depth: 9,
      timeout_sec: 1,
      allowed_models: [' a/b ', '', 3],
      allow_cwd_roots: [' D:\\x '],
    },
  })
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.default_reasoning_effort, 'high')
  assert.equal(cfg.max_depth, 2)
  assert.equal(cfg.timeout_sec, 900)
  assert.deepEqual(cfg.allowed_models, ['a/b'])
  assert.deepEqual(cfg.allow_cwd_roots, ['D:\\x'])
})

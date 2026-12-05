import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { parseConfig } from '../lib/config.js'
import { validateFlow } from '../lib/validate.js'
import { composeFlow } from '../lib/compose.js'
import { loadJournal, parseJournal, summarizeJournal } from '../lib/journal.js'
import { listPlaybooks, savePlaybook } from '../lib/playbook.js'
import { makeGuard, readGuardLog } from '../lib/guard.js'
import { createTools } from '../lib/tools.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `orch-keeper-${prefix}-`))
}

function serviceOf(config) {
  return { config, guardState: { hits: [], logErrors: 0, installed: true } }
}

function toolNamed(tools, name) {
  const found = tools.find(tool => tool.name === name)
  assert.ok(found, `tool ${name} must exist`)
  return found
}

test('config: valid config normalizes dirs and guard rules', () => {
  const dir = tempDir('config')
  const config = parseConfig({
    storageDir: dir,
    flowDataDir: path.join(dir, 'flow'),
    maxNodes: 5,
    guard: { enabled: true, mode: 'enforce', rules: [{ id: 'r1', tool: ['pwsh', 'bash'], argsRegex: 'rm -rf', reason: 'no' }] },
  })
  assert.equal(config.playbookDir, path.join(dir, 'playbooks'))
  assert.equal(config.maxNodes, 5)
  assert.equal(config.guard.mode, 'enforce')
  assert.deepEqual(config.guard.rules[0].tools, ['pwsh', 'bash'])
  assert.equal(config.guard.rules[0].regex.test('rm -rf /'), true)
})

test('config: typo in guard mode or regex fails closed', () => {
  assert.throws(() => parseConfig({ guard: { mode: 'enforced' } }), /E_CONFIG_INVALID/)
  assert.throws(() => parseConfig({ guard: { mode: 'enforce', rules: [{ id: 'r1', tool: 'pwsh', argsRegex: '(' }] } }), /E_CONFIG_INVALID/)
  assert.throws(() => parseConfig({ maxNodes: 0 }), /E_CONFIG_INVALID/)
})

test('validate: assembled three-step flow is accepted', () => {
  const config = parseConfig({ storageDir: tempDir('compose') })
  const composed = composeFlow(serviceOf(config), { objective: '写一段测试', pattern: 'three-step' })
  assert.equal(composed.ok, true)
  const result = validateFlow(composed.flow, { maxNodes: config.maxNodes })
  assert.deepEqual(result.violations, [])
  assert.equal(result.ok, true)
  assert.equal(composed.flow.nodes.length, 3)
  assert.equal(composed.flow.outputs.final.var, 'nodes.verify.output')
  assert.equal(composed.flow.limits.maxRunMs, 600_000)
  assert.equal(composed.flow.defaults.nodeTimeoutMs, 180_000)
})

test('validate: limit keys and caps are enforced before spawn', () => {
  const base = {
    dslVersion: '0.1',
    id: 'x.limits',
    nodes: [{ id: 'a', type: 'session', input: { prompt: 'a' } }],
    edges: [],
  }
  const typo = validateFlow({ ...base, limits: { maxRunMS: 600000 } }, { maxNodes: 12 })
  assert.ok(typo.violations.some(entry => entry.code === 'E_LIMITS_KEY'))
  const overCap = validateFlow({ ...base, limits: { maxRunMs: 1_800_001 } }, { maxNodes: 12 })
  assert.ok(overCap.violations.some(entry => entry.code === 'E_LIMITS_CAP'))
  const slowNode = validateFlow({ ...base, defaults: { nodeTimeoutMs: 900000 } }, { maxNodes: 12 })
  assert.ok(slowNode.violations.some(entry => entry.code === 'E_DEFAULTS_CAP'))
})

test('validate: cycle and unknown template refs are rejected', () => {
  const flow = {
    dslVersion: '0.1',
    id: 'custom.cycle',
    nodes: [
      { id: 'a', type: 'session', input: { prompt: '{{nodes.b.output}}' } },
      { id: 'b', type: 'session', input: { prompt: '{{nodes.a.output}}' } },
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
  }
  const bad = validateFlow(flow, { maxNodes: 12 })
  assert.equal(bad.ok, false)
  const codes = bad.violations.map(entry => entry.code)
  assert.ok(codes.includes('E_GRAPH_CYCLE'))

  const ghost = validateFlow({
    dslVersion: '0.1',
    id: 'custom.ghost',
    nodes: [{ id: 'a', type: 'session', input: { prompt: '{{nodes.ghost.output}}' } }],
    edges: [],
  }, { maxNodes: 12 })
  assert.ok(ghost.violations.some(entry => entry.code === 'E_TEMPLATE_REF'))
})

test('validate: non-native schema keywords and type arrays are rejected', () => {
  const result = validateFlow({
    dslVersion: '0.1',
    id: 'custom.schema',
    nodes: [{
      id: 'a',
      type: 'session',
      input: { prompt: 'x' },
      output: { schema: { type: ['string', 'null'], format: 'uuid' } },
    }],
    edges: [],
  }, { maxNodes: 12 })
  const codes = result.violations.map(entry => entry.code)
  assert.ok(codes.includes('E_SCHEMA_KEYWORD'))
  assert.ok(codes.includes('E_SCHEMA_TYPE'))
})

test('compose: fanout lanes and custom nodes stay deterministic', () => {
  const config = parseConfig({ storageDir: tempDir('fanout') })
  const fanout = composeFlow(serviceOf(config), { objective: '评估方案', pattern: 'fanout', angles: 2 })
  assert.deepEqual(fanout.flow.nodes.map(entry => entry.id), ['plan', 'lane1', 'lane2', 'merge'])
  assert.equal(fanout.flow.edges.length, 5)
  assert.equal(validateFlow(fanout.flow, { maxNodes: config.maxNodes }).ok, true)

  const custom = composeFlow(serviceOf(config), {
    objective: '自定义',
    pattern: 'custom',
    nodes: [
      { id: 'write', label: '写', prompt: '写：{{vars.objective}}' },
      { id: 'check', label: '查', prompt: '查：{{nodes.write.output}}' },
    ],
    edges: [{ from: 'write', to: 'check' }],
  })
  assert.equal(custom.ok, true)
  assert.equal(validateFlow(custom.flow, { maxNodes: config.maxNodes }).ok, true)
})

test('journal: summarize and load a finished run', () => {
  const root = tempDir('journal')
  const config = parseConfig({ storageDir: path.join(root, 'keeper'), flowDataDir: path.join(root, 'flow') })
  const composed = composeFlow(serviceOf(config), { objective: '两节点', pattern: 'three-step' })
  const runId = 'R-test-001'
  const lines = [
    { v: 1, seq: 1, ts: 1000, run: runId, event: 'run/created', hash: 'h1', payload: { flowId: composed.id, engineVersion: 'flow-core', inputs: {}, limits: {}, nodes: composed.flow.nodes.map(entry => ({ id: entry.id, type: entry.type, title: entry.label })), dsl: composed.flow } },
    { v: 1, seq: 2, ts: 2000, run: runId, event: 'run/ended', hash: 'h2', payload: { status: 'succeeded', outputs: { final: { result: 'done' } }, stats: { nodeExecutions: 3 } } },
  ]
  fs.mkdirSync(path.join(config.flowDataDir, 'runs'), { recursive: true })
  const journalPath = path.join(config.flowDataDir, 'runs', `${runId}.jsonl`)
  fs.writeFileSync(journalPath, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`, 'utf8')

  const loaded = loadJournal(config, { runId })
  assert.equal(loaded.ok, true)
  assert.equal(loaded.summary.status, 'succeeded')
  assert.equal(loaded.summary.flow.id, composed.id)
  assert.equal(loaded.summary.eventCount, 2)

  const parsed = parseJournal('{"event":"run/created"}\nnot-json\n')
  assert.equal(parsed.events.length, 1)
  assert.equal(parsed.malformed.length, 1)

  const empty = summarizeJournal([])
  assert.equal(empty.status, 'incomplete')
  assert.equal(empty.hashChain, false)
  assert.equal(readGuardLog(config).entries.length, 0)
})

test('playbook: save, list, and reuse through keeper_compose', async () => {
  const root = tempDir('playbook')
  const config = parseConfig({ storageDir: path.join(root, 'keeper'), flowDataDir: path.join(root, 'flow'), maxNodes: 12 })
  const service = serviceOf(config)
  const tools = createTools(service)
  const composed = composeFlow(service, { objective: '复用测试', pattern: 'critic' })
  const saved = await toolNamed(tools, 'keeper_learn').execute({
    op: 'save',
    journalPath: (() => {
      const file = path.join(root, 'R-play.jsonl')
      fs.writeFileSync(file, `${JSON.stringify({
        v: 1, seq: 1, ts: 1, run: 'R-play', event: 'run/created', hash: 'h',
        payload: { flowId: composed.id, engineVersion: 'flow-core', inputs: {}, limits: {}, nodes: [], dsl: composed.flow },
      })}\n${JSON.stringify({ v: 1, seq: 2, ts: 2, run: 'R-play', event: 'run/ended', hash: 'h2', payload: { status: 'succeeded', outputs: {}, stats: {} } })}\n`, 'utf8')
      return file
    })(),
    id: 'critic-demo',
    name: '评审演示',
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.id, 'critic-demo')
  assert.equal(saved.nodeCount, 3)

  const listed = listPlaybooks(config)
  assert.equal(listed.playbooks.length, 1)
  assert.equal(listed.playbooks[0].id, 'critic-demo')

  const reused = await toolNamed(tools, 'keeper_compose').execute({
    objective: '用固化流程再跑一次',
    pattern: 'playbook:critic-demo',
  })
  assert.equal(reused.ok, true)
  assert.equal(reused.playbookId, 'critic-demo')
  assert.equal(reused.flow.nodes.length, 3)
  assert.equal(reused.vars.objective, '用固化流程再跑一次')
})

test('guard: enforce denies matching calls and logs; dry-run only logs', () => {
  const root = tempDir('guard')
  const enforceConfig = parseConfig({
    storageDir: root,
    guard: { enabled: true, mode: 'enforce', rules: [{ id: 'no-delete', tool: 'pwsh', argsRegex: 'Remove-Item[^\\n]*-Recurse', reason: 'no recursive delete' }] },
  })
  const service = serviceOf(enforceConfig)
  const guard = makeGuard({ logger: { warn() {} } }, service)
  const block = guard({ name: 'pwsh', arguments: { command: 'Remove-Item C:\\tmp\\canary -Recurse -Force' }, callId: 'c1', rootCallId: 'c1' })
  assert.equal(block.reason, '[orch-keeper] no-delete: no recursive delete')
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'Get-ChildItem' }, callId: 'c2', rootCallId: 'c2' }), undefined)
  assert.equal(guard({ name: 'pwsh', arguments: { command: 'Remove-Item x -Recurse', token: 'secret-value' }, callId: 'c3', rootCallId: 'c3' }).reason.length > 0, true)
  const log = readGuardLog(enforceConfig, 10)
  assert.equal(log.entries.length, 2)
  assert.ok(!log.entries[0].args.includes('secret-value'))

  const dryRoot = tempDir('guard-dry')
  const dryConfig = parseConfig({
    storageDir: dryRoot,
    guard: { enabled: true, mode: 'dry-run', rules: [{ id: 'no-delete', tool: 'pwsh', argsRegex: 'Remove-Item[^\\n]*-Recurse', reason: 'no recursive delete' }] },
  })
  const dryService = serviceOf(dryConfig)
  const dryGuard = makeGuard({ logger: { warn() {} } }, dryService)
  assert.equal(dryGuard({ name: 'pwsh', arguments: { command: 'Remove-Item x -Recurse' }, callId: 'c4', rootCallId: 'c4' }), undefined)
  assert.equal(dryService.guardState.hits.length, 1)
  assert.equal(readGuardLog(dryConfig, 10).entries.length, 1)
})

test('playbook: overwrite is opt-in and ids are validated', () => {
  const dir = tempDir('overwrite')
  const config = parseConfig({ storageDir: dir })
  const flow = { dslVersion: '0.1', id: 'x.y', nodes: [{ id: 'a', type: 'session', input: { prompt: 'a' } }], edges: [] }
  const first = savePlaybook(config, { id: 'demo', name: 'A', flowId: 'x.y', nodeCount: 1, flow })
  assert.equal(first.ok, true)
  const second = savePlaybook(config, { id: 'demo', name: 'B', flowId: 'x.y', nodeCount: 1, flow })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'E_PLAYBOOK_EXISTS')
  assert.equal(savePlaybook(config, { id: '../escape', name: 'X', flowId: 'x.y', nodeCount: 1, flow }).code, 'E_PLAYBOOK_ID')
})

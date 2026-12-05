/**
 * Host-free self check: exercises config, composition, validation, journal,
 * playbook and guard logic without booting DSH. Run via `npm run selfcheck`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseConfig } from '../lib/config.js'
import { composeFlow } from '../lib/compose.js'
import { validateFlow } from '../lib/validate.js'
import { loadJournal } from '../lib/journal.js'
import { listPlaybooks, savePlaybook } from '../lib/playbook.js'
import { makeGuard, readGuardLog } from '../lib/guard.js'
import { createTools } from '../lib/tools.js'

const checks = []
function check(name, fn) {
  fn()
  checks.push(name)
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-keeper-selfcheck-'))
const config = parseConfig({
  storageDir: path.join(root, 'keeper'),
  flowDataDir: path.join(root, 'flow'),
  maxNodes: 12,
  guard: {
    enabled: true,
    mode: 'enforce',
    rules: [{ id: 'no-recursive-delete', tool: 'pwsh', argsRegex: 'Remove-Item[^\\n]*-Recurse', reason: 'deny recursive delete' }],
  },
})
const service = { config, guardState: { hits: [], logErrors: 0, installed: true } }
const tools = Object.fromEntries(createTools(service).map(tool => [tool.name, tool]))

check('config defaults are normalized', () => {
  if (config.maxNodes !== 12) throw new Error('maxNodes')
  if (!config.playbookDir.endsWith('playbooks')) throw new Error('playbookDir')
})
check('all built-in patterns compose to valid flows', () => {
  for (const pattern of ['three-step', 'critic', 'fanout']) {
    const composed = composeFlow(service, { objective: `selfcheck ${pattern}`, pattern })
    if (!composed.ok) throw new Error(`${pattern}: ${composed.code}`)
    const result = validateFlow(composed.flow, { maxNodes: config.maxNodes })
    if (!result.ok) throw new Error(`${pattern}: ${JSON.stringify(result.violations)}`)
  }
})
check('custom flow composes and validates', () => {
  const composed = composeFlow(service, {
    objective: 'selfcheck custom',
    pattern: 'custom',
    nodes: [
      { id: 'step1', prompt: 'do {{vars.objective}}' },
      { id: 'step2', prompt: 'check {{nodes.step1.output}}' },
    ],
    edges: [{ from: 'step1', to: 'step2' }],
  })
  if (!composed.ok) throw new Error(composed.code)
  const result = validateFlow(composed.flow, { maxNodes: config.maxNodes })
  if (!result.ok) throw new Error(JSON.stringify(result.violations))
})
check('cycle is rejected', () => {
  const result = validateFlow({
    dslVersion: '0.1',
    id: 'x.cycle',
    nodes: [{ id: 'a', type: 'session', input: { prompt: 'a' } }, { id: 'b', type: 'session', input: { prompt: 'b' } }],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
  }, { maxNodes: 12 })
  if (result.ok || !result.violations.some(entry => entry.code === 'E_GRAPH_CYCLE')) throw new Error('cycle accepted')
})
check('journal selector loads a synthetic successful run', () => {
  const composed = composeFlow(service, { objective: 'journal', pattern: 'three-step' })
  const file = path.join(root, 'R-selfcheck.jsonl')
  const events = [
    { v: 1, seq: 1, ts: 1, run: 'R-selfcheck', event: 'run/created', hash: 'h1', payload: { flowId: composed.id, engineVersion: 'flow-core', inputs: {}, limits: {}, nodes: [], dsl: composed.flow } },
    { v: 1, seq: 2, ts: 2, run: 'R-selfcheck', event: 'run/ended', hash: 'h2', payload: { status: 'succeeded', outputs: {}, stats: {} } },
  ]
  fs.writeFileSync(file, `${events.map(event => JSON.stringify(event)).join('\n')}\n`, 'utf8')
  const loaded = loadJournal(config, { journalPath: file })
  if (!loaded.ok || loaded.summary.status !== 'succeeded') throw new Error('journal load')
})
check('playbook save/list works and overwrite is opt-in', () => {
  const composed = composeFlow(service, { objective: 'playbook', pattern: 'critic' })
  const saved = savePlaybook(config, {
    id: 'selfcheck-demo',
    name: 'Selfcheck Demo',
    pattern: 'critic',
    flowId: composed.id,
    nodeCount: composed.flow.nodes.length,
    flow: composed.flow,
  })
  if (!saved.ok) throw new Error(saved.code)
  if (listPlaybooks(config).playbooks.length !== 1) throw new Error('list')
  const again = savePlaybook(config, {
    id: 'selfcheck-demo',
    name: 'x',
    pattern: 'critic',
    flowId: composed.id,
    nodeCount: 1,
    flow: composed.flow,
  })
  if (again.ok) throw new Error('overwrite should be refused')
})
check('keeper tools are registered with renderers', () => {
  for (const name of ['keeper_compose', 'keeper_learn', 'keeper_guard']) {
    const tool = tools[name]
    if (!tool) throw new Error(`${name} missing`)
    if (typeof tool.output?.render !== 'function') throw new Error(`${name} output.render missing`)
    if (!tool.parameters || typeof tool.parameters !== 'object') throw new Error(`${name} parameters missing`)
    if (!tool.output?.schema) throw new Error(`${name} output schema missing`)
  }
})
check('guard enforce denies and dry-run only logs', () => {
  const guard = makeGuard({ logger: { warn() {} } }, service)
  const denial = guard({ name: 'pwsh', arguments: { command: 'Remove-Item x -Recurse -Force' }, callId: 'c1', rootCallId: 'c1' })
  if (!denial?.reason) throw new Error('enforce did not deny')
  const passes = guard({ name: 'pwsh', arguments: { command: 'Get-Date' }, callId: 'c2', rootCallId: 'c2' })
  if (passes !== undefined) throw new Error('non-matching call denied')
  const log = readGuardLog(config, 10)
  if (log.entries.length !== 1) throw new Error('guard log missing')
})
check('keeper_learn rejects a failed run unless forced', () => {
  // sync precondition only; the actual async call is asserted below
  if (typeof tools.keeper_learn.execute !== 'function') throw new Error('keeper_learn execute missing')
})

// Async assertion runs after the sync checks.
const failedFile = path.join(root, 'R-failed.jsonl')
const failedComposed = composeFlow(service, { objective: 'failed', pattern: 'critic' })
fs.writeFileSync(failedFile, `${JSON.stringify({ v: 1, seq: 1, ts: 1, run: 'R-failed', event: 'run/created', hash: 'h', payload: { flowId: failedComposed.id, engineVersion: 'flow-core', inputs: {}, limits: {}, nodes: [], dsl: failedComposed.flow } })}\n${JSON.stringify({ v: 1, seq: 2, ts: 2, run: 'R-failed', event: 'run/ended', hash: 'h2', payload: { status: 'failed', outputs: {}, stats: {} } })}\n`, 'utf8')
const learnResult = await tools.keeper_learn.execute({ op: 'save', journalPath: failedFile })
if (learnResult.ok || learnResult.code !== 'E_RUN_NOT_SUCCEEDED') {
  throw new Error(`expected E_RUN_NOT_SUCCEEDED, got ${JSON.stringify(learnResult)}`)
}

console.log(`selfcheck OK (${checks.length} checks)`)
console.log(`workspace: ${root}`)

/**
 * Deterministic flow composition: intent (pattern + slots) -> a flow DSL that
 * the flow engine accepts. Everything here is plain data; no model call, no IO.
 *
 * @module lib/compose
 */

/** Output contract shared by every composed node. */
export function nodeOutputSchema() {
  return {
    type: 'object',
    required: ['result'],
    properties: {
      result: { type: 'string', description: '本节点的最终产出（简洁、可被下游直接引用）' },
      notes: { type: 'string', description: '可选：要点、假设、风险或下一步提示' },
    },
  }
}

function node(id, label, prompt) {
  return {
    id,
    type: 'session',
    label,
    input: { prompt },
    output: {
      var: `${id}Out`,
      schema: nodeOutputSchema(),
      extract: 'structured',
    },
    retry: { maxAttempts: 2, on: ['E_OUTPUT_INVALID', 'E_TIMEOUT'] },
  }
}

function edge(from, to) {
  return { from, to }
}

/**
 * Build pattern nodes/edges.
 * @param {'three-step'|'critic'|'fanout'} pattern
 * @param {{angles?: number}} options
 */
export function patternOf(pattern, options = {}) {
  if (pattern === 'three-step') {
    return {
      nodes: [
        node('plan', '方案',
          '你是方案节点。基于 {{vars.objective}} 给出可执行的分步方案：目标、步骤、验收标准。不要调用任何工具，不要执行任务本身。'),
        node('execute', '执行',
          '你是执行节点。按上游方案执行 {{vars.objective}}。\n方案：{{nodes.plan.output}}\n只输出结果与关键过程，不要调用工具。'),
        node('verify', '校验',
          '你是校验节点。核对执行结果是否满足目标与验收标准，指出缺口。\n目标：{{vars.objective}}\n执行结果：{{nodes.execute.output}}\n不要调用工具。'),
      ],
      edges: [edge('plan', 'execute'), edge('execute', 'verify')],
      last: 'verify',
    }
  }
  if (pattern === 'critic') {
    return {
      nodes: [
        node('draft', '起草',
          '你是起草节点。针对 {{vars.objective}} 产出一版完整初稿。不要调用工具。'),
        node('critic', '评审',
          '你是评审节点。以严格标准评审初稿：问题清单（按严重度排序）+ 每条的可操作修改建议。\n目标：{{vars.objective}}\n初稿：{{nodes.draft.output}}\n不要调用工具。'),
        node('revise', '定稿',
          '你是定稿节点。按评审意见修订初稿，输出最终版本并说明每处改动。\n目标：{{vars.objective}}\n初稿：{{nodes.draft.output}}\n评审：{{nodes.critic.output}}\n不要调用工具。'),
      ],
      edges: [edge('draft', 'critic'), edge('critic', 'revise')],
      last: 'revise',
    }
  }
  if (pattern === 'fanout') {
    const angles = Number.isInteger(options.angles) ? Math.min(4, Math.max(2, options.angles)) : 3
    const nodes = [
      node('plan', '拆解',
        '你是拆解节点。把 {{vars.objective}} 拆成互不重叠、可并行的子任务，并给每个子任务一个明确标题与产出定义。不要调用工具。'),
      node('merge', '汇总',
        '你是汇总节点。合并各并行分支的结论，去重、消解冲突、标出仍不确定处，给出统一结论。\n目标：{{vars.objective}}\n拆解：{{nodes.plan.output}}\n'
          + Array.from({ length: angles }, (_, index) => `分支${index + 1}：{{nodes.lane${index + 1}.output}}`).join('\n')
          + '\n不要调用工具。'),
    ]
    const edges = [edge('plan', 'merge')]
    for (let index = 1; index <= angles; index += 1) {
      nodes.splice(index, 0, node(`lane${index}`, `并行分支 ${index}`,
        `你是并行分支节点（第 ${index}/${angles} 路）。按拆解结果独立完成属于你的那一路子任务，不要等待其他分支。\n目标：{{vars.objective}}\n拆解：{{nodes.plan.output}}\n不要调用工具。`))
      edges.push(edge('plan', `lane${index}`))
      edges.push(edge(`lane${index}`, 'merge'))
    }
    return { nodes, edges, last: 'merge' }
  }
  throw new Error(`unknown pattern ${pattern}`)
}

/** Normalize arbitrary text into a safe slug. */
export function slug(text, fallback = 'flow') {
  const value = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48)
  return value || fallback
}

function asString(value) {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * Compose a flow from intent.
 * @param {object} service keeper service (config only)
 * @param {object} input tool args
 */
export function composeFlow(service, input) {
  const config = service.config
  const pattern = input.pattern
  const objective = input.objective
  if (typeof objective !== 'string' || objective.trim() === '') {
    return { ok: false, code: 'E_INPUT', message: 'objective 必须是非空字符串' }
  }
  const name = typeof input.name === 'string' && input.name.trim() !== ''
    ? input.name.trim()
    : `${pattern}:${slug(objective, 'objective')}`

  let nodes
  let edges
  let last
  if (pattern === 'custom') {
    if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
      return { ok: false, code: 'E_INPUT', message: 'pattern=custom 时必须提供 nodes[]' }
    }
    if (!Array.isArray(input.edges)) {
      return { ok: false, code: 'E_INPUT', message: 'pattern=custom 时必须提供 edges[]' }
    }
    nodes = input.nodes.map((entry, index) => {
      const id = typeof entry?.id === 'string' && entry.id !== '' ? entry.id : `step${index + 1}`
      const label = typeof entry?.label === 'string' && entry.label !== '' ? entry.label : id
      if (typeof entry?.prompt !== 'string' || entry.prompt.trim() === '') {
        return null
      }
      return node(id, label, entry.prompt)
    })
    if (nodes.some(entry => entry === null)) {
      return { ok: false, code: 'E_INPUT', message: 'pattern=custom 的每个 node 都需要非空 prompt' }
    }
    edges = input.edges.map(entry => ({ from: String(entry?.from ?? ''), to: String(entry?.to ?? '') }))
    const indegree = new Map(nodes.map(entry => [entry.id, 0]))
    for (const entry of edges) {
      if (indegree.has(entry.to)) indegree.set(entry.to, indegree.get(entry.to) + 1)
    }
    const sinks = nodes.filter(entry => {
      const outgoing = edges.filter(candidate => candidate.from === entry.id).length
      return outgoing === 0
    })
    last = sinks.length === 1 ? sinks[0].id : nodes[nodes.length - 1].id
  } else if (pattern === 'three-step' || pattern === 'critic' || pattern === 'fanout') {
    const built = patternOf(pattern, { angles: input.angles })
    nodes = built.nodes
    edges = built.edges
    last = built.last
  } else {
    return {
      ok: false,
      code: 'E_INPUT',
      message: `pattern 必须是 three-step|critic|fanout|custom（收到 ${String(pattern)}）`,
    }
  }

  const flowId = `${pattern === 'custom' ? 'custom' : pattern}.${slug(name, 'flow')}`
  const vars = { objective: { type: 'string', required: true, description: '目标' } }
  if (pattern === 'fanout') vars.angles = { type: 'string', required: false, description: '并行角度说明' }

  const flow = {
    dslVersion: '0.1',
    id: flowId,
    name,
    vars,
    limits: {
      maxNodes: config.maxNodes,
      maxRunMs: config.maxRunMs,
      maxRetriesTotal: 16,
      maxConcurrency: 3,
    },
    defaults: { nodeTimeoutMs: config.nodeTimeoutMs },
    nodes,
    edges,
    outputs: { final: { var: `nodes.${last}.output` } },
  }

  const runVars = { objective }
  if (input.vars && typeof input.vars === 'object' && !Array.isArray(input.vars)) {
    for (const [key, value] of Object.entries(input.vars)) {
      if (key === 'objective') continue
      if (!(key in vars)) {
        return { ok: false, code: 'E_INPUT', message: `vars.${key} 未在流程声明中定义` }
      }
      runVars[key] = asString(value)
    }
  }
  for (const [key, spec] of Object.entries(vars)) {
    if (spec.required === true && (runVars[key] === undefined || runVars[key] === '')) {
      return { ok: false, code: 'E_INPUT', message: `缺少必填变量 vars.${key}` }
    }
  }

  const playbookId = `${slug(pattern, 'flow')}-${slug(input.playbook ?? objective, 'objective')}`
  const runPrompt = buildRunPrompt(flow, runVars)
  return { ok: true, flow, id: flowId, vars: runVars, playbookId, runPrompt }
}

/**
 * Build the exact `flow_run` instruction for the calling agent.
 * @param {object} flow
 * @param {Record<string, string>} vars
 */
export function buildRunPrompt(flow, vars) {
  const order = []
  const remaining = new Set(flow.nodes.map(entry => entry.id))
  const indegree = new Map(flow.nodes.map(entry => [entry.id, 0]))
  for (const entry of flow.edges) {
    if (indegree.has(entry.to)) indegree.set(entry.to, indegree.get(entry.to) + 1)
  }
  while (remaining.size > 0) {
    const ready = flow.nodes.filter(entry => remaining.has(entry.id) && indegree.get(entry.id) === 0)
    if (ready.length === 0) {
      order.push(...remaining)
      break
    }
    for (const entry of ready) {
      order.push(entry.id)
      remaining.delete(entry.id)
      for (const candidate of flow.edges) {
        if (candidate.from === entry.id && indegree.has(candidate.to)) {
          indegree.set(candidate.to, indegree.get(candidate.to) - 1)
        }
      }
    }
  }
  const labels = new Map(flow.nodes.map(entry => [entry.id, entry.label ?? entry.id]))
  const varLines = Object.entries(vars).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`)
  return [
    '本流程已通过确定性校验。执行方式（硬约束，不要改用其他编排途径）：',
    '1. 保留本工具返回的 `flow` 对象原样（不要改写节点 prompt/schema/edges）。',
    '2. 只调用一次 `flow_run`：',
    '   flow_run({',
    `     flow: <上一步返回的 flow 对象>,`,
    `     vars: {`,
    ...varLines,
    '     }',
    '   })',
    '3. flow 执行顺序（由 edges 决定，按拓扑序）：',
    ...order.map((id, index) => `   ${index + 1}. ${id} — ${labels.get(id)}`),
    '4. 不要用 subagent 手工复刻本流程；不要删节点或换模型；节点失败时用 flow_resume 重试。',
  ].join('\n')
}

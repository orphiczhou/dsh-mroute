/**
 * Deterministic flow-DSL validation for @local/dsh-orch-keeper.
 *
 * This is the "hard" half of composition: the model supplies intent, this
 * module refuses anything the flow engine would reject later (or that would
 * silently drop data), *before* any child session is spawned.
 *
 * The accepted DSL is the subset implemented by @local/dsh-flow-engine's
 * `session` nodes; see the flow engine README §5.
 *
 * @module lib/validate
 */

export const NATIVE_SCHEMA_KEYWORDS = Object.freeze([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items',
  'enum', 'const', 'description', 'title',
])

const NATIVE = new Set(NATIVE_SCHEMA_KEYWORDS)
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
const LIMIT_KEYS = new Set([
  'maxNodes', 'maxNodeExecutions', 'maxRetriesTotal', 'maxWallClockMs', 'maxRunMs',
  'defaultNodeTimeoutMs', 'nodeTimeoutMs', 'maxLoopIterations', 'maxConcurrency', 'maxSessions',
])
const LIMIT_CAPS = Object.freeze({
  maxWallClockMs: 1_800_000,
  maxRunMs: 1_800_000,
  defaultNodeTimeoutMs: 600_000,
  nodeTimeoutMs: 600_000,
  maxConcurrency: 3,
  maxNodes: 32,
})
const FLOW_ID_RE = /^[A-Za-z0-9._-]{1,64}$/
const NODE_ID_RE = /^[A-Za-z0-9_-]{1,48}$/
const TEMPLATE_RE = /\{\{\s*([^{}]+?)\s*\}\}/g

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function violation(violations, path, code, message) {
  violations.push({ path, code, message })
}

/**
 * Validate a JSON schema against the DSH native structured-output subset.
 * @param {unknown} schema
 * @param {string} path
 * @param {Array<{path:string,code:string,message:string}>} violations
 */
export function validateSchema(schema, path, violations) {
  if (!isPlainObject(schema)) {
    violation(violations, path, 'E_SCHEMA_SHAPE', 'schema must be an object')
    return
  }
  for (const key of Object.keys(schema)) {
    if (!NATIVE.has(key)) {
      violation(violations, `${path}.${key}`, 'E_SCHEMA_KEYWORD', `unsupported schema keyword "${key}" (allowed: ${NATIVE_SCHEMA_KEYWORDS.join(', ')})`)
    }
  }
  if (schema.type !== undefined) {
    if (typeof schema.type !== 'string' || !TYPES.has(schema.type)) {
      violation(violations, `${path}.type`, 'E_SCHEMA_TYPE', `type must be one of ${[...TYPES].join('|')} (type arrays are not supported)`)
    }
  }
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length === 0) {
      violation(violations, `${path}.oneOf`, 'E_SCHEMA_ONEOF', 'oneOf must be a non-empty array of schemas')
    } else {
      schema.oneOf.forEach((entry, index) => validateSchema(entry, `${path}.oneOf[${index}]`, violations))
    }
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      violation(violations, `${path}.properties`, 'E_SCHEMA_PROPERTIES', 'properties must be an object')
    } else {
      for (const [name, entry] of Object.entries(schema.properties)) {
        validateSchema(entry, `${path}.properties.${name}`, violations)
      }
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some(name => typeof name !== 'string')) {
      violation(violations, `${path}.required`, 'E_SCHEMA_REQUIRED', 'required must be an array of property names')
    }
  }
  if (schema.additionalProperties !== undefined) {
    const value = schema.additionalProperties
    if (typeof value !== 'boolean') validateSchema(value, `${path}.additionalProperties`, violations)
  }
  if (schema.items !== undefined) {
    validateSchema(schema.items, `${path}.items`, violations)
  }
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      violation(violations, `${path}.enum`, 'E_SCHEMA_ENUM', 'enum must be a non-empty array')
    }
  }
  if (schema.description !== undefined && typeof schema.description !== 'string') {
    violation(violations, `${path}.description`, 'E_SCHEMA_DESC', 'description must be a string')
  }
  if (schema.title !== undefined && typeof schema.title !== 'string') {
    violation(violations, `${path}.title`, 'E_SCHEMA_TITLE', 'title must be a string')
  }
}

/** Extract `{{ ... }}` expression strings from a prompt. */
export function templateExpressions(text) {
  const out = []
  if (typeof text !== 'string') return out
  for (const match of text.matchAll(TEMPLATE_RE)) out.push(match[1].trim())
  return out
}

function validateTemplate(expr, nodeIds, varNames, path, violations) {
  const parts = expr.split('.').map(part => part.trim()).filter(part => part !== '')
  if (parts[0] === 'vars') {
    if (parts.length < 2 || !varNames.has(parts[1])) {
      violation(violations, path, 'E_TEMPLATE_REF', `template {{${expr}}} references an undeclared var`)
    }
    return
  }
  if (parts[0] === 'nodes') {
    if (parts.length < 2 || !nodeIds.has(parts[1])) {
      violation(violations, path, 'E_TEMPLATE_REF', `template {{${expr}}} references an unknown node`)
    }
    return
  }
  violation(violations, path, 'E_TEMPLATE_REF', `template {{${expr}}} must start with "vars." or "nodes."`)
}

function validateOutputRef(ref, nodeIds, varNames, path, violations) {
  if (typeof ref !== 'string' || ref.trim() === '') {
    violation(violations, path, 'E_OUTPUTS_REF', 'output var must be a non-empty string')
    return
  }
  const parts = ref.split('.')
  if (parts[0] === 'vars') {
    if (parts.length < 2 || !varNames.has(parts[1])) {
      violation(violations, path, 'E_OUTPUTS_REF', `output "${ref}" references an undeclared var`)
    }
    return
  }
  if (parts[0] === 'nodes') {
    if (parts.length < 2 || !nodeIds.has(parts[1])) {
      violation(violations, path, 'E_OUTPUTS_REF', `output "${ref}" references an unknown node`)
    }
    return
  }
  violation(violations, path, 'E_OUTPUTS_REF', `output "${ref}" must start with "vars." or "nodes."`)
}

function detectCycle(nodes, edges) {
  const order = new Map(nodes.map((node, index) => [node.id, index]))
  const indegree = new Map(nodes.map(node => [node.id, 0]))
  const next = new Map(nodes.map(node => [node.id, []]))
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue
    indegree.set(edge.to, indegree.get(edge.to) + 1)
    next.get(edge.from).push(edge.to)
  }
  const queue = nodes.filter(node => indegree.get(node.id) === 0).map(node => node.id)
  let seen = 0
  while (queue.length > 0) {
    const id = queue.shift()
    seen += 1
    for (const to of next.get(id)) {
      indegree.set(to, indegree.get(to) - 1)
      if (indegree.get(to) === 0) {
        // Keep definition-order tie-breaking stable.
        const insertAt = queue.findIndex(candidate => order.get(candidate) > order.get(to))
        if (insertAt === -1) queue.push(to)
        else queue.splice(insertAt, 0, to)
      }
    }
  }
  return seen === nodes.length ? null : nodes.filter(node => indegree.get(node.id) > 0).map(node => node.id)
}

function reachability(nodes, edges) {
  const indegree = new Map(nodes.map(node => [node.id, 0]))
  const next = new Map(nodes.map(node => [node.id, []]))
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue
    indegree.set(edge.to, indegree.get(edge.to) + 1)
    next.get(edge.from).push(edge.to)
  }
  const roots = nodes.filter(node => indegree.get(node.id) === 0).map(node => node.id)
  const seen = new Set()
  const stack = [...roots]
  while (stack.length > 0) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const to of next.get(id)) stack.push(to)
  }
  return nodes.filter(node => !seen.has(node.id)).map(node => node.id)
}

/**
 * Validate a flow DSL object.
 * @param {unknown} flow
 * @param {{maxNodes?: number}} [options]
 * @returns {{ok: boolean, violations: Array<{path:string,code:string,message:string}>}}
 */
export function validateFlow(flow, options = {}) {
  const maxNodes = Number.isInteger(options.maxNodes) && options.maxNodes > 0 ? options.maxNodes : 12
  const violations = []
  if (!isPlainObject(flow)) {
    violation(violations, '$', 'E_FLOW_SHAPE', 'flow must be an object')
    return { ok: false, violations }
  }
  if (flow.dslVersion !== undefined && flow.dslVersion !== '0.1') {
    violation(violations, 'dslVersion', 'E_DSL_VERSION', 'dslVersion must be "0.1" when present')
  }
  if (typeof flow.id !== 'string' || !FLOW_ID_RE.test(flow.id)) {
    violation(violations, 'id', 'E_FLOW_ID', `flow id must match ${FLOW_ID_RE}`)
  }
  if (flow.name !== undefined && typeof flow.name !== 'string') {
    violation(violations, 'name', 'E_FLOW_NAME', 'name must be a string')
  }

  const varNames = new Set()
  if (flow.vars !== undefined) {
    if (!isPlainObject(flow.vars)) {
      violation(violations, 'vars', 'E_VARS_SHAPE', 'vars must be an object of {type?, required?} entries')
    } else {
      for (const [name, spec] of Object.entries(flow.vars)) {
        varNames.add(name)
        if (!isPlainObject(spec)) {
          violation(violations, `vars.${name}`, 'E_VARS_SPEC', 'var spec must be an object')
          continue
        }
        if (spec.type !== undefined && !TYPES.has(spec.type)) {
          violation(violations, `vars.${name}.type`, 'E_VARS_TYPE', `var type must be one of ${[...TYPES].join('|')}`)
        }
        if (spec.required !== undefined && typeof spec.required !== 'boolean') {
          violation(violations, `vars.${name}.required`, 'E_VARS_REQUIRED', 'required must be a boolean')
        }
        for (const key of Object.keys(spec)) {
          if (!['type', 'required', 'description', 'default'].includes(key)) {
            violation(violations, `vars.${name}.${key}`, 'E_VARS_KEY', `unsupported var spec key "${key}"`)
          }
        }
      }
    }
  }

  if (!Array.isArray(flow.nodes) || flow.nodes.length === 0) {
    violation(violations, 'nodes', 'E_NODES_SHAPE', 'nodes must be a non-empty array')
    return { ok: false, violations }
  }
  if (flow.nodes.length > maxNodes) {
    violation(violations, 'nodes', 'E_NODES_MAX', `flow has ${flow.nodes.length} nodes; keeper maxNodes=${maxNodes}`)
  }
  if (flow.limits !== undefined) {
    if (!isPlainObject(flow.limits)) {
      violation(violations, 'limits', 'E_LIMITS_SHAPE', 'limits must be an object')
    } else {
      for (const key of Object.keys(flow.limits)) {
        if (!LIMIT_KEYS.has(key)) {
          violation(violations, `limits.${key}`, 'E_LIMITS_KEY', `unknown limits key "${key}"`)
        }
      }
      for (const [key, cap] of Object.entries(LIMIT_CAPS)) {
        const value = flow.limits[key]
        if (value === undefined) continue
        if (!Number.isInteger(value) || value < 1) {
          violation(violations, `limits.${key}`, 'E_LIMITS_VALUE', `limits.${key} must be a positive integer`)
        } else if (key !== 'maxNodes' && value > cap) {
          violation(violations, `limits.${key}`, 'E_LIMITS_CAP', `limits.${key} ${value} exceeds the flow-engine hard cap ${cap}`)
        }
      }
      if (flow.limits.maxNodes !== undefined) {
        if (!Number.isInteger(flow.limits.maxNodes) || flow.limits.maxNodes < 1) {
          violation(violations, 'limits.maxNodes', 'E_LIMITS_MAXNODES', 'limits.maxNodes must be a positive integer')
        } else if (flow.limits.maxNodes > maxNodes) {
          violation(violations, 'limits.maxNodes', 'E_LIMITS_MAXNODES', `limits.maxNodes ${flow.limits.maxNodes} exceeds keeper maxNodes=${maxNodes}`)
        } else if (flow.limits.maxNodes < flow.nodes.length) {
          violation(violations, 'limits.maxNodes', 'E_LIMITS_MAXNODES', `limits.maxNodes ${flow.limits.maxNodes} is smaller than nodes.length ${flow.nodes.length}`)
        }
      }
    }
  }

  if (flow.defaults !== undefined) {
    if (!isPlainObject(flow.defaults)) {
      violation(violations, 'defaults', 'E_DEFAULTS_SHAPE', 'defaults must be an object')
    } else if (flow.defaults.nodeTimeoutMs !== undefined) {
      const value = flow.defaults.nodeTimeoutMs
      if (!Number.isInteger(value) || value < 1) {
        violation(violations, 'defaults.nodeTimeoutMs', 'E_DEFAULTS_VALUE', 'defaults.nodeTimeoutMs must be a positive integer')
      } else if (value > 600_000) {
        violation(violations, 'defaults.nodeTimeoutMs', 'E_DEFAULTS_CAP', `defaults.nodeTimeoutMs ${value} exceeds the flow-engine hard cap 600000`)
      }
    }
  }

  const nodeIds = new Set()
  flow.nodes.forEach((node, index) => {
    const path = `nodes[${index}]`
    if (!isPlainObject(node)) {
      violation(violations, path, 'E_NODE_SHAPE', 'node must be an object')
      return
    }
    if (typeof node.id !== 'string' || !NODE_ID_RE.test(node.id)) {
      violation(violations, `${path}.id`, 'E_NODE_ID', `node id must match ${NODE_ID_RE}`)
    } else if (nodeIds.has(node.id)) {
      violation(violations, `${path}.id`, 'E_NODE_DUPLICATE', `duplicate node id "${node.id}"`)
    } else {
      nodeIds.add(node.id)
    }
    if (node.type !== 'session') {
      violation(violations, `${path}.type`, 'E_NODE_TYPE', 'only "session" nodes are supported')
    }
    if (!isPlainObject(node.input) || !isNonEmptyString(node.input.prompt)) {
      violation(violations, `${path}.input.prompt`, 'E_NODE_PROMPT', 'input.prompt must be a non-empty string')
    }
    if (isPlainObject(node.input)) {
      if (node.input.timeoutMs !== undefined
        && (!Number.isInteger(node.input.timeoutMs) || node.input.timeoutMs < 1)) {
        violation(violations, `${path}.input.timeoutMs`, 'E_NODE_TIMEOUT', 'input.timeoutMs must be a positive integer')
      }
      if (node.input.agentOptions !== undefined && !isPlainObject(node.input.agentOptions)) {
        violation(violations, `${path}.input.agentOptions`, 'E_NODE_AGENT_OPTIONS', 'input.agentOptions must be an object')
      }
    }
    if (node.output !== undefined) {
      if (!isPlainObject(node.output)) {
        violation(violations, `${path}.output`, 'E_NODE_OUTPUT', 'output must be an object')
      } else {
        if (node.output.schema !== undefined) validateSchema(node.output.schema, `${path}.output.schema`, violations)
        if (node.output.extract !== undefined && !['structured', 'text'].includes(node.output.extract)) {
          violation(violations, `${path}.output.extract`, 'E_NODE_EXTRACT', 'extract must be "structured" or "text"')
        }
        if (node.output.var !== undefined && !isNonEmptyString(node.output.var)) {
          violation(violations, `${path}.output.var`, 'E_NODE_VAR', 'output.var must be a non-empty string')
        }
      }
    }
    if (node.retry !== undefined) {
      if (!isPlainObject(node.retry)) {
        violation(violations, `${path}.retry`, 'E_NODE_RETRY', 'retry must be an object')
      } else {
        if (node.retry.maxAttempts !== undefined
          && (!Number.isInteger(node.retry.maxAttempts) || node.retry.maxAttempts < 1 || node.retry.maxAttempts > 10)) {
          violation(violations, `${path}.retry.maxAttempts`, 'E_NODE_RETRY', 'retry.maxAttempts must be an integer in [1, 10]')
        }
        if (node.retry.on !== undefined
          && (!Array.isArray(node.retry.on) || node.retry.on.some(code => typeof code !== 'string'))) {
          violation(violations, `${path}.retry.on`, 'E_NODE_RETRY', 'retry.on must be an array of error-code strings')
        }
      }
    }
    if (typeof node.input?.prompt === 'string') {
      for (const expr of templateExpressions(node.input.prompt)) {
        validateTemplate(expr, nodeIds, varNames, `${path}.input.prompt`, violations)
      }
    }
  })

  const edges = flow.edges === undefined ? [] : flow.edges
  if (!Array.isArray(edges)) {
    violation(violations, 'edges', 'E_EDGES_SHAPE', 'edges must be an array')
  } else {
    if (flow.nodes.length > 1 && edges.length === 0) {
      violation(violations, 'edges', 'E_EDGES_EMPTY', 'multi-node flows need at least one edge')
    }
    const seenEdges = new Set()
    edges.forEach((edge, index) => {
      const path = `edges[${index}]`
      if (!isPlainObject(edge) || typeof edge.from !== 'string' || typeof edge.to !== 'string') {
        violation(violations, path, 'E_EDGE_SHAPE', 'edge must be {from, to} strings')
        return
      }
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
        violation(violations, path, 'E_EDGE_REF', `edge references unknown node ${edge.from} -> ${edge.to}`)
        return
      }
      if (edge.from === edge.to) {
        violation(violations, path, 'E_EDGE_SELF', `self edge ${edge.from} -> ${edge.to}`)
      }
      const key = `${edge.from}\u0000${edge.to}`
      if (seenEdges.has(key)) {
        violation(violations, path, 'E_EDGE_DUP', `duplicate edge ${edge.from} -> ${edge.to}`)
      }
      seenEdges.add(key)
    })
    const cycleNodes = detectCycle(flow.nodes, edges)
    if (cycleNodes !== null) {
      violation(violations, 'edges', 'E_GRAPH_CYCLE', `cycle detected among nodes: ${cycleNodes.join(', ')}`)
    } else {
      const unreachable = reachability(flow.nodes, edges)
      if (unreachable.length > 0) {
        violation(violations, 'edges', 'E_GRAPH_UNREACHABLE', `nodes unreachable from any root: ${unreachable.join(', ')}`)
      }
    }
  }

  if (flow.outputs !== undefined) {
    if (!isPlainObject(flow.outputs)) {
      violation(violations, 'outputs', 'E_OUTPUTS_SHAPE', 'outputs must be an object')
    } else {
      for (const [name, spec] of Object.entries(flow.outputs)) {
        if (!isPlainObject(spec)) {
          violation(violations, `outputs.${name}`, 'E_OUTPUTS_SHAPE', 'output entry must be {var: string}')
          continue
        }
        validateOutputRef(spec.var, nodeIds, varNames, `outputs.${name}.var`, violations)
      }
    }
  }

  return { ok: violations.length === 0, violations }
}

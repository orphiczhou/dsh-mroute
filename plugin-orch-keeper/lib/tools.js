/**
 * The three keeper tools.
 *
 * @module lib/tools
 */
import fs from 'node:fs'
import path from 'node:path'
import { composeFlow, buildRunPrompt, slug } from './compose.js'
import { validateFlow } from './validate.js'
import { loadJournal, summarizeJournal, latestRunId } from './journal.js'
import { listPlaybooks, getPlaybook, savePlaybook, isValidPlaybookId } from './playbook.js'
import { readGuardLog } from './guard.js'

function text(value) {
  return [{ type: 'text', text: value }]
}

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function persistComposed(config, flow) {
  try {
    fs.mkdirSync(config.composedDir, { recursive: true })
    const file = path.join(config.composedDir, `${stamp()}-${slug(flow.id, 'flow')}.json`)
    fs.writeFileSync(file, `${JSON.stringify(flow, null, 2)}\n`, 'utf8')
    return file
  } catch {
    return null
  }
}

/** Resolve "playbook" pattern requests into a stored flow. */
function fromPlaybook(service, input) {
  const id = input.pattern === 'playbook'
    ? input.playbook
    : String(input.pattern).slice('playbook:'.length)
  if (!isValidPlaybookId(id)) return fail('E_PLAYBOOK_ID', `playbook id 非法：${String(id)}`)
  const loaded = getPlaybook(service.config, id.trim())
  if (!loaded.ok) return loaded
  const flow = loaded.record.flow
  const check = validateFlow(flow, { maxNodes: service.config.maxNodes })
  if (!check.ok) return fail('E_PLAYBOOK_INVALID', `playbook 内的 flow 未通过校验：${id}`, { violations: check.violations })
  const vars = { ...(flow.vars ?? {}) }
  const values = { objective: input.objective }
  for (const [key, value] of Object.entries(input.vars ?? {})) {
    if (key === 'objective') continue
    if (!(key in vars)) return fail('E_INPUT', `vars.${key} 未在 playbook 中声明`)
    values[key] = typeof value === 'string' ? value : JSON.stringify(value)
  }
  return {
    ok: true,
    flow,
    id: flow.id,
    vars: values,
    playbookId: id,
    runPrompt: buildRunPrompt(flow, values),
  }
}

function composeTool(service) {
  return {
    name: 'keeper_compose',
    description: '把编排意图确定性地组装成可被 flow_run 执行的流程（pattern：three-step 方案→执行→校验 / critic 起草→评审→定稿 / fanout 拆解→N 路并行→汇总 / custom 自定义；或 pattern="playbook:<id>" 复用已固化流程）。只做校验与组装，不执行任何流程。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        objective: { type: 'string', description: '一句话目标，绑定到 {{vars.objective}}' },
        pattern: {
          type: 'string',
          description: 'three-step | critic | fanout | custom | playbook | playbook:<id>',
        },
        playbook: { type: 'string', description: 'pattern=playbook 时要复用的 playbook id' },
        name: { type: 'string', description: '流程显示名（缺省由 objective 派生）' },
        angles: { type: 'integer', description: 'fanout 并行路数（2..4，缺省 3）' },
        vars: { type: 'object', description: '运行变量 {key: string}，objective 自动绑定' },
        nodes: {
          type: 'array',
          description: 'pattern=custom 时的节点数组',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['prompt'],
          },
        },
        edges: {
          type: 'array',
          description: 'pattern=custom 时的边数组',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
            },
            required: ['from', 'to'],
          },
        },
      },
      required: ['objective', 'pattern'],
    },
    output: { schema: { type: 'object' } },
    async execute(args) {
      if (typeof args?.objective !== 'string' || args.objective.trim() === '') {
        return fail('E_INPUT', 'objective 必须是非空字符串')
      }
      if (typeof args.pattern !== 'string') return fail('E_INPUT', 'pattern 必须是非空字符串')

      if (args.pattern === 'playbook' || args.pattern.startsWith('playbook:')) {
        const result = fromPlaybook(service, args)
        if (!result.ok) return result
        return {
          ok: true,
          mode: 'playbook',
          pattern: args.pattern,
          flowId: result.id,
          playbookId: result.playbookId,
          vars: result.vars,
          flow: result.flow,
          runPrompt: result.runPrompt,
        }
      }

      const composed = composeFlow(service, args)
      if (!composed.ok) return composed
      const check = validateFlow(composed.flow, { maxNodes: service.config.maxNodes })
      if (!check.ok) {
        return fail('E_FLOW_INVALID', `组装出的流程未通过确定性校验（${check.violations.length} 项）`, {
          violations: check.violations,
          flow: composed.flow,
        })
      }
      const composedPath = persistComposed(service.config, composed.flow)
      return {
        ok: true,
        mode: 'pattern',
        pattern: args.pattern,
        flowId: composed.id,
        playbookId: composed.playbookId,
        vars: composed.vars,
        flow: composed.flow,
        runPrompt: composed.runPrompt,
        composedPath,
      }
    },
    render(_args, value) {
      if (!value || value.ok !== true) {
        const lines = [`keeper_compose 失败：${value?.code ?? 'E_UNKNOWN'}`]
        if (value?.message) lines.push(value.message)
        for (const entry of value?.violations ?? []) lines.push(`- [${entry.code}] ${entry.path}: ${entry.message}`)
        return text(lines.join('\n'))
      }
      const lines = [
        `已生成流程：${value.flowId}（${value.mode === 'playbook' ? `复用 playbook ${value.playbookId}` : `pattern ${value.pattern ?? 'pattern'}`}）`,
        `节点数：${value.flow.nodes.length} · 变量：${Object.keys(value.vars).join(', ')}`,
        '',
        'flow（原样传给 flow_run 的 flow 参数）：',
        JSON.stringify(value.flow, null, 2),
        '',
        '执行提示：',
        value.runPrompt,
      ]
      if (value.composedPath) lines.push('', `审计副本：${value.composedPath}`)
      return text(lines.join('\n'))
    },
  }
}

function learnTool(service) {
  return {
    name: 'keeper_learn',
    description: '固化/查询可复用流程（playbook）。save 从 flow engine 的 run journal 里提取实际跑过的 DSL（默认只接受 succeeded，force 可破）；list/get 查看已固化流程。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', enum: ['save', 'list', 'get'], description: 'save | list | get' },
        runId: { type: 'string', description: 'save：要固化的 run id（缺省取最新 journal）' },
        journalPath: { type: 'string', description: 'save：直接指定 journal 路径（优先于 runId）' },
        id: { type: 'string', description: 'save/get：playbook id（save 缺省由 runId 派生）' },
        name: { type: 'string', description: 'save：显示名' },
        notes: { type: 'string', description: 'save：备注（适用范围/注意事项）' },
        force: { type: 'boolean', description: 'save：允许固化非 succeeded 的 run' },
        overwrite: { type: 'boolean', description: 'save：覆盖同名 playbook' },
      },
      required: ['op'],
    },
    output: { schema: { type: 'object' } },
    async execute(args) {
      const op = args?.op
      if (op === 'list') {
        const result = listPlaybooks(service.config)
        return { ok: true, op, ...result }
      }
      if (op === 'get') {
        const loaded = getPlaybook(service.config, args?.id)
        if (!loaded.ok) return loaded
        return {
          ok: true,
          op,
          id: loaded.record.id,
          name: loaded.record.name,
          pattern: loaded.record.pattern,
          flowId: loaded.record.flowId,
          nodeCount: loaded.record.nodeCount,
          createdAt: loaded.record.createdAt,
          source: loaded.record.source,
          notes: loaded.record.notes,
          flow: loaded.record.flow,
        }
      }
      if (op !== 'save') return fail('E_INPUT', 'op 必须是 save|list|get')

      const loaded = loadJournal(service.config, { runId: args?.runId, journalPath: args?.journalPath })
      if (!loaded.ok) return loaded
      const summary = loaded.summary
      if (summary.status !== 'succeeded' && args?.force !== true) {
        return fail('E_RUN_NOT_SUCCEEDED', `run ${summary.runId} 状态为 ${String(summary.status)}，未固化（传 force:true 可强制）`, {
          runId: summary.runId,
          status: summary.status,
          error: summary.error,
        })
      }
      const check = validateFlow(summary.flow, { maxNodes: service.config.maxNodes })
      if (!check.ok) {
        return fail('E_FLOW_INVALID', `journal 中的 DSL 未通过校验（${check.violations.length} 项）`, {
          violations: check.violations,
        })
      }
      const id = typeof args?.id === 'string' && args.id.trim() !== ''
        ? args.id.trim()
        : `run-${slug(summary.runId ?? latestRunId(service.config) ?? 'latest', 'run')}`
      const saved = savePlaybook(service.config, {
        id,
        name: typeof args?.name === 'string' && args.name.trim() !== '' ? args.name.trim() : (summary.flow.name ?? id),
        pattern: summary.flow.id?.split('.')[0] ?? 'learned',
        flowId: summary.flowId,
        nodeCount: Array.isArray(summary.flow.nodes) ? summary.flow.nodes.length : null,
        source: {
          runId: summary.runId,
          journalPath: loaded.journalPath,
          status: summary.status,
          flowHash: null,
          stats: summary.stats,
        },
        notes: typeof args?.notes === 'string' ? args.notes : '',
        flow: summary.flow,
      }, { overwrite: args?.overwrite === true })
      if (!saved.ok) return saved
      return {
        ok: true,
        op,
        id,
        path: saved.path,
        name: saved.record.name,
        flowId: saved.record.flowId,
        nodeCount: saved.record.nodeCount,
        status: summary.status,
        runId: summary.runId,
      }
    },
    render(_args, value) {
      if (!value || value.ok !== true) {
        const lines = [`keeper_learn 失败：${value?.code ?? 'E_UNKNOWN'}`]
        if (value?.message) lines.push(value.message)
        for (const entry of value?.violations ?? []) lines.push(`- [${entry.code}] ${entry.path}: ${entry.message}`)
        return text(lines.join('\n'))
      }
      if (value.op === 'list') {
        const lines = [`已固化流程 ${value.playbooks.length} 个（目录 ${service.config.playbookDir}）`]
        for (const entry of value.playbooks) {
          lines.push(`- ${entry.id} · ${entry.name} · ${entry.nodeCount} 节点 · 来源 ${entry.source?.runId ?? '?'} · ${entry.createdAt}`)
        }
        if (value.playbooks.length === 0) lines.push('（还没有 playbook；先跑一个 flow_run，再 keeper_learn save）')
        for (const entry of value.invalid ?? []) lines.push(`- ⚠ 无法解析：${entry.file}（${entry.error}）`)
        return text(lines.join('\n'))
      }
      if (value.op === 'get') {
        return text([
          `playbook：${value.id} · ${value.name}`,
          `flowId：${value.flowId} · 节点 ${value.nodeCount} · 来源 ${value.source?.runId ?? '?'}（${value.source?.status ?? '?'}）`,
          value.notes ? `备注：${value.notes}` : '',
          '',
          JSON.stringify(value.flow, null, 2),
        ].filter(line => line !== '').join('\n'))
      }
      return text([
        `已固化：${value.id}`,
        `来源 run：${value.runId}（${value.status}）· flowId ${value.flowId} · ${value.nodeCount} 节点`,
        `文件：${value.path}`,
        '',
        `复用：keeper_compose({ objective: "…", pattern: "playbook:${value.id}" })`,
      ].join('\n'))
    },
  }
}

function guardTool(service) {
  return {
    name: 'keeper_guard',
    description: '查看硬约束（工具层 guard）状态与命中记录。guard 在模型决定调用工具之后、工具体执行之前介入：dry-run 只记日志放行，enforce 直接拒绝（模型无法绕过）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', enum: ['status', 'log'], description: 'status | log' },
        limit: { type: 'integer', description: 'log：返回最近 N 条（1..100，缺省 20）' },
      },
      required: ['op'],
    },
    output: { schema: { type: 'object' } },
    async execute(args) {
      const op = args?.op
      if (op === 'log') {
        const limit = Number.isInteger(args?.limit) ? args.limit : 20
        return { ok: true, op, ...readGuardLog(service.config, limit) }
      }
      if (op !== 'status') return fail('E_INPUT', 'op 必须是 status|log')
      const state = service.guardState ?? {}
      return {
        ok: true,
        op,
        installed: state.installed === true,
        error: state.error ?? null,
        installedAt: state.installedAt ?? null,
        mode: service.config.guard.mode,
        enabled: service.config.guard.enabled,
        rules: service.config.guard.rules.map(rule => ({
          id: rule.id,
          tools: [...rule.tools],
          source: rule.source,
          reason: rule.reason,
          enabled: rule.enabled,
        })),
        hits: (state.hits ?? []).slice(-10),
        hitCount: state.hits?.length ?? 0,
        logErrors: state.logErrors ?? 0,
        guardLogPath: service.config.guardLogPath,
      }
    },
    render(_args, value) {
      if (!value || value.ok !== true) {
        const lines = [`keeper_guard 失败：${value?.code ?? 'E_UNKNOWN'}`]
        if (value?.message) lines.push(value.message)
        return text(lines.join('\n'))
      }
      if (value.op === 'log') {
        const lines = [`guard 日志 ${value.entries.length}/${value.total ?? value.entries.length} 条（${value.path}）`]
        for (const entry of value.entries) {
          lines.push(`- ${entry.ts} · ${entry.mode} · 规则 ${entry.rule} · ${entry.tool} · agent ${entry.agent ?? '?'} · ${entry.args}`)
        }
        if (value.entries.length === 0) lines.push('（没有命中记录）')
        return text(lines.join('\n'))
      }
      const lines = [
        `guard：${value.enabled ? (value.mode === 'enforce' ? 'enforce（命中即拒绝）' : 'dry-run（只记日志）') : '已关闭'}`,
        `安装状态：${value.installed ? `installed @ ${value.installedAt}` : `NOT INSTALLED${value.error ? `（${value.error}）` : ''}`}`,
        `规则 ${value.rules.length} 条：`,
        ...value.rules.map(rule => `- ${rule.enabled ? '●' : '○'} ${rule.id} · ${rule.tools.join(',')} · /${rule.source}/ · ${rule.reason}`),
        `本次运行命中 ${value.hitCount} 次${value.logErrors ? ` · 日志写入失败 ${value.logErrors} 次` : ''}`,
        `日志：${value.guardLogPath}`,
      ]
      for (const hit of value.hits) {
        lines.push(`- ${hit.ts} · ${hit.mode} · ${hit.rule} · ${hit.tool} · agent ${hit.agent ?? '?'}`)
      }
      return text(lines.join('\n'))
    },
  }
}

/** Create all keeper tools for a service instance. */
export function createTools(service) {
  return [composeTool(service), learnTool(service), guardTool(service)].map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    output: { schema: tool.output?.schema ?? { type: 'object' }, render: tool.render },
    execute: tool.execute,
  }))
}

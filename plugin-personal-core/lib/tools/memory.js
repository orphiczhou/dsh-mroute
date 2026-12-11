/**
 * assistant_remember / assistant_recall 工具：会话记忆读写。
 */
import { line, errorMessage } from '../format.js'
import { readConfigValue } from '../config-value.js'

const KINDS = 'fact|preference|decision|stance'

function resolveScope(args, projects) {
  const scope = typeof args?.scope === 'string' && args.scope !== '' ? args.scope : 'user'
  if (!['user', 'project'].includes(scope)) {
    throw new Error(`scope 非法：${scope}（允许 user|project）`)
  }
  let projectId = null
  if (scope === 'project') {
    const ref = args?.project
    let project
    if (typeof ref === 'string' && ref !== '') {
      project = projects.get(ref)
      if (!project) throw new Error(`未找到项目：${ref}（先 assistant_project add / focus）`)
    } else {
      project = projects.active()
      if (!project) throw new Error('项目级记忆需要项目：传 project 参数，或先 assistant_project focus 激活项目')
    }
    projectId = project.id
  }
  return { scope, projectId }
}

export function createRememberTool({ config, projects, memory, ctx }) {
  return {
    name: 'assistant_remember',
    description:
      '记一条跨会话记忆。scope=user 用户级 / project 项目级（缺省 user）。confirm=false 记为候选（不进新会话开场记忆，仅 assistant_recall 可见）；' +
      '用户明确确认过的事实用 confirm=true。kind：fact|preference|decision|stance。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: '记忆内容（一句话，自包含）' },
        scope: { type: 'string', enum: ['user', 'project'], description: 'user=用户级（缺省）/ project=项目级' },
        project: { type: 'string', description: 'scope=project 时的项目 id/路径（缺省=激活项目）' },
        kind: { type: 'string', enum: ['fact', 'preference', 'decision', 'stance'], description: '分类（缺省 fact）' },
        confirm: { type: 'boolean', description: '用户是否已确认（缺省 false=候选）' },
      },
      required: ['text'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args) {
      const text = typeof args?.text === 'string' ? args.text.trim() : ''
      if (text === '') throw new Error('text 不能为空')
      if (text.length > 2000) throw new Error('text 过长（>2000 字符）：拆成多条记忆')
      const kind = typeof args?.kind === 'string' && args.kind !== '' ? args.kind : 'fact'
      if (!['fact', 'preference', 'decision', 'stance'].includes(kind)) {
        throw new Error(`kind 非法：${kind}（允许 ${KINDS}）`)
      }
      const { scope, projectId } = resolveScope(args, projects)
      let result
      try {
        result = memory.remember({
          text,
          scope,
          projectId,
          kind,
          confirm: args?.confirm === true,
        })
      } catch (error) {
        throw new Error(errorMessage(error))
      }
      const entry = result.entry
      // P4-F 接线：记忆成功后同步写当日 daily 日志（供启动 promoteDaily 升级）；
      // 重复记忆不重复写 daily（避免 minCount 被重复计数），日志失败只写 debug。
      if (!result.duplicate) {
        try {
          memory.dailyLog(new Date(), { kind, text })
        } catch (error) {
          ctx?.logger?.debug?.(`[personal-core] assistant_remember dailyLog 失败: ${errorMessage(error)}`)
        }
      }
      const scopeLabel = entry.scope === 'user' ? '用户级' : `项目:${entry.project_id}`
      return line(
        `已记忆 ${entry.id}（${scopeLabel} · ${entry.kind} · ${entry.status}）：${entry.text}`,
        result.duplicate ? '（与既有记忆重复：不重复追加）' : null,
        entry.status === 'candidate' ? '提示：candidate 不进新会话开场记忆；用户确认后用 confirm=true 重新记录，或保持候选仅检索可见。' : null,
      )
    },
  }
}

export function createRecallTool({ config, projects, memory }) {
  return {
    name: 'assistant_recall',
    description:
      '按关键词检索跨会话记忆。scope=all 全部 / user 用户级 / project 项目级（缺省 all）。limit 1-20。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '检索关键词' },
        scope: { type: 'string', enum: ['all', 'user', 'project'], description: '范围（缺省 all）' },
        project: { type: 'string', description: 'scope=project 时的项目 id/路径（缺省=激活项目）' },
        limit: { type: 'number', description: '返回条数上限（1-20）' },
      },
      required: ['query'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args) {
      const query = typeof args?.query === 'string' ? args.query.trim() : ''
      if (query === '') throw new Error('query 不能为空')
      const scope = typeof args?.scope === 'string' && args.scope !== '' ? args.scope : 'all'
      if (!['all', 'user', 'project'].includes(scope)) {
        throw new Error(`scope 非法：${scope}（允许 all|user|project）`)
      }
      let projectId = null
      if (scope === 'project') {
        const ref = args?.project
        let project
        if (typeof ref === 'string' && ref !== '') {
          project = projects.get(ref)
          if (!project) throw new Error(`未找到项目：${ref}`)
        } else {
          project = projects.active()
          if (!project) throw new Error('scope=project 需要项目：传 project 参数或先 focus')
        }
        projectId = project.id
      }
      const configuredLimit = readConfigValue(config?.max_recall)
      const defaultLimit = typeof configuredLimit === 'number' && Number.isFinite(configuredLimit)
        ? Math.min(20, Math.max(1, Math.floor(configuredLimit))) : 8
      let limit = defaultLimit
      if (args?.limit !== undefined) {
        limit = Math.trunc(args.limit)
        if (!Number.isFinite(limit) || limit < 1) limit = 1
        if (limit > 20) limit = 20
      }
      let rows
      try {
        rows = memory.recall(query, { scope, projectId, limit })
      } catch (error) {
        throw new Error(`记忆检索失败：${errorMessage(error)}`)
      }
      if (rows.length === 0) {
        return `没有命中记忆（「${query}」）。`
      }
      const lines = rows.map((row) => {
        const e = row.entry
        const scopeLabel = e.scope === 'user' ? 'user' : `project:${e.project_id}`
        // 带上条目 id：联调/跨会话核对时「首条是哪个」可直接对照，不靠标题猜。
        return `[${scopeLabel}/${e.kind}/${e.status}] (${e.id}) ${e.text}`
      })
      return line(`记忆检索「${query}」（${rows.length} 条）：`, ...lines)
    },
  }
}

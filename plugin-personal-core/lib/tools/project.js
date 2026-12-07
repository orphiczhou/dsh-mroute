/**
 * assistant_project 工具：项目册登记/聚焦/更新/移除 + DSH 工作区合并展示。
 */
import { line, projectLine, errorMessage } from '../format.js'
import { canonical } from '../paths.js'

export const TOOL_NAME = 'assistant_project'

function resolveTarget(projects, args) {
  if (typeof args.id === 'string' && args.id !== '') return projects.get(args.id)
  if (typeof args.path === 'string' && args.path !== '') return projects.get(args.path)
  return undefined
}

export function createProjectTool({ ctx, config, projects }) {
  return {
    name: TOOL_NAME,
    description:
      '参谋长项目册：登记多工作区项目（list/add/focus/update/remove）。' +
      'list 合并展示 DSH 工作区（未在册的标 [未登记]）；add 会创建目录并注册 DSH 工作区；' +
      'focus 设激活项目（仅在参谋长工作区的新会话系统提示出现聚焦段）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'focus', 'update', 'remove'], description: '操作' },
        path: { type: 'string', description: '项目绝对路径（add/focus/update/remove 可用）' },
        id: { type: 'string', description: '项目 id（focus/update/remove 可用；与 path 二选一）' },
        title: { type: 'string', description: '项目标题（add/update）' },
        goal: { type: 'string', description: '项目目标（update）' },
        next: { type: 'string', description: '下一步（update）' },
        status: { type: 'string', enum: ['active', 'paused', 'done', 'blocked'], description: '项目状态（update）' },
        include_workspaces: { type: 'boolean', description: 'list 是否合并 DSH 工作区（缺省 true）' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args, exec) {
      const action = args?.action
      if (action === 'list') {
        const includeWs = args.include_workspaces !== false
        let workspaces = []
        if (includeWs && typeof ctx.workspaceRegistry?.list === 'function') {
          try {
            workspaces = await ctx.workspaceRegistry.list()
          } catch (error) {
            ctx.logger?.warn?.(`[personal-core] workspaceRegistry.list 失败（按空处理）: ${errorMessage(error)}`)
          }
        }
        const rows = projects.mergeWorkspaces(workspaces)
        const active = projects.active()
        const body = rows.map((row) => {
          if (row.workspace && !row.registered) {
            const ws = row.workspace
            return `- [未登记] ${ws.title || '(未命名工作区)'}（${ws.path}）`
          }
          const prefix = active && row.project && row.project.id === active.id ? '★ ' : '  '
          return prefix + projectLine(row.project)
        })
        return line(
          `项目册（${rows.length} 项；★=激活）`,
          ...(body.length > 0 ? body : ['（空）先用 assistant_project add <绝对路径> 登记项目']),
          active ? `激活项目：${active.title}（${active.path}）` : '当前没有激活项目；用 assistant_project focus <id|path> 设定',
        )
      }

      if (action === 'add') {
        const p = args?.path
        if (typeof p !== 'string' || p === '') throw new Error('add 需要 path（项目绝对路径）')
        let created = false
        try {
          const fs = await import('node:fs')
          fs.mkdirSync(p, { recursive: true })
        } catch (error) {
          throw new Error(`创建项目目录失败：${p}（${errorMessage(error)}）`)
        }
        let wsNote = ''
        if (typeof ctx.workspaceRegistry?.create === 'function') {
          try {
            await ctx.workspaceRegistry.create(p, typeof args.title === 'string' && args.title !== '' ? args.title : undefined)
            wsNote = '；DSH 工作区已注册'
          } catch (error) {
            ctx.logger?.warn?.(`[personal-core] workspaceRegistry.create 失败（项目册继续）: ${errorMessage(error)}`)
            wsNote = '；DSH 工作区注册失败（项目册不受影响）'
          }
        } else {
          wsNote = '；workspaceRegistry 不可用，只建目录'
        }
        const result = projects.add({ path: p, title: args.title, goal: args.goal, next: args.next, status: args.status })
        return result.created
          ? `已登记项目 ${result.project.id}：${result.project.title}（${result.project.path}）${wsNote}`
          : `项目已存在：${result.project.title}（${result.project.path}）id=${result.project.id}`
      }

      if (action === 'focus') {
        const target = resolveTarget(projects, args) ?? projects.active()
        if (!target) throw new Error('找不到要聚焦的项目：请传 id 或 path（可先 assistant_project list 核对）')
        const project = projects.setActive(target.id)
        return line(
          `已聚焦项目：${project.title}（${project.path}）`,
          `目标：${project.goal || '未设定'}`,
          `下一步：${project.next || '未设定'}`,
          `状态：${project.status}`,
          `聚焦段只注入参谋长工作区（${config?.assistant_workspace ?? 'D:\\DSH助理'}）的新会话；普通项目会话不注入。`,
        )
      }

      if (action === 'update') {
        const target = resolveTarget(projects, args)
        if (!target) throw new Error('找不到要更新的项目：请传 id 或 path')
        const patch = {}
        for (const k of ['title', 'goal', 'next', 'status']) {
          if (args[k] !== undefined) patch[k] = args[k]
        }
        const project = projects.update(target.id, patch)
        return line(
          `已更新项目：${project.title}（${project.path}）`,
          `目标：${project.goal || '未设定'}`,
          `下一步：${project.next || '未设定'}`,
          `状态：${project.status}`,
        )
      }

      if (action === 'remove') {
        const target = resolveTarget(projects, args)
        if (!target) throw new Error('找不到要移除的项目：请传 id 或 path')
        const removed = projects.remove(target.id)
        return line(
          `已从项目册移除：${removed.title}（${removed.path}）`,
          '注意：只移除册内记录——不删目录、不删 DSH 工作区、不删会话。',
        )
      }

      throw new Error(`action 非法：${String(action)}（允许 list|add|focus|update|remove）`)
    },
  }
}

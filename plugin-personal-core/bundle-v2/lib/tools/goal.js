/**
 * assistant_goal 工具：给项目定目标/下一步（set/show/clear）。P0 不写宿主 goal。
 */
import { line } from '../format.js'

export const TOOL_NAME = 'assistant_goal'

export function createGoalTool({ config, projects }) {
  return {
    name: TOOL_NAME,
    description:
      '参谋长目标管理：给项目 set 目标与下一步、show 查看、clear 清空。' +
      'project 缺省用激活项目。目标会出现在新会话的聚焦段。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['set', 'show', 'clear'], description: '操作' },
        project: { type: 'string', description: '项目 id 或路径（缺省=激活项目）' },
        goal: { type: 'string', description: '目标（set 必填）' },
        next: { type: 'string', description: '下一步（set 可选）' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args) {
      const action = args?.action
      const ref = typeof args?.project === 'string' && args.project !== '' ? args.project : undefined
      const project = ref ? projects.get(ref) : projects.active()
      if (!project) {
        throw new Error('当前没有激活项目，且未找到指定项目：先 assistant_project list / focus，或传 project 参数')
      }
      if (action === 'set') {
        if (typeof args.goal !== 'string' || args.goal.trim() === '') {
          throw new Error('set 需要 goal（目标一句话）')
        }
        const patch = { goal: args.goal.trim() }
        if (typeof args.next === 'string') patch.next = args.next.trim()
        const updated = projects.update(project.id, patch)
        return line(
          `已设定目标（${updated.title}）：${updated.goal}`,
          updated.next ? `下一步：${updated.next}` : '下一步：未设定',
        )
      }
      if (action === 'show') {
        return line(
          `项目：${project.title}（${project.path}）`,
          `目标：${project.goal || '未设定'}`,
          `下一步：${project.next || '未设定'}`,
          `状态：${project.status}`,
        )
      }
      if (action === 'clear') {
        const updated = projects.update(project.id, { goal: '', next: '' })
        return `已清空目标与下一步（${updated.title}）`
      }
      throw new Error(`action 非法：${String(action)}（允许 set|show|clear）`)
    },
  }
}

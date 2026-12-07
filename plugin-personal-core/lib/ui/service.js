/**
 * 浮窗数据与动作的 Host 侧服务：
 * - state：只读快照（聚焦项目、项目册、记忆、参谋长会话是否在线）
 * - run：快速派活（父 = 当前活着的参谋长会话）
 * - focus：切换聚焦项目
 * - openMain：聚焦 DSH 主窗口
 *
 * 所有函数都不把路径/人设内容之外的私密信息写日志；浮窗走 loopback + token。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { agentCwd } from '../assistant-scope.js'
import { canonical } from '../paths.js'
import { line, nowIso, randomName } from '../format.js'

const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/

export function findAssistantAgent(ctx, config, workingDirectory) {
  // `agents` 已在插件 inject 中声明；仍用 get 兜底，防止测试桩/旧宿主缺服务。
  const agentsService = typeof ctx?.get === 'function' ? ctx.get('agents') : ctx?.agents
  const agents = agentsService?.list?.()
  if (!Array.isArray(agents) || agents.length === 0) return undefined
  const target = canonical(config?.assistant_workspace || '')
  if (target) {
    for (const agent of agents) {
      const cwd = agentCwd(agent, workingDirectory)
      if (cwd && canonical(cwd) === target) return agent
    }
  }
  // 没有专用参谋长会话时，退回当前活着的根会话：
  // 浮窗仍可派活，只是人设注入要在 D:\DSH助理 的专用会话里才完整生效。
  for (const agent of agents) {
    if (!agent?.session?.header?.parentSession) return agent
  }
  return undefined
}

function personaName(homeDir) {
  try {
    const text = fs.readFileSync(path.join(homeDir, 'persona', 'IDENTITY.md'), 'utf8')
    const heading = /^#\s+(.+)$/m.exec(text)
    if (heading) {
      return heading[1].trim().replace(/^你是/, '').replace(/^[「『"']|[」』"']$/g, '').trim() || '参谋长'
    }
  } catch {
    // 文件缺失时用默认名。
  }
  return '参谋长'
}

function projectView(project, activeId) {
  if (!project) return null
  return {
    id: project.id,
    title: project.title,
    path: project.path,
    goal: project.goal || '',
    next: project.next || '',
    status: project.status || 'active',
    active: project.id === activeId,
    last_session_id: project.last_session_id || null,
    last_child_name: project.last_child_name || null,
    last_run_at: project.last_run_at || null,
    updated_at: project.updated_at || null,
  }
}

export function buildState({ config, projects, memory, homeDir, ctx, workingDirectory }) {
  const active = projects?.active?.() ?? null
  const all = projects?.list?.() ?? []
  const stats = memory?.stats?.() ?? { total: 0, verified: 0, candidate: 0, user: 0, project: 0, bad_lines: 0 }
  const verified = (memory?.all?.() ?? [])
    .filter((e) => e.status === 'verified')
    .sort((a, b) => String(b.updated_at ?? b.created_at ?? '').localeCompare(String(a.updated_at ?? a.created_at ?? '')))
    .slice(0, 5)
    .map((e) => ({ id: e.id, kind: e.kind, text: e.text, scope: e.scope, updated_at: e.updated_at || e.created_at }))
  const agent = findAssistantAgent(ctx, config, workingDirectory)
  return {
    generated_at: nowIso(),
    assistant: {
      name: personaName(homeDir),
      workspace: config?.assistant_workspace || '',
      online: Boolean(agent),
      session_id: agent?.session?.header?.id ?? null,
    },
    focus: projectView(active, active?.id),
    projects: all.map((p) => projectView(p, active?.id)),
    memory: {
      total: stats.total,
      verified: stats.verified,
      candidate: stats.candidate,
      user: stats.user,
      project: stats.project,
      recent: verified,
    },
    recent_runs: all
      .filter((p) => p.last_run_at)
      .sort((a, b) => String(b.last_run_at).localeCompare(String(a.last_run_at)))
      .slice(0, 4)
      .map((p) => ({ project_id: p.id, title: p.title, child: p.last_child_name, at: p.last_run_at })),
  }
}

function resolveProject(projects, ref) {
  const project = ref ? projects.get(ref) : projects.active()
  if (!project) {
    throw new Error('当前没有聚焦项目：先在浮窗或 assistant_project 里选一个项目')
  }
  return project
}

function taskPrompt(project, task) {
  return [
    `你是项目「${project.title}」的执行子会话，不是参谋长本人。`,
    `项目路径：${project.path}`,
    `项目目标：${project.goal || '未设定'}`,
    `下一步：${project.next || '未设定'}`,
    `任务：${task}`,
    '',
    '工作纪律：',
    '1. 先读项目里与任务相关的文件，再动手；不要跨出项目目录。',
    '2. 完成后用一段话汇报：做了什么、证据（文件路径/命令输出）、剩余风险。',
    '3. 需要用户决策的，明确列出选项与代价，不要擅自做不可逆操作。',
  ].join('\n')
}

/** 快速派活：父会话必须是当前活着的参谋长会话（UI 不创建隐式会话）。 */
export async function runQuickTask({ ctx, config, projects, workingDirectory }, { task, project: projectRef, name } = {}) {
  const text = typeof task === 'string' ? task.trim() : ''
  if (text === '') throw new Error('任务不能为空')
  const agent = findAssistantAgent(ctx, config, workingDirectory)
  if (!agent) {
    throw new Error(`没有活着的参谋长会话：先在「${config?.assistant_workspace || '参谋长工作区'}」打开一个会话，再派活`)
  }
  if (!ctx?.subagents?.startActivation) throw new Error('ctx.subagents 不可用，无法派发')
  const project = resolveProject(projects, projectRef)
  if (!fs.existsSync(project.path)) throw new Error(`项目目录不存在：${project.path}`)
  let childName = typeof name === 'string' && name !== '' ? name : randomName()
  if (!NAME_RE.test(childName) || childName === 'lead') childName = randomName()
  const activation = await ctx.subagents.startActivation({
    provider: 'spawn',
    label: `project:${project.title}`,
    name: childName,
    prompt: [{ type: 'text', text: taskPrompt(project, text) }],
    parent: agent,
    delivery: 'parent',
    cwd: project.path,
  })
  void activation.result?.catch?.(() => {})
  projects.update(project.id, {
    last_session_id: activation.childId,
    last_child_name: activation.name,
    last_run_at: nowIso(),
  })
  return {
    ok: true,
    message: line(
      `已派发给「${project.title}」子会话 ${activation.name}（${activation.childId}）`,
      '完成通知会自动回到参谋长会话；浮窗可稍后刷新查看。',
    ),
    child_id: activation.childId,
    project_id: project.id,
  }
}

export function focusProject(projects, ref) {
  if (typeof ref !== 'string' || ref === '') throw new Error('缺少项目 id')
  return projects.setActive(ref)
}

/** 聚焦 DSH 桌面主窗口；dsh web 没有主窗口时静默返回 false。 */
export function openMainWindow(platform = process.platform) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (platform === 'win32') {
    const child = spawn('cmd', ['/c', 'start', '', 'dsh://open'], { stdio: 'ignore', windowsHide: true, env })
    child.once('error', () => {})
    return true
  }
  if (platform === 'darwin') {
    const child = spawn('open', ['dsh://open'], { stdio: 'ignore', env })
    child.once('error', () => {})
    return true
  }
  return false
}

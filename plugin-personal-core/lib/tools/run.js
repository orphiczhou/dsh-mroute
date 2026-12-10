/**
 * assistant_run / assistant_continue 工具：项目子会话派发与续聊。
 *
 * 关键纪律（任务书 §4.3）：
 * - startActivation 返回的 result 是 Promise——绝不 await（否则工具挂到任务结束）；
 *   挂 .catch(() => {}) 防 unhandled，完成通知自动回父会话。
 * - 同树走 sendMessage；跨树报 UNAUTHORIZED 时降级为 ctx.agents.resume/get + agent.followup，
 *   恢复持久化会话继续（换参谋长会话后仍能接上），同样只投递不等待。
 */
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { line, nowIso, randomName, errorMessage } from '../format.js'
import { startChild, validateDispatchArgs, DispatchError } from './dispatch.js'

/** 中文错误转译：可辨识的宿主错误码给可操作建议，否则原样透传。 */
function friendlySubagentError(error, action) {
  const code = error?.code || ''
  const msg = errorMessage(error)
  if (code === 'ACTIVATION_LIMIT_REACHED') {
    return `子会话容量已满（默认 8 个）：等现有子会话完成，或用 assistant_continue 续用已有子会话。原始错误：${msg}`
  }
  if (code === 'PROVIDER_NOT_FOUND' || code === 'PROVIDER_CHANGED') {
    return `子会话后端 spawn 不可用（${msg}）：检查 dsh-subagent-spawn-in-process 是否已装载。`
  }
  if (code === 'DEPTH_EXCEEDED') {
    return `超出子会话深度限制（${msg}）：请回到父会话/根会话执行 assistant_${action}。`
  }
  if (code === 'UNAUTHORIZED' || code === 'AGENT_NOT_FOUND' || code === 'NOT_RESUMABLE' || code === 'CONTINUATION_UNAVAILABLE') {
    return `无法继续该子会话：会话不存在、已归档/删除，或不可恢复。请在当前会话重新 assistant_run；` +
      `若子会话仍存在，也可回到创建它的那个参谋长会话继续。原始错误：${msg}`
  }
  return `assistant_${action} 失败：${msg}`
}

/** 跨树授权类错误：命中则走恢复会话降级（不同宿主 build 的码值/文案可能不同）。 */
function isCrossTreeError(error) {
  const code = String(error?.code || '')
  if (code === 'UNAUTHORIZED' || /unauthori[sz]ed/i.test(code)) return true
  const msg = errorMessage(error)
  return /unauthori[sz]ed/i.test(msg) ||
    /membership in the active tree/i.test(msg) ||
    /not allowed for this session/i.test(msg)
}

/** 取 ctx.agents：本插件未 inject agents，优先走宿主同进程服务目录 ctx.get('agents')。 */
function resolveAgentsService(ctx) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const agents = ctx.get('agents')
      if (agents) return agents
    }
  } catch {
    // 忽略：继续尝试直接属性
  }
  try {
    return ctx.agents
  } catch {
    return undefined
  }
}

/** 恢复出的 Agent 按 UserMessage 投递：followup/steer 直接把消息对象放进 inbox。 */
function createContinuationMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

/** 向恢复出的 Agent 投递一条用户消息；只投递，不等待对方处理完。 */
function deliverToAgent(target, text) {
  const message = createContinuationMessage(text)
  if (typeof target?.followup === 'function') {
    target.followup(message)
    return 'followup'
  }
  if (typeof target?.steer === 'function') {
    target.steer(message)
    return 'steer'
  }
  throw new Error('恢复出的子会话不支持 followup/steer')
}

/**
 * 跨树授权的降级路径：恢复持久化会话（或取活 Agent），再用 followup/steer 投递。
 * 不 await 子会话完成，只投递消息并立即返回。
 */
async function continueViaResume(ctx, project, text, exec) {
  const sessionId = project.last_session_id
  const agents = resolveAgentsService(ctx)
  if (!agents || (typeof agents.resume !== 'function' && typeof agents.get !== 'function')) {
    throw new Error('无法继续该子会话：当前进程取不到 ctx.agents，无法恢复跨参谋长会话的会话；请在本会话重新 assistant_run。')
  }
  let target
  let resumeError
  if (typeof agents.resume === 'function') {
    try {
      const handle = await agents.resume({ resumeSessionId: sessionId, signal: exec?.signal })
      target = handle?.agent ?? handle
    } catch (error) {
      resumeError = error
    }
  }
  if (!target && typeof agents.get === 'function') {
    try {
      target = agents.get(sessionId)
    } catch (error) {
      resumeError = resumeError ?? error
    }
  }
  if (!target) {
    const reason = resumeError ? errorMessage(resumeError) : '会话未在恢复列表中找到'
    throw new Error(
      `无法继续该子会话：跨参谋长会话投递被拒后，恢复会话也失败（${reason}）。` +
      '请确认子会话未被归档/删除、宿主已启用 dsh-session-persistence，或在当前会话重新 assistant_run。',
    )
  }
  let via
  try {
    via = deliverToAgent(target, text)
  } catch (error) {
    throw new Error(`无法继续该子会话：会话已恢复，但投递消息失败（${errorMessage(error)}）。请在本会话重新 assistant_run。`)
  }
  return `已通过恢复会话继续（跨参谋长会话）：消息已投递给子会话 ${project.last_child_name || sessionId}（mode=${via}）；对方会在下一步处理。`
}

function resolveProject(projects, ref) {
  const project = ref ? projects.get(ref) : projects.active()
  if (!project) {
    throw new Error('当前没有激活项目，且未找到指定项目：先 assistant_project list / focus，或传 project 参数')
  }
  return project
}

export function createRunTool({ ctx, config, projects }) {
  return {
    name: 'assistant_run',
    description:
      '参谋长派活：在项目目录里起一个执行子会话跑任务（spawn，cwd=项目路径），任务书自带项目目标/下一步与工作纪律。' +
      '完成通知自动回本会话；后续用 assistant_continue 续聊。project 缺省=激活项目。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', description: '项目 id 或路径（缺省=激活项目）' },
        task: { type: 'string', description: '任务描述（自包含：做什么、验收标准）' },
        name: { type: 'string', description: '子会话名（可选，1-32 位小写字母/数字/连字符，字母开头，不能是 lead）' },
        description: { type: 'string', description: '子会话短标签（可选，≤200 字符）' },
        provider: { type: 'string', description: '模型 provider（可选；与 model 成对；不传继承父会话）' },
        model: { type: 'string', description: '模型 id（可选；与 provider 成对；不传继承父会话）' },
        reasoning_effort: { type: 'string', description: '思考等级 off|low|high|max（可选；仅指定模型时生效）' },
        cwd: { type: 'string', description: '工作目录（可选，缺省=项目路径；须存在且在允许根内）' },
        output_schema: { type: 'object', description: '可选 JSON schema，根必须是 object' },
      },
      required: ['task'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args, exec) {
      const agent = exec?.agent
      if (!agent) throw new Error('assistant_run 需要会话上下文（exec.agent 缺失）：请在模型会话中调用')
      const subagents = ctx?.subagents
      if (!subagents || typeof subagents.startActivation !== 'function') {
        throw new Error('ctx.subagents 服务不可用：assistant_run 需要装载 dsh-subagent（+ spawn provider）。')
      }
      const project = resolveProject(projects, args?.project)
      if (!existsSync(project.path)) {
        throw new Error(`项目目录不存在：${project.path}。先 assistant_project add <路径> 重新登记（add 会创建目录）。`)
      }
      const task = typeof args?.task === 'string' ? args.task.trim() : ''
      if (task === '') throw new Error('task 不能为空')
      // 与 assistant_dispatch 共用参数校验；applyDefaults=false 保留“不传继承父路由”的旧行为。
      const spec = validateDispatchArgs({ ...args, prompt: task })
      const prompt = [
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
      let result
      try {
        result = await startChild({
          ctx,
          config,
          projects,
          exec,
          spec,
          prompt,
          label: spec.description || `project:${project.title}`,
          name: spec.name || randomName(),
          applyDefaults: false,
          fallbackCwd: project.path,
          extraRoots: [project.path],
        })
      } catch (error) {
        if (error instanceof DispatchError) throw error
        throw new Error(friendlySubagentError(error, 'run'))
      }
      const activation = result.activation
      projects.update(project.id, {
        last_session_id: activation.childId,
        last_child_name: activation.name,
        last_run_at: nowIso(),
      })
      const routeLine = result.route
        ? `模型路由：${result.route.provider}/${result.route.model}（effort=${result.route.effort}）`
        : ''
      return line(
        `已派发到项目「${project.title}」子会话 ${activation.name}（${activation.childId}）`,
        routeLine,
        '完成通知会自动回到本会话；可用 assistant_continue 续聊。',
      )
    },
  }
}

export function createContinueTool({ ctx, config, projects }) {
  return {
    name: 'assistant_continue',
    description:
      '参谋长续聊：向该项目上一个执行子会话（assistant_run 创建）追加消息继续推进。' +
      '同一棵 subagent 树内直接投递；换参谋长会话（跨树）时自动恢复该持久化会话再投递，不等待对方完成。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        project: { type: 'string', description: '项目 id 或路径（缺省=激活项目）' },
        message: { type: 'string', description: '要发给子会话的消息' },
      },
      required: ['message'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args, exec) {
      const agent = exec?.agent
      if (!agent) throw new Error('assistant_continue 需要会话上下文（exec.agent 缺失）：请在模型会话中调用')
      const subagents = ctx?.subagents
      if (!subagents || typeof subagents.sendMessage !== 'function') {
        throw new Error('ctx.subagents 服务不可用：assistant_continue 需要装载 dsh-subagent。')
      }
      const project = resolveProject(projects, args?.project)
      if (!project.last_session_id) {
        throw new Error(`项目「${project.title}」还没有执行子会话：先用 assistant_run 派发一次。`)
      }
      const message = typeof args?.message === 'string' ? args.message.trim() : ''
      if (message === '') throw new Error('message 不能为空')
      let messageId
      try {
        messageId = await subagents.sendMessage(agent, project.last_session_id, [{ type: 'text', text: message }], { signal: exec?.signal })
      } catch (error) {
        // 跨树授权失败：恢复该项目保留的持久化会话，用 followup/steer 继续投递。
        if (!isCrossTreeError(error)) throw new Error(friendlySubagentError(error, 'continue'))
        const resumed = await continueViaResume(ctx, project, message, exec)
        projects.update(project.id, { last_run_at: nowIso() })
        return resumed
      }
      projects.update(project.id, { last_run_at: nowIso() })
      return `已发送给子会话 ${project.last_child_name || project.last_session_id}（messageId=${messageId}）；对方会在下一步处理。`
    },
  }
}

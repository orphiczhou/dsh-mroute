/**
 * 参谋长会话判定：systemPrompt variable 的 context 是否属于参谋长工作区。
 *
 * 纪律（任务书 §4.1/§5.6）：variable provider 必须同步返回。
 * 优先读 `workingDirectory.get(session)`（宿主同步投影：subagent 的 header.cwd 是父会话
 * 工作区，真正的 cwd 在 workingDirectory 投影里）；没有该服务时回退 header.cwd。
 * 两者都缺失就返回 false（变量返回 ''，section 自然消失）。
 */
import { canonical } from './paths.js'
import { readConfigValue } from './config-value.js'

/**
 * 从 AssembleContext 取 Agent：
 * context.agent 优先；否则 context.scope 形如含 session 的对象（Agent）才可用。
 */
export function agentOf(context) {
  if (!context || typeof context !== 'object') return undefined
  if (context.agent && typeof context.agent === 'object') return context.agent
  const scope = context.scope
  if (scope && typeof scope === 'object' && 'session' in scope) return scope
  return undefined
}

/** 取 Agent 的有效工作目录（同步；workingDirectory 投影优先，回退 header.cwd）。 */
export function agentCwd(agent, workingDirectory) {
  if (workingDirectory && typeof workingDirectory.get === 'function' && agent?.session) {
    try {
      const cwd = workingDirectory.get(agent.session)
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch {
      // 投影不可用时回退 header。
    }
  }
  const cwd = agent?.session?.header?.cwd
  return typeof cwd === 'string' && cwd !== '' ? cwd : null
}

/** 取 Agent 会话 id（缓存键；缺失返回 null）。 */
export function agentSessionId(agent) {
  const id = agent?.session?.header?.id
  return typeof id === 'string' && id !== '' ? id : null
}

/**
 * 是否参谋长会话：
 * - identity_scope === 'all' → 恒 true（所有 Agent 会话注入）。
 * - 否则 cwd === assistant_workspace（规范化比较）。
 * 无 Agent / 无 cwd → false。
 */
export function isAssistantSession(context, config, workingDirectory) {
  const scope = readConfigValue(config?.identity_scope)
  if (scope === 'all') return true
  if (scope !== undefined && scope !== 'assistant' && scope !== 'all') {
    // 非法配置值按保守处理：仅助理工作区注入。
  }
  const agent = agentOf(context)
  const cwd = agentCwd(agent, workingDirectory)
  if (cwd === null) return false
  const assistant = readConfigValue(config?.assistant_workspace)
  if (typeof assistant !== 'string' || assistant === '') return false
  return canonical(cwd) === canonical(assistant)
}

/** 是否参谋长 preset（权限/开关的唯一角色依据）。 */
export function isChiefPresetAgent(agent) {
  return agent?.session?.header?.agentPreset === 'chief'
}

/**
 * 是否「参谋长区域」会话：**只按工作目录判定**（cwd === assistant_workspace）。
 *
 * 2026-12-10 用户裁决（m15138）：chief preset 不再单独视为参谋长区域——否则在其它
 * 工作区打开的指挥官/参谋长会话也会被套上 fs guard 与工具开关，出现「跨区限制」，
 * 导致别的项目里执行不了命令、写不了文件。cwd 不可解析时一律按「非参谋长区域」
 * 处理（宁可少限制，也不跨区拦人）；preset 只影响工具可见性，不再放大权限范围。
 */
export function isAssistantRegion(agent, config, workingDirectory) {
  const cwd = agentCwd(agent, workingDirectory)
  if (cwd === null) return false
  const assistant = readConfigValue(config?.assistant_workspace)
  if (typeof assistant !== 'string' || assistant === '') return false
  return canonical(cwd) === canonical(assistant)
}

/**
 * 是否「第一层会话」（root）：没有 parentSession 的顶层会话。
 *
 * 2026-12-10 用户裁决：跨会话桥是全局能力，不再按工作区白名单限制；
 * 凡是第一层会话都能读写任意已存在会话（子会话仍不能，避免工具面污染）。
 * 跨区委派的结构约束同样以「第一层」为界：只能派到区域根，不能越俎代庖。
 */
export function isRootAgent(agent) {
  const header = agent?.session?.header
  if (!header || typeof header !== 'object') return false
  return !header.parentSession
}

/**
 * personal-core — P2.1 去 UI 化后的纯 host 内核（供 orb 融合版复用）。
 *
 * 四导出：name / inject / Config / apply。
 * inject：tools（15 个 assistant_* 工具：核心 8 + 技能 3 + 值守 1 + LAN 1 + 跨会话 2；含 P4-B dispatch、P7-G1 read/send）、systemPrompt（3 section + 3 variable）、
 * workspaceRegistry（assistant 工作区登记）、subagents（assistant_dispatch / run / continue）、
 * agents（assistant_continue 跨树恢复用）。
 * 浮窗/聊天/assistant_ui 已删除（P2.1）：Electron 壳与聊天会话由 orb 融合版承载。
 * 可选服务缺席时对应工具执行期报中文错误，插件照常激活（可选服务纪律）。
 *
 * 红线自查：无 llm/stream、无 agent/request、无 systemPrompt/assemble 监听、无 tools.guard；
 * 变量 provider 全部同步返回（assemble 无 await）；工具 schema 无 type 数组；
 * 每个工具独立平级 try 注册，一个失败不连坐。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Config } from './lib/config-schema.js'
import { readConfigValue } from './lib/config-value.js'
import { dshHome, ensureDirs } from './lib/paths.js'
import { isAssistantRegion, isRootAgent, isChiefPresetAgent } from './lib/assistant-scope.js'
import {
  ensurePersonaFiles,
  buildIdentityBlock,
  buildOperatingBlock,
  buildFocusBlock,
  buildMemoryBlock,
  verifyPersona,
  personaDiff,
} from './lib/persona.js'
import { ProjectStore } from './lib/projects.js'
import { MemoryStore } from './lib/memory.js'
import { createProjectTool } from './lib/tools/project.js'
import { createGoalTool } from './lib/tools/goal.js'
import { createRunTool, createContinueTool } from './lib/tools/run.js'
import { createDispatchTool } from './lib/tools/dispatch.js'
import { createRememberTool, createRecallTool } from './lib/tools/memory.js'
import { createBriefTool } from './lib/tools/brief.js'
import { createSkillTools } from './lib/skills/tools.js'
import { createSkillRunTool } from './lib/skills/run.js'
import { createDialogTools } from './lib/tools/dialog.js'
import { skillIndexSection } from './lib/skills/prompt.js'
import { createWatchTools } from './lib/watch/tools.js'
import { startWatchLoop, stopWatchLoop } from './lib/watch/runner.js'
import { createFsGuard } from './lib/fs-guard.js'
import { errorMessage } from './lib/format.js'

export const name = 'personal-core'
export const inject = [
  'systemPrompt',
  'tools',
  'workspaceRegistry',
  'subagents',
  'agents',
  'sessionController',
  'sessions',
]
export { Config }

const PLUGIN_PERSONA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'persona')

/** systemPrompt section 顺序：错开 mroute 116.x，落在高阶工具段之后。 */
const SECTION_ORDERS = { identity: 8900, focus: 8950, operating: 8960, memory: 8970, skills: 8990 }

export async function apply(ctx, config) {
  const logger = ctx.logger ?? { info() {}, warn() {}, error() {} }
  const homeDir = dshHome()
  // 0.3.0-rc.2：ctx.tools.register(tool, { when }) 已移除；条件工具改挂 AgentToolRegistry，
  // 通过 include 进 ctx.tools，再用 set(agent, names) 按会话控制可见性（agent/created + 设置更新时同步）。
  const toolRegistry = new AgentToolRegistry()
  const toolGates = new Map()
  const registerTool = (tool, gate, label) => {
    const dispose = toolRegistry.register(tool)
    if (typeof gate === 'function') toolGates.set(tool.name, gate)
    ctx.effect(() => dispose, label)
  }

  // 持久层：目录 + 默认人设 + store。
  try {
    ensureDirs(homeDir)
    ensurePersonaFiles(homeDir, PLUGIN_PERSONA_DIR)
  } catch (error) {
    logger.warn?.(`[personal-core] 初始化目录/人设失败（继续加载，工具将按需重试）: ${errorMessage(error)}`)
  }

  // 人设漂移核验（P4-F 接线）：启动时对账一次；漂移只告警，不重写、不阻断。
  try {
    const personaState = verifyPersona(homeDir)
    if (personaState.drift) {
      const changes = personaDiff(homeDir).changes
      const brief = changes.slice(0, 3).map((item) => `${item.file}:${item.change}`).join('；')
      logger.warn?.(`[personal-core] 人设文件已改动（${personaState.changed_files?.length ?? 0} 处）：${brief}`)
    }
  } catch (error) {
    logger.debug?.(`[personal-core] 人设漂移核验跳过: ${errorMessage(error)}`)
  }
  let projects
  let memory
  try {
    projects = new ProjectStore(homeDir, ctx)
  } catch (error) {
    logger.error?.(`[personal-core] ProjectStore 加载失败: ${errorMessage(error)}`)
    projects = null
  }
  try {
    memory = new MemoryStore(homeDir, ctx)
  } catch (error) {
    logger.error?.(`[personal-core] MemoryStore 加载失败: ${errorMessage(error)}`)
    memory = null
  }

  // 每日记忆升级（P4-F 接线）：启动时幂等跑一次 promoteDaily，失败只写 debug 日志。
  if (memory) {
    void (async () => {
      try {
        const promoted = memory.promoteDaily({ days: 7, minCount: 2 })
        logger.debug?.(
          `[personal-core] promoteDaily 完成：扫描 ${promoted.scanned?.files ?? 0} 个 daily 文件，升级 ${promoted.candidates?.length ?? 0} 条`,
        )
      } catch (error) {
        logger.debug?.(`[personal-core] promoteDaily 跳过: ${errorMessage(error)}`)
      }
    })()
  }

  const autoCreateAssistantWorkspace = readConfigValue(config?.auto_create_assistant_workspace) === true
  const assistantWorkspace = readConfigValue(config?.assistant_workspace)
  const assistantWorkspacePath = typeof assistantWorkspace === 'string' && assistantWorkspace.trim() !== ''
    ? assistantWorkspace.trim() : 'D:\\DSH助理'

  // assistant workspace 异步启动：mkdir + workspaceRegistry.create；失败只 warn，不阻塞 apply。
  if (autoCreateAssistantWorkspace) {
    void (async () => {
      try {
        fs.mkdirSync(assistantWorkspacePath, { recursive: true })
      } catch (error) {
        logger.warn?.(`[personal-core] 无法创建助理工作区目录 ${assistantWorkspacePath}: ${errorMessage(error)}`)
        return
      }
      try {
        await ctx.workspaceRegistry?.create?.(assistantWorkspacePath, '参谋长工作区')
      } catch (error) {
        logger.warn?.(`[personal-core] workspaceRegistry.create 失败（目录已建，项目册不受影响）: ${errorMessage(error)}`)
      }
    })()
  }

  // 有效 cwd 的同步来源：workingDirectory 投影（subagent 的 header.cwd 是父会话目录）。
  const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined

  // 工具/guard 只在指挥官（chief preset）会话里生效；其他会话看不到 assistant_*，
  // 也不会被 fs guard 误伤。全局挂载 personal-core 是为了设置命名空间。
  const isChiefAgent = (agent) => isChiefPresetAgent(agent)

  // 设置页「工具开关」：禁用清单每次 when 求值时现读，保存后新 turn 即生效。
  const isToolDisabled = (toolName) => {
    const list = readConfigValue(config?.disabled_tools)
    return Array.isArray(list) && list.includes(toolName)
  }
  const chiefWhen = (toolName) => ({ agent }) => isChiefAgent(agent) && !isToolDisabled(toolName)

  // 区域边界（用户 m14587 明确）：所有权限 / guard / 开关只作用于「参谋长区域」的会话——
  // 即参谋长 preset，或工作目录就是参谋长工作区的会话。其他工作区的会话零影响，
  // 避免「在别的项目里也被参谋长的执行开关限制」这种跨区泄漏。
  const isAssistantRegionAgent = (agent) => isAssistantRegion(agent, config, workingDirectory)

  // P7.1 双向桥（2026-12-10 用户裁决）：桥接是**全局能力**，不再按工作区白名单限制。
  // 参谋长 / 任意第一层会话都可读写任意已存在会话；子会话不给桥工具（避免工具面污染）。
  // 跨区委派的结构约束是「只到第一层」：不能直接派到别人已有的根下面。
  const isRootAgentSession = (agent) => isRootAgent(agent)
  const dialogWhen = (toolName) => ({ agent }) =>
    (isChiefAgent(agent) || isRootAgentSession(agent)) && !isToolDisabled(toolName)

  // 宿主随 agent 挂载的会话内置工具：它们注册在 agent 自己的 scope 层，
  // tools.restrict 无法隐藏（只认全局名），只能走 tools.guard 做执行级阻断。
  const SESSION_TOOL_NAMES = Object.freeze([
    'read', 'write', 'edit', 'glob', 'grep', 'pwsh',
    'working_directory', 'todo_write', 'ask_user_question',
    'web_search', 'web_fetch', 'load_workspace_dependencies',
  ])

  // P6.10 执行类工具（默认不给参谋长；设置页 allow_exec=true 才放行）。
  // 名字按本机日志与工具面整理；实际不存在的名字会在 restrict 前被 restrictableNames 过滤掉。
  const EXEC_TOOL_NAMES = Object.freeze([
    'pwsh', 'bash',
    'terminal_open', 'terminal_send', 'terminal_close', 'terminal_list',
    'terminal_read', 'terminal_signal', 'terminal_resize', 'terminal_create',
  ])

  // ── systemPrompt：3 section + 3 variable ─────────────────────────
  // 变量 provider 必须**同步**返回（宿主 assemble 无 await）；非参谋长会话返回 ''，
  // 引用变量的 section 随之变空被宿主丢弃，不污染普通会话。
  const promptDisposers = []
  const variableCache = new Map() // sessionId -> memory block（会话内字节稳定）
  const registerPrompt = (label, fn) => {
    try {
      const dispose = fn()
      if (typeof dispose === 'function') promptDisposers.push(dispose)
    } catch (error) {
      logger.error?.(`[personal-core] systemPrompt ${label} 注册失败: ${errorMessage(error)}`)
    }
  }
  if (typeof ctx.systemPrompt?.section === 'function' && typeof ctx.systemPrompt?.variable === 'function') {
    registerPrompt('variable:identity', () =>
      ctx.systemPrompt.variable('personal_core_identity', (context) =>
        buildIdentityBlock(context, config, homeDir, workingDirectory)))
    registerPrompt('variable:focus', () =>
      ctx.systemPrompt.variable('personal_core_focus', (context) =>
        buildFocusBlock(context, config, projects, workingDirectory)))
    // P7.6 工作规则（M0 AGENTS/TOOLS/HEARTBEAT 移植）：与聚焦分开，只参谋长会话注入。
    registerPrompt('variable:operating', () =>
      ctx.systemPrompt.variable('personal_core_operating', (context) =>
        buildOperatingBlock(context, config, homeDir, workingDirectory)))
    registerPrompt('variable:memory', () =>
      ctx.systemPrompt.variable('personal_core_memory', (context) =>
        buildMemoryBlock(context, config, memory, projects, variableCache, workingDirectory)))
    registerPrompt('section:identity', () =>
      ctx.systemPrompt.section({
        name: 'tool:personal-core:identity',
        order: SECTION_ORDERS.identity,
        text: '{{personal_core_identity}}',
      }))
    registerPrompt('section:focus', () =>
      ctx.systemPrompt.section({
        name: 'tool:personal-core:focus',
        order: SECTION_ORDERS.focus,
        text: '{{personal_core_focus}}',
      }))
    registerPrompt('section:memory', () =>
      ctx.systemPrompt.section({
        name: 'tool:personal-core:memory',
        order: SECTION_ORDERS.memory,
        text: '{{personal_core_memory}}',
      }))
    registerPrompt('section:operating', () =>
      ctx.systemPrompt.section({
        name: 'tool:personal-core:operating',
        order: SECTION_ORDERS.operating,
        text: '{{personal_core_operating}}',
      }))
    // P4-D 专属技能索引：confirmed 技能列表（空目录时 section 为空被宿主丢弃）。
    registerPrompt('variable:skills', () =>
      ctx.systemPrompt.variable('personal_core_skills', (context) =>
        skillIndexSection(context, config, { homeDir, workingDirectory })))
    registerPrompt('section:skills', () =>
      ctx.systemPrompt.section({
        name: 'tool:personal-core:skills',
        order: SECTION_ORDERS.skills,
        text: '{{personal_core_skills}}',
      }))
  } else {
    logger.warn?.('[personal-core] ctx.systemPrompt.section/variable 不可用，人设/聚焦/记忆段未注入')
  }
  if (promptDisposers.length > 0) {
    // ctx.effect 的回调是「现在执行、返回 disposer」，不是 onDispose；
    // 若在此直接 dispose，注册会立刻被撤销（P0 首轮身份不注入的根因）。
    ctx.effect(() => () => { for (const dispose of promptDisposers) dispose() }, 'personal-core: systemPrompt')
  }

  // ── 8 个工具：独立平级 try 注册 ─────────────────────────────────
  const deps = { ctx, config, projects, memory, homeDir }
  // 各工具依赖的 store（按名字声明；缺哪个就执行期报中文错误，不连坐其它工具）。
  const needsProjects = ['assistant_project', 'assistant_goal', 'assistant_dispatch', 'assistant_run', 'assistant_continue', 'assistant_remember', 'assistant_recall', 'assistant_brief']
  const needsMemory = ['assistant_remember', 'assistant_recall', 'assistant_brief']
  const toolFactories = [
    ['assistant_project', createProjectTool],
    ['assistant_goal', createGoalTool],
    ['assistant_dispatch', createDispatchTool],
    ['assistant_run', createRunTool],
    ['assistant_continue', createContinueTool],
    ['assistant_remember', createRememberTool],
    ['assistant_recall', createRecallTool],
    ['assistant_brief', createBriefTool],
  ]
  if (typeof ctx.tools?.include === 'function') {
    for (const [toolName, factory] of toolFactories) {
      try {
        const tool = factory(deps)
        const needsP = needsProjects.includes(toolName)
        const needsM = needsMemory.includes(toolName)
        const definition = {
          ...tool,
          async execute(args, exec) {
            void publishToolCatalog()
            if (needsP && !projects) throw new Error('项目册不可用（加载失败，见插件日志）；修复 projects.json 后重载插件')
            if (needsM && !memory) throw new Error('记忆库不可用（加载失败，见插件日志）；修复 memory.jsonl 后重载插件')
            return tool.execute(args, exec)
          },
        }
        registerTool(definition, chiefWhen(toolName), `personal-core: ${toolName} tool`)
      } catch (error) {
        logger.error?.(`[personal-core] ${toolName} 注册失败: ${errorMessage(error)}`)
      }
    }
  } else {
    logger.warn?.('[personal-core] ctx.tools.include 不可用，assistant_* 工具未注册')
  }

  // ── P4-D 专属技能工具（assistant_skill / assistant_skill_index）────────
  if (typeof ctx.tools?.include === 'function' && readConfigValue(config?.skills_enabled) !== false) {
    try {
      const skillTools = createSkillTools({ ctx, config, homeDir })
      for (const tool of Array.isArray(skillTools) ? skillTools : []) {
        if (!tool?.name) continue
        try {
          registerTool(tool, chiefWhen(tool.name), `personal-core: ${tool.name} tool`)
        } catch (error) {
          logger.error?.(`[personal-core] ${tool.name} 注册失败: ${errorMessage(error)}`)
        }
      }
    } catch (error) {
      logger.warn?.(`[personal-core] 技能工具注册跳过: ${errorMessage(error)}`)
    }
  }

  // ── P4 审计修复：assistant_skill_run（技能脚本执行门）─────────────────
  // 始终注册（即使 skills_enabled=false），由 execute 内 fail-closed 报中文错误。
  if (typeof ctx.tools?.include === 'function') {
    try {
      const runTool = createSkillRunTool({ ctx, config, homeDir })
      registerTool(runTool, chiefWhen('assistant_skill_run'), 'personal-core: assistant_skill_run tool')
    } catch (error) {
      logger.error?.(`[personal-core] assistant_skill_run 注册失败: ${errorMessage(error)}`)
    }
  }

  // ── P7-G1 跨会话对话：assistant_session_read / assistant_session_send / assistant_session_list ─
  // 用户 m14485：参谋长会话读目标会话 + 代用户投递（dry-run → 确认 → 投递）。
  // 安全门（确认/限流/审计/归档过滤）全在 dialog.js execute 内 fail-closed。
  // 用户 m14587：只开放「跨会话对话」工具给参谋长区域与会话桥白名单里的 root 会话；
  // 执行开关 / fs 写入 guard 不因此扩展到其他工作区。P7.5.2 补 G2 会话枚举（session_list）。
  if (typeof ctx.tools?.include === 'function') {
    try {
      for (const tool of createDialogTools({ ctx, config, homeDir })) {
        if (!tool?.name) continue
        try {
          registerTool(tool, dialogWhen(tool.name), `personal-core: ${tool.name} tool`)
        } catch (error) {
          logger.error?.(`[personal-core] ${tool.name} 注册失败: ${errorMessage(error)}`)
        }
      }
    } catch (error) {
      logger.warn?.(`[personal-core] 跨会话工具注册跳过: ${errorMessage(error)}`)
    }
  }

  // ── P4-E 值守：assistant_watch 工具 + 60s 心跳（空 tick 零成本）────────
  // 默认关闭（opt-in，审计 M-1）：只有显式 watch.enabled=true 才挂工具与起心跳。
  const watchEnabled = readConfigValue(config?.watch)?.enabled === true
  if (!watchEnabled) {
    logger.debug?.('[personal-core] 值守已关闭（opt-in）：设置页「值守」watch.enabled=true 才启动 60s 心跳')
  }
  if (watchEnabled && typeof ctx.tools?.include === 'function') {
    try {
      for (const tool of createWatchTools({ ctx, config })) {
        if (!tool?.name) continue
        try {
          registerTool(tool, chiefWhen(tool.name), `personal-core: ${tool.name} tool`)
        } catch (error) {
          logger.error?.(`[personal-core] ${tool.name} 注册失败: ${errorMessage(error)}`)
        }
      }
    } catch (error) {
      logger.warn?.(`[personal-core] 值守工具注册跳过: ${errorMessage(error)}`)
    }
    try {
      const loop = startWatchLoop(ctx, config, { homeCwd: assistantWorkspacePath })
      ctx.effect(() => () => {
        try { loop.stop() } catch { /* 尽力停 */ }
        stopWatchLoop()
      }, 'personal-core: watch loop')
      logger.info?.(`[personal-core] 值守心跳已启动（${loop.intervalMs}ms）`)
    } catch (error) {
      logger.warn?.(`[personal-core] 值守心跳启动跳过: ${errorMessage(error)}`)
    }
  }

  // ── P4-C LAN 工具：动态挂载（失败必须可见，不再静默）───────────────
  // 审计 S-1：文件存在但导出缺失/注册抛错时，旧实现静默跳过 → 「插件活着但工具不存在」。
  if (typeof ctx.tools?.include === 'function') {
    let lanMod = null
    try {
      lanMod = await import('./lib/tools/lan.js')
    } catch (error) {
      logger.warn?.(`[personal-core] assistant_lan 加载失败（工具未注册）: ${errorMessage(error)}`)
    }
    if (lanMod) {
      if (typeof lanMod.createLanTool !== 'function') {
        logger.warn?.('[personal-core] assistant_lan 未注册：lib/tools/lan.js 缺少 createLanTool 导出')
      } else {
        try {
          const lanTool = lanMod.createLanTool(ctx, config)
          const shapeOk = lanTool
            && typeof lanTool.name === 'string' && lanTool.name !== ''
            && typeof lanTool.execute === 'function'
            && lanTool.parameters && typeof lanTool.parameters === 'object'
          if (!shapeOk) {
            logger.warn?.('[personal-core] assistant_lan 未注册：createLanTool 返回形状不合法（需 name/parameters/execute）')
          } else {
            registerTool(lanTool, chiefWhen('assistant_lan'), 'personal-core: lan tool')
            logger.info?.('[personal-core] assistant_lan 已注册')
          }
        } catch (error) {
          logger.warn?.(`[personal-core] assistant_lan 注册失败: ${errorMessage(error)}`)
        }
      }
    }
  }

  // ── 0.3.0 工具注册表：include 进全局层，按会话 set 可见工具 ────────────
  const syncAgentToolSet = (agent) => {
    if (!agent) return
    try {
      const names = []
      for (const [toolName, gate] of toolGates) {
        try {
          if (gate({ agent })) names.push(toolName)
        } catch {
          /* 单个 gate 失败不影响其他工具 */
        }
      }
      toolRegistry.set(agent, names)
    } catch (error) {
      logger.debug?.(`[personal-core] 工具可见性同步跳过: ${errorMessage(error)}`)
    }
  }
  if (typeof ctx.tools?.include === 'function') {
    try {
      const disposeInclude = ctx.tools.include(toolRegistry)
      ctx.effect(() => disposeInclude, 'personal-core: include tool registry')
      logger.info?.(`[personal-core] 条件工具注册表已挂载（${toolGates.size} 个）`)
    } catch (error) {
      logger.error?.(`[personal-core] 工具注册表 include 失败: ${errorMessage(error)}`)
    }
  }
  if (ctx.agents && typeof ctx.agents.list === 'function') {
    try {
      for (const agent of ctx.agents.list()) syncAgentToolSet(agent)
    } catch (error) {
      logger.debug?.(`[personal-core] 现有会话工具可见性同步跳过: ${errorMessage(error)}`)
    }
  }
  if (typeof ctx.on === 'function') {
    // 预设/模型等会话状态变化后重新同步（agent/created 之外的兜底）。
    try {
      const offPreset = ctx.on('agent-preset/selected', (payload) => {
        const agent = payload?.agent ?? payload
        syncAgentToolSet(agent)
      })
      if (typeof offPreset === 'function') ctx.effect(() => offPreset, 'personal-core: agent-preset tool visibility sync')
    } catch (error) {
      logger.debug?.(`[personal-core] agent-preset 钩子注册跳过: ${errorMessage(error)}`)
    }
  }

  // ── P2.4 fs 写类 guard：只作用于参谋长区域（preset chief 或参谋长工作区会话）──
  // 审计 S-2 的「同形规则」保留在 createFsGuard 内部；区域判定在注册处做，
  // 其他工作区的会话 -> 直接放行（用户 m14587：禁止跨区限制）。
  if (readConfigValue(config?.fs_guard_writes) !== false && typeof ctx.tools?.guard === 'function') {
    try {
      const dispatchCfg = readConfigValue(config?.dispatch) ?? {}
      const configuredRoots = Array.isArray(dispatchCfg.allow_cwd_roots)
        ? dispatchCfg.allow_cwd_roots.filter((root) => typeof root === 'string' && root.trim() !== '')
        : []
      const projectRoots = projects ? projects.list().map((project) => project.path).filter(Boolean) : []
      const extraRoots = [...new Set([...configuredRoots, ...projectRoots])]
      const fsWriteGuard = createFsGuard({
        assistantWorkspace: assistantWorkspacePath,
        homeDir,
        extraRoots,
      })
      const dispose = ctx.tools.guard((execution) =>
        isAssistantRegionAgent(execution?.agent) ? fsWriteGuard(execution) : undefined,
      )
      ctx.effect(() => dispose, 'personal-core: fs write guard')
      logger.info?.(`[personal-core] fs write guard active（额外根 ${extraRoots.length} 个）`)
    } catch (error) {
      logger.warn?.(`[personal-core] fs write guard 注册失败（继续加载）: ${errorMessage(error)}`)
    }
  }

  // ── P6.8 会话内置工具（read/write/edit/glob/grep/pwsh…）执行级开关 ──────
  // restrict 只覆盖全局工具；这些工具在 agent scope 注册，宿主不允许按会话隐藏，
  // 因此用 guard 在参谋长会话里拒绝执行（opt-in：默认 disabled_tools 为空）。
  if (typeof ctx.tools?.guard === 'function') {
    try {
      const dispose = ctx.tools.guard((execution) => {
        const name = execution?.name
        if (typeof name !== 'string') return undefined
        if (!SESSION_TOOL_NAMES.includes(name) && !EXEC_TOOL_NAMES.includes(name)) return undefined
        // 用户 m15138：执行级开关只认「参谋长区域」（工作目录），不按 preset 跨区生效。
        if (!isAssistantRegionAgent(execution?.agent)) return undefined
        const allowExec = readConfigValue(config?.allow_exec) === true
        if (EXEC_TOOL_NAMES.includes(name) && !allowExec) {
          return { reason: `[personal-core] 参谋长执行权未开启：设置页「允许参谋长执行命令」打开后才可调用「${name}」` }
        }
        if (!SESSION_TOOL_NAMES.includes(name)) return undefined
        if (!isToolDisabled(name)) return undefined
        return { reason: `[personal-core] 工具「${name}」已在设置页关闭（会话内置工具，执行级阻断）` }
      })
      ctx.effect(() => dispose, 'personal-core: session tool gate')
      logger.info?.('[personal-core] 会话内置工具 guard active')
    } catch (error) {
      logger.warn?.(`[personal-core] 会话内置工具 guard 注册失败（继续加载）: ${errorMessage(error)}`)
    }
  }

  // ── P6.6 工具面同步：设置页「工具开关」覆盖全部已注册工具 ────────────────
  // 两件事：
  //   1) host 扫描 ctx.tools.view().knownNames 写回 Config（面板只读展示，避免客户端
  //      拿不到 host HTTP：桌面端 origin 是 dsh-app://app，相对 fetch 打不到宿主）。
  //   2) chief 会话在 agent/created 时用 tools.restrict({deny}) 隐藏被关工具；
  //      限制是 scope 静态层，所以保存后经 settings/document-updated 立刻重放。
  //
  // 例外：会话内置工具（上面定义的 SESSION_TOOL_NAMES）由宿主挂在 agent 自身
  // scope 层，tools.restrict 无法隐藏；对它们改用 tools.guard 做执行级阻断：
  // 工具仍在工具面，但参谋长会话调用会被拒绝（其余会话不受影响）。
  const toolRestrictions = new Map() // agent -> { dispose, key }
  const normalizeToolNames = (value) => (Array.isArray(value) ? value : [])
    .filter((name) => typeof name === 'string' && name.trim() !== '')
  const disabledToolsNow = () => normalizeToolNames(readConfigValue(config?.disabled_tools))
  const knownToolNames = () => {
    try {
      const names = new Set()
      try {
        if (typeof ctx.tools?.getAll === 'function') {
          for (const entry of ctx.tools.getAll() ?? []) {
            if (entry?.name) names.add(entry.name)
          }
        }
      } catch { /* 根未就绪时退回 names() */ }
      try {
        if (typeof ctx.tools?.names === 'function') {
          const info = ctx.tools.names()
          for (const name of info?.known ?? []) names.add(name)
        }
      } catch { /* 可选 */ }
      return [...new Set([...names, ...SESSION_TOOL_NAMES])]
    } catch {
      return [...SESSION_TOOL_NAMES]
    }
  }
  const publishToolCatalog = async () => {
    try {
      const names = knownToolNames().sort()
      if (names.length === 0) return
      const existing = normalizeToolNames(readConfigValue(config?.tools_catalog))
      const same = existing.length === names.length && existing.every((name, index) => name === names[index])
      if (same) return
      const next = { tools_catalog: names, tools_catalog_at: new Date().toISOString() }
      const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
      if (settings && typeof settings.update === 'function') {
        await settings.update('personal-core', next)
      } else {
        const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
        let entry = ctx.fiber?.entry
        if (!entry && editor && typeof editor.entries === 'function') {
          entry = editor.entries().find((row) => row?.options?.id === 'personal-core')
        }
        if (!entry || !editor || typeof editor.edit !== 'function') {
          logger.debug?.('[personal-core] 工具清单写回跳过：settings/editor 不可用')
          return
        }
        await editor.edit(entry, (current) => ({ ...current, ...next }))
      }
      logger.info?.(`[personal-core] 工具清单扫描完成：${names.length} 个`)
    } catch (error) {
      logger.debug?.(`[personal-core] 工具清单写回跳过: ${errorMessage(error)}`)
    }
  }
  const applyToolRestriction = (agent) => {
    try {
      // 只对「参谋长区域」会话应用工具隐藏/执行权（用户 m15138：禁止跨区限制）。
      if (!agent || !isAssistantRegionAgent(agent) || typeof agent.ctx?.tools?.restrict !== 'function') return
      const state = toolRestrictions.get(agent) ?? { dispose: null, key: '' }
      const allowExec = readConfigValue(config?.allow_exec) === true
      const desired = [
        ...disabledToolsNow(),
        ...(allowExec ? [] : EXEC_TOOL_NAMES),
      ].filter((name) => name !== 'run_code')
      let restrictable = null
      try {
        if (typeof agent.ctx.tools.names === 'function') {
          restrictable = agent.ctx.tools.names(agent.ctx).restrictable
        } else if (typeof agent.ctx.tools.view === 'function') {
          restrictable = agent.ctx.tools.view(agent.ctx).restrictableNames
        }
      } catch {
        restrictable = null
      }
      const deny = restrictable instanceof Set ? desired.filter((name) => restrictable.has(name)) : desired
      const key = JSON.stringify(deny)
      if (key === state.key) return
      if (typeof state.dispose === 'function') {
        try { state.dispose() } catch { /* 会话已回收时清空即可 */ }
      }
      const next = { dispose: null, key }
      if (deny.length > 0) next.dispose = agent.ctx.tools.restrict({ deny })
      toolRestrictions.set(agent, next)
    } catch (error) {
      logger.debug?.(`[personal-core] 工具限制应用跳过: ${errorMessage(error)}`)
    }
  }
  if (typeof ctx.on === 'function') {
    try {
      const off = ctx.on('agent/created', (payload) => {
        void publishToolCatalog()
        syncAgentToolSet(payload?.agent)
        applyToolRestriction(payload?.agent)
      })
      if (typeof off === 'function') ctx.effect(() => off, 'personal-core: agent/created tool restriction')
      // 设置页保存后立刻把工具开关应用到「已存在」的参谋长会话（不必等新会话）。
      const offSettings = ctx.on('settings/document-updated', (ns) => {
        if (ns !== 'personal-core') return
        try {
          const agents = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
          for (const agent of agents) {
            syncAgentToolSet(agent)
            applyToolRestriction(agent)
          }
        } catch (error) {
          logger.debug?.(`[personal-core] 工具开关热应用跳过: ${errorMessage(error)}`)
        }
      })
      if (typeof offSettings === 'function') ctx.effect(() => offSettings, 'personal-core: settings tool restriction refresh')
    } catch (error) {
      logger.warn?.(`[personal-core] agent/created 工具限制钩子注册失败: ${errorMessage(error)}`)
    }
  } else {
    logger.warn?.('[personal-core] ctx.on 不可用，工具开关只影响 agent/created 之后新建会话')
  }
  // 注意：不要在 apply 里用 setTimeout 定时写配置——apply 处于 HMR 事务中，AsyncLocalStorage
  // 会把事务上下文带进定时器回调，settings.update 会抛 "HMR transactions cannot be nested"。
  // 工具清单写回改由「工具执行」与 agent/created 事件触发（两者都在事务外的调用栈）。
  ctx.effect(() => () => {
    for (const state of toolRestrictions.values()) {
      try { if (typeof state.dispose === 'function') state.dispose() } catch { /* 尽力撤销 */ }
    }
    toolRestrictions.clear()
  }, 'personal-core: tool surface sync')

  logger.info?.('personal-core loaded')
}

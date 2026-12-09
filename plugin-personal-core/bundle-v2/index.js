/**
 * personal-core — P2.1 去 UI 化后的纯 host 内核（供 orb 融合版复用）。
 *
 * 四导出：name / inject / Config / apply。
 * inject：tools（7 个 assistant_* 工具）、systemPrompt（3 section + 3 variable）、
 * workspaceRegistry（assistant 工作区登记）、subagents（assistant_run / continue）、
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
import { Config } from './lib/config-schema.js'
import { readConfigValue } from './lib/config-value.js'
import { dshHome, ensureDirs } from './lib/paths.js'
import { ensurePersonaFiles, buildIdentityBlock, buildFocusBlock, buildMemoryBlock } from './lib/persona.js'
import { ProjectStore } from './lib/projects.js'
import { MemoryStore } from './lib/memory.js'
import { createProjectTool } from './lib/tools/project.js'
import { createGoalTool } from './lib/tools/goal.js'
import { createRunTool, createContinueTool } from './lib/tools/run.js'
import { createRememberTool, createRecallTool } from './lib/tools/memory.js'
import { createBriefTool } from './lib/tools/brief.js'
import { createFsGuard } from './lib/fs-guard.js'
import { errorMessage } from './lib/format.js'

export const name = 'personal-core'
export const inject = [
  'systemPrompt',
  'tools',
  'workspaceRegistry',
  'subagents',
  'agents',
]
export { Config }

const PLUGIN_PERSONA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'persona')

/** systemPrompt section 顺序：错开 mroute 116.x，落在高阶工具段之后。 */
const SECTION_ORDERS = { identity: 8900, focus: 8950, memory: 8970 }

export function apply(ctx, config) {
  const logger = ctx.logger ?? { info() {}, warn() {}, error() {} }
  const homeDir = dshHome()

  // 持久层：目录 + 默认人设 + store。
  try {
    ensureDirs(homeDir)
    ensurePersonaFiles(homeDir, PLUGIN_PERSONA_DIR)
  } catch (error) {
    logger.warn?.(`[personal-core] 初始化目录/人设失败（继续加载，工具将按需重试）: ${errorMessage(error)}`)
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
  const isChiefAgent = (agent) => agent?.session?.header?.agentPreset === 'chief'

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
  } else {
    logger.warn?.('[personal-core] ctx.systemPrompt.section/variable 不可用，人设/聚焦/记忆段未注入')
  }
  if (promptDisposers.length > 0) {
    // ctx.effect 的回调是「现在执行、返回 disposer」，不是 onDispose；
    // 若在此直接 dispose，注册会立刻被撤销（P0 首轮身份不注入的根因）。
    ctx.effect(() => () => { for (const dispose of promptDisposers) dispose() }, 'personal-core: systemPrompt')
  }

  // ── 7 个工具：独立平级 try 注册 ─────────────────────────────────
  const deps = { ctx, config, projects, memory, homeDir }
  // 各工具依赖的 store（按名字声明；缺哪个就执行期报中文错误，不连坐其它工具）。
  const needsProjects = ['assistant_project', 'assistant_goal', 'assistant_run', 'assistant_continue', 'assistant_remember', 'assistant_recall', 'assistant_brief']
  const needsMemory = ['assistant_remember', 'assistant_recall', 'assistant_brief']
  const toolFactories = [
    ['assistant_project', createProjectTool],
    ['assistant_goal', createGoalTool],
    ['assistant_run', createRunTool],
    ['assistant_continue', createContinueTool],
    ['assistant_remember', createRememberTool],
    ['assistant_recall', createRecallTool],
    ['assistant_brief', createBriefTool],
  ]
  if (typeof ctx.tools?.register === 'function') {
    for (const [toolName, factory] of toolFactories) {
      try {
        const tool = factory(deps)
        const needsP = needsProjects.includes(toolName)
        const needsM = needsMemory.includes(toolName)
        const definition = {
          ...tool,
          async execute(args, exec) {
            if (needsP && !projects) throw new Error('项目册不可用（加载失败，见插件日志）；修复 projects.json 后重载插件')
            if (needsM && !memory) throw new Error('记忆库不可用（加载失败，见插件日志）；修复 memory.jsonl 后重载插件')
            return tool.execute(args, exec)
          },
        }
        const dispose = ctx.tools.register(definition, {
          when: ({ agent }) => isChiefAgent(agent),
        })
        ctx.effect(() => dispose, `personal-core: ${toolName} tool`)
      } catch (error) {
        logger.error?.(`[personal-core] ${toolName} 注册失败: ${errorMessage(error)}`)
      }
    }
  } else {
    logger.warn?.('[personal-core] ctx.tools.register 不可用，assistant_* 工具未注册')
  }

  // ── P2.4 fs 写类 guard：只允许指挥官工作区/记忆目录 ──────────────
  if (readConfigValue(config?.fs_guard_writes) !== false && typeof ctx.tools?.guard === 'function') {
    try {
      const dispose = ctx.tools.guard(createFsGuard({
        assistantWorkspace: assistantWorkspacePath,
        homeDir,
        isChief: isChiefAgent,
      }))
      ctx.effect(() => dispose, 'personal-core: fs write guard')
      logger.info?.('[personal-core] fs write guard active')
    } catch (error) {
      logger.warn?.(`[personal-core] fs write guard 注册失败（继续加载）: ${errorMessage(error)}`)
    }
  }

  logger.info?.('personal-core loaded')
}

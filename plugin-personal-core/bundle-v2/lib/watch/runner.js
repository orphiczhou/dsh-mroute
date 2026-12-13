/**
 * Watch runner：60s 值守心跳（P4-E / M1，D2 = 专用值守会话 + 60s）。
 *
 * 每 tick：
 *  1. 遍历 watchers，按 `max(interval_sec,min_interval_sec)` 判到期；空 tick 零成本
 *     （不调 LLM、不写文件、不投递）。
 *  2. 执行只读 check（5s 超时）；失败指数退避 60s→2m→5m→15m，5 次禁用并记事件。
 *  3. 命中后依次过：静默时段 → fingerprint 去重（冷却内）→ 每日预算 →
 *     watcher 日上限；任一拦下只记审计，不唤醒。
 *  4. 通过则投递到 D2 值守会话：已有会话 `followup`（唤醒）；没有则
 *     `subagents.startActivation` 新建（provider=spawn, agentPreset=chief）。
 *     预算耗尽时降级为 `inject`（不唤醒，排到下一轮）。
 *
 * 红线：自动路径只读；写文件/改配置/对外发送/花钱/批 gate 一律不碰；
 * 不伪造 user 消息（消息恒带 source.kind='personal-core-watch'）；
 * 不无限自唤醒（60s 上限 + 每日预算 + 单 watcher 日上限 + 失败 5 次禁用）。
 * 每步 try/catch：失败只 warn + 审计，绝不把异常抛给宿主。
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { clamp, errorMessage, nowIso } from '../format.js'
import { dshHome } from '../paths.js'
import { readConfigValue } from '../config-value.js'
import { runCheck, CHECK_KINDS } from './checks.js'
import {
  WatchState,
  briefFor,
  effectiveIntervalSec,
  isQuietHours,
  localDayKey,
} from './state.js'

export const DEFAULT_HEARTBEAT_SEC = 60
export const DEFAULT_DAILY_WAKE_BUDGET = 20
export const BACKOFF_SECONDS = [60, 120, 300, 900]
export const MAX_CONSECUTIVE_FAILURES = 5

/** 模块级单例（同一宿主进程只允许一个 watch loop）。 */
let activeLoop = null

/** 读取配置项：支持 `config.watch.<key>` / `config.watch_<key>` / Config.get。 */
export function pickWatchOption(config, key, fallback) {
  try {
    if (config !== null && typeof config === 'object') {
      const flat = readConfigValue(config[`watch_${key}`])
      if (flat !== undefined) return flat
      const nested = readConfigValue(config.watch)
      if (nested && typeof nested === 'object' && nested[key] !== undefined) return readConfigValue(nested[key])
      if (typeof config.get === 'function') {
        const fromGetter = config.get(`watch.${key}`)
        if (fromGetter !== undefined) return fromGetter
      }
    }
  } catch {
    // Config.get 在某些 schemastery 版本不接受路径参数；忽略并回退。
  }
  return fallback
}

function loggerOf(ctx) {
  return ctx?.logger
}

function warn(ctx, message) {
  try { loggerOf(ctx)?.warn?.(`[personal-core] ${message}`) } catch { /* 日志失败不影响主流程 */ }
}

function parseMs(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const ts = Date.parse(String(value))
  return Number.isFinite(ts) ? ts : null
}

/** 通知消息（恒带 source.kind，绝不伪装 user 自发消息）。 */
export function makeWatchMessage(text, result = {}) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text) }],
    source: {
      kind: 'personal-core-watch',
      form: 'notice',
      summary: String(result?.summary ?? '').slice(0, 200),
    },
  }
}

/** 退避秒数：第 1 次失败 60s，第 4 次起封顶 900s。 */
export function backoffSeconds(failCount) {
  const n = Math.max(1, Number(failCount) || 1)
  return BACKOFF_SECONDS[Math.min(n - 1, BACKOFF_SECONDS.length - 1)]
}

/**
 * 读宿主服务：优先 `ctx.get(name)`（cordis 未 inject 时返回 undefined，不抛错），
 * 再退回直属性访问并用 try/catch 包住——**cordis 对未声明 inject 的服务做属性访问会抛
 * `cannot get property "<name>" without inject`**，不能让兜底探测本身成为故障点
 * （2026-12-11 值守实测 `watcher.deliver_failed` 的根因）。
 */
function serviceOf(ctx, name) {
  try {
    const viaGet = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    if (viaGet !== undefined) return viaGet
  } catch { /* ctx.get 不可用/抛错时继续走属性兜底 */ }
  try { return ctx?.[name] } catch { return undefined }
}

function agentsService(ctx) {
  return serviceOf(ctx, 'agents')
}

function subagentsService(ctx) {
  return serviceOf(ctx, 'subagents')
}

/**
 * 把 cordis Context 投影成 checks 可直接读的只读服务包。
 * （宿主服务走 ctx.get(name)；checks 不依赖 cordis，用普通对象注入便于单测。）
 */
export function buildCheckContext(ctx, config = {}) {
  const get = (name) => serviceOf(ctx, name)
  return {
    jobs: get('jobs'),
    subagents: get('subagents'),
    goals: get('goals'),
    schedule: get('schedule'),
    agents: get('agents'),
    cwd: String(pickWatchOption(config, 'cwd', process.cwd())),
  }
}

function listAgents(ctx) {
  try {
    const agents = agentsService(ctx)
    return Array.isArray(agents?.list?.()) ? agents.list() : []
  } catch {
    return []
  }
}

/** 尽力读会话标题（header 或最后一条 session/title 事件）。 */
export function agentTitle(agent) {
  const header = agent?.session?.header
  if (header && typeof header.title === 'string' && header.title !== '') return header.title
  if (typeof agent?.session?.title === 'string' && agent.session.title !== '') return agent.session.title
  try {
    const events = agent?.session?.events
    const list = typeof events === 'function' ? events() : events
    if (Array.isArray(list)) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const event = list[i]
        if (event?.type === 'session/title') {
          const title = event?.data?.title ?? event?.data?.value
          if (typeof title === 'string' && title !== '') return title
        }
      }
    }
  } catch { /* 标题只是辅助匹配 */ }
  return ''
}

async function findWatchAgent(ctx, state, config) {
  const agents = agentsService(ctx)
  // 注意：Config schema 会给 watch.session_id 一个空字符串缺省值，pickWatchOption 的
  // 第三参兜底不会生效（空串不是 undefined）——必须先判空，再回落到状态文件里绑定的值守会话，
  // 否则每次 tick 都当作「未绑定」重复新建会话（2026-12-11 实测）。
  const explicit = pickWatchOption(config, 'session_id', '')
  const configured = typeof explicit === 'string' && explicit.trim() !== '' ? explicit.trim() : state.watchSessionId()
  if (typeof configured === 'string' && configured !== '') {
    const ids = configured.startsWith('session-')
      ? [configured, configured.slice('session-'.length)]
      : [`session-${configured}`, configured]
    const sessionController = serviceOf(ctx, 'sessionController')
    for (const id of ids) {
      const viaAgents = typeof agents?.get === 'function' ? agents.get(id) : undefined
      if (viaAgents) return viaAgents
      // 子会话/值守会话通常不在 agents 服务里（它是活会话树的服务，不是普通 agent 注册表），
      // 用 sessionController.resolveAgent 拿可 followup 的 agent 句柄；否则每次 tick 都会重复新建。
      if (typeof sessionController?.resolveAgent === 'function') {
        try {
          const resolved = await sessionController.resolveAgent(id)
          const found = resolved?.agent ?? resolved
          if (isAgentLike(found)) return found
          if (resolved?.error?.code === 'session/agent-busy') {
            // 子会话（origin=subagent）不能走 sessionController.prompt/followup，必须走
            // subagent 路由（durable parent）；记录成「可投递的子会话」，由 deliver 用
            // subagents.sendMessage(sender=父会话, targetId=子会话) 复用，绝不重复新建。
            return { subagentTarget: id }
          }
        } catch { /* 找不到就继续探测 */ }
      }
    }
  }
  const title = pickWatchOption(config, 'title', '值守')
  if (typeof title === 'string' && title !== '') {
    for (const agent of listAgents(ctx)) {
      if (agentTitle(agent) === title) return agent
    }
  }
  return undefined
}

/** 显式配置的父会话 id（trim 后；空字符串=未配置）。 */
export function configuredParentId(config) {
  const raw = pickWatchOption(config, 'parent_session_id', '')
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * 解析显式父会话。**不做「第一个 agent」兜底**（审计 M-2）。
 * @returns {{configured: boolean, id: string, agent?: object}}
 */
export function resolveParent(ctx, config) {
  const id = configuredParentId(config)
  if (id === '') return { configured: false, id: '', agent: undefined }
  let agent
  try { agent = agentsService(ctx)?.get?.(id) } catch { agent = undefined }
  return { configured: true, id, agent: agent ?? undefined }
}

function isAgentLike(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.followup === 'function'
}

/**
 * 当前会话（self）：宿主版本不同暴露位置不同（ctx.agent / agents.current /
 * agents.self / agents.currentAgent），逐个探测；**绝不回落到 listAgents()[0]**。
 */
export function selfAgent(ctx) {
  const agents = agentsService(ctx)
  const direct = serviceOf(ctx, 'agent')
  const candidates = [direct, agents?.current, agents?.self, agents?.currentAgent]
  for (const candidate of candidates) {
    let value = candidate
    if (typeof candidate === 'function') {
      try { value = candidate.call(agents) } catch { value = undefined }
    }
    if (isAgentLike(value)) return value
  }
  return undefined
}

/** 新建会话的 agentPreset：缺省 chief；配置空字符串=不指定 preset。 */
export function targetPreset(config) {
  const raw = pickWatchOption(config, 'target_preset', 'chief')
  const value = typeof raw === 'string' ? raw.trim() : ''
  return value === '' ? undefined : value
}

/**
 * 解析投递目标（不派发的纯查询）。
 * 顺序：已有值守会话（session_id / title / 已绑定 id）→ 显式父会话（需新建）
 * → 自身会话 → skipped。配置了 parent_session_id 但找不到时直接 skipped，
 * 原因 parent_unavailable；**不消费指纹、不盲派**。
 * @returns {{agent?: object, via?: string, needsCreate?: boolean, parent?: object, skipped?: boolean, reason?: string, detail?: string}}
 */
export async function resolveWatchTarget(ctx, state, config) {
  const existing = await findWatchAgent(ctx, state, config)
  if (existing?.subagentTarget) {
    // 12-11 联调遗留：没有显式 parent_session_id 时，历史 home 若还是某个会话的子会话，
    // 按「顶层 home」迁移（建 root → 旧 child 归档），不再继续把值守挂在别人的会话下。
    if (configuredParentId(config) === '') {
      return { needsRootCreate: true, via: 'root', migrateFrom: existing.subagentTarget }
    }
    return { subagentTarget: existing.subagentTarget, via: 'subagent' }
  }
  if (existing) return { agent: existing, via: 'watch_session' }

  const parent = resolveParent(ctx, config)
  if (parent.configured) {
    if (!parent.agent) {
      return {
        skipped: true,
        reason: 'parent_unavailable',
        detail: `watch.parent_session_id=${parent.id} 在活树中找不到（不回落第一个 agent）`,
      }
    }
    return { needsCreate: true, parent: parent.agent, via: 'parent' }
  }

  // 默认 home：assistant 工作区的顶层会话（不用 self，也不做无主 spawn）。
  // 只有 sessionController.create 可用时才走这条路；否则保留 self 兜底并明确揭示。
  const sc = serviceOf(ctx, 'sessionController')
  if (typeof sc?.create === 'function') return { needsRootCreate: true, via: 'root' }

  const self = selfAgent(ctx)
  if (self) return { agent: self, via: 'self' }
  return {
    skipped: true,
    reason: 'self_unavailable',
    detail: '未配置 watch.parent_session_id，且拿不到当前会话（ctx.agent / agents.current）',
  }
}

/** 在显式父会话下新建值守会话（D2）。失败只返回 error，绝不回落到别的 agent。 */
async function createWatchChild(ctx, state, config, brief, parent) {
  const subagents = subagentsService(ctx)
  if (!subagents?.startActivation) return { error: 'subagents.startActivation 不可用（D2 无法新建）' }

  const cwd = pickWatchOption(config, 'cwd', process.cwd())
  const baseName = String(pickWatchOption(config, 'name', 'watch') || 'watch')
  const preset = targetPreset(config)
  let lastError
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const name = attempt === 0 ? baseName : `${baseName}-${randomBytes(2).toString('hex')}`
    try {
      const receipt = await subagents.startActivation({
        provider: 'spawn',
        ...(preset ? { agentPreset: preset } : {}),
        label: 'watch',
        name,
        prompt: [{ type: 'text', text: brief }],
        parent,
        delivery: 'parent',
        cwd,
        // 宿主 startActivation 会直接读 signal.throwIfAborted()；值守 tick 没有 exec 上下文，
        // 必须显式给一个 AbortSignal，否则抛 "Cannot read properties of undefined (reading 'throwIfAborted')"。
        signal: new AbortController().signal,
      })
      const childId = receipt?.childId ?? receipt?.sessionId ?? receipt?.id
      if (typeof childId === 'string' && childId !== '') {
        // 宿主 startActivation 的 childId 是**裸 UUID**（brandString(randomUUID())），
        // 而会话地址在部分宿主版本带 `session-` 前缀——两种形态都可能是 agents.get /
        // resolveAgent 认的地址，故存储原值，解析时两种都试（见 findWatchAgent）。
        state.setWatchSession(childId)
        const agent = agentsService(ctx)?.get?.(childId)
          ?? agentsService(ctx)?.get?.(`session-${childId}`)
        return { created: true, sessionId: childId, agent }
      }
      return { created: true, sessionId: undefined }
    } catch (error) {
      lastError = error
      const message = errorMessage(error)
      if (!/name|duplicate|reserved/i.test(message)) break
    }
  }
  return { error: `新建值守会话失败：${errorMessage(lastError)}` }
}

/** 值守 home 的 cwd：options.homeCwd → watch.home_cwd → 插件 assistant_workspace → watch.cwd。 */
export function watchHomeCwd(ctx, config, options = {}) {
  const explicit = options?.homeCwd ?? pickWatchOption(config, 'home_cwd', '')
  const value = typeof explicit === 'string' ? explicit.trim() : ''
  if (value !== '') return value
  try {
    const assistant = readConfigValue(config?.assistant_workspace)
    if (typeof assistant === 'string' && assistant.trim() !== '') return assistant.trim()
  } catch { /* Config 形态不标准时回落到 watch.cwd */ }
  return String(pickWatchOption(config, 'cwd', process.cwd()))
}

/**
 * 新建「顶层」值守 home 会话（P7.12）。
 * 值守会话必须是 assistant 工作区里的普通会话：出现在 DSH 侧栏与参谋长 staff 列表，
 * 不挂在启用它的工作会话下面当子会话（2026-12-11 实测遗留：parent_session_id 指向
 * lead 会话 → 子会话 origin=subagent → 两处列表都看不到）。
 * @returns {Promise<{created?: boolean, sessionId?: string, agent?: object, error?: string}>}
 */
async function createWatchRoot(ctx, state, config, brief, result, options = {}) {
  const sc = serviceOf(ctx, 'sessionController')
  if (typeof sc?.create !== 'function') return { error: 'sessionController.create 不可用（无法新建顶层值守会话）' }
  const cwd = watchHomeCwd(ctx, config, options)
  const wsr = serviceOf(ctx, 'workspaceRegistry')
  let workspace
  try { workspace = await wsr?.resolveByPath?.(cwd) } catch { workspace = undefined }
  const preset = targetPreset(config)
  let created
  try {
    created = await sc.create({
      ...(workspace?.id ? { workspaceId: workspace.id } : { cwd }),
      ...(preset ? { agentPreset: preset } : {}),
    })
  } catch (error) {
    return { error: `新建顶层值守会话失败：${errorMessage(error)}` }
  }
  const sessionId = created?.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') {
    return { error: '新建顶层值守会话失败：sessionController.create 未返回 sessionId' }
  }
  state.setWatchSession(sessionId)
  const title = String(pickWatchOption(config, 'title', '值守') || '值守')
  try { await sc.rename?.({ sessionId, title }) } catch { /* 标题只是便利，失败不影响投递 */ }
  let agent
  try {
    const resolved = await sc.resolveAgent(sessionId)
    agent = resolved?.agent ?? resolved
  } catch { agent = undefined }
  if (!isAgentLike(agent)) return { created: true, sessionId, error: '值守会话已创建，但拿不到可 followup 的 agent' }
  agent.followup(makeWatchMessage(brief, result))
  return { created: true, sessionId, agent }
}

/** 旧子会话 home 一次性退役：尽力归档，失败不影响新 home 投递。 */
async function retireSubagentHome(ctx, sessionId) {
  const wsr = serviceOf(ctx, 'workspaceRegistry')
  if (typeof wsr?.archiveSession !== 'function') return false
  const candidates = sessionId.startsWith('session-')
    ? [sessionId, sessionId.slice('session-'.length)]
    : [`session-${sessionId}`, sessionId]
  for (const id of candidates) {
    try {
      await wsr.archiveSession(id)
      return true
    } catch { /* 换另一种 id 形态再试 */ }
  }
  return false
}

function quietFor(watcher, config) {
  const own = watcher?.quiet_hours
  if (own) return own
  return pickWatchOption(config, 'quiet_hours', null)
}

/**
 * 投递简报：wake=true → followup（唤醒）；wake=false → inject（不唤醒）。
 * 目标解析走 resolveWatchTarget；parent 配置失效或自身不可得时 skipped，
 * 绝不回落到第一个 agent。
 */
async function deliver(loop, watcher, result, { wake }) {
  const { ctx, state, config } = loop
  const brief = briefFor(watcher, result)
  const target = await resolveWatchTarget(ctx, state, config)
  if (target.skipped) {
    return { ok: false, skipped: true, reason: target.reason, detail: target.detail }
  }

  if (target.subagentTarget) {
    if (!wake) return { ok: false, error: '值守会话是子会话，预算耗尽时无法 inject（只支持 steer 投递）' }
    const subagents = subagentsService(ctx)
    if (typeof subagents?.sendMessage !== 'function') return { ok: false, error: 'subagents.sendMessage 不可用（无法复用子会话值守目标）' }
    const sc = serviceOf(ctx, 'sessionController')
    const parentId = configuredParentId(config)
    let sender
    try { sender = parentId ? (await sc?.resolveAgent?.(parentId))?.agent : selfAgent(ctx) } catch { sender = undefined }
    if (!isAgentLike(sender)) return { ok: false, error: `拿不到可用的父会话 agent（parent_session_id=${parentId || '未配置'}）` }
    try {
      await subagents.sendMessage(sender, target.subagentTarget, [{ type: 'text', text: brief }], { signal: new AbortController().signal })
    } catch (error) {
      return { ok: false, error: `子会话投递失败：${errorMessage(error)}` }
    }
    state.recordWake()
    state.recordNotify(watcher.id)
    return { ok: true, kind: 'subagent', sessionId: target.subagentTarget, via: target.via }
  }

  if (target.needsRootCreate) {
    if (!wake) return { ok: false, error: '预算耗尽且无现有值守会话可 inject（不会自动新建）' }
    const root = await createWatchRoot(ctx, state, config, brief, result, loop.options || {})
    if (root.error) return { ok: false, error: root.error }
    if (target.migrateFrom) await retireSubagentHome(ctx, target.migrateFrom)
    state.recordWake()
    state.recordNotify(watcher.id)
    return {
      ok: true,
      kind: 'spawn-root',
      sessionId: root.sessionId,
      via: 'root',
      migrated: target.migrateFrom ?? null,
    }
  }

  if (!wake) {
    if (target.needsCreate) {
      return { ok: false, error: '预算耗尽且无现有值守会话可 inject（不会自动新建）' }
    }
    target.agent.inject(makeWatchMessage(brief, result))
    state.recordInject()
    state.recordNotify(watcher.id)
    return { ok: true, kind: 'inject', sessionId: target.agent.id, via: target.via }
  }

  if (target.needsCreate) {
    const child = await createWatchChild(ctx, state, config, brief, target.parent)
    if (child.error) return { ok: false, error: child.error }
    state.recordWake()
    state.recordNotify(watcher.id)
    return { ok: true, kind: 'spawn', sessionId: child.sessionId, via: 'parent' }
  }

  target.agent.followup(makeWatchMessage(brief, result))
  state.recordWake()
  state.recordNotify(watcher.id)
  return { ok: true, kind: 'followup', sessionId: target.agent.id, via: target.via }
}

/**
 * 启动 60s 心跳。返回句柄 `{tick, stop, state, config, intervalMs}`（selfcheck 直接 drive tick）。
 * @param {object} ctx cordis Context（需能 `get('agents'/'subagents')`）
 * @param {object} [config] 插件 Config（watch.* 或 watch_* 键）
 * @param {{now?: () => number, state?: WatchState, intervalMs?: number, autoStart?: boolean}} [options]
 */
export function startWatchLoop(ctx, config = {}, options = {}) {
  stopWatchLoop()

  const now = typeof options.now === 'function'
    ? options.now
    : (typeof pickWatchOption(config, 'now', null) === 'function' ? pickWatchOption(config, 'now', null) : () => Date.now())
  const homeDir = String(pickWatchOption(config, 'home_dir', dshHome()))
  const heartbeatSec = clamp(
    Number(pickWatchOption(config, 'interval_sec', DEFAULT_HEARTBEAT_SEC)) || DEFAULT_HEARTBEAT_SEC,
    60,
    3600,
  )
  const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : heartbeatSec * 1000
  const dailyBudget = Math.max(1, Math.round(Number(pickWatchOption(config, 'daily_budget', DEFAULT_DAILY_WAKE_BUDGET)) || DEFAULT_DAILY_WAKE_BUDGET))
  const state = options.state instanceof WatchState
    ? options.state
    : new WatchState(homeDir, {
      now,
      ctx,
      maxEventsBytes: pickWatchOption(config, 'max_events_bytes', 2 * 1024 * 1024),
    })

  const loop = {
    ctx,
    config,
    state,
    options,
    now,
    homeDir,
    intervalMs,
    dailyBudget,
    timer: null,
    ticking: false,
    stopped: false,
    startedAt: nowIso(),
    lastTickAt: null,
    lastResult: null,
    /**
     * 单次心跳。串行化（上一 tick 未完成则跳过），每 watcher 独立 try/catch。
     * @param {number} [nowMs] 测试注入的“当前时间”
     */
    async tick(nowMs) {
      if (loop.ticking || loop.stopped) return { skipped: true }
      loop.ticking = true
      const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : loop.now()
      const summary = { checked: 0, hit: 0, notified: 0, injected: 0, suppressed: 0, failed: 0, baseline: 0, skipped: 0 }
      try {
        state.reload()
        for (const watcher of state.list()) {
          try {
            const outcome = await runOneWatcher(loop, watcher, at)
            summary.checked += 1
            if (outcome?.hit) summary.hit += 1
            if (outcome?.status === 'notified') summary.notified += 1
            else if (outcome?.status === 'injected') summary.injected += 1
            else if (outcome?.status === 'suppressed') summary.suppressed += 1
            else if (outcome?.status === 'skipped') summary.skipped += 1
            else if (outcome?.status === 'failed') summary.failed += 1
            else if (outcome?.status === 'baseline') summary.baseline += 1
            else summary.skipped += 1
          } catch (error) {
            summary.failed += 1
            warn(ctx, `值守 watcher ${watcher?.id ?? '?'} 异常：${errorMessage(error)}`)
          }
        }
        summary.tickAt = new Date(at).toISOString()
        summary.day = localDayKey(at)
        loop.lastTickAt = summary.tickAt
        loop.lastResult = summary
        if (summary.notified > 0 || summary.injected > 0 || summary.failed > 0 || summary.skipped > 0) {
          state.event('watch.tick', summary)
        }
        return summary
      } finally {
        loop.ticking = false
      }
    },
    stop() {
      if (loop.stopped) return
      loop.stopped = true
      if (loop.timer) {
        try { clearInterval(loop.timer) } catch { /* ignore */ }
        loop.timer = null
      }
      if (activeLoop === loop) activeLoop = null
      state.event('watch.stopped', { reason: 'stop' })
    },
  }

  if (options.autoStart !== false) {
    loop.timer = setInterval(() => {
      loop.tick().catch((error) => warn(ctx, `值守心跳异常：${errorMessage(error)}`))
    }, intervalMs)
    loop.timer.unref?.()
  }
  activeLoop = loop
  state.event('watch.started', { interval_ms: intervalMs, daily_budget: dailyBudget, home_dir: homeDir })
  return loop
}

/** 停止当前 watch loop（幂等）。 */
export function stopWatchLoop() {
  const loop = activeLoop
  if (!loop) return false
  try { loop.stop() } catch { /* 尽力停 */ }
  activeLoop = null
  return true
}

/** 供 assistant_watch op=status 读运行态。 */
export function getWatchLoopStatus() {
  if (!activeLoop) return { running: false }
  return {
    running: !activeLoop.stopped,
    interval_ms: activeLoop.intervalMs,
    daily_budget: activeLoop.dailyBudget,
    started_at: activeLoop.startedAt,
    last_tick_at: activeLoop.lastTickAt,
    last_result: activeLoop.lastResult,
  }
}

/** 单 watcher 一拍（导出供 selfcheck 单独 drive，避免依赖 setInterval）。 */
export async function runOneWatcher(loop, watcher, nowMs) {
  const { ctx, state, config } = loop
  const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : loop.now()
  if (!watcher?.enabled) return { status: 'disabled' }

  const retryAt = parseMs(watcher.next_retry_at)
  if (retryAt !== null && at < retryAt) return { status: 'backoff_wait' }

  const lastRun = parseMs(watcher.last_run)
  const dueAt = (lastRun ?? 0) + effectiveIntervalSec(watcher) * 1000
  if (lastRun !== null && at < dueAt) return { status: 'not_due' }

  let result
  try {
    result = await runCheck(watcher.kind, watcher, buildCheckContext(ctx, config), { now: () => at })
  } catch (error) {
    const failCount = Number(watcher.fail_count ?? 0) + 1
    const backoff = backoffSeconds(failCount)
    const disabled = failCount >= MAX_CONSECUTIVE_FAILURES
    state.patch(watcher.id, {
      last_run: new Date(at).toISOString(),
      fail_count: failCount,
      next_retry_at: new Date(at + backoff * 1000).toISOString(),
      enabled: disabled ? false : watcher.enabled,
    })
    state.event('watcher.fail', {
      id: watcher.id,
      kind: watcher.kind,
      fail_count: failCount,
      backoff_sec: backoff,
      error: errorMessage(error),
    })
    if (disabled) {
      state.event('watcher.disabled', { id: watcher.id, fail_count: failCount, reason: 'max_consecutive_failures' })
    }
    return { status: 'failed', failCount, backoff, disabled }
  }

  // 成功一拍：清失败态 + 记录 last_run。
  const basePatch = {
    last_run: new Date(at).toISOString(),
    fail_count: 0,
    next_retry_at: null,
  }

  // fs-changed 首次只建基线，避免新 watcher 一上来就刷一条“变更”。
  if (watcher.kind === 'fs-changed' && watcher.last_fingerprint === null) {
    state.patch(watcher.id, { ...basePatch, last_fingerprint: result.fingerprint })
    state.event('watcher.baseline', { id: watcher.id, fingerprint: result.fingerprint, summary: result.summary })
    return { status: 'baseline', hit: result.hit }
  }

  if (!result.hit) {
    state.patch(watcher.id, { ...basePatch, last_fingerprint: result.fingerprint })
    return { status: 'miss', hit: false }
  }

  // 静默时段：不投递，也不消费指纹（静默结束后仍会提醒）。
  const quiet = quietFor(watcher, config)
  if (isQuietHours(at, quiet)) {
    state.patch(watcher.id, basePatch)
    state.event('watcher.suppress', { id: watcher.id, reason: 'quiet_hours', quiet, fingerprint: result.fingerprint })
    return { status: 'suppressed', hit: true, reason: 'quiet_hours' }
  }

  // fingerprint 去重：同指纹且冷却内不重复提醒（不同指纹立即放行）。
  const lastNotified = parseMs(watcher.last_notified_at)
  const cooldownMs = Math.max(0, Number(watcher.cooldown_sec ?? 0)) * 1000
  if (watcher.last_fingerprint !== null && watcher.last_fingerprint === result.fingerprint
    && lastNotified !== null && at - lastNotified < cooldownMs) {
    state.patch(watcher.id, basePatch)
    state.event('watcher.suppress', {
      id: watcher.id,
      reason: 'dedupe',
      fingerprint: result.fingerprint,
      cooldown_sec: watcher.cooldown_sec,
    })
    return { status: 'suppressed', hit: true, reason: 'dedupe' }
  }

  // 单 watcher 日上限。
  if (state.notifiedToday(watcher.id) >= Math.max(1, Number(watcher.max_per_day ?? 1))) {
    state.patch(watcher.id, basePatch)
    state.event('watcher.suppress', { id: watcher.id, reason: 'max_per_day', fingerprint: result.fingerprint })
    return { status: 'suppressed', hit: true, reason: 'max_per_day' }
  }

  // 每日唤醒预算耗尽 → inject（不唤醒，排到下一轮用户交互时看到）。
  const budget = state.budget()
  const wake = budget.wakes < loop.dailyBudget
  try {
    const delivered = await deliver(loop, watcher, result, { wake })
    if (!delivered.ok) {
      state.patch(watcher.id, basePatch)
      if (delivered.skipped) {
        // 目标解析失败（parent 配置失效 / 拿不到自身会话）：不派发、不消费指纹。
        state.event('watch.skipped', {
          id: watcher.id,
          reason: delivered.reason,
          detail: delivered.detail,
          wake,
        })
        return { status: 'skipped', hit: true, reason: delivered.reason, detail: delivered.detail }
      }
      state.event('watcher.deliver_failed', { id: watcher.id, error: delivered.error, wake })
      return { status: 'suppressed', hit: true, reason: 'deliver_failed', error: delivered.error }
    }
    state.patch(watcher.id, {
      ...basePatch,
      last_fingerprint: result.fingerprint,
      last_notified_at: new Date(at).toISOString(),
    })
    if (delivered.kind === 'inject') {
      state.event('watcher.inject', { id: watcher.id, fingerprint: result.fingerprint, summary: result.summary })
      return { status: 'injected', hit: true }
    }
    state.event('watcher.notify', {
      id: watcher.id,
      session_id: delivered.sessionId ?? null,
      via: delivered.kind,
      ...(delivered.migrated ? { migrated: delivered.migrated } : {}),
      fingerprint: result.fingerprint,
      summary: result.summary,
    })
    return { status: 'notified', hit: true }
  } catch (error) {
    state.patch(watcher.id, basePatch)
    state.event('watcher.deliver_failed', { id: watcher.id, error: errorMessage(error), wake })
    return { status: 'suppressed', hit: true, reason: 'deliver_failed', error: errorMessage(error) }
  }
}

/** 重新导出 check 种类，方便调用方校验（tools 用）。 */
export { CHECK_KINDS }

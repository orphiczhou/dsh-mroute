/**
 * 参谋长聊天会话（P1.1 聊天半）：
 * - 一个持久会话：`$DSH_HOME/personal-core/chat-session.json` 记 `session_id`
 * - 恢复优先 `resolveAgent`（resolve-or-resume），失败才新建：`create` 打不开有历史的会话
 * - 新会话用 `standard` 预设 + `assistant_workspace`，人设段与 assistant_* 工具面才会生效
 * - `send()` 只投递（mode:'queue'，不等待回答）；气泡与运行态由 `poll()`/`status()` 增量消费
 *
 * 可选服务缺席时抛中文错误，不崩溃、不伪造状态（浮窗顶部可显示该错误）。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { atomicWriteJson, chatSessionFile, readJson } from '../paths.js'
import { errorMessage, nowIso } from '../format.js'
import { createTranscript } from './events.js'

const AGENT_PRESET = 'standard'
const MAX_MESSAGE_CHARS = 8000

function missingService(name) {
  return new Error(`宿主缺少 ${name} 服务，聊天不可用（请确认 DSH 版本后重试）`)
}

function serviceOf(ctx, name) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') {
    try {
      const value = ctx.get(name)
      if (value !== undefined) return value
    } catch {
      // 宿主未注册该服务时 get 可能抛出；继续尝试直接属性。
    }
  }
  return ctx[name]
}

/** 落盘文件里只认字符串 id；损坏/空文件一律当没有（readJson 已备份损坏文件）。 */
function savedSessionId(homeDir) {
  const { value } = readJson(chatSessionFile(homeDir), {})
  const id = value?.session_id ?? value?.sessionId
  return typeof id === 'string' ? id.trim() : ''
}

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

/**
 * @param {object} ctx - 宿主上下文（用 ctx.get 取服务，不 import 宿主内部模块）
 * @param {{config?: object, homeDir?: string, logger?: object}} options
 * @returns {{
 *   ensureSession: () => Promise<string>,
 *   send: (text: string) => Promise<{sessionId: string}>,
 *   poll: () => Promise<{session_id: string|null, running: boolean, messages: object[], online: boolean, error?: string}>,
 *   status: () => {session_id: string|null, online: boolean, running: boolean, error?: string},
 *   dispose: () => void,
 * }}
 */
export function createChatSession(ctx, { config = {}, homeDir, logger } = {}) {
  const log = logger ?? ctx?.logger ?? { warn() {}, error() {} }
  const home = typeof homeDir === 'string' && homeDir !== '' ? homeDir : undefined
  const transcript = createTranscript()
  let sessionId = null
  let pending = null

  const sessionController = () => {
    const controller = serviceOf(ctx, 'sessionController')
    return controller && typeof controller.prompt === 'function' ? controller : undefined
  }

  const sessionOf = (id) => {
    if (typeof id !== 'string' || id === '') return undefined
    const sessions = serviceOf(ctx, 'sessions')
    if (!sessions || typeof sessions.get !== 'function') return undefined
    try {
      return sessions.get(id)
    } catch {
      return undefined
    }
  }

  /** 同步消费新事件（status 也顺手 drain，避免 assistant_ui status 读到过期运行态）。 */
  function drain() {
    const session = sessionOf(sessionId)
    if (!session || typeof session.snapshotEvents !== 'function') return false
    try {
      transcript.ingest(session.snapshotEvents())
      return true
    } catch (error) {
      log.warn?.(`[personal-core] 聊天事件读取失败：${errorMessage(error)}`)
      return false
    }
  }

  function adopt(id) {
    sessionId = id
    // 水位归零：下一次 poll 重放该会话历史，页面打开/插件重载后能看到最近对话。
    transcript.reset(id)
    return id
  }

  async function ensureWorkspace() {
    const workspace = typeof config?.assistant_workspace === 'string' ? config.assistant_workspace.trim() : ''
    if (workspace === '') throw new Error('未配置参谋长工作区（config.assistant_workspace），聊天会话无法创建')
    try {
      fs.mkdirSync(workspace, { recursive: true })
    } catch {
      // 目录可能是只读/被占用；交给 workspace 服务报出真实错误。
    }
    const workspaceController = serviceOf(ctx, 'workspaceController')
    if (workspaceController && typeof workspaceController.create === 'function') {
      try {
        const created = await workspaceController.create({ path: workspace })
        const id = created?.workspace?.workspaceId ?? created?.workspaceId ?? created?.id
        if (typeof id === 'string' && id !== '') return id
      } catch (error) {
        log.warn?.(`[personal-core] workspaceController.create 失败：${errorMessage(error)}`)
      }
    }
    // 回退：workspaceRegistry.create + resolveByPath（老宿主/服务形状差异时的兜底路径）。
    const registry = serviceOf(ctx, 'workspaceRegistry')
    if (registry && typeof registry.create === 'function') {
      try {
        await registry.create(workspace, '参谋长工作区')
      } catch (error) {
        log.warn?.(`[personal-core] workspaceRegistry.create 失败：${errorMessage(error)}`)
      }
      if (typeof registry.resolveByPath === 'function') {
        try {
          const resolved = await registry.resolveByPath(workspace)
          const id = resolved?.id ?? resolved?.workspaceId
          if (typeof id === 'string' && id !== '') return id
        } catch (error) {
          log.warn?.(`[personal-core] workspaceRegistry.resolveByPath 失败：${errorMessage(error)}`)
        }
      }
    }
    throw new Error(`参谋长工作区不可用：${workspace}（workspaceController / workspaceRegistry 均未能登记）`)
  }

  async function createFresh(controller) {
    if (typeof controller.create !== 'function') throw new Error('sessionController.create 不可用，聊天会话无法创建')
    const workspaceId = await ensureWorkspace()
    const created = await controller.create({ workspaceId, agentPreset: AGENT_PRESET })
    const id = typeof created?.sessionId === 'string' ? created.sessionId : ''
    if (id === '') throw new Error('sessionController.create 未返回 sessionId')
    try {
      atomicWriteJson(chatSessionFile(home), { session_id: id, created_at: nowIso() })
    } catch (error) {
      log.warn?.(`[personal-core] 聊天会话 id 写盘失败（本次仍可用，重启后会新建会话）：${errorMessage(error)}`)
    }
    return id
  }

  async function createOrRestore() {
    const controller = sessionController()
    if (!controller) throw missingService('sessionController')
    const savedId = savedSessionId(home)
    if (savedId !== '' && typeof controller.resolveAgent === 'function') {
      try {
        const resolved = await controller.resolveAgent(savedId)
        if (resolved && typeof resolved === 'object' && !('error' in resolved)) return adopt(savedId)
        log.warn?.(`[personal-core] 聊天会话 ${savedId} 无法恢复，将新建会话`)
      } catch (error) {
        log.warn?.(`[personal-core] 聊天会话 ${savedId} 恢复失败：${errorMessage(error)}`)
      }
    }
    return adopt(await createFresh(controller))
  }

  function ensureSession() {
    if (sessionId) return Promise.resolve(sessionId)
    if (!pending) {
      pending = createOrRestore().finally(() => {
        pending = null
      })
    }
    return pending
  }

  async function send(text) {
    const value = typeof text === 'string' ? text.trim() : ''
    if (value === '') throw new Error('消息不能为空')
    if (value.length > MAX_MESSAGE_CHARS) throw new Error(`消息过长（上限 ${MAX_MESSAGE_CHARS} 字）`)
    const controller = sessionController()
    if (!controller) throw missingService('sessionController')
    const id = await ensureSession()
    const zone = timeZone()
    await controller.prompt({
      requestId: randomUUID(),
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: value }],
      ...(zone === undefined ? {} : { clientTimeZone: zone }),
    }, new AbortController().signal)
    transcript.setRunning(true)
    return { sessionId: id }
  }

  async function poll() {
    drain()
    const snapshot = transcript.snapshot()
    const online = sessionOf(sessionId) !== undefined
    const controller = sessionController()
    const result = { ...snapshot, online }
    if (!controller) result.error = missingService('sessionController').message
    return result
  }

  function status() {
    drain()
    const online = sessionOf(sessionId) !== undefined
    const result = {
      session_id: sessionId,
      online,
      running: transcript.running,
    }
    if (!sessionController()) result.error = missingService('sessionController').message
    return result
  }

  return {
    ensureSession,
    send,
    poll,
    status,
    dispose() {
      transcript.reset(null)
      sessionId = null
      pending = null
    },
  }
}

/**
 * 参谋长聊天浮窗 Host 半（P1.1 聊天半）：
 * - 在 DSH webServer 挂 `/.personal-core/*`（loopback + 一次性 token）
 * - 启动/停止 Electron 壳（复用 orb 已缓存的 Electron）
 * - 全部数据/动作走同源 HTTP：/chat/state、/chat/send、/ui/show、/ui/hide、/open-main
 * - 派活只在聊天里由参谋长调 assistant_run / assistant_continue；浮窗不再有派活/聚焦写接口
 *
 * 可选服务缺席时只禁用浮窗，不影响 assistant_* 工具。
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildState, openMainWindow } from './service.js'
import { resolveElectronBinary, spawnHelper } from './launch.js'
import { errorMessage, nowIso } from '../format.js'

const PREFIX = '/.personal-core'
const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'page.html')
const MAX_BODY = 64 * 1024

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function readJson(req) {
  const text = await readBody(req)
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

function hasToken(req, token) {
  const header = req.headers?.['x-personal-core-token']
  return typeof header === 'string' && header === token
}

/** 顶部只读上下文：聚焦项目的轻量投影（不跑 buildState，避免 1.2s 轮询读记忆/人设）。 */
function focusSummary(projects) {
  try {
    if (!projects) return null
    const activeRaw = typeof projects.active === 'function' ? projects.active() : undefined
    let active = activeRaw && typeof activeRaw === 'object' ? activeRaw : undefined
    if (!active && typeof projects.list === 'function') {
      const list = projects.list()
      if (Array.isArray(list)) {
        active = list.find((row) => row && row.id === activeRaw) || list.find((row) => row?.status === 'active')
      }
    }
    if (!active) return null
    return {
      id: active.id ?? null,
      title: active.title || active.path || '未命名项目',
      path: active.path || '',
      goal: active.goal || '',
      next: active.next || '',
      status: active.status || '',
    }
  } catch {
    return null
  }
}

function disabledStatus() {
  return { enabled: false, running: false, online: false, session_id: null, thinking: false, focus: null }
}

/**
 * @param {object} ctx
 * @param {{config:object,projects:object,memory?:object,homeDir:string,workingDirectory?:object,chat?:object}} deps
 */
export function createUi(ctx, deps) {
  const logger = ctx?.logger ?? { warn() {}, error() {} }
  const webServer = typeof ctx?.get === 'function' ? ctx.get('webServer') : undefined
  if (!webServer || typeof webServer.register !== 'function' || !Number.isFinite(webServer.port)) {
    logger.warn?.('[personal-core] webServer 不可用，参谋长浮窗未启动（工具不受影响）')
    return {
      enabled: false,
      show() { return false },
      hide() {},
      status() { return disabledStatus() },
      dispose() {},
    }
  }
  const token = randomBytes(24).toString('hex')
  let html = ''
  try {
    html = fs.readFileSync(PAGE, 'utf8')
  } catch (error) {
    logger.error?.(`[personal-core] 浮窗页面读取失败：${errorMessage(error)}`)
  }

  let helper
  let stopped = false
  let timer

  const url = () => `http://127.0.0.1:${webServer.port}${PREFIX}/ui/?token=${encodeURIComponent(token)}`

  const show = () => {
    if (stopped || html === '') return false
    if (helper && helper.child && helper.child.exitCode === null && !helper.child.killed) return true
    helper = undefined
    try {
      const binary = resolveElectronBinary()
      if (!binary) {
        logger.warn?.('[personal-core] 未找到 Electron（先安装 dsh-orb 或设置 DSH_PERSONAL_CORE_ELECTRON），浮窗未启动')
        return false
      }
      helper = spawnHelper({
        binary,
        url: url(),
        userData: path.join(deps.homeDir, 'ui-profile'),
        alwaysOnTop: deps.config?.ui_always_on_top !== false,
        width: deps.config?.ui_width,
        height: deps.config?.ui_height,
      })
      const current = helper
      current.child.once('exit', () => {
        if (helper === current) helper = undefined
      })
      return true
    } catch (error) {
      logger.warn?.(`[personal-core] 浮窗启动失败：${errorMessage(error)}`)
      helper = undefined
      return false
    }
  }

  const hide = () => {
    if (!helper) return
    const current = helper
    helper = undefined
    current.stop()
  }

  const chatStatus = () => {
    try {
      return deps.chat?.status?.() ?? {}
    } catch (error) {
      logger.warn?.(`[personal-core] 聊天状态读取失败：${errorMessage(error)}`)
      return {}
    }
  }

  const status = () => {
    const chat = chatStatus()
    const focus = focusSummary(deps.projects)
    const result = {
      enabled: true,
      running: Boolean(helper),
      online: chat.online === true,
      session_id: chat.session_id ?? null,
      thinking: chat.running === true,
      focus: focus?.title || null,
      workspace: deps.config?.assistant_workspace || '',
      port: webServer.port,
      updated_at: nowIso(),
    }
    if (typeof chat.error === 'string' && chat.error !== '') result.error = chat.error
    return result
  }

  const chatState = async () => {
    const focus = focusSummary(deps.projects)
    let chat
    try {
      chat = deps.chat ? await deps.chat.poll() : null
    } catch (error) {
      chat = null
      logger.warn?.(`[personal-core] 聊天状态读取失败：${errorMessage(error)}`)
    }
    const body = {
      session_id: chat?.session_id ?? null,
      online: chat?.online === true,
      running: chat?.running === true,
      messages: Array.isArray(chat?.messages) ? chat.messages : [],
      focus,
      goal: focus?.goal || '',
      generated_at: nowIso(),
    }
    if (typeof chat?.error === 'string' && chat.error !== '') body.error = chat.error
    return body
  }

  const handle = async (req, res) => {
    const requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = requestUrl.pathname

    // 页面本身：允许 URL token（浏览器导航不能带自定义头）。
    if (req.method === 'GET' && (pathname === `${PREFIX}/ui/` || pathname === `${PREFIX}/ui`)) {
      if (requestUrl.searchParams.get('token') !== token || html === '') {
        return sendJson(res, 403, { error: 'forbidden' })
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(html)
    }

    if (!hasToken(req, token)) return sendJson(res, 403, { error: 'forbidden' })

    if (req.method === 'GET' && pathname === `${PREFIX}/chat/state`) {
      return sendJson(res, 200, await chatState())
    }
    if (req.method === 'POST' && pathname === `${PREFIX}/chat/send`) {
      const body = await readJson(req)
      if (!deps.chat) throw new Error('聊天服务不可用（插件加载失败，见插件日志）')
      const result = await deps.chat.send(body?.text)
      return sendJson(res, 202, { ok: true, session_id: result?.sessionId ?? null })
    }
    if (req.method === 'GET' && pathname === `${PREFIX}/state`) {
      // 只读上下文（聚焦项目/项目册/记忆统计/最近派发）；聊天页不再依赖，保留给调试与外部查询。
      return sendJson(res, 200, buildState(deps))
    }
    if (req.method === 'POST' && pathname === `${PREFIX}/ui/show`) {
      const running = show()
      return sendJson(res, running ? 200 : 500, { ok: running, running })
    }
    if (req.method === 'POST' && pathname === `${PREFIX}/ui/hide`) {
      hide()
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'POST' && pathname === `${PREFIX}/open-main`) {
      return sendJson(res, 200, { ok: openMainWindow() })
    }
    return sendJson(res, 404, { error: 'not-found' })
  }

  let routeDispose
  try {
    routeDispose = webServer.register({
      kind: 'prefix',
      path: PREFIX,
      handler: (req, res) => {
        handle(req, res).catch((error) => {
          if (res.headersSent) { res.end(); return }
          sendJson(res, 400, { error: errorMessage(error) })
        })
      },
    })
  } catch (error) {
    logger.error?.(`[personal-core] 浮窗路由注册失败：${errorMessage(error)}`)
    return {
      enabled: false,
      show() { return false },
      hide() {},
      status() { return disabledStatus() },
      dispose() {},
    }
  }

  if (deps.config?.ui_enabled !== false) {
    timer = setTimeout(show, 800)
    timer.unref?.()
  }

  const dispose = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    hide()
    try { routeDispose?.() } catch { /* ignore */ }
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => () => dispose(), 'personal-core: ui')

  return { enabled: true, url: url(), show, hide, status, dispose }
}

/**
 * WatchState：值守持久面（$DSH_HOME/personal-core/watch/）。
 *
 * 文件：
 * - `watchers.json`：watcher 定义 + last_run / last_fingerprint / last_notified_at /
 *   fail_count / next_retry_at（+ meta.watch_session_id = D2 专用值守会话绑定）。
 * - `events.jsonl`：append-only 审计；超过 maxEventsBytes（默认 2MB）轮转为
 *   `events.jsonl.1`（只保留一代，旧 .1 被覆盖），符合“≤2MB 轮转”。
 * - `budget.json`：`{ day, wakes, injects, per_watcher }`，按本地日重置。
 *
 * 纪律：原子写（复用 lib/paths.js）、损坏 JSON 备份 `.corrupt-<ts>`（readJson 已做）、
 * 所有写路径 best-effort——审计/状态写失败不能把宿主带崩（runner 只 warn）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { personalCoreDir, atomicWriteJson, readJson } from '../paths.js'
import { nowIso } from '../format.js'
import { CHECK_KINDS } from './checks.js'

/** 事件类型闭集（审计文件里只出现这些）。 */
export const EVENT_TYPES = [
  'watch.started',
  'watch.stopped',
  'watcher.add',
  'watcher.remove',
  'watcher.enable',
  'watcher.disable',
  'watcher.baseline',
  'watcher.notify',
  'watcher.inject',
  'watcher.suppress',
  'watcher.fail',
  'watcher.disabled',
  'watcher.deliver_failed',
  'watch.skipped',
  'watch.tick',
]

export const DEFAULT_QUIET_HOURS = { start: '23:00', end: '08:00' }

const DEFAULT_COOLDOWN_SEC = 1800
const DEFAULT_MAX_PER_DAY = 6
const DEFAULT_INTERVAL_SEC = 300
const MIN_INTERVAL_SEC = 60

/** watch 目录（自动 mkdir 由写路径负责）。 */
export function watchDir(homeDir) {
  return path.join(personalCoreDir(homeDir), 'watch')
}

export function watchersFile(homeDir) {
  return path.join(watchDir(homeDir), 'watchers.json')
}

export function eventsFile(homeDir) {
  return path.join(watchDir(homeDir), 'events.jsonl')
}

export function budgetFile(homeDir) {
  return path.join(watchDir(homeDir), 'budget.json')
}

/** 本地日键 YYYY-MM-DD（预算按本地日重置）。 */
export function localDayKey(ms = Date.now()) {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 解析 "HH:MM"；非法返回 null。 */
function parseClock(text) {
  if (typeof text !== 'string') return null
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim())
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/**
 * 宽容归一化静默时段：
 * - `{start:'23:00', end:'08:00'}` / `['23:00','08:00']` / `'23:00-08:00'`
 * - 空值 → null；非法 → null（strict 模式抛 E_WATCH_INVALID）。
 */
export function normalizeQuietHours(value, { strict = false } = {}) {
  if (value === undefined || value === null || value === '') return null
  let start
  let end
  if (typeof value === 'string') {
    const m = /^\s*([^~\-–—]+?)\s*[-~–—]\s*([^~\-–—]+?)\s*$/.exec(value)
    if (!m) {
      if (strict) throw invalid(`quiet_hours 形状无法解析：${value}（应为 "23:00-08:00"）`)
      return null
    }
    start = m[1]
    end = m[2]
  } else if (Array.isArray(value) && value.length === 2) {
    ;[start, end] = value
  } else if (typeof value === 'object') {
    start = value.start
    end = value.end
  } else {
    if (strict) throw invalid('quiet_hours 必须是 {start,end} 或 "HH:MM-HH:MM"')
    return null
  }
  const s = parseClock(start)
  const e = parseClock(end)
  if (s === null || e === null) {
    if (strict) throw invalid(`quiet_hours 不是合法 HH:MM：${String(start)} / ${String(end)}`)
    return null
  }
  return { start: clockText(s), end: clockText(e) }
}

function clockText(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

/**
 * 判断某时刻是否落在静默时段。支持跨夜（start > end）。
 * @param {Date|number} now
 * @param {{start:string,end:string}|null} quiet
 */
export function isQuietHours(now, quiet) {
  const normalized = normalizeQuietHours(quiet)
  if (!normalized) return false
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) return false
  const current = date.getHours() * 60 + date.getMinutes()
  const start = parseClock(normalized.start)
  const end = parseClock(normalized.end)
  if (start === null || end === null || start === end) return false
  if (start > end) return current >= start || current < end
  return current >= start && current < end
}

function invalid(message) {
  const error = new Error(message)
  error.code = 'E_WATCH_INVALID'
  return error
}

/** watcher 有效间隔：max(interval_sec, min_interval_sec)，下限 60s。 */
export function effectiveIntervalSec(watcher) {
  const interval = Number(watcher?.interval_sec)
  const min = Number(watcher?.min_interval_sec)
  return Math.max(
    MIN_INTERVAL_SEC,
    Number.isFinite(interval) ? interval : DEFAULT_INTERVAL_SEC,
    Number.isFinite(min) ? min : 0,
  )
}

/**
 * 归一化/校验 watcher 定义（add 与 load 共用）。
 * @param {object} input
 * @param {object} [existing] 已存在的旧对象（保留运行态字段）
 */
export function normalizeWatcher(input = {}, existing = undefined) {
  const id = String(input.id ?? existing?.id ?? '').trim()
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) {
    throw invalid(`watcher id 不合法：${id || '(空)'}（小写字母/数字/_/-，≤48 字符，字母数字开头）`)
  }
  const kind = String(input.kind ?? existing?.kind ?? '').trim()
  if (!CHECK_KINDS.includes(kind)) {
    throw invalid(`watcher kind 不合法：${kind || '(空)'}（可用：${CHECK_KINDS.join(', ')}）`)
  }
  const rawInterval = Number(input.interval_sec ?? existing?.interval_sec ?? DEFAULT_INTERVAL_SEC)
  const interval = Number.isFinite(rawInterval) && rawInterval >= MIN_INTERVAL_SEC ? Math.round(rawInterval) : DEFAULT_INTERVAL_SEC
  const rawMin = Number(input.min_interval_sec ?? existing?.min_interval_sec ?? MIN_INTERVAL_SEC)
  const minInterval = Number.isFinite(rawMin) && rawMin >= MIN_INTERVAL_SEC ? Math.round(rawMin) : MIN_INTERVAL_SEC
  const rawCooldown = Number(input.cooldown_sec ?? existing?.cooldown_sec ?? DEFAULT_COOLDOWN_SEC)
  const cooldown = Number.isFinite(rawCooldown) ? Math.min(86400, Math.max(0, Math.round(rawCooldown))) : DEFAULT_COOLDOWN_SEC
  const rawMax = Number(input.max_per_day ?? existing?.max_per_day ?? DEFAULT_MAX_PER_DAY)
  const maxPerDay = Number.isFinite(rawMax) ? Math.min(100, Math.max(1, Math.round(rawMax))) : DEFAULT_MAX_PER_DAY
  const quietRaw = input.quiet_hours !== undefined ? input.quiet_hours : existing?.quiet_hours
  const quiet = normalizeQuietHours(quietRaw)
  const title = String(input.title ?? existing?.title ?? id).trim() || id
  const target = input.target !== undefined ? input.target : (existing?.target ?? null)
  return {
    id,
    kind,
    title,
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true),
    target,
    interval_sec: interval,
    min_interval_sec: minInterval,
    quiet_hours: quiet,
    cooldown_sec: cooldown,
    max_per_day: maxPerDay,
    hint: String(input.hint ?? existing?.hint ?? '').trim(),
    last_run: input.last_run ?? existing?.last_run ?? null,
    last_fingerprint: input.last_fingerprint !== undefined ? input.last_fingerprint : (existing?.last_fingerprint ?? null),
    last_notified_at: input.last_notified_at !== undefined ? input.last_notified_at : (existing?.last_notified_at ?? null),
    fail_count: Number.isFinite(Number(input.fail_count ?? existing?.fail_count)) ? Number(input.fail_count ?? existing?.fail_count) : 0,
    next_retry_at: input.next_retry_at !== undefined ? input.next_retry_at : (existing?.next_retry_at ?? null),
    created_at: existing?.created_at ?? input.created_at ?? nowIso(),
    updated_at: input.updated_at ?? existing?.updated_at ?? nowIso(),
  }
}

const KIND_HINT = {
  'fs-changed': '查看变更内容并按需处理；如需写文件请人工确认。',
  'git-dirty': '确认未提交改动是否要提交/清理；自动流程不执行 git 写操作。',
  'job-failed': '查看失败原因，人工决定重试或止损。',
  'subagent-pending': '确认子会话是否卡住；不需要可人工取消。',
  'goal-stale': '回到目标推进或更新状态（不会自动改目标）。',
  'schedule-due': '关注即将到期的定时任务，必要时人工跟进。',
}

/**
 * 值守简报（固定格式，安全可审计）：
 * `[值守] <title> 命中 · <summary>` + 证据 + 处置建议 + 免责行。
 */
export function briefFor(watcher, result = {}) {
  const title = String(watcher?.title || watcher?.id || 'watcher')
  const summary = String(result?.summary ?? '').trim() || '命中'
  const evidence = String(result?.evidence ?? '').trim() || '（无）'
  const hint = String(watcher?.hint || '').trim() || KIND_HINT[watcher?.kind] || '请查看摘要并人工判断。'
  return [
    `[值守] ${title} 命中 · ${summary}`,
    `证据：${evidence}`,
    `处置建议：${hint}`,
    '（自动巡检，未执行任何写操作）',
  ].join('\n')
}

/** 审计事件的一行文本（导出便于测试）。 */
export function formatEventLine(type, payload = {}, ms = Date.now()) {
  return JSON.stringify({ ts: new Date(ms).toISOString(), type, ...payload }) + '\n'
}

export class WatchState {
  /**
   * @param {string} homeDir 持久根（测试注入临时目录）。
   * @param {{now?: () => number, ctx?: object, maxEventsBytes?: number}} [options]
   */
  constructor(homeDir, options = {}) {
    this.homeDir = homeDir
    this.ctx = options.ctx
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.maxEventsBytes = Number.isFinite(Number(options.maxEventsBytes)) && Number(options.maxEventsBytes) > 0
      ? Number(options.maxEventsBytes)
      : 2 * 1024 * 1024
    this.watchersPath = watchersFile(homeDir)
    this.eventsPath = eventsFile(homeDir)
    this.budgetPath = budgetFile(homeDir)
    this.corrupt = { watchers: false, budget: false }
    this.load()
    this.loadBudget()
  }

  /* ---------------------------- watchers ---------------------------- */

  load() {
    const fallback = { version: 1, watchers: [], meta: { watch_session_id: null } }
    const { value, corrupt } = readJson(this.watchersPath, fallback)
    this.corrupt.watchers = corrupt
    if (corrupt) {
      this.ctx?.logger?.warn?.('[personal-core] watch/watchers.json 损坏，已备份为 .corrupt-<ts>，重建空定义（不静默丢数据）')
    }
    const raw = value && typeof value === 'object' ? value : fallback
    const watchers = []
    for (const item of Array.isArray(raw.watchers) ? raw.watchers : []) {
      try {
        watchers.push(normalizeWatcher(item, item))
      } catch (error) {
        this.ctx?.logger?.warn?.(`[personal-core] 跳过非法 watcher：${error?.message ?? error}`)
      }
    }
    this.data = {
      version: 1,
      watchers,
      meta: {
        watch_session_id: typeof raw.meta?.watch_session_id === 'string' && raw.meta.watch_session_id !== ''
          ? raw.meta.watch_session_id
          : null,
      },
    }
  }

  saveWatchers() {
    atomicWriteJson(this.watchersPath, this.data)
  }

  /** 从磁盘重读定义（runner 每 tick 调一次：工具进程内新增/删除能被下一拍看到）。 */
  reload() {
    this.load()
    return this
  }

  list() {
    return this.data.watchers.map((w) => ({ ...w }))
  }

  get(id) {
    const found = this.data.watchers.find((w) => w.id === id)
    return found ? { ...found } : undefined
  }

  /** 新增或覆盖（返回 {watcher, created}）。 */
  add(input) {
    const existing = this.get(input?.id)
    const watcher = normalizeWatcher(input, existing)
    if (existing) {
      const index = this.data.watchers.findIndex((w) => w.id === existing.id)
      this.data.watchers[index] = watcher
    } else {
      this.data.watchers.push(watcher)
    }
    this.saveWatchers()
    return { watcher: { ...watcher }, created: !existing }
  }

  remove(id) {
    const before = this.data.watchers.length
    this.data.watchers = this.data.watchers.filter((w) => w.id !== id)
    if (this.data.watchers.length === before) return false
    this.saveWatchers()
    return true
  }

  setEnabled(id, enabled) {
    const watcher = this.data.watchers.find((w) => w.id === id)
    if (!watcher) return undefined
    watcher.enabled = Boolean(enabled)
    watcher.updated_at = nowIso()
    if (watcher.enabled) {
      watcher.fail_count = 0
      watcher.next_retry_at = null
    }
    this.saveWatchers()
    return { ...watcher }
  }

  /** 运行态字段合并（runner 用；不校验身份字段）。 */
  patch(id, fields) {
    const watcher = this.data.watchers.find((w) => w.id === id)
    if (!watcher) return undefined
    Object.assign(watcher, fields, { updated_at: nowIso() })
    this.saveWatchers()
    return { ...watcher }
  }

  watchSessionId() {
    return this.data.meta.watch_session_id
  }

  setWatchSession(sessionId) {
    this.data.meta.watch_session_id = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
    this.saveWatchers()
  }

  /* ----------------------------- events ----------------------------- */

  /**
   * 追加审计事件；超过上限先轮转（events.jsonl → events.jsonl.1）。
   * best-effort：任何失败返回 false，绝不抛给 runner。
   */
  event(type, payload = {}, ms = this.now()) {
    try {
      fs.mkdirSync(watchDir(this.homeDir), { recursive: true })
      const record = { ts: new Date(ms).toISOString(), type, ...payload }
      const text = JSON.stringify(record) + '\n'
      let size = 0
      try { size = fs.statSync(this.eventsPath).size } catch { size = 0 }
      if (size > 0 && size + Buffer.byteLength(text, 'utf8') > this.maxEventsBytes) {
        const rotated = `${this.eventsPath}.1`
        try { fs.rmSync(rotated, { force: true }) } catch { /* best-effort */ }
        try { fs.renameSync(this.eventsPath, rotated) } catch { /* 锁定时直接续写，不丢审计 */ }
      }
      fs.appendFileSync(this.eventsPath, text, 'utf8')
      return true
    } catch (error) {
      this.ctx?.logger?.warn?.(`[personal-core] watch 事件写入失败：${error?.message ?? error}`)
      return false
    }
  }

  /** 最近 limit 条事件（新→旧按文件顺序，返回旧→新）。解析失败的行跳过。 */
  readEvents(limit = 50) {
    const max = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Number(limit))) : 50
    let text = ''
    try { text = fs.readFileSync(this.eventsPath, 'utf8') } catch { return [] }
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
    const out = []
    for (const line of lines.slice(-max)) {
      try {
        const parsed = JSON.parse(line)
        if (parsed && typeof parsed === 'object') out.push(parsed)
      } catch { /* 跳过半行 */ }
    }
    return out
  }

  /* ----------------------------- budget ----------------------------- */

  loadBudget() {
    const fallback = { day: localDayKey(this.now()), wakes: 0, injects: 0, per_watcher: {} }
    const { value, corrupt } = readJson(this.budgetPath, fallback)
    this.corrupt.budget = corrupt
    if (corrupt) {
      this.ctx?.logger?.warn?.('[personal-core] watch/budget.json 损坏，已备份为 .corrupt-<ts>，预算计数重置')
    }
    const raw = value && typeof value === 'object' ? value : fallback
    this.budgetData = {
      day: typeof raw.day === 'string' ? raw.day : fallback.day,
      wakes: Number.isFinite(Number(raw.wakes)) ? Math.max(0, Number(raw.wakes)) : 0,
      injects: Number.isFinite(Number(raw.injects)) ? Math.max(0, Number(raw.injects)) : 0,
      per_watcher: raw.per_watcher && typeof raw.per_watcher === 'object' ? { ...raw.per_watcher } : {},
    }
    this.ensureBudgetDay()
  }

  ensureBudgetDay() {
    const day = localDayKey(this.now())
    if (this.budgetData.day === day) return false
    this.budgetData = { day, wakes: 0, injects: 0, per_watcher: {} }
    this.saveBudget()
    return true
  }

  saveBudget() {
    atomicWriteJson(this.budgetPath, this.budgetData)
  }

  budget() {
    this.ensureBudgetDay()
    return { ...this.budgetData, per_watcher: { ...this.budgetData.per_watcher } }
  }

  recordWake() {
    this.ensureBudgetDay()
    this.budgetData.wakes += 1
    this.saveBudget()
  }

  recordInject() {
    this.ensureBudgetDay()
    this.budgetData.injects += 1
    this.saveBudget()
  }

  /** 某 watcher 当日已通知次数（跨日归零）。 */
  notifiedToday(id) {
    this.ensureBudgetDay()
    const entry = this.budgetData.per_watcher[id]
    if (!entry || entry.day !== this.budgetData.day) return 0
    return Number.isFinite(Number(entry.count)) ? Number(entry.count) : 0
  }

  recordNotify(id) {
    this.ensureBudgetDay()
    this.budgetData.per_watcher[id] = { day: this.budgetData.day, count: this.notifiedToday(id) + 1 }
    this.saveBudget()
  }

  /** 状态摘要（assistant_watch op=status 用）。 */
  status() {
    const list = this.list()
    const budget = this.budget()
    return {
      watchers: list.length,
      enabled: list.filter((w) => w.enabled).length,
      watch_session_id: this.watchSessionId(),
      budget,
      today: localDayKey(this.now()),
    }
  }
}

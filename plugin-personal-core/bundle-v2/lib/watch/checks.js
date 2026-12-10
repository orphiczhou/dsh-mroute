/**
 * Watch checks：只读巡检的纯函数集（P4-E / M1）。
 *
 * 纪律（红线）：
 * - 全部只读：不写文件、不改配置、不对外发送、不花钱、不批 gate。
 * - 每个 check 返回 `{ hit, fingerprint, summary, evidence }`，**绝不抛宿主**；
 *   配置/服务缺失优雅降级为 hit=false（runner 只按 check 失败做退避，
 *   业务缺口不算失败）。
 * - 5s 超时（`CHECK_TIMEOUT_MS`），超时抛 `E_WATCH_TIMEOUT` 由 runner 记失败。
 * - 指纹稳定：sort key 后 sha256；同一状态多次检查得到同一 fingerprint。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { errorMessage } from '../format.js'

const execFileAsync = promisify(execFile)

/** check 种类闭集（新增 check 必须同时进这里与 selfcheck）。 */
export const CHECK_KINDS = [
  'fs-changed',
  'git-dirty',
  'job-failed',
  'subagent-pending',
  'goal-stale',
  'schedule-due',
]

/** 单 check 硬超时（毫秒）。 */
export const CHECK_TIMEOUT_MS = 5000

/** 失败状态词表（job-failed 用）。 */
const FAILED_JOB_STATUSES = new Set(['failed', 'error', 'errored', 'rejected'])

/** 未完成状态词表（subagent-pending 用）。 */
const PENDING_STATUSES = new Set(['running', 'pending', 'queued', 'waiting', 'starting', 'active'])

/** 稳定序列化：对象键排序，数组保序；只用于指纹。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map((v) => stableStringify(v)).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

/** 任意值 → sha256 十六进制指纹（小写）。 */
export function fingerprintOf(value) {
  const text = typeof value === 'string' ? value : stableStringify(value)
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Promise 超时包装：超时 reject 一个带 `code='E_WATCH_TIMEOUT'` 的 Error。
 * 导出供 selfcheck 直接验证（不依赖某个具体 check 真卡住）。
 */
export function withTimeout(promise, ms, label = 'check') {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`${label} 超时（>${ms}ms）`)
      error.code = 'E_WATCH_TIMEOUT'
      reject(error)
    }, Math.max(1, Number(ms) || CHECK_TIMEOUT_MS))
    timer.unref?.()
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer))
}

function miss(summary, extra = {}) {
  return {
    hit: false,
    fingerprint: extra.fingerprint ?? fingerprintOf('miss:' + summary),
    summary,
    evidence: extra.evidence ?? '',
  }
}

function targetPath(watcher) {
  const target = watcher?.target
  if (typeof target === 'string' && target.trim() !== '') return target.trim()
  if (target && typeof target === 'object' && typeof target.path === 'string' && target.path !== '') return target.path
  return ''
}

function fmtTime(ms) {
  if (!Number.isFinite(ms)) return '?'
  return new Date(ms).toISOString()
}

/* ------------------------------------------------------------------ */
/* fs-changed：目录 mtime + 文件列表指纹（非递归，最多 2000 项）        */
/* ------------------------------------------------------------------ */

function fsChanged(watcher) {
  const raw = targetPath(watcher)
  if (raw === '') return miss('未配置 target 路径（fs-changed 需要目录或文件绝对路径）')
  const abs = path.resolve(raw)
  let stat
  try {
    stat = fs.statSync(abs)
  } catch (error) {
    return miss(`目标不可读：${abs}（${errorMessage(error)}）`)
  }
  if (stat.isDirectory()) {
    let dirents
    try {
      dirents = fs.readdirSync(abs, { withFileTypes: true })
    } catch (error) {
      return miss(`目录不可读：${abs}（${errorMessage(error)}）`)
    }
    const entries = dirents
      .slice(0, 2000)
      .map((d) => {
        const kind = d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other'
        let size = null
        if (d.isFile()) {
          try { size = fs.statSync(path.join(abs, d.name)).size } catch { /* 竞态删除忽略 */ }
        }
        return { name: d.name, kind, size }
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const fingerprint = fingerprintOf({ path: abs, type: 'dir', entries })
    const changed = watcher?.last_fingerprint !== undefined && watcher.last_fingerprint !== null
      ? watcher.last_fingerprint !== fingerprint
      : true
    const shown = entries.slice(0, 8).map((e) => `${e.name}${e.kind === 'dir' ? '/' : ''}${e.size === null ? '' : ` (${e.size}B)`}`)
    return {
      hit: changed,
      fingerprint,
      summary: changed
        ? `目录有变化：${abs}（${entries.length} 项）`
        : `目录无变化：${abs}（${entries.length} 项）`,
      evidence: [`mtime=${fmtTime(stat.mtimeMs)}`, `指纹=${fingerprint.slice(0, 12)}`, ...shown].join(' '),
    }
  }
  const fingerprint = fingerprintOf({ path: abs, type: 'file', size: stat.size, mtimeMs: Math.round(stat.mtimeMs) })
  const changed = watcher?.last_fingerprint !== undefined && watcher.last_fingerprint !== null
    ? watcher.last_fingerprint !== fingerprint
    : true
  return {
    hit: changed,
    fingerprint,
    summary: changed ? `文件有变化：${abs}` : `文件无变化：${abs}`,
    evidence: `size=${stat.size}B mtime=${fmtTime(stat.mtimeMs)} 指纹=${fingerprint.slice(0, 12)}`,
  }
}

/* ------------------------------------------------------------------ */
/* git-dirty：git status --porcelain（只读）                            */
/* ------------------------------------------------------------------ */

async function gitDirty(watcher, ctx, opts) {
  const raw = targetPath(watcher) || ctx?.cwd || process.cwd()
  const cwd = path.resolve(raw)
  let stdout = ''
  try {
    const result = await execFileAsync('git', ['-C', cwd, 'status', '--porcelain'], {
      timeout: Math.min(Number(opts?.timeoutMs) || CHECK_TIMEOUT_MS, CHECK_TIMEOUT_MS),
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
    stdout = String(result?.stdout ?? '')
  } catch (error) {
    if (error?.code === 'ETIMEDOUT' || error?.signal === 'SIGTERM') throw timeoutError(`git-dirty（${cwd}）`)
    return miss(`git status 失败（非仓库或 git 不可用）：${cwd}（${errorMessage(error)}）`)
  }
  const lines = stdout.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l !== '')
  const fingerprint = fingerprintOf(lines.join('\n'))
  return {
    hit: lines.length > 0,
    fingerprint,
    summary: lines.length > 0 ? `工作区有 ${lines.length} 处未提交改动：${cwd}` : `工作区干净：${cwd}`,
    evidence: lines.slice(0, 8).join(' | ') + (lines.length > 8 ? ` …（共 ${lines.length} 处）` : ''),
  }
}

/* ------------------------------------------------------------------ */
/* 服务型 check：ctx.* 缺失 → 空结果（不算失败）                       */
/* ------------------------------------------------------------------ */

async function maybeList(service, method) {
  if (!service) return []
  if (typeof service?.[method] === 'function') {
    const value = await service[method]()
    if (Array.isArray(value)) return value
    if (value && Array.isArray(value.items)) return value.items
    if (value && Array.isArray(value.jobs)) return value.jobs
    if (value && Array.isArray(value.subagents)) return value.subagents
    if (value && Array.isArray(value.goals)) return value.goals
    return []
  }
  if (Array.isArray(service)) return service
  if (service instanceof Map) return [...service.values()]
  if (typeof service === 'object') {
    for (const key of ['items', 'jobs', 'subagents', 'goals', 'schedules']) {
      if (Array.isArray(service[key])) return service[key]
    }
  }
  return []
}

async function jobFailed(watcher, ctx) {
  const jobs = ctx?.jobs
  if (!jobs) return miss('jobs 服务不可用（ctx.jobs 未接线）')
  const list = await maybeList(jobs, 'list')
  const failed = list.filter((j) => j && FAILED_JOB_STATUSES.has(String(j.status ?? '').toLowerCase()))
  const fingerprint = fingerprintOf(failed.map((j) => String(j.id ?? '') + ':' + String(j.status ?? '')).sort())
  return {
    hit: failed.length > 0,
    fingerprint,
    summary: failed.length > 0 ? `${failed.length} 个后台任务失败` : '无失败后台任务',
    evidence: failed.slice(0, 8).map((j) => `${j.id ?? '?'}=${j.status ?? '?'}${j.error ? `(${String(j.error).slice(0, 80)})` : ''}`).join(' | '),
  }
}

async function subagentPending(watcher, ctx) {
  const service = ctx?.subagents
  if (!service) return miss('subagents 服务不可用（ctx.subagents 未接线）')
  const list = await maybeList(service, 'list')
  const pending = list.filter((a) => a && PENDING_STATUSES.has(String(a.status ?? '').toLowerCase()))
  const fingerprint = fingerprintOf(pending.map((a) => String(a.id ?? '') + ':' + String(a.status ?? '')).sort())
  return {
    hit: pending.length > 0,
    fingerprint,
    summary: pending.length > 0 ? `${pending.length} 个子会话仍在运行` : '无运行中的子会话',
    evidence: pending.slice(0, 8).map((a) => `${a.id ?? '?'}=${a.status ?? '?'}`).join(' | '),
  }
}

async function goalStale(watcher, ctx, opts) {
  const goals = ctx?.goals
  if (!goals) return miss('goals 服务不可用（ctx.goals 未接线）')
  const list = await maybeList(goals, 'list')
  const thresholdMs = Math.max(1, Number(watcher?.target?.stale_hours ?? 24)) * 3600 * 1000
  const nowMs = typeof opts?.now === 'function' ? opts.now() : Date.now()
  const active = list.filter((g) => {
    const status = String(g?.status ?? 'active').toLowerCase()
    return ['active', 'in_progress', 'in-progress', 'running', 'open'].includes(status)
  })
  const stale = active.filter((g) => {
    const raw = g?.updated_at ?? g?.last_progress_at ?? g?.created_at
    const ts = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''))
    return Number.isFinite(ts) && nowMs - ts > thresholdMs
  })
  const fingerprint = fingerprintOf(stale.map((g) => String(g.id ?? '?')).sort())
  return {
    hit: stale.length > 0,
    fingerprint,
    summary: stale.length > 0 ? `${stale.length} 个进行中目标超过 ${Math.round(thresholdMs / 3600000)}h 无更新` : '无停滞目标',
    evidence: stale.slice(0, 8).map((g) => `${g.id ?? '?'} ${String(g.title ?? g.name ?? '').slice(0, 60)}`).join(' | '),
  }
}

async function scheduleDue(watcher, ctx, opts) {
  const schedule = ctx?.schedule
  if (!schedule) return miss('schedule 服务不可用（ctx.schedule 未接线）')
  const list = await maybeList(schedule, 'list')
  const withinMs = Math.max(1, Number(watcher?.target?.within_sec ?? 300)) * 1000
  const nowMs = typeof opts?.now === 'function' ? opts.now() : Date.now()
  const due = list.filter((s) => {
    if (s && s.active === false) return false
    if (s && s.status !== undefined && String(s.status).toLowerCase() !== 'active') return false
    const raw = s?.scheduledAt ?? s?.scheduled_at ?? s?.next_at ?? s?.nextAt
    const ts = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''))
    return Number.isFinite(ts) && ts >= nowMs && ts - nowMs <= withinMs
  })
  const fingerprint = fingerprintOf(due.map((s) => String(s.id ?? '?') + ':' + String(s.scheduledAt ?? '')).sort())
  return {
    hit: due.length > 0,
    fingerprint,
    summary: due.length > 0 ? `${due.length} 个定时任务将在 ${Math.round(withinMs / 1000)}s 内到期` : '近期无到期定时任务',
    evidence: due.slice(0, 8).map((s) => `${s.id ?? '?'} @${s.scheduledAt ?? s.nextAt ?? '?'} ${String(s.title ?? '').slice(0, 40)}`).join(' | '),
  }
}

function timeoutError(label) {
  const error = new Error(`${label} 超时（>${CHECK_TIMEOUT_MS}ms）`)
  error.code = 'E_WATCH_TIMEOUT'
  return error
}

/* ------------------------------------------------------------------ */
/* 分发                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 执行一个 check。
 * @param {string} kind CHECK_KINDS 之一
 * @param {object} watcher watcher 定义（用 target / last_fingerprint）
 * @param {object} [ctx] 宿主服务容器（jobs/subagents/goals/schedule/cwd）
 * @param {{timeoutMs?: number, now?: () => number}} [opts]
 * @returns {Promise<{hit: boolean, fingerprint: string, summary: string, evidence: string}>}
 */
export async function runCheck(kind, watcher, ctx = {}, opts = {}) {
  if (!CHECK_KINDS.includes(kind)) {
    const error = new Error(`未知 check 类型：${kind}（可用：${CHECK_KINDS.join(', ')}）`)
    error.code = 'E_WATCH_KIND'
    throw error
  }
  const work = (async () => {
    switch (kind) {
      case 'fs-changed': return fsChanged(watcher)
      case 'git-dirty': return gitDirty(watcher, ctx, opts)
      case 'job-failed': return jobFailed(watcher, ctx)
      case 'subagent-pending': return subagentPending(watcher, ctx)
      case 'goal-stale': return goalStale(watcher, ctx, opts)
      case 'schedule-due': return scheduleDue(watcher, ctx, opts)
      default: return miss(`未知 check：${kind}`)
    }
  })()
  return withTimeout(work, opts.timeoutMs ?? CHECK_TIMEOUT_MS, `check:${kind}`)
}

/** run_once 的便捷入口：返回可读文本（工具层用；不唤醒）。 */
export function formatCheckResult(kind, result) {
  return [
    `check=${kind} hit=${result.hit ? 'true' : 'false'}`,
    `摘要：${result.summary}`,
    result.evidence ? `证据：${result.evidence}` : '',
    `指纹：${result.fingerprint}`,
  ].filter(Boolean).join('\n')
}

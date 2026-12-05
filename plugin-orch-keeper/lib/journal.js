/**
 * Read-only journal access. The flow engine's journal is the source of truth
 * for "what actually ran"; keeper never writes to it.
 *
 * @module lib/journal
 */
import fs from 'node:fs'
import path from 'node:path'

/** Parse JSONL text into events, collecting malformed line numbers. */
export function parseJournal(text) {
  const events = []
  const malformed = []
  const lines = String(text).split(/\r?\n/)
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (trimmed === '') return
    try {
      const event = JSON.parse(trimmed)
      if (event === null || typeof event !== 'object' || typeof event.event !== 'string') {
        malformed.push({ line: index + 1, reason: 'missing event field' })
        return
      }
      events.push(event)
    } catch (error) {
      malformed.push({ line: index + 1, reason: error instanceof Error ? error.message : String(error) })
    }
  })
  return { events, malformed }
}

/**
 * Reduce a run journal to the facts keeper needs.
 * @param {Array<object>} events
 */
export function summarizeJournal(events) {
  const created = events.find(event => event.event === 'run/created')
  const ended = [...events].reverse().find(event => event.event === 'run/ended')
  const first = events[0] ?? null
  const last = events[events.length - 1] ?? null
  const runId = created?.run ?? first?.run ?? null
  const payload = created?.payload ?? {}
  const stats = ended?.payload?.stats ?? null
  return {
    runId,
    flowId: payload.flowId ?? null,
    engineVersion: payload.engineVersion ?? null,
    flow: payload.dsl ?? null,
    inputs: payload.inputs ?? null,
    nodeCount: Array.isArray(payload.nodes) ? payload.nodes.length : null,
    status: ended?.payload?.status ?? (ended === undefined ? 'incomplete' : null),
    outputs: ended?.payload?.outputs ?? null,
    error: ended?.payload?.error ?? null,
    stats,
    createdAt: created?.ts ?? null,
    endedAt: ended?.ts ?? null,
    lastEvent: last?.event ?? null,
    lastSeq: last?.seq ?? null,
    eventCount: events.length,
    hashChain: events.length > 0 && events.every(event => typeof event.hash === 'string' && event.hash !== ''),
  }
}

/** Resolve a journal path for a run id under the configured flow data dir. */
export function journalPathOf(config, runId) {
  return path.join(config.flowDataDir, 'runs', `${runId}.jsonl`)
}

/** Latest run id by journal mtime, or null when the runs dir is absent/empty. */
export function latestRunId(config) {
  if (typeof config.flowDataDir !== 'string' || config.flowDataDir === '') return null
  const runsDir = path.join(config.flowDataDir, 'runs')
  let entries
  try {
    entries = fs.readdirSync(runsDir, { withFileTypes: true })
  } catch {
    return null
  }
  let best = null
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const file = path.join(runsDir, entry.name)
    try {
      const stat = fs.statSync(file)
      if (best === null || stat.mtimeMs > best.mtimeMs) {
        best = { runId: entry.name.slice(0, -'.jsonl'.length), mtimeMs: stat.mtimeMs }
      }
    } catch {
      continue
    }
  }
  return best?.runId ?? null
}

/**
 * Load and summarize a run journal.
 * @returns {{ok:true, summary: object, journalPath: string, events: object[]
 *   }|{ok:false, code: string, message: string}}
 */
export function loadJournal(config, selector = {}) {
  let file = null
  if (typeof selector.journalPath === 'string' && selector.journalPath.trim() !== '') {
    file = path.resolve(selector.journalPath)
  } else if (typeof selector.runId === 'string' && selector.runId.trim() !== '') {
    if (typeof config.flowDataDir !== 'string' || config.flowDataDir === '') {
      return { ok: false, code: 'E_CONFIG', message: '未配置 flowDataDir，无法按 runId 定位 journal（可直接传 journalPath）' }
    }
    file = journalPathOf(config, selector.runId.trim())
  } else {
    const latest = latestRunId(config)
    if (latest === null) {
      return {
        ok: false,
        code: 'E_RUN_NOT_FOUND',
        message: config.flowDataDir
          ? `没有可用的 run journal：${path.join(config.flowDataDir, 'runs')}`
          : '未配置 flowDataDir，且未提供 runId/journalPath',
      }
    }
    file = journalPathOf(config, latest)
  }
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { ok: false, code: 'E_RUN_NOT_FOUND', message: `journal 不存在：${file}` }
    }
    return { ok: false, code: 'E_JOURNAL_READ', message: `读取 journal 失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const { events, malformed } = parseJournal(text)
  if (events.length === 0) {
    return { ok: false, code: 'E_JOURNAL_INVALID', message: `journal 无可解析事件（坏行 ${malformed.length}）：${file}` }
  }
  const summary = summarizeJournal(events)
  if (summary.flow === null) {
    return { ok: false, code: 'E_JOURNAL_NO_FLOW', message: `journal 缺少 run/created.payload.dsl：${file}` }
  }
  return { ok: true, summary, journalPath: file, events, malformed }
}

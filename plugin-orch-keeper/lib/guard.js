/**
 * Hard guard: a tool-layer policy gate installed through `ctx.tools.guard`.
 *
 * Unlike prompting, this runs *after* the model has decided to call a tool and
 * *before* the tool body: a denial is a refusal the model cannot talk its way
 * out of. `dry-run` only logs and lets the call through; `enforce` denies.
 *
 * @module lib/guard
 */
import fs from 'node:fs'
import path from 'node:path'

const SECRET_KEY_RE = /(token|secret|password|passwd|api[-_]?key|authorization|cookie)/i
const MAX_HITS = 100

function previewValue(value, depth = 0) {
  if (depth > 4) return '[…]'
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(entry => previewValue(entry, depth + 1))
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    out[key] = SECRET_KEY_RE.test(key) ? '***' : previewValue(entry, depth + 1)
  }
  return out
}

function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/** Render tool arguments for rule matching (stable key order). */
export function argsTextOf(execution) {
  const args = execution.arguments ?? {}
  try {
    return JSON.stringify(args)
  } catch {
    return String(args)
  }
}

/** Build the guard function for a service instance. */
export function makeGuard(ctx, service) {
  const state = service.guardState
  return function guard(execution) {
    const guard = service.config.guard
    if (!guard.enabled) return undefined
    const argsText = argsTextOf(execution)
    for (const rule of guard.rules) {
      if (!rule.enabled) continue
      if (!rule.tools.includes('*') && !rule.tools.includes(execution.name)) continue
      if (!rule.regex.test(argsText)) continue
      const record = {
        ts: new Date().toISOString(),
        rule: rule.id,
        tool: execution.name,
        callId: execution.callId,
        rootCallId: execution.rootCallId,
        agent: execution.agent?.id ?? null,
        mode: guard.mode,
        args: truncate(JSON.stringify(previewValue(execution.arguments ?? {})), 600),
      }
      state.hits.push(record)
      if (state.hits.length > MAX_HITS) state.hits.shift()
      appendGuardLog(service, record)
      if (guard.mode === 'enforce') {
        return {
          reason: `[orch-keeper] ${rule.id}: ${rule.reason}`,
          info: { rule: rule.id, tool: execution.name, mode: guard.mode },
        }
      }
      return undefined
    }
    return undefined
  }
}

function appendGuardLog(service, record) {
  try {
    fs.mkdirSync(path.dirname(service.config.guardLogPath), { recursive: true })
    fs.appendFileSync(service.config.guardLogPath, `${JSON.stringify(record)}\n`, 'utf8')
  } catch {
    // Logging must never break the tool pipeline; status reports the gap.
    service.guardState.logErrors += 1
  }
}

/** Install the guard into the host tool pipeline. */
export function installGuard(ctx, service) {
  service.guardState = { hits: [], logErrors: 0, installed: false, installedAt: null }
  try {
    service.guardDispose = ctx.tools.guard(makeGuard(ctx, service))
    service.guardState.installed = true
    service.guardState.installedAt = new Date().toISOString()
  } catch (error) {
    service.guardState.installed = false
    service.guardState.error = error instanceof Error ? error.message : String(error)
    ctx.logger?.warn?.(`[orch-keeper] guard install failed: ${service.guardState.error}`)
  }
}

/** Read the tail of the guard log. */
export function readGuardLog(config, limit = 20) {
  let text
  try {
    text = fs.readFileSync(config.guardLogPath, 'utf8')
  } catch {
    return { entries: [], path: config.guardLogPath }
  }
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      entries.push(JSON.parse(trimmed))
    } catch {
      // ignore torn trailing line
    }
  }
  const size = Math.max(0, Math.min(limit, 100))
  return { entries: entries.slice(-size), path: config.guardLogPath, total: entries.length }
}

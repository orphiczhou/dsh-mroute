/**
 * Configuration parsing for @local/dsh-orch-keeper.
 *
 * The host passes the `config:` block from cordis.patch.yml verbatim to
 * apply(ctx, config). External bundles cannot import @deepseek-ai/*, so this
 * module does its own fail-closed validation: a typo in a guard rule must not
 * silently produce an unprotected host.
 *
 * @module lib/config
 */
import os from 'node:os'
import path from 'node:path'

/** Patterns understood by lib/compose.js. Kept here so config can validate. */
export const PATTERNS = Object.freeze(['three-step', 'critic', 'fanout'])

const GUARD_MODES = new Set(['dry-run', 'enforce'])
const RULE_ID_RE = /^[A-Za-z0-9._-]{1,48}$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

/** Default keeper data root: <DSH_PROFILE_DIR>/orch-keeper-data. */
export function defaultStorageDir() {
  const profileDir = process.env.DSH_PROFILE_DIR
  if (isNonEmptyString(profileDir)) return path.join(profileDir, 'orch-keeper-data')
  const profile = isNonEmptyString(process.env.DSH_PROFILE) ? process.env.DSH_PROFILE : 'desktop'
  return path.join(os.homedir(), '.dsh', 'profiles', profile, 'orch-keeper-data')
}

function parseRule(raw, index) {
  if (!isPlainObject(raw)) {
    throw new Error(`E_CONFIG_INVALID: guard.rules[${index}] must be an object`)
  }
  const id = isNonEmptyString(raw.id) ? raw.id.trim() : `rule-${index + 1}`
  if (!RULE_ID_RE.test(id)) {
    throw new Error(`E_CONFIG_INVALID: guard.rules[${index}].id "${id}" must match ${RULE_ID_RE}`)
  }
  const tools = Array.isArray(raw.tool) ? raw.tool : [raw.tool ?? '*']
  if (tools.length === 0 || tools.some(tool => !isNonEmptyString(tool))) {
    throw new Error(`E_CONFIG_INVALID: guard.rules[${index}].tool must be a tool name or an array of tool names`)
  }
  if (!isNonEmptyString(raw.argsRegex)) {
    throw new Error(`E_CONFIG_INVALID: guard.rules[${index}].argsRegex is required (matched against JSON.stringify(arguments))`)
  }
  let regex
  try {
    regex = new RegExp(raw.argsRegex)
  } catch (error) {
    throw new Error(`E_CONFIG_INVALID: guard.rules[${index}].argsRegex is not a valid RegExp: ${error.message}`)
  }
  const reason = isNonEmptyString(raw.reason) ? raw.reason.trim() : `keeper guard rule ${id}`
  const enabled = raw.enabled !== false
  return Object.freeze({
    id,
    tools: Object.freeze(tools.map(tool => tool.trim())),
    source: raw.argsRegex,
    regex,
    reason,
    enabled,
  })
}

function parseGuard(raw) {
  const config = raw === undefined || raw === null ? {} : raw
  if (!isPlainObject(config)) throw new Error('E_CONFIG_INVALID: guard must be an object')
  const mode = config.mode ?? 'dry-run'
  if (!GUARD_MODES.has(mode)) {
    throw new Error(`E_CONFIG_INVALID: guard.mode must be "dry-run" or "enforce" (got ${JSON.stringify(mode)})`)
  }
  const rules = Array.isArray(config.rules) ? config.rules : []
  return Object.freeze({
    enabled: config.enabled === true,
    mode,
    rules: Object.freeze(rules.map((rule, index) => parseRule(rule, index))),
  })
}

function parseMaxNodes(raw) {
  if (raw === undefined || raw === null) return 12
  if (!Number.isInteger(raw) || raw < 1 || raw > 32) {
    throw new Error('E_CONFIG_INVALID: maxNodes must be an integer in [1, 32]')
  }
  return raw
}

function parseBoundedMs(raw, key, fallback, cap) {
  if (raw === undefined || raw === null) return fallback
  if (!Number.isInteger(raw) || raw < 1000 || raw > cap) {
    throw new Error(`E_CONFIG_INVALID: ${key} must be an integer in [1000, ${cap}]`)
  }
  return raw
}

/**
 * Validate raw config and return a frozen normalized object.
 * @param {unknown} raw
 */
export function parseConfig(raw) {
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    throw new Error('E_CONFIG_INVALID: plugin config must be a YAML mapping/object')
  }
  const config = raw ?? {}
  const storageDir = isNonEmptyString(config.storageDir) ? path.resolve(config.storageDir) : defaultStorageDir()
  const flowDataDir = isNonEmptyString(config.flowDataDir) ? path.resolve(config.flowDataDir) : null
  return Object.freeze({
    storageDir,
    playbookDir: path.join(storageDir, 'playbooks'),
    composedDir: path.join(storageDir, 'composed'),
    guardLogPath: path.join(storageDir, 'guard.log.jsonl'),
    flowDataDir,
    maxNodes: parseMaxNodes(config.maxNodes),
    /** whole-run wall clock budget for composed flows (flow-core maps maxRunMs -> maxWallClockMs) */
    maxRunMs: parseBoundedMs(config.maxRunMs, 'maxRunMs', 600_000, 1_800_000),
    /** per-node default timeout for composed flows (flow-core caps at 600s) */
    nodeTimeoutMs: parseBoundedMs(config.nodeTimeoutMs, 'nodeTimeoutMs', 180_000, 600_000),
    guard: parseGuard(config.guard),
  })
}

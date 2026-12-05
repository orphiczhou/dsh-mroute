/**
 * Playbook library: a playbook is a flow definition captured from a run that
 * actually succeeded, re-playable later with new variables.
 *
 * @module lib/playbook
 */
import fs from 'node:fs'
import path from 'node:path'

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/
const SCHEMA = 'orch-keeper/playbook/v1'

export function isValidPlaybookId(id) {
  return typeof id === 'string' && ID_RE.test(id)
}

function fileOf(config, id) {
  return path.join(config.playbookDir, `${id}.json`)
}

/** List playbooks (newest first). Invalid files are surfaced, not fatal. */
export function listPlaybooks(config) {
  let entries
  try {
    entries = fs.readdirSync(config.playbookDir, { withFileTypes: true })
  } catch {
    return { playbooks: [], invalid: [] }
  }
  const playbooks = []
  const invalid = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const file = path.join(config.playbookDir, entry.name)
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (record === null || typeof record !== 'object') throw new Error('not an object')
      playbooks.push({
        id: record.id,
        name: record.name,
        pattern: record.pattern,
        flowId: record.flowId,
        nodeCount: record.nodeCount,
        createdAt: record.createdAt,
        source: record.source ?? null,
      })
    } catch (error) {
      invalid.push({ file, error: error instanceof Error ? error.message : String(error) })
    }
  }
  playbooks.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
  return { playbooks, invalid }
}

/** Read one playbook. */
export function getPlaybook(config, id) {
  if (!isValidPlaybookId(id)) return { ok: false, code: 'E_PLAYBOOK_ID', message: `playbook id 非法：${String(id)}` }
  const file = fileOf(config, id)
  try {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { ok: true, record, path: file }
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { ok: false, code: 'E_PLAYBOOK_NOT_FOUND', message: `playbook 不存在：${id}` }
    }
    return { ok: false, code: 'E_PLAYBOOK_INVALID', message: `playbook 读取失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

/**
 * Persist a playbook.
 * @param {{playbookDir: string}} config
 * @param {object} entry {id, name, flow, pattern, flowId, nodeCount, source, notes}
 * @param {{overwrite?: boolean}} options
 */
export function savePlaybook(config, entry, options = {}) {
  if (!isValidPlaybookId(entry.id)) return { ok: false, code: 'E_PLAYBOOK_ID', message: `playbook id 非法：${String(entry.id)}` }
  fs.mkdirSync(config.playbookDir, { recursive: true })
  const file = fileOf(config, entry.id)
  if (!options.overwrite && fs.existsSync(file)) {
    return { ok: false, code: 'E_PLAYBOOK_EXISTS', message: `playbook 已存在：${entry.id}（传 overwrite:true 覆盖）` }
  }
  const record = {
    schema: SCHEMA,
    id: entry.id,
    name: entry.name,
    pattern: entry.pattern ?? 'custom',
    flowId: entry.flowId,
    nodeCount: entry.nodeCount,
    createdAt: new Date().toISOString(),
    source: entry.source ?? null,
    notes: entry.notes ?? '',
    flow: entry.flow,
  }
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return { ok: true, record, path: file }
}

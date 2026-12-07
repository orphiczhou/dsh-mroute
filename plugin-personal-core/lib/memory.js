/**
 * MemoryStore：跨会话记忆（$DSH_HOME/personal-core/memory.jsonl，追加写）。
 * 检索 = ASCII 词 + 中文 bigram 词法匹配 + 状态权重 + 30 天半衰时间衰减。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { memoryFile } from './paths.js'
import { nowIso } from './format.js'

const KINDS = ['fact', 'preference', 'decision', 'stance']

/** tokenize：小写；ASCII [a-z0-9_]+ 词；中文连续段取 bigram。返回 Set。 */
export function tokenize(text) {
  const tokens = new Set()
  if (typeof text !== 'string') return tokens
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9_]+/g)) tokens.add(m[0])
  for (const m of lower.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    if (run.length === 1) tokens.add(run)
    else for (let i = 0; i + 2 <= run.length; i++) tokens.add(run.slice(i, i + 2))
  }
  return tokens
}

function validEntry(e) {
  return e && typeof e === 'object'
    && typeof e.id === 'string' && e.id !== ''
    && typeof e.scope === 'string' && ['user', 'project'].includes(e.scope)
    && typeof e.kind === 'string' && KINDS.includes(e.kind)
    && typeof e.text === 'string' && e.text !== ''
    && typeof e.status === 'string' && ['verified', 'candidate'].includes(e.status)
}

export class MemoryStore {
  constructor(homeDir, ctx) {
    this.homeDir = homeDir
    this.ctx = ctx
    this.entries = []
    this.badLines = 0
    this.load()
  }

  /** 逐行加载；坏行跳过计数（不阻断）。 */
  load() {
    this.entries = []
    this.badLines = 0
    let raw
    try {
      raw = fs.readFileSync(memoryFile(this.homeDir), 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        const parsed = JSON.parse(trimmed)
        if (validEntry(parsed)) this.entries.push(parsed)
        else this.badLines += 1
      } catch {
        this.badLines += 1
      }
    }
  }

  append(entry) {
    const file = memoryFile(this.homeDir)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8')
  }

  /**
   * 写记忆：text 非空；scope/kind 闭集；project scope 必须 projectId。
   * 同 scope+project_id+text 完全一致 → 返回 { entry, duplicate:true }（不重复追加）。
   * confirm → verified，否则 candidate；source 固定 'assistant'。
   */
  remember({ text, scope = 'user', projectId = null, kind = 'fact', confirm = false }) {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (trimmed === '') throw new Error('记忆内容不能为空')
    if (!['user', 'project'].includes(scope)) throw new Error(`scope 非法：${scope}（允许 user|project）`)
    if (!KINDS.includes(kind)) throw new Error(`kind 非法：${kind}（允许 ${KINDS.join('|')}）`)
    if (scope === 'project' && (typeof projectId !== 'string' || projectId === '')) {
      throw new Error('项目级记忆必须提供 project（项目 id 或路径，或先 focus 激活项目）')
    }
    const pid = scope === 'project' ? projectId : null
    const dup = this.entries.find((e) =>
      e.scope === scope && (e.project_id ?? null) === pid && e.text === trimmed)
    if (dup) return { entry: { ...dup }, duplicate: true }
    const entry = {
      id: 'm_' + randomBytes(4).toString('hex'),
      scope,
      project_id: pid,
      kind,
      text: trimmed,
      status: confirm === true ? 'verified' : 'candidate',
      source: 'assistant',
      created_at: nowIso(),
      updated_at: nowIso(),
    }
    this.entries.push(entry)
    this.append(entry)
    return { entry: { ...entry }, duplicate: false }
  }

  all() {
    return this.entries.map((e) => ({ ...e }))
  }

  /**
   * boot 摘要（verified 且 user 或当前项目）；按 updated_at 降序；
   * `- [kind] text` 行拼接，超 maxChars 截断加 `…`；无条目返回 ''。
   */
  boot(projectId, maxChars) {
    const rows = this.entries
      .filter((e) => e.status === 'verified' && (e.scope === 'user' || e.project_id === projectId))
      .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
    if (rows.length === 0) return ''
    let text = rows.map((e) => `- [${e.kind}] ${e.text}`).join('\n')
    const cap = Number(maxChars)
    if (Number.isFinite(cap) && cap > 0 && text.length > cap) {
      text = text.slice(0, cap) + '…'
    }
    return text
  }

  /**
   * 检索：token 重叠余弦式打分 × 状态权重（verified 1.0 / candidate 0.6）× 时间衰减（30 天半衰）。
   * query 无 token 时按子串兜底。limit clamp 1..20。
   */
  recall(query, { scope = 'all', projectId = null, limit = 8 } = {}) {
    const qTokens = tokenize(query)
    const limitN = Math.min(20, Math.max(1, Math.floor(Number(limit) || 8)))
    const scored = []
    for (const e of this.entries) {
      if (scope === 'user' && e.scope !== 'user') continue
      if (scope === 'project' && e.scope !== 'project') continue
      if (scope === 'project' && projectId !== null && e.project_id !== projectId) continue
      if (qTokens.size === 0) {
        // 子串兜底（中文 bigram 常为空的单字查询等场景）
        if (String(query).toLowerCase().includes(e.text.toLowerCase()) || e.text.toLowerCase().includes(String(query).toLowerCase())) {
          scored.push({ entry: { ...e }, score: 0.1 * (e.status === 'verified' ? 1 : 0.6) })
        }
        continue
      }
      const dTokens = tokenize(`${e.text} ${e.kind}`)
      let overlap = 0
      for (const t of qTokens) if (dTokens.has(t)) overlap += 1
      if (overlap === 0) continue
      let score = overlap / Math.sqrt(qTokens.size * dTokens.size)
      score *= e.status === 'verified' ? 1 : 0.6
      const ageDays = (Date.now() - Date.parse(e.updated_at || e.created_at || '')) / 86400000
      if (Number.isFinite(ageDays) && ageDays > 0) score *= Math.pow(0.5, ageDays / 30)
      scored.push({ entry: { ...e }, score })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, limitN)
  }

  stats() {
    const total = this.entries.length
    const verified = this.entries.filter((e) => e.status === 'verified').length
    const user = this.entries.filter((e) => e.scope === 'user').length
    const project = this.entries.filter((e) => e.scope === 'project').length
    return { total, verified, candidate: total - verified, user, project, bad_lines: this.badLines }
  }
}

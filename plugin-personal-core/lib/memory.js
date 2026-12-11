/**
 * MemoryStore：跨会话记忆（$DSH_HOME/personal-core/memory.jsonl，追加写）。
 *
 * P4-F v2（0.8.0-p4.1）三件补强，均保持既有 API 兼容：
 * - 检索升级：ASCII 词 + 中文 bigram 关键词（原打分）× 字符级 3-gram 哈希向量（128 维、
 *   纯 JS 余弦、零依赖）；混合分 = 0.7×向量 + 0.3×关键词，再乘状态权重与 30 天半衰。
 *   `mode:'keyword'` 可退回旧行为（对照/排障用）；命中条目带 `score` 与 `why`。
 * - 生命周期：`dailyLog(date, entry)` 写 memory/daily/YYYY-MM-DD.md（append、单日 ≤64KB）；
 *   `promoteDaily()` 把近 7 天出现 ≥2 次的条目升级为长期记忆候选（status=candidate，不自动确认）。
 * - 容量治理：长期记忆超过 `maxEntries`（默认 500）时按「最近使用 + 状态权重」淘汰到
 *   memory-archive.jsonl（只搬不删）。
 *
 * 纪律：所有写入都在 $DSH_HOME/personal-core 内（与 fs-guard 允许根一致）；
 * JSONL/归档走 tmp+rename 原子写，追加写用 appendFileSync（单行）；坏行跳过计数不阻断。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { personalCoreDir, memoryFile } from './paths.js'
import { nowIso } from './format.js'

const KINDS = ['fact', 'preference', 'decision', 'stance']

/** 向量维度（字符级 3-gram 哈希桶数）。 */
export const VECTOR_DIM = 128
/** 混合分权重：向量 0.7 / 关键词 0.3（对齐 OpenClaw memory_search 的 70/30）。 */
export const HYBRID_VECTOR_WEIGHT = 0.7
export const HYBRID_KEYWORD_WEIGHT = 0.3
/** 纯向量命中的最低余弦（关键词零命中时才启用，且要求至少共享 1 个字符）。 */
export const VECTOR_MATCH_GATE = 0.3
/** 时间衰减半衰期（天）。 */
export const DECAY_HALF_LIFE_DAYS = 30
/** 长期记忆容量缺省值：超出后淘汰到归档（P7.8 起 500→2000，配合分块导入）。 */
export const DEFAULT_MAX_ENTRIES = 2000
/** 单日日志上限（字节，UTF-8）。 */
export const DAILY_MAX_BYTES = 64 * 1024

const PUNCT_TAIL_RE = /[。．.!！?？;；,，、]+$/u

/** 归档文件：与 memory.jsonl 同目录，只搬不删。 */
export function archiveFile(homeDir) {
  return path.join(personalCoreDir(homeDir), 'memory-archive.jsonl')
}

/** P7.8 检索索引文件（词法倒排；digest 过期即重建，可随时删除）。 */
export function memoryIndexFile(homeDir) {
  return path.join(personalCoreDir(homeDir), 'memory-index.json')
}

/** 每日日志目录。 */
export function dailyDir(homeDir) {
  return path.join(personalCoreDir(homeDir), 'memory', 'daily')
}

/** 每日日志文件：date 可传 Date 或 'YYYY-MM-DD'。 */
export function dailyLogFile(homeDir, date = new Date()) {
  return path.join(dailyDir(homeDir), `${dateKeyOf(date)}.md`)
}

/* ────────────────────────── 词法（关键词）侧 ────────────────────────── */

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

/** 关键词分：token 重叠 / sqrt(|q|×|d|)（与旧 recall 同式），无重叠为 0。 */
export function keywordScore(queryTokens, docTokens) {
  if (!queryTokens || !docTokens || queryTokens.size === 0 || docTokens.size === 0) return 0
  let overlap = 0
  for (const t of queryTokens) if (docTokens.has(t)) overlap += 1
  return overlap === 0 ? 0 : overlap / Math.sqrt(queryTokens.size * docTokens.size)
}

/* ────────────────────────── 近似向量侧 ────────────────────────── */

/** 归一化：小写 + 只保留字母/数字（去空白与标点），中英文同一口径。 */
export function normalizeChars(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 字符级 3-gram（不足 3 字符时整串作为一个 gram）。 */
export function charNGrams(text, size = 3) {
  const s = normalizeChars(text)
  if (s === '') return []
  if (s.length <= size) return [s]
  const grams = []
  for (let i = 0; i + size <= s.length; i++) grams.push(s.slice(i, i + size))
  return grams
}

/** FNV-1a 32bit（纯 JS，确定性）。 */
function fnv1a(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/**
 * 字符 3-gram → 128 维带符号哈希向量（TF 计数后 L2 归一化）。
 * 返回 Float64Array；相同文本向量恒等，余弦可直接比较。
 */
export function hashVector(text) {
  const vec = new Float64Array(VECTOR_DIM)
  for (const gram of charNGrams(text)) {
    const h = fnv1a(gram)
    const idx = h % VECTOR_DIM
    // 带符号散列：不同 gram 撞桶时相互抵消，降低短文档的碰撞偏置。
    vec[idx] += ((h >>> 16) & 1) === 0 ? 1 : -1
  }
  let sum = 0
  for (let i = 0; i < VECTOR_DIM; i++) sum += vec[i] * vec[i]
  const norm = Math.sqrt(sum)
  if (norm > 0) for (let i = 0; i < VECTOR_DIM; i++) vec[i] /= norm
  return vec
}

/** 余弦相似度（维度取两者较短侧；非 128 维也安全）。 */
export function cosine(a, b) {
  if (!a || !b) return 0
  const n = Math.min(a.length, b.length)
  let dot = 0
  for (let i = 0; i < n; i++) dot += a[i] * b[i]
  return dot
}

/** 混合分：0.7×向量 + 0.3×关键词（两输入都按 0..1 语义）。 */
export function hybridScore(vectorScore, keywordScoreValue) {
  const v = Number.isFinite(Number(vectorScore)) ? clamp01(Number(vectorScore)) : 0
  const k = Number.isFinite(Number(keywordScoreValue)) ? clamp01(Number(keywordScoreValue)) : 0
  return HYBRID_VECTOR_WEIGHT * v + HYBRID_KEYWORD_WEIGHT * k
}

function clamp01(n) {
  if (n < 0) return 0
  if (n > 1) return 1
  return n
}

function round4(n) {
  return Math.round(Number(n) * 10000) / 10000
}

export function charSetOf(text) {
  const set = new Set()
  for (const ch of normalizeChars(text)) set.add(ch)
  return set
}

function sharesChars(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return false
  for (const ch of a) if (b.has(ch)) return true
  return false
}

/* ────────────────────────── 时间/容量辅助 ────────────────────────── */

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** 本地日期键 YYYY-MM-DD（日记按本地日切分，避免 UTC 跨日错位）。 */
function dateKeyOf(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return date.trim()
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) throw new Error(`日期非法：${String(date)}`)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function localClock(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 保留分：状态权重 × 近期使用衰减（90 天半衰）；写入归档淘汰的排序键。 */
export function retentionScore(entry, now = Date.now()) {
  const weight = entry?.status === 'verified' ? 1 : 0.6
  const stamp = Date.parse(entry?.last_used_at || entry?.updated_at || entry?.created_at || '')
  const ageDays = Number.isFinite(stamp) ? Math.max(0, (now - stamp) / 86400000) : 3650
  // 90 天半衰：刚用过/刚写的高，长期未用的低（比检索的 30 天更慢，避免把长期结论过早淘汰）。
  return weight * Math.pow(0.5, ageDays / 90)
}

function normalizeCapacity(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return Infinity
  return Math.floor(n)
}

/** 文本归一：小写 + 折叠空白 + 去尾标点；用于 promoteDaily 计数与去重。 */
function normalizeEntryText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(PUNCT_TAIL_RE, '')
    .trim()
}

/** 单行化：换行/连续空白折叠为单空格（每日日志一条一行）。 */
function oneLine(text) {
  return String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
}

/** 原子写文本（tmp 名带 pid+随机后缀防并发撞名；失败清理 tmp 后抛）。 */
function atomicWriteText(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* best-effort cleanup */ }
    throw error
  }
}

function validEntry(e) {
  return e && typeof e === 'object'
    && typeof e.id === 'string' && e.id !== ''
    && typeof e.scope === 'string' && ['user', 'project'].includes(e.scope)
    && typeof e.kind === 'string' && KINDS.includes(e.kind)
    && typeof e.text === 'string' && e.text !== ''
    && typeof e.status === 'string' && ['verified', 'candidate'].includes(e.status)
    && (e.pinned === undefined || typeof e.pinned === 'boolean')
}

/** 解析每日日志的一行 bullet：`- 14:03 [kind] text`（标题/空行/非 bullet 跳过）。 */
function parseDailyLine(raw) {
  const line = String(raw ?? '').trim()
  if (line === '' || line.startsWith('#')) return null
  const m = line.match(/^[-*+]\s+(?:(\d{1,2}:\d{2})\s+)?(?:\[([a-z]+)\]\s*)?(.+)$/i)
  if (!m) return null
  const kind = KINDS.includes(String(m[2] ?? '').toLowerCase()) ? String(m[2]).toLowerCase() : 'fact'
  const text = m[3].trim()
  if (text === '') return null
  return { time: m[1] ?? null, kind, text }
}

/* ────────────────────────────── MemoryStore ────────────────────────────── */

export class MemoryStore {
  /**
   * @param {string} homeDir DSH_HOME
   * @param {unknown} [ctx] 宿主上下文（保留签名；本类不依赖）
   * @param {{ maxEntries?: number, vectorGate?: number, capacity?: number }} [options]
   */
  constructor(homeDir, ctx = null, options = {}) {
    this.homeDir = homeDir
    this.ctx = ctx
    this.maxEntries = normalizeCapacity(options.maxEntries ?? options.capacity ?? DEFAULT_MAX_ENTRIES)
    this.vectorGate = Number.isFinite(Number(options.vectorGate))
      ? Number(options.vectorGate) : VECTOR_MATCH_GATE
    this.entries = []
    this.badLines = 0
    this._features = new Map() // entry.id -> { text, vec, chars }
    this._index = null
    this.load()
  }

  /** 索引键：id + updated_at 的摘要；任何增删/更新都会变。 */
  digestOf(entries = this.entries) {
    return createHash('sha1').update(entries.map((e) => `${e.id}:${e.updated_at ?? ''}`).join('|')).digest('hex')
  }

  /** 词法倒排索引：token → [[entryIndex, tf], ...]；内存优先，磁盘只做缓存。 */
  ensureIndex() {
    const digest = this.digestOf()
    if (this._index && this._index.digest === digest) return this._index
    const file = memoryIndexFile(this.homeDir)
    try {
      const cached = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (cached?.version === 1 && cached.digest === digest && cached.postings && Array.isArray(cached.docLens)) {
        this._index = cached
        return cached
      }
    } catch { /* 缺文件/坏文件一律重建 */ }
    const postings = {}
    const docLens = []
    this.entries.forEach((entry, i) => {
      const tokens = tokenize(`${entry.text} ${entry.kind}`)
      docLens.push(tokens.size)
      for (const token of tokens) {
        ;(postings[token] ??= []).push([i, 1])
      }
    })
    const index = {
      version: 1,
      digest,
      count: this.entries.length,
      built_at: nowIso(),
      docLens,
      postings,
    }
    this._index = index
    try {
      const text = JSON.stringify(index)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, text, 'utf8')
      fs.renameSync(tmp, file)
    } catch { /* 索引是缓存，写失败不影响检索 */ }
    return index
  }

  /** 记忆变化后失效（懒重建）。 */
  invalidateIndex() {
    this._index = null
  }

  /** BM25 关键词分（k1=1.2,b=0.75）；无命中 0。 */
  bm25Score(qTokens, index, entryIndex) {
    if (!index || qTokens.size === 0) return 0
    const N = Math.max(1, index.count)
    const dl = Number(index.docLens?.[entryIndex] ?? 0)
    const avg = Math.max(1, (index.docLens ?? []).reduce((a, b) => a + b, 0) / N)
    let score = 0
    for (const token of qTokens) {
      const posting = index.postings?.[token]
      if (!Array.isArray(posting)) continue
      const df = posting.length
      const hit = posting.find(([i]) => i === entryIndex)
      if (!hit) continue
      const tf = hit[1]
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      score += idf * ((tf * 2.2) / (tf + 1.2 * (1 - 0.75 + 0.75 * (dl / avg))))
    }
    return score
  }

  /** 逐行加载；坏行跳过计数（不阻断）。 */
  load() {
    this.entries = []
    this.badLines = 0
    this._features.clear()
    this._index = null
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

  /** 单行追加（append 原子性足够；用于 remember 的热路径）。 */
  append(entry) {
    const file = memoryFile(this.homeDir)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8')
    this.invalidateIndex()
  }

  /** 全量重写 memory.jsonl（原子；压缩/触摸使用）。 */
  writeAll(entries = this.entries) {
    const text = entries.length === 0 ? '' : entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    atomicWriteText(memoryFile(this.homeDir), text)
    this.invalidateIndex()
  }

  /** 追加到归档文件（原子重写；只搬不删，故归档只会变长）。 */
  appendArchive(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return 0
    const file = archiveFile(this.homeDir)
    let existing = ''
    try {
      existing = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    if (existing !== '' && !existing.endsWith('\n')) existing += '\n'
    const text = existing + entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
    atomicWriteText(file, text)
    return entries.length
  }

  /** 条目特征缓存（向量 + 字符集）；文本变化时失效。 */
  featuresOf(entry) {
    const cached = this._features.get(entry.id)
    if (cached && cached.text === entry.text) return cached
    const fresh = { text: entry.text, vec: hashVector(entry.text), chars: charSetOf(entry.text) }
    this._features.set(entry.id, fresh)
    return fresh
  }

  /**
   * 写记忆：text 非空；scope/kind 闭集；project scope 必须 projectId。
   * 同 scope+project_id+text 完全一致 → 返回 { entry, duplicate:true }（不重复追加）。
   * confirm → verified，否则 candidate；source 缺省 'assistant'（迁移/日记升级可溯源）。
   */
  remember({ text, scope = 'user', projectId = null, kind = 'fact', confirm = false, source = 'assistant' }) {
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
    const stamp = nowIso()
    const entry = {
      id: 'm_' + randomBytes(4).toString('hex'),
      scope,
      project_id: pid,
      kind,
      text: trimmed,
      status: confirm === true ? 'verified' : 'candidate',
      source: typeof source === 'string' && source !== '' ? source : 'assistant',
      created_at: stamp,
      updated_at: stamp,
      last_used_at: stamp,
    }
    this.entries.push(entry)
    this.append(entry)
    this.maybeCompact()
    return { entry: { ...entry }, duplicate: false }
  }

  all() {
    return this.entries.map((e) => ({ ...e }))
  }

  /**
   * boot 摘要（verified 且 user 或当前项目）；pinned 优先，其余按 updated_at 降序；
   * `- [kind] text` 行拼接，超 maxChars 截断加 `…`；无条目返回 ''。
   */
  boot(projectId, maxChars) {
    const rows = this.entries
      .filter((e) => e.status === 'verified' && (e.scope === 'user' || e.project_id === projectId))
      .sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true))
        || String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))
    if (rows.length === 0) return ''
    let text = rows.map((e) => `- [${e.kind}] ${e.text}`).join('\n')
    const cap = Number(maxChars)
    if (Number.isFinite(cap) && cap > 0 && text.length > cap) {
      text = text.slice(0, cap) + '…'
    }
    return text
  }

  /**
   * 检索：混合分（0.7 向量 + 0.3 关键词）× 状态权重（verified 1.0 / candidate 0.6）× 30 天半衰。
   * - mode='hybrid'（缺省）：关键词零命中时，若向量 ≥ vectorGate 且与条目至少共享 1 个字符仍可召回；
   * - mode='keyword'：退回旧行为（仅 token 重叠，无向量）；
   * - query 无 token 时按子串兜底；limit clamp 1..20。
   * 返回 [{ entry, score, why }]，why 给出分量（mode/vector/keyword/hybrid/status_weight/decay）。
   */
  recall(query, { scope = 'all', projectId = null, limit = 8, mode = 'hybrid', markUsed = false } = {}) {
    const qText = typeof query === 'string' ? query : ''
    const qTokens = tokenize(qText)
    const limitN = Math.min(20, Math.max(1, Math.floor(Number(limit) || 8)))
    const useVector = mode !== 'keyword'
    const qVec = useVector ? hashVector(qText) : null
    const qChars = useVector ? charSetOf(qText) : null
    const scored = []
    const index = qTokens.size === 0 ? null : this.ensureIndex()
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]
      if (scope === 'user' && e.scope !== 'user') continue
      if (scope === 'project' && e.scope !== 'project') continue
      if (scope === 'project' && projectId !== null && e.project_id !== projectId) continue
      const statusWeight = e.status === 'verified' ? 1 : 0.6
      const decay = this.decayOf(e)
      if (qTokens.size === 0) {
        // 子串兜底（中文 bigram 常为空的单字查询等场景）
        const q = qText.toLowerCase()
        const t = e.text.toLowerCase()
        if (q !== '' && (q.includes(t) || t.includes(q))) {
          scored.push({
            entry: { ...e },
            score: 0.1 * statusWeight,
            why: { mode: 'substring', vector: 0, keyword: 0.1, hybrid: 0.1, status_weight: statusWeight, decay },
          })
        }
        continue
      }
      const kwRaw = this.bm25Score(qTokens, index, i)
      const kw = kwRaw <= 0 ? 0 : kwRaw / (kwRaw + 1)
      let vec = 0
      if (useVector) {
        const features = this.featuresOf(e)
        vec = cosine(qVec, features.vec)
        // 纯向量通道：关键词零命中时必须过余弦门 + 至少共享一个字符（防跨语种/撞桶噪声）
        if (kw === 0 && !(vec >= this.vectorGate && sharesChars(qChars, features.chars))) continue
      } else if (kw === 0) {
        continue
      }
      const base = useVector ? hybridScore(vec, kw) : kw
      const score = base * statusWeight * decay
      scored.push({
        entry: { ...e },
        score,
        why: {
          mode: kw > 0 ? (useVector ? 'hybrid' : 'keyword') : 'vector',
          vector: round4(vec),
          keyword: round4(kw),
          hybrid: round4(base),
          status_weight: statusWeight,
          decay: round4(decay),
        },
      })
    }
    scored.sort((a, b) =>
      b.score - a.score
      || String(b.entry.updated_at ?? '').localeCompare(String(a.entry.updated_at ?? ''))
      || String(a.entry.id).localeCompare(String(b.entry.id)))
    const rows = scored.slice(0, limitN)
    if (markUsed === true && rows.length > 0) {
      try { this.touch(rows.map((r) => r.entry.id)) } catch { /* 触摸失败不影响检索 */ }
    }
    return rows
  }

  /** 30 天半衰；无时间戳返回 1。 */
  decayOf(entry) {
    const ageDays = (Date.now() - Date.parse(entry.updated_at || entry.created_at || '')) / 86400000
    if (!Number.isFinite(ageDays) || ageDays <= 0) return 1
    return Math.pow(0.5, ageDays / DECAY_HALF_LIFE_DAYS)
  }

  /**
   * 记录「最近使用」：touch(ids) → last_used_at=when，并原子重写 JSONL。
   * 供 recall({markUsed:true}) 或容量治理前的人工标记使用。
   */
  touch(ids, { when = nowIso() } = {}) {
    const set = new Set(Array.isArray(ids) ? ids : [ids])
    let touched = 0
    for (const entry of this.entries) {
      if (set.has(entry.id)) {
        entry.last_used_at = when
        touched += 1
      }
    }
    if (touched > 0) this.writeAll()
    return touched
  }

  /** 超容量则压缩（remember 后自动调用；失败静默，不影响写入结果）。 */
  maybeCompact() {
    if (!Number.isFinite(this.maxEntries) || this.entries.length <= this.maxEntries) return null
    try {
      return this.compact()
    } catch {
      return null
    }
  }

  /**
   * 容量治理：保留分最低的溢出条目搬到 memory-archive.jsonl（不真删）。
   * 保留分 = 状态权重（verified 1.0 / candidate 0.6）× 90 天半衰的「最近使用」。
   * @returns {{ evicted: string[], archived: number, remaining: number, archive_file: string, skipped: boolean }}
   */
  compact({ maxEntries = this.maxEntries, now = Date.now() } = {}) {
    const cap = normalizeCapacity(maxEntries)
    const archive = archiveFile(this.homeDir)
    if (!Number.isFinite(cap) || this.entries.length <= cap) {
      return { evicted: [], archived: 0, remaining: this.entries.length, archive_file: archive, skipped: true }
    }
    const overflow = this.entries.length - cap
    const ranked = this.entries.map((entry, index) => ({ entry, index, score: retentionScore(entry, now) }))
    ranked.sort((a, b) =>
      a.score - b.score
      || String(a.entry.created_at ?? '').localeCompare(String(b.entry.created_at ?? ''))
      || a.index - b.index)
    const doomed = ranked.slice(0, overflow).map((row) => row.entry)
    const doomedIds = new Set(doomed.map((e) => e.id))
    const kept = this.entries.filter((e) => !doomedIds.has(e.id))
    // 先写归档再改 memory.jsonl：中途失败最多重复一条，绝不少一条。
    this.appendArchive(doomed)
    this.writeAll(kept)
    for (const id of doomedIds) this._features.delete(id)
    this.entries = kept
    return {
      evicted: doomed.map((e) => e.id),
      archived: doomed.length,
      remaining: kept.length,
      archive_file: archive,
      skipped: false,
    }
  }

  /**
   * 每日日志（append）：$DSH_HOME/personal-core/memory/daily/YYYY-MM-DD.md。
   * entry 可为字符串或 { text, kind?, at? }；单行化；单日 ≤ maxBytes（默认 64KB），
   * 超限不写并返回 { written:false, capped:true }（不截断已有内容）。
   */
  dailyLog(date = new Date(), entry, { maxBytes = DAILY_MAX_BYTES } = {}) {
    if (entry === undefined || entry === null) throw new Error('dailyLog: entry 不能为空')
    const source = typeof entry === 'string' ? { text: entry } : entry
    const text = oneLine(source?.text).slice(0, 2000)
    if (text === '') throw new Error('dailyLog: 内容不能为空')
    const kind = KINDS.includes(source?.kind) ? source.kind : 'fact'
    const key = dateKeyOf(date)
    const file = dailyLogFile(this.homeDir, key)
    const capBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
      ? Math.floor(Number(maxBytes)) : DAILY_MAX_BYTES
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let bytes = 0
    try {
      bytes = fs.statSync(file).size
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const header = bytes === 0 ? `# ${key} 每日日志\n` : ''
    const bullet = `- ${localClock(source?.at)} [${kind}] ${text}\n`
    const payload = Buffer.byteLength(header + bullet, 'utf8')
    if (bytes + payload > capBytes) {
      return { date: key, file, written: false, capped: true, bytes, max_bytes: capBytes, reason: 'daily_cap' }
    }
    fs.appendFileSync(file, header + bullet, 'utf8')
    return { date: key, file, written: true, capped: false, bytes: bytes + payload, max_bytes: capBytes }
  }

  /**
   * 日记升级：扫描近 days 天（含今天）的每日日志，把出现 ≥ minCount 次的条目
   * 升级为长期记忆候选（status=candidate、source='daily-promote'，不自动确认）。
   * 已存在同 scope+text 条目 → 只报 duplicate，不重复写。
   */
  promoteDaily({
    days = 7, minCount = 2, now = new Date(), write = true,
    scope = 'user', projectId = null, kind = 'fact', minLength = 2,
  } = {}) {
    const span = Math.max(1, Math.floor(Number(days) || 7))
    const threshold = Math.max(2, Math.floor(Number(minCount) || 2))
    const dir = dailyDir(this.homeDir)
    const base = now instanceof Date ? now : new Date(now)
    const keys = new Set()
    for (let i = 0; i < span; i++) keys.add(dateKeyOf(new Date(base.getTime() - i * 86400000)))

    const counts = new Map()
    let files = 0
    let lines = 0
    for (const key of keys) {
      const file = path.join(dir, `${key}.md`)
      let raw
      try {
        raw = fs.readFileSync(file, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      files += 1
      for (const line of raw.split(/\r?\n/)) {
        const parsed = parseDailyLine(line)
        if (!parsed) continue
        lines += 1
        const norm = normalizeEntryText(parsed.text)
        if (norm.length < Math.max(1, Number(minLength) || 1)) continue
        const slot = counts.get(norm) ?? { key: norm, text: parsed.text, kind: parsed.kind, count: 0, dates: new Set() }
        slot.count += 1
        slot.dates.add(key)
        counts.set(norm, slot)
      }
    }

    const candidates = []
    for (const slot of counts.values()) {
      if (slot.count < threshold) continue
      const exists = this.entries.find((e) =>
        normalizeEntryText(e.text) === slot.key
        && (scope === 'project' ? e.scope === 'project' && e.project_id === projectId : e.scope === 'user'))
      const row = {
        text: slot.text,
        kind: slot.kind,
        count: slot.count,
        dates: [...slot.dates].sort(),
        duplicate: Boolean(exists),
        written: false,
        id: exists ? exists.id : null,
      }
      if (!exists && write === true) {
        const result = this.remember({
          text: slot.text, scope, projectId, kind: slot.kind, confirm: false, source: 'daily-promote',
        })
        row.written = result.duplicate === false
        row.id = result.entry.id
        row.duplicate = result.duplicate
      }
      candidates.push(row)
    }
    candidates.sort((a, b) => b.count - a.count || String(a.text).localeCompare(String(b.text)))
    return { scanned: { files, entries: lines }, candidates }
  }

  stats() {
    const total = this.entries.length
    const verified = this.entries.filter((e) => e.status === 'verified').length
    const user = this.entries.filter((e) => e.scope === 'user').length
    const project = this.entries.filter((e) => e.scope === 'project').length
    let archived = 0
    try {
      const raw = fs.readFileSync(archiveFile(this.homeDir), 'utf8')
      archived = raw.split('\n').filter((line) => line.trim() !== '').length
    } catch {
      archived = 0
    }
    return {
      total,
      verified,
      candidate: total - verified,
      user,
      project,
      bad_lines: this.badLines,
      capacity: Number.isFinite(this.maxEntries) ? this.maxEntries : null,
      archived,
    }
  }
}

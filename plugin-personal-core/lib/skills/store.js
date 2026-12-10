/**
 * P4-1 专属技能存储（`$DSH_HOME/personal-core/skills/`）。
 *
 * 布局（每个技能一个目录，agentskills 兼容）：
 *   skills/<name>/
 *     SKILL.md        frontmatter: name / description / version / created / updated / tags
 *     scripts/        可执行脚本（.js/.mjs/.ps1/.py/.md，本层不自动执行）
 *     resources/      参考材料（P4-2 起用）
 *     STATE.json      pending|confirmed|rejected + content_hash + 最近使用
 *   skills-trash/<name>-<ts>/    delete 只移入回收站，不真删
 *
 * 纪律：
 * - 所有写操作先过 lib/fs-guard.js 的 createFsGuard（任务书要求的 guardWrite 在本仓
 *   不存在，已按签名适配：本模块构造 guard 实例并逐写调用），再叠一层「必须在
 *   skills/ 或 skills-trash/ 内」的严格包含检查。
 * - 原子写：tmp（pid + 随机后缀）→ rename；失败清理 tmp。
 * - 信任模型（D4）：create/update 后 status=pending；`confirm` 由人调用才转
 *   confirmed。正文或脚本被改（含外部手改，hash 不匹配）→ executable=false。
 *   本模块只表达「可执行语义」，不执行任何脚本。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { dshHome, personalCoreDir, atomicWriteJson, readJson } from '../paths.js'
import { createFsGuard } from '../fs-guard.js'

/** 技能名：kebab-case，2–41 字符，且等于目录名。 */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,40}$/
export const MAX_SKILLS = 200
export const MAX_FILE_BYTES = 256 * 1024
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const MAX_DESCRIPTION_CHARS = 200
export const INDEX_DESCRIPTION_CHARS = 60
export const INDEX_RECENT = 20
export const INDEX_LIMIT = 200
export const MAX_SCRIPTS = 20
export const MAX_TAGS = 12
export const MAX_TAG_CHARS = 40
export const MAX_READ_CHARS = 100_000
export const SCRIPT_EXTENSIONS = Object.freeze(['.js', '.mjs', '.ps1', '.py', '.md'])
const SCRIPT_EXTENSION_SET = new Set(SCRIPT_EXTENSIONS)
const STATUSES = new Set(['pending', 'confirmed', 'rejected'])
const SCRIPT_FILENAME_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9._-]*$/

/** 带机器可读 code 的技能错误（工具层用 errorMessage 透出 `CODE: 文案`）。 */
export class SkillError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SkillError'
    this.code = code
  }
}

export function skillsRoot(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'skills')
}

export function skillsTrashRoot(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'skills-trash')
}

export function skillDirOf(homeDir, name) {
  return path.join(skillsRoot(homeDir), assertSkillName(name))
}

function fail(code, message) {
  throw new SkillError(code, message)
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function byteLength(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8')
}

function nowIso() {
  return new Date().toISOString()
}

function isWin() {
  return process.platform === 'win32'
}

function resolved(p) {
  const v = path.resolve(p)
  return isWin() ? v.toLowerCase() : v
}

function isInside(root, target) {
  const r = resolved(root)
  const t = resolved(target)
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : `${r}${path.sep}`)
}

/** 名称校验：非字符串/不匹配/纯占位一律拒绝。返回原名。 */
export function assertSkillName(name) {
  if (typeof name !== 'string' || !SKILL_NAME_PATTERN.test(name)) {
    fail('E_SKILL_NAME', `技能名非法：${JSON.stringify(name ?? null)}（要求 ^[a-z0-9][a-z0-9-]{1,40}$，即 2–41 位小写字母/数字/连字符，且以字母或数字开头）`)
  }
  return name
}

/**
 * 脚本文件名校验：单段文件名（无目录）、字母数字开头、扩展名白名单。
 * 返回规范化文件名。
 */
export function assertScriptFilename(filename) {
  const name = typeof filename === 'string' ? filename.trim() : ''
  if (name === '') fail('E_SKILL_SCRIPT_NAME', '脚本文件名不能为空')
  if (name.length > 96) fail('E_SKILL_SCRIPT_NAME', `脚本文件名过长（>96）：${name}`)
  if (name.startsWith('-')) fail('E_SKILL_SCRIPT_NAME', `脚本文件名不得以 - 开头：${name}`)
  if (!SCRIPT_FILENAME_PATTERN.test(name)) {
    fail('E_SKILL_SCRIPT_NAME', `脚本文件名只允许字母/数字/点/下划线/连字符：${name}`)
  }
  if (name.includes('..')) fail('E_SKILL_PATH', `脚本文件名不得含 ..：${name}`)
  if (/[\\/]/.test(name)) fail('E_SKILL_PATH', `脚本必须是单段文件名（不允许路径分隔符）：${name}`)
  const ext = path.extname(name).toLowerCase()
  if (!SCRIPT_EXTENSION_SET.has(ext)) {
    fail('E_SKILL_EXT', `脚本扩展名不合法：${name}（只允许 ${SCRIPT_EXTENSIONS.join(' / ')}）`)
  }
  return name
}

function normalizeDescription(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (text === '') fail('E_SKILL_DESCRIPTION', 'description 不能为空（索引里的一句话说明）')
  if (text.length > MAX_DESCRIPTION_CHARS) {
    fail('E_SKILL_DESCRIPTION', `description 过长（>${MAX_DESCRIPTION_CHARS} 字）：请压缩成一句话`)
  }
  return text
}

export function normalizeTags(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',')
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const tag = String(item ?? '').trim()
    if (tag === '') continue
    if (tag.length > MAX_TAG_CHARS) fail('E_SKILL_TAG', `标签过长（>${MAX_TAG_CHARS}）：${tag}`)
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length > MAX_TAGS) fail('E_SKILL_TAG', `标签过多（>${MAX_TAGS}）`)
  }
  return out
}

/** 索引描述：≤60 字（超长截断加省略号，总长仍 ≤60）。 */
export function truncateDescription(text, max = INDEX_DESCRIPTION_CHARS) {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

/** 正文归一化：CRLF→LF；误带的 frontmatter 被剥离（frontmatter 由存储层生成）。 */
export function normalizeBody(content) {
  const text = String(content ?? '').replace(/\r\n/g, '\n')
  const parsed = parseFrontmatter(text)
  return (parsed.ok ? parsed.body : text).trim()
}

function parseListValue(value) {
  const text = String(value ?? '').trim()
  if (text === '') return []
  const inner = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text
  return inner
    .split(',')
    .map((part) => part.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean)
}

/**
 * 极简 YAML frontmatter 解析（只支持本插件写出的标量 + tags 列表）。
 * @returns {{ok: boolean, meta: Record<string, any>, body: string, error: string|null}}
 */
export function parseFrontmatter(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const lines = source.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') {
    return { ok: false, meta: {}, body: source.trim(), error: '缺少起始 --- 分隔行' }
  }
  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i
      break
    }
  }
  if (end === -1) {
    return { ok: false, meta: {}, body: source.trim(), error: '缺少结束 --- 分隔行' }
  }
  const meta = {}
  for (const rawLine of lines.slice(1, end)) {
    const lineText = rawLine.trim()
    if (lineText === '' || lineText.startsWith('#')) continue
    const idx = lineText.indexOf(':')
    if (idx <= 0) continue
    const key = lineText.slice(0, idx).trim()
    let value = lineText.slice(idx + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    meta[key] = key === 'tags' ? parseListValue(value) : value
  }
  return { ok: true, meta, body: lines.slice(end + 1).join('\n').trim(), error: null }
}

function scalarForLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

export function formatFrontmatter(meta) {
  const lines = ['---']
  for (const key of ['name', 'description', 'version', 'created', 'updated']) {
    const value = scalarForLine(meta?.[key])
    if (value !== '') lines.push(`${key}: ${value}`)
  }
  const tags = Array.isArray(meta?.tags) ? meta.tags.filter((t) => String(t).trim() !== '') : []
  if (tags.length > 0) lines.push(`tags: [${tags.map((t) => scalarForLine(t)).join(', ')}]`)
  lines.push('---')
  return lines.join('\n')
}

function composeSkillFile(meta, body) {
  const frontmatter = formatFrontmatter(meta)
  const text = String(body ?? '').replace(/\r\n/g, '\n').trim()
  return text === '' ? `${frontmatter}\n` : `${frontmatter}\n\n${text}\n`
}

function atomicWriteText(file, content) {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 10)}`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, content, 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // best-effort cleanup
    }
    throw error
  }
}

function normalizeStatus(value) {
  return STATUSES.has(value) ? value : 'pending'
}

function nextVersion(value) {
  const parsed = Number.parseInt(String(value ?? '1'), 10)
  return String((Number.isFinite(parsed) && parsed > 0 ? parsed : 1) + 1)
}

function listDirFiles(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
}

function dirSize(dir) {
  let total = 0
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    try {
      if (entry.isDirectory()) total += dirSize(full)
      else if (entry.isFile()) total += fs.statSync(full).size
    } catch {
      // 文件在扫描中被删/被锁：跳过。
    }
  }
  return total
}

export class SkillStore {
  /** @param {{homeDir?: string, logger?: {warn?: Function}}} [options] */
  constructor(options = {}) {
    this.homeDir = options.homeDir ?? dshHome()
    this.logger = options.logger
    this.root = skillsRoot(this.homeDir)
    this.trashRoot = skillsTrashRoot(this.homeDir)
    // 适配 fs-guard：任务书写的 guardWrite 不存在，createFsGuard 是唯一导出。
    // allowedRoots = [personal-core, personal-core]（skills 与 skills-trash 都在其下）；
    // 真正更严的「必须在 skills/ 或 trash/ 内」由 _assertInside 叠加。
    this.fsGuard = createFsGuard({
      assistantWorkspace: personalCoreDir(this.homeDir),
      homeDir: this.homeDir,
      isChief: () => true,
    })
  }

  _ensureDirs() {
    fs.mkdirSync(this.root, { recursive: true })
    fs.mkdirSync(this.trashRoot, { recursive: true })
  }

  /** 逐写调用 fs-guard（复用宿主写盘门的 realpath/canonical 语义）。 */
  _guard(op, args) {
    const reason = this.fsGuard({ name: op, arguments: args })
    if (typeof reason === 'string' && reason !== '') {
      fail('E_SKILL_GUARD', `技能目录写盘被 fs-guard 拒绝：${reason}`)
    }
  }

  _assertInside(target) {
    const absolute = path.resolve(target)
    if (!isInside(this.root, absolute) && !isInside(this.trashRoot, absolute)) {
      fail('E_SKILL_PATH', `路径越界（只允许技能目录与回收站）：${absolute}`)
    }
    return absolute
  }

  _skillDirs() {
    let entries
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true })
    } catch {
      return []
    }
    return entries
      .filter((entry) => entry.isDirectory() && SKILL_NAME_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  }

  _readState(skillDir) {
    const { value } = readJson(path.join(skillDir, 'STATE.json'), null)
    return value && typeof value === 'object' ? value : null
  }

  _listScripts(skillDir) {
    const scriptsDir = path.join(skillDir, 'scripts')
    return listDirFiles(scriptsDir).map((filename) => {
      let bytes = 0
      try {
        bytes = fs.statSync(path.join(scriptsDir, filename)).size
      } catch {
        bytes = 0
      }
      return { filename, bytes }
    })
  }

  _row(name) {
    const dir = path.join(this.root, name)
    let raw
    try {
      raw = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
    } catch {
      this.logger?.warn?.(`[personal-core] 技能 ${name} 缺少 SKILL.md，已跳过`)
      return null
    }
    const parsed = parseFrontmatter(raw)
    const state = this._readState(dir)
    const status = normalizeStatus(state?.status)
    const hash = sha256(raw)
    const contentHash = typeof state?.content_hash === 'string' ? state.content_hash : null
    const scripts = this._listScripts(dir)
    const scriptBytes = scripts.reduce((sum, item) => sum + item.bytes, 0)
    return {
      name,
      description: String(parsed.meta.description ?? '').trim(),
      body: parsed.body,
      meta: parsed.meta,
      frontmatter_ok: parsed.ok,
      frontmatter_error: parsed.error,
      status,
      created_at: state?.created_at ?? parsed.meta.created ?? null,
      updated_at: state?.updated_at ?? parsed.meta.updated ?? null,
      confirmed_at: state?.confirmed_at ?? null,
      rejected_at: state?.rejected_at ?? null,
      last_used_at: state?.last_used_at ?? null,
      use_count: Number.isInteger(state?.use_count) ? state.use_count : 0,
      content_hash: contentHash,
      changed: contentHash !== null && contentHash !== hash,
      executable: status === 'confirmed' && contentHash !== null && contentHash === hash,
      scripts,
      bytes: byteLength(raw) + scriptBytes,
      dir,
    }
  }

  /** 技能清单（按名排序，最多 200 条；坏目录跳过）。 */
  list() {
    return this._skillDirs()
      .slice(0, MAX_SKILLS)
      .map((name) => this._row(name))
      .filter(Boolean)
  }

  /** 结构化索引（含状态；注入用）。 */
  index({ limit = INDEX_LIMIT } = {}) {
    const order = { confirmed: 0, pending: 1, rejected: 2 }
    return this.list()
      .sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3)
        || String(b.last_used_at ?? '').localeCompare(String(a.last_used_at ?? ''))
        || a.name.localeCompare(b.name))
      .slice(0, Math.max(1, Math.min(INDEX_LIMIT, limit)))
      .map((row) => ({
        name: row.name,
        description: truncateDescription(row.description),
        status: row.status,
        last_used_at: row.last_used_at,
      }))
  }

  /** prompt 注入用：只列 confirmed 且 hash 未漂移，按最近使用排序，最多 20 条。 */
  indexConfirmed({ limit = INDEX_RECENT } = {}) {
    return this.list()
      .filter((row) => row.executable)
      .sort((a, b) => String(b.last_used_at ?? b.updated_at ?? '').localeCompare(String(a.last_used_at ?? a.updated_at ?? ''))
        || a.name.localeCompare(b.name))
      .slice(0, Math.max(1, Math.min(INDEX_LIMIT, limit)))
      .map((row) => ({
        name: row.name,
        description: truncateDescription(row.description),
        status: row.status,
      }))
  }

  /** 读全文（不记使用）。 */
  get(name) {
    assertSkillName(name)
    const dir = path.join(this.root, name)
    let raw
    try {
      raw = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
    } catch {
      fail('E_SKILL_NOT_FOUND', `技能不存在或缺少 SKILL.md：${name}`)
    }
    const row = this._row(name)
    if (!row) fail('E_SKILL_NOT_FOUND', `技能不存在：${name}`)
    return { ...row, content: raw }
  }

  /** 读全文并记一次使用（最近使用/次数落 STATE.json）。 */
  read(name) {
    const record = this.get(name)
    const state = this._readState(record.dir) ?? this._stateFor(record)
    state.use_count = (Number.isInteger(state.use_count) ? state.use_count : 0) + 1
    state.last_used_at = nowIso()
    this._writeState(record.dir, state)
    return { ...record, use_count: state.use_count, last_used_at: state.last_used_at }
  }

  _stateFor(record) {
    return {
      name: record.name,
      status: record.status ?? 'pending',
      content_hash: record.content_hash,
      created_at: record.created_at,
      updated_at: record.updated_at,
      confirmed_at: record.confirmed_at ?? null,
      last_used_at: record.last_used_at ?? null,
      use_count: record.use_count ?? 0,
    }
  }

  _writeState(skillDir, state) {
    const file = this._assertInside(path.join(skillDir, 'STATE.json'))
    this._guard('write_file', { path: file })
    atomicWriteJson(file, state)
  }

  _writeSkillFile(skillDir, relative, content) {
    const target = this._assertInside(path.join(skillDir, relative))
    this._guard('write_file', { path: target })
    const bytes = byteLength(content)
    if (bytes > MAX_FILE_BYTES) {
      fail('E_SKILL_FILE_SIZE', `单文件超过 ${MAX_FILE_BYTES} 字节上限：${relative}（${bytes} 字节）`)
    }
    atomicWriteText(target, content)
    return bytes
  }

  _totalBytes() {
    return this._skillDirs().reduce((sum, name) => sum + dirSize(path.join(this.root, name)), 0)
  }

  _normalizeScripts(scripts) {
    if (scripts === undefined || scripts === null) return []
    if (!Array.isArray(scripts)) fail('E_SKILL_SCRIPT_NAME', 'scripts 必须是数组 [{filename, content}]')
    if (scripts.length > MAX_SCRIPTS) fail('E_SKILL_SCRIPT_NAME', `脚本过多（>${MAX_SCRIPTS}）`)
    const seen = new Set()
    const out = []
    for (const item of scripts) {
      if (!item || typeof item !== 'object') fail('E_SKILL_SCRIPT_NAME', 'scripts 元素必须是 {filename, content}')
      const filename = assertScriptFilename(item.filename)
      const key = filename.toLowerCase()
      if (seen.has(key)) fail('E_SKILL_SCRIPT_NAME', `脚本文件名重复：${filename}`)
      seen.add(key)
      const content = String(item.content ?? '')
      const bytes = byteLength(content)
      if (bytes > MAX_FILE_BYTES) {
        fail('E_SKILL_FILE_SIZE', `脚本超过 ${MAX_FILE_BYTES} 字节上限：${filename}（${bytes} 字节）`)
      }
      out.push({ filename, content })
    }
    return out
  }

  /**
   * 新建技能：状态 pending（首次执行前须人工 confirm，D4）。
   * 失败时回滚整个新建目录（不留半成品）。
   */
  create({ name, description, content = '', tags = [], scripts = [] } = {}) {
    assertSkillName(name)
    this._ensureDirs()
    const dir = path.join(this.root, name)
    if (fs.existsSync(dir)) fail('E_SKILL_EXISTS', `技能已存在：${name}（用 op=update 修改）`)
    if (this._skillDirs().length >= MAX_SKILLS) {
      fail('E_SKILL_LIMIT', `技能目录已达上限 ${MAX_SKILLS} 个；先归档/删除不用的技能`)
    }
    const desc = normalizeDescription(description)
    const body = normalizeBody(content)
    const tagList = normalizeTags(tags)
    const scriptList = this._normalizeScripts(scripts)
    const timestamp = nowIso()
    const meta = {
      name,
      description: desc,
      version: '1',
      created: timestamp,
      updated: timestamp,
      tags: tagList,
    }
    const skillText = composeSkillFile(meta, body)
    if (byteLength(skillText) > MAX_FILE_BYTES) {
      fail('E_SKILL_FILE_SIZE', `SKILL.md 超过 ${MAX_FILE_BYTES} 字节上限`)
    }
    const projected = this._totalBytes() + byteLength(skillText) + scriptList.reduce((sum, s) => sum + byteLength(s.content), 0)
    if (projected > MAX_TOTAL_BYTES) {
      fail('E_SKILL_TOTAL', `技能目录总量将超过 ${MAX_TOTAL_BYTES} 字节上限（当前 ${this._totalBytes()}）；先清理不用的技能`)
    }

    const createdDirs = []
    try {
      fs.mkdirSync(dir, { recursive: true })
      createdDirs.push(dir)
      this._assertInside(dir)
      this._guard('create_directory', { path: dir })
      const scriptsDir = path.join(dir, 'scripts')
      fs.mkdirSync(scriptsDir, { recursive: true })
      fs.mkdirSync(path.join(dir, 'resources'), { recursive: true })
      for (const script of scriptList) {
        this._writeSkillFile(dir, path.join('scripts', script.filename), script.content)
      }
      this._writeSkillFile(dir, 'SKILL.md', skillText)
      this._writeState(dir, {
        name,
        status: 'pending',
        content_hash: sha256(skillText),
        created_at: timestamp,
        updated_at: timestamp,
        confirmed_at: null,
        rejected_at: null,
        reverted_from: null,
        reverted_at: null,
        last_used_at: null,
        use_count: 0,
        source: 'agent',
      })
    } catch (error) {
      for (const created of createdDirs) {
        try {
          fs.rmSync(created, { recursive: true, force: true })
        } catch {
          // best-effort rollback
        }
      }
      throw error
    }
    return this.get(name)
  }

  /**
   * 修改技能：正文、脚本、description 或 tags 任一变更 → 状态回落 pending
   * （描述/标签也进 prompt 注入面，确认随内容失效；confirmed → pending 记
   * reverted_from/reverted_at）。scripts 为增量覆盖（不删未列出的脚本）。
   */
  update({ name, description, content, tags, scripts } = {}) {
    assertSkillName(name)
    const existing = this.get(name)
    if (description === undefined && content === undefined && tags === undefined && scripts === undefined) {
      fail('E_SKILL_NOOP', 'update 至少提供 description / content / tags / scripts 之一')
    }
    this._ensureDirs()
    const timestamp = nowIso()
    const nextDescription = description === undefined ? existing.description : normalizeDescription(description)
    const nextTags = tags === undefined ? (Array.isArray(existing.meta.tags) ? existing.meta.tags : []) : normalizeTags(tags)
    const nextBody = content === undefined ? existing.body : normalizeBody(content)
    const scriptList = scripts === undefined ? [] : this._normalizeScripts(scripts)

    const bodyChanged = content !== undefined && nextBody !== existing.body
    const descriptionChanged = nextDescription !== existing.description
    const tagsChanged = JSON.stringify(nextTags) !== JSON.stringify(Array.isArray(existing.meta.tags) ? existing.meta.tags : [])
    const scriptsChanged = scripts !== undefined && scriptList.length > 0

    const meta = {
      name,
      description: nextDescription,
      version: bodyChanged || scriptsChanged ? nextVersion(existing.meta.version) : (existing.meta.version ?? '1'),
      created: existing.meta.created ?? existing.created_at ?? timestamp,
      updated: timestamp,
      tags: nextTags,
    }
    const skillText = composeSkillFile(meta, nextBody)
    if (byteLength(skillText) > MAX_FILE_BYTES) {
      fail('E_SKILL_FILE_SIZE', `SKILL.md 超过 ${MAX_FILE_BYTES} 字节上限`)
    }
    if (scriptsChanged) {
      const projected = this._totalBytes() + scriptList.reduce((sum, s) => sum + byteLength(s.content), 0)
      if (projected > MAX_TOTAL_BYTES) fail('E_SKILL_TOTAL', `技能目录总量将超过 ${MAX_TOTAL_BYTES} 字节上限`)
    }

    for (const script of scriptList) {
      this._writeSkillFile(existing.dir, path.join('scripts', script.filename), script.content)
    }
    this._writeSkillFile(existing.dir, 'SKILL.md', skillText)

    const previous = this._readState(existing.dir) ?? this._stateFor(existing)
    const trustBroken = bodyChanged || scriptsChanged || descriptionChanged || tagsChanged
    const status = trustBroken ? 'pending' : normalizeStatus(previous.status)
    const reverted = trustBroken && previous.status === 'confirmed'
    this._writeState(existing.dir, {
      ...previous,
      name,
      status,
      content_hash: sha256(skillText),
      created_at: previous.created_at ?? existing.created_at ?? timestamp,
      updated_at: timestamp,
      confirmed_at: status === 'confirmed' ? (previous.confirmed_at ?? timestamp) : null,
      rejected_at: status === 'rejected' ? (previous.rejected_at ?? timestamp) : null,
      reverted_from: reverted ? 'confirmed' : (previous.reverted_from ?? null),
      reverted_at: reverted ? timestamp : (previous.reverted_at ?? null),
    })
    return { ...this.get(name), trust_reset: trustBroken, description_changed: descriptionChanged, tags_changed: tagsChanged }
  }

  /** 人工确认（D4）：绑定当前 hash；外部改过文件则拒绝确认。 */
  confirm(name) {
    assertSkillName(name)
    const record = this.get(name)
    const hash = sha256(record.content)
    if (record.content_hash !== null && record.content_hash !== hash) {
      fail('E_SKILL_CHANGED', `技能文件在确认前被外部修改（hash 不匹配）：先 op=read 核对内容，再用 op=update 写回后重新 confirm`)
    }
    const previous = this._readState(record.dir) ?? this._stateFor(record)
    const timestamp = nowIso()
    this._writeState(record.dir, {
      ...previous,
      name,
      status: 'confirmed',
      content_hash: hash,
      updated_at: timestamp,
      confirmed_at: timestamp,
      rejected_at: null,
      reverted_from: null,
      reverted_at: null,
    })
    return this.get(name)
  }

  /** 拒绝/撤销信任：状态 rejected（内容或确认变化后需重新 confirm）。 */
  reject(name) {
    assertSkillName(name)
    const record = this.get(name)
    const previous = this._readState(record.dir) ?? this._stateFor(record)
    const timestamp = nowIso()
    this._writeState(record.dir, {
      ...previous,
      name,
      status: 'rejected',
      content_hash: previous.content_hash ?? sha256(record.content),
      updated_at: timestamp,
      rejected_at: timestamp,
      confirmed_at: null,
    })
    return this.get(name)
  }

  /** 删除 = 移入 skills-trash/<name>-<ts>（不真删）。 */
  delete(name) {
    assertSkillName(name)
    const record = this.get(name)
    this._ensureDirs()
    const stamp = nowIso().replace(/[:.]/g, '').replace('T', 'T')
    let target = path.join(this.trashRoot, `${name}-${stamp}`)
    let suffix = 1
    while (fs.existsSync(target)) {
      suffix += 1
      target = path.join(this.trashRoot, `${name}-${stamp}-${suffix}`)
    }
    this._assertInside(target)
    this._guard('move_file', { from: record.dir, to: target })
    try {
      fs.renameSync(record.dir, target)
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      fs.cpSync(record.dir, target, { recursive: true })
      fs.rmSync(record.dir, { recursive: true, force: true })
    }
    return { name, trashed_to: target }
  }
}

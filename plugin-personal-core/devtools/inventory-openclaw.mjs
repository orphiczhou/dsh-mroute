#!/usr/bin/env node
/**
 * OpenClaw → personal-core 迁移 Step 0：只读盘点（脱敏）。
 *
 * 只读：不登录、不改远端、不写目标机；只输出「文件清单 / 大小 / 首行 / 条目数」，
 * 绝不输出正文。首行本身也过脱敏（密钥/token/长随机串）。
 *
 * 用法（两种取证模式）：
 *   node devtools/inventory-openclaw.mjs --base "C:\\Users\\<user>\\.openclaw" --out inventory.json
 *   node devtools/inventory-openclaw.mjs --url http://192.168.3.21:<port> --allow-network --out inventory.json
 *
 * 约定：
 * - --base 走本地只读扫描（本机残留实例；真实例需先拷回或经 --url）。
 * - --url 走远端只读 JSON 清单接口，必须显式 --allow-network 才会发请求（防止误触 LAN）。
 *   期望响应：{ "files": [{ "path": "MEMORY.md", "size": 1234, "first_line": "…", "entries": 3 }] }
 *   其它形状一律报 unsupported_response，不猜测、不抓正文。
 * - 输出是 JSON（stdout 或 --out），不含文件正文；拿到后再人工写入
 *   docs/briefs/p4-memory-inventory.md（脱敏结论 + 抽样校验）。
 *
 * 退出码：0 成功；2 参数/安全拒绝；3 扫描失败。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'

const SCHEMA_VERSION = 'openclaw-inventory/1'
const KNOWN_FILES = [
  'SOUL.md', 'IDENTITY.md', 'USER.md', 'AGENTS.md', 'TOOLS.md',
  'HEARTBEAT.md', 'BOOTSTRAP.md', 'MEMORY.md', 'openclaw.json',
]
const SCAN_EXTS = new Set(['.md', '.json', '.jsonl', '.txt', '.db', '.sqlite', '.sqlite3'])
const MAX_HASH_BYTES = 8 * 1024 * 1024
const MAX_FIRST_LINE = 160
const DAILY_FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/

const SECRET_RULES = [
  [/sk-[A-Za-z0-9_-]{12,}/g, 'sk-***'],
  [/ghp_[A-Za-z0-9]{20,}/g, 'ghp_***'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, 'xox*-***'],
  [/AKIA[0-9A-Z]{16}/g, 'AKIA***'],
  [/Bearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, 'Bearer ***'],
  [/((?:api[_-]?key|token|secret|password|passwd)\s*[:=]\s*)["']?[^\s"',}]{6,}/gi, '$1***'],
  [/\b[A-Fa-f0-9]{32,}\b/g, '***hash***'],
  [/\b[A-Za-z0-9+/=_-]{48,}\b/g, '***token***'],
]

/** 脱敏：密钥/长 token/长哈希；保留普通中文与短英文。 */
function redact(text) {
  let out = String(text ?? '')
  for (const [re, replacement] of SECRET_RULES) out = out.replace(re, replacement)
  return out
}

function firstNonEmptyLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    return redact(trimmed).slice(0, MAX_FIRST_LINE)
  }
  return ''
}

/** 条目数：markdown bullet / 有序列表行数（标题不算条目）。 */
function countEntries(text) {
  let count = 0
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^\s{0,3}[-*+]\s+\S/.test(line) || /^\s{0,3}\d+\.\s+\S/.test(line)) count += 1
  }
  return count
}

function countHeadings(text) {
  let count = 0
  for (const line of String(text ?? '').split(/\r?\n/)) if (/^\s{0,3}#{1,6}\s+\S/.test(line)) count += 1
  return count
}

function sha256File(file) {
  try {
    if (fs.statSync(file).size > MAX_HASH_BYTES) return { hash: null, skipped: 'too_large' }
    return { hash: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), skipped: null }
  } catch {
    return { hash: null, skipped: 'unreadable' }
  }
}

function classify(relPath) {
  const base = path.basename(relPath).toLowerCase()
  const lower = relPath.toLowerCase()
  if (lower.includes('/memory/archive/') || lower.startsWith('memory/archive/')) return 'archive'
  if (lower.includes('/memory/') || lower.startsWith('memory/')) return DAILY_FILE_RE.test(base) ? 'daily' : 'memory-note'
  if (base === 'memory.md') return 'long-term-memory'
  if (['soul.md', 'identity.md', 'user.md'].includes(base)) return 'persona'
  if (base === 'openclaw.json') return 'config'
  if (/\.(db|sqlite|sqlite3)$/.test(base)) return 'database'
  if (['agents.md', 'tools.md', 'heartbeat.md', 'bootstrap.md'].includes(base)) return 'openclaw-core'
  return 'other'
}

/** openclaw.json 只取「键名 + memorySearch 的数值/布尔/短字符串」，绝不输出路径或凭据。 */
function summarizeConfig(file) {
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { parsed: false, keys: [], memory_search: null }
  }
  const top = raw && typeof raw === 'object' ? Object.keys(raw) : []
  const ms = raw?.agents?.defaults?.memorySearch ?? raw?.memorySearch ?? null
  const allowed = ['enabled', 'maxResults', 'minScore', 'candidateMultiplier', 'chunkTokens', 'chunkOverlap', 'provider']
  const memorySearch = {}
  if (ms && typeof ms === 'object') {
    for (const key of allowed) {
      const value = ms[key]
      if (typeof value === 'number' || typeof value === 'boolean') memorySearch[key] = value
      else if (typeof value === 'string' && value.length <= 40 && !/key|token|secret|pass/i.test(key)) memorySearch[key] = redact(value)
    }
  }
  return { parsed: true, keys: top.slice(0, 40), memory_search: Object.keys(memorySearch).length > 0 ? memorySearch : null }
}

function scanRoot(root, { warnings }) {
  const out = []
  if (!fs.existsSync(root)) {
    warnings.push(`扫描根不存在：${root}`)
    return out
  }
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      warnings.push(`目录不可读：${path.relative(root, dir) || '.'}`)
      continue
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (['node_modules', '.git', '.cache', '__pycache__'].includes(entry.name)) continue
        stack.push(full)
        continue
      }
      if (!entry.isFile()) continue
      if (!SCAN_EXTS.has(path.extname(entry.name).toLowerCase())) continue
      out.push(full)
    }
  }
  return out
}

function describeFile(root, file) {
  const rel = path.relative(root, file).split(path.sep).join('/')
  const stat = fs.statSync(file)
  const kind = classify(rel)
  const row = {
    path: rel,
    kind,
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    first_line: '',
    lines: null,
    entries: null,
    headings: null,
    sha256: null,
    skipped: null,
  }
  if (kind === 'database') {
    // 数据库只记大小/哈希，不读内容（不解析、不导出）。
    const hashed = sha256File(file)
    row.sha256 = hashed.hash
    row.skipped = hashed.skipped ?? 'database_content_not_read'
    return row
  }
  if (kind === 'config') {
    const hashed = sha256File(file)
    row.sha256 = hashed.hash
    row.skipped = hashed.skipped
    row.config = summarizeConfig(file)
    return row
  }
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    row.skipped = 'unreadable'
    return row
  }
  const hashed = sha256File(file)
  row.sha256 = hashed.hash
  row.skipped = hashed.skipped
  row.lines = text === '' ? 0 : text.split(/\r?\n/).length
  row.entries = countEntries(text)
  row.headings = countHeadings(text)
  row.first_line = firstNonEmptyLine(text)
  return row
}

function parseArgs(argv) {
  const options = {
    base: null, url: null, out: null, allowNetwork: false, pretty: false, help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`缺少参数值：${arg}`)
      i += 1
      return value
    }
    if (arg === '--base') options.base = next()
    else if (arg === '--url') options.url = next()
    else if (arg === '--out') options.out = next()
    else if (arg === '--allow-network') options.allowNetwork = true
    else if (arg === '--pretty') options.pretty = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`未知参数：${arg}`)
  }
  return options
}

function printHelp() {
  process.stdout.write([
    'OpenClaw 迁移 Step 0 只读盘点（脱敏，不输出正文）',
    '',
    '  node devtools/inventory-openclaw.mjs --base <dir> [--out file] [--pretty]',
    '  node devtools/inventory-openclaw.mjs --url <A 的 DSH/文件服务> --allow-network [--out file]',
    '',
    '--base   本地 OpenClaw 目录（如 ~/.openclaw），只读扫描 workspace 与 memory/。',
    '--url    远端只读 JSON 清单接口；未带 --allow-network 时拒绝发请求。',
    '--out    输出 JSON 文件（缺省打印到 stdout）。',
    '--pretty 缩进输出。',
    '',
    '输出只含：文件相对路径、大小、mtime、sha256、首行（脱敏）、行数、条目数、标题数。',
  ].join('\n') + '\n')
}

async function inventoryRemote(url, { warnings }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  let response
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
      redirect: 'error',
    })
  } catch (error) {
    warnings.push(`远端请求失败：${error?.message ?? error}`)
    return { files: [], remote: { ok: false, reason: 'fetch_failed' } }
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    warnings.push(`远端返回 HTTP ${response.status}`)
    return { files: [], remote: { ok: false, status: response.status } }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    warnings.push('远端响应不是 JSON')
    return { files: [], remote: { ok: false, reason: 'unsupported_response' } }
  }
  if (!payload || !Array.isArray(payload.files)) {
    warnings.push('远端响应缺少 files[]（契约见脚本头注释）')
    return { files: [], remote: { ok: false, reason: 'unsupported_response' } }
  }
  const files = payload.files.map((row) => ({
    path: String(row?.path ?? ''),
    kind: classify(String(row?.path ?? '')),
    size: Number.isFinite(Number(row?.size)) ? Number(row.size) : null,
    mtime: typeof row?.mtime === 'string' ? row.mtime : null,
    first_line: redact(String(row?.first_line ?? '')).slice(0, MAX_FIRST_LINE),
    lines: Number.isFinite(Number(row?.lines)) ? Number(row.lines) : null,
    entries: Number.isFinite(Number(row?.entries)) ? Number(row.entries) : null,
    headings: null,
    sha256: typeof row?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256) ? row.sha256 : null,
    skipped: 'remote_listing',
  }))
  return { files, remote: { ok: true, count: files.length } }
}

function summarize(files, warnings) {
  const summary = {
    file_count: files.length,
    total_bytes: 0,
    daily_files: 0,
    daily_bytes: 0,
    by_kind: {},
    known_files_present: [],
  }
  for (const file of files) {
    const size = Number(file.size) || 0
    summary.total_bytes += size
    summary.by_kind[file.kind] = (summary.by_kind[file.kind] ?? 0) + 1
    if (file.kind === 'daily') {
      summary.daily_files += 1
      summary.daily_bytes += size
    }
    if (KNOWN_FILES.includes(path.basename(file.path))) summary.known_files_present.push(path.basename(file.path))
  }
  summary.known_files_present = [...new Set(summary.known_files_present)].sort()
  const missing = KNOWN_FILES.filter((name) => !summary.known_files_present.includes(name))
  if (missing.length > 0) warnings.push(`未发现已知核心文件：${missing.join('、')}`)
  return summary
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    return 2
  }
  if (options.help) {
    printHelp()
    return 0
  }
  if (!options.base && !options.url) {
    process.stderr.write('必须给 --base <dir> 或 --url <A 的 DSH/文件服务>（--help 看用法）\n')
    return 2
  }
  if (options.base && options.url) {
    process.stderr.write('--base 与 --url 只能二选一\n')
    return 2
  }
  const warnings = []
  const files = []
  const roots = []
  let remote = null
  if (options.base) {
    const base = path.resolve(options.base)
    if (!fs.existsSync(base)) {
      process.stderr.write(`--base 不存在：${base}\n`)
      return 2
    }
    for (const candidate of [base, path.join(base, 'workspace')]) {
      if (!fs.existsSync(candidate)) continue
      roots.push(candidate)
      for (const file of scanRoot(candidate, { warnings })) {
        if (files.some((row) => row.abs === file)) continue
        try {
          files.push({ abs: file, ...describeFile(candidate, file) })
        } catch (error) {
          warnings.push(`文件描述失败：${path.relative(base, file)}（${error?.message ?? error}）`)
        }
      }
    }
    files.sort((a, b) => a.path.localeCompare(b.path))
  } else {
    if (!options.allowNetwork) {
      process.stderr.write([
        '拒绝访问远端：Step 0 取证需要人工确认目标机与接口后再联网。',
        `如已获授权，重跑并加 --allow-network：--url ${options.url}`,
      ].join('\n') + '\n')
      return 2
    }
    let parsedUrl
    try {
      parsedUrl = new URL(options.url)
    } catch {
      process.stderr.write(`--url 不是合法 URL：${options.url}\n`)
      return 2
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      process.stderr.write('--url 只支持 http/https\n')
      return 2
    }
    const remoteResult = await inventoryRemote(parsedUrl.toString(), { warnings })
    files.push(...remoteResult.files)
    remote = { ...remoteResult.remote, target: `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}` }
    roots.push(`${parsedUrl.protocol}//${parsedUrl.host}`)
  }

  const summary = summarize(files, warnings)
  const report = {
    schema_version: SCHEMA_VERSION,
    generated_at: new Date().toISOString(),
    host: os.hostname(),
    mode: options.url ? 'remote' : 'local',
    base: options.url ? null : path.resolve(options.base),
    roots,
    remote,
    summary,
    files: files.map(({ abs, ...rest }) => rest),
    redaction: {
      applied: true,
      note: '首行已脱敏（密钥/token/长哈希）；正文不输出；数据库只记大小与哈希。',
    },
    warnings,
  }
  const text = JSON.stringify(report, null, options.pretty ? 2 : 0) + '\n'
  if (options.out) {
    fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true })
    fs.writeFileSync(path.resolve(options.out), text, 'utf8')
    process.stderr.write(`已写入 ${path.resolve(options.out)}（${summary.file_count} 个文件，${summary.total_bytes} 字节）\n`)
  } else {
    process.stdout.write(text)
  }
  return 0
}

main().then((code) => { process.exitCode = code }).catch((error) => {
  process.stderr.write(`扫描失败：${error?.stack ?? error}\n`)
  process.exitCode = 3
})

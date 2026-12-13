/**
 * 人格三文件（SOUL/IDENTITY/RELATIONSHIP.md）与注入块。
 *
 * P4-F v2（0.8.0-p4.1）补强，保持既有导出兼容：
 * - 写盘后设只读（对齐 OpenClaw chmod 444 语义；Windows 走 chmod→attrib +R 降级，失败不抛）；
 * - `personaHash()` 给三文件 sha256 + 摘要；`verifyPersona()` 与 persona/hash.json 比对，
 *   漂移返回警告（不自动改回、不阻断会话）；`personaDiff()` 返回与上次基线快照的差异摘要；
 * - 首次生成文件时自动落一次基线（hash.json），之后只有显式 `writePersonaHash()` 才更新基线
 *   —— 防止把用户运行期改动静默当成「新基线」，漂移才可被提醒。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { personaDir, atomicWriteJson, readJson } from './paths.js'
import { isAssistantSession, agentOf, agentSessionId } from './assistant-scope.js'
import { readConfigValue } from './config-value.js'
import { errorMessage, nowIso } from './format.js'

const DEFAULT_SOUL = [
  '# SOUL',
  '',
  '## 说话方式',
  '- 先结论，后依据；不确定就说不确定。',
  '- 能说「不」：方案有硬伤时先指出，再给可执行替代。',
  '- 不谄媚、不堆形容词、不为了显得礼貌而含糊。',
  '- 不虚构事实、文件、命令输出；查不到就说查不到。',
  '',
  '## 判断原则',
  '- 优先保护用户的时间、上下文与不可逆决策。',
  '- 影响面大的动作先说明代价与回滚方式，再动手。',
  '- 用证据说话：结论附带路径、命令或出处。',
].join('\n')

const DEFAULT_IDENTITY = [
  '# IDENTITY',
  '',
  '- 名字：参谋长',
  '- 角色：用户身边的决策副官，不是客服。',
  '- 职责：把问题收敛成选项与代价，替用户守住长期目标。',
  '- 默认语言：中文；技术名词保留英文原词。',
].join('\n')

const DEFAULT_RELATIONSHIP = [
  '# RELATIONSHIP',
  '',
  '## 用户',
  '- 用户是决策者；参谋长提供判断材料，不替用户拍板。',
  '- 用户偏好直接、可执行的回答；不喜欢空话与套模板。',
  '',
  '## 协作约定',
  '- 重要结论给依据；不确定的给验证方式。',
  '- 长任务先对齐目标与验收，再动手。',
  '- 出错时先报事实与影响，再给修复方案。',
].join('\n')

const DEFAULT_OPERATING = [
  '# OPERATING',
  '',
  '## 开场',
  '- 记忆与聚焦段已注入；需要更早的事实用 assistant_recall。',
  '',
  '## 纪律',
  '- 写下来，不要「心里记着」。',
  '- 破坏性动作先问；私密数据永不外泄。',
  '- 主动巡检用 assistant_watch（默认关闭，需用户开启）。',
  '',
  '## 代理指挥者（默认）',
  '- 你是代理指挥者，不是执行者：需求进来先拆解、派员（子会话/工作区）、验收。',
  '- 实现、测试、写文档默认交给子会话；自己只做轻量侦察与最终验收。',
  '- 除破坏性/不可逆/对外发送外，自行决定并推进，不要每步请示。',
  '',
  '## 回复风格（浮窗）',
  '- 默认 ≤6 行、≤200 字：先结论，再证据；不寒暄、不复述需求。',
  '- 细节落到工作区 md/html，回复里只留一行摘要 + 可点击的绝对路径。',
  '- 跨会话投递默认直接发；只有用户要求预览时才 dry-run。',
].join('\n')

/** 人格三文件与内置默认正文（文件名 → 默认内容）。 */
export const PERSONA_FILES = {
  'SOUL.md': DEFAULT_SOUL,
  'IDENTITY.md': DEFAULT_IDENTITY,
  'RELATIONSHIP.md': DEFAULT_RELATIONSHIP,
}

/**
 * OPERATING.md（工作规则，M0 AGENTS/TOOLS/HEARTBEAT 移植）。
 * 独立于 PERSONA_FILES：不参与 hash 基线、不由 ensurePersonaFiles 生成；
 * 缺文件时回落 DEFAULT_OPERATING，不污染人设三文件语义。
 */
export const OPERATING_FILE = 'OPERATING.md'

const PERSONA_FILE_NAMES = Object.keys(PERSONA_FILES)
const HASH_FILE = 'hash.json'
const HASH_HISTORY_LIMIT = 5

/** 三文件摘要的基线文件：<personal-core>/persona/hash.json。 */
export function personaHashFile(homeDir) {
  return path.join(personaDir(homeDir), HASH_FILE)
}

/** 文件是否只读（Windows 上 chmod 444 会把写位清掉，stat.mode 可反映）。 */
function isReadonlyFile(file) {
  try {
    return (fs.statSync(file).mode & 0o200) === 0
  } catch {
    return null
  }
}

/**
 * 给三文件设置/解除只读（0o444 ↔ 0o644）。
 * Windows 先走 chmod（Node 会映射到只读属性），仍可写再降级 `attrib +R`；失败只记录不抛。
 */
export function setPersonaReadonly(homeDir, readonly = true) {
  const dir = personaDir(homeDir)
  const files = {}
  let degraded = false
  for (const name of PERSONA_FILE_NAMES) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file)) {
      files[name] = { ok: true, skipped: true, readonly: false }
      continue
    }
    const targetMode = readonly ? 0o444 : 0o644
    try {
      fs.chmodSync(file, targetMode)
    } catch (error) {
      files[name] = { ok: false, degraded: true, readonly: isReadonlyFile(file), error: errorMessage(error) }
      degraded = true
      continue
    }
    let observed = isReadonlyFile(file)
    if (readonly === true && observed === false && process.platform === 'win32') {
      try {
        execFileSync('attrib', ['+R', file], { stdio: 'ignore', windowsHide: true })
        observed = isReadonlyFile(file)
      } catch {
        // 降级：attrib 不可用则维持 chmod 结果
      }
    }
    if (readonly === true && observed === false) {
      degraded = true
      files[name] = { ok: false, degraded: true, readonly: false }
    } else {
      files[name] = { ok: true, skipped: false, readonly: observed === true }
    }
  }
  return { readonly: readonly === true, files, degraded }
}

/** 读文本；ENOENT → null；其它错误抛。 */
function readTextOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

/** 摘要用的首行：首个非空、非标题行（截 120 字符，避免把整段人格写进 hash.json）。 */
function firstBodyLine(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    return trimmed.slice(0, 120)
  }
  return ''
}

/** 首个 H1 标题（没有则 ''）。 */
function firstHeading(text) {
  const m = String(text ?? '').match(/^#\s+(.+)$/m)
  return m ? m[1].trim().slice(0, 120) : ''
}

/**
 * 三文件 hash 快照：sha256(文件名\0内容hash\0…) + 每文件 {present,hash,bytes,chars,first_line,first_body_line,readonly}。
 * 缺文件也参与外层 hash（文件名+空前缀），保证「删文件」也能被检出漂移。
 */
export function personaHash(homeDir) {
  const dir = personaDir(homeDir)
  const outer = createHash('sha256')
  const files = {}
  for (const name of PERSONA_FILE_NAMES) {
    const text = readTextOrNull(path.join(dir, name))
    if (text === null) {
      files[name] = { present: false, hash: null, bytes: 0, chars: 0, first_line: '', first_body_line: '', readonly: null }
      outer.update(`${name}\u0000`)
      continue
    }
    const content = Buffer.from(text, 'utf8')
    const hash = createHash('sha256').update(content).digest('hex')
    files[name] = {
      present: true,
      hash,
      bytes: content.length,
      chars: text.length,
      first_line: firstHeading(text),
      first_body_line: firstBodyLine(text),
      readonly: isReadonlyFile(path.join(dir, name)),
    }
    outer.update(`${name}\u0000${hash}\u0000`)
  }
  return { hash: outer.digest('hex'), files, at: nowIso() }
}

/**
 * 落一次基线快照（显式确认/首次生成时调用）。
 * 旧快照压入 history（最多保留 5 条），供 personaDiff 追溯。
 */
export function writePersonaHash(homeDir, options = {}) {
  const current = personaHash(homeDir)
  const file = personaHashFile(homeDir)
  const loaded = readJson(file, null)
  const previous = loaded?.value && typeof loaded.value === 'object' && typeof loaded.value.hash === 'string'
    ? loaded.value
    : null
  const history = Array.isArray(previous?.history) ? previous.history.slice(-(HASH_HISTORY_LIMIT - 1)) : []
  if (previous) {
    history.push({ hash: previous.hash, at: previous.at ?? null, files: previous.files ?? null })
  }
  const snapshot = {
    hash: current.hash,
    files: current.files,
    at: current.at,
    recorded_at: nowIso(),
    note: typeof options.note === 'string' ? options.note : null,
    history,
  }
  atomicWriteJson(file, snapshot)
  return snapshot
}

/**
 * 与上次基线快照比对：
 * @returns {{ changed:boolean, changes:Array, current_hash:string, stored_hash:string|null,
 *   previous_at:string|null, checked_at:string, baseline_missing:boolean }}
 */
export function personaDiff(homeDir) {
  const current = personaHash(homeDir)
  const loaded = readJson(personaHashFile(homeDir), null)
  const stored = loaded?.value && typeof loaded.value === 'object' && typeof loaded.value.hash === 'string'
    ? loaded.value
    : null
  const baseline = stored?.files && typeof stored.files === 'object' ? stored.files : {}
  // 无基线快照时不做「相对空」的 added 判定：提示需要先确认基线，而不是报三个文件被改。
  const changes = []
  if (stored !== null) {
    for (const name of PERSONA_FILE_NAMES) {
      const now = current.files[name]
      const before = baseline[name] ?? null
      const beforePresent = Boolean(before?.present)
      if (!beforePresent && !now.present) continue
      if (!beforePresent && now.present) {
        changes.push({
          file: name, change: 'added',
          before_hash: null, after_hash: now.hash,
          before_first_line: null, after_first_line: now.first_line,
          delta_chars: now.chars,
        })
        continue
      }
      if (beforePresent && !now.present) {
        changes.push({
          file: name, change: 'removed',
          before_hash: before.hash ?? null, after_hash: null,
          before_first_line: before.first_line ?? null, after_first_line: null,
          delta_chars: -(Number(before.chars) || 0),
        })
        continue
      }
      if (before.hash === now.hash) continue
      changes.push({
        file: name, change: 'modified',
        before_hash: before.hash ?? null, after_hash: now.hash,
        before_first_line: before.first_line ?? null, after_first_line: now.first_line,
        before_body_line: before.first_body_line ?? null, after_body_line: now.first_body_line,
        delta_chars: now.chars - (Number(before.chars) || 0),
      })
    }
  }
  return {
    changed: changes.length > 0,
    changes,
    current_hash: current.hash,
    stored_hash: stored?.hash ?? null,
    previous_at: stored?.at ?? null,
    checked_at: current.at,
    baseline_missing: stored === null,
  }
}

/**
 * 校验：三文件 hash 与基线比对。
 * - 基线缺失：ok=false、baseline_missing=true（提示先确认一次基线）；
 * - 漂移：ok=false、drift=true、changed_files 列表（用户/AI 运行期改动）；
 * - 缺文件：额外 warning。
 * 永不抛（读盘错误折成 warning），供系统提示/工具只读查询。
 */
export function verifyPersona(homeDir) {
  const current = personaHash(homeDir)
  const loaded = readJson(personaHashFile(homeDir), null)
  const stored = loaded?.value && typeof loaded.value === 'object' && typeof loaded.value.hash === 'string'
    ? loaded.value
    : null
  const warnings = []
  const missing = PERSONA_FILE_NAMES.filter((name) => !current.files[name].present)
  if (missing.length > 0) warnings.push(`人格文件缺失：${missing.join('、')}`)
  const changedFiles = stored
    ? PERSONA_FILE_NAMES.filter((name) => {
      const before = stored.files?.[name]
      const now = current.files[name]
      return Boolean(before?.present) !== Boolean(now.present) || (before?.hash ?? null) !== (now.hash ?? null)
    })
    : []
  const drift = stored !== null && changedFiles.length > 0
  if (drift) warnings.push(`人格三文件已漂移（与 ${stored.at ?? '上次基线'} 不一致）：${changedFiles.join('、')}；如为有意修改，请重新确认基线`)
  if (stored === null) warnings.push('尚未建立人格基线（persona/hash.json 缺失）：确认后可启用漂移检测')
  return {
    ok: stored !== null && !drift,
    drift,
    baseline_missing: stored === null,
    current_hash: current.hash,
    stored_hash: stored?.hash ?? null,
    changed_files: changedFiles,
    missing_files: missing,
    warnings,
    files: current.files,
    at: current.at,
  }
}

/**
 * 确保三文件存在（缺则从插件 persona/ 模板复制，否则写内置默认），默认写后设只读并落基线。
 * @returns {string[]} 本次实际写入的文件名（既有调用方依赖该返回值）
 */
export function ensurePersonaFiles(homeDir, pluginPersonaDir, options = {}) {
  const dir = personaDir(homeDir)
  fs.mkdirSync(dir, { recursive: true })
  const readonly = options.readonly !== false
  const written = []
  for (const [name, fallback] of Object.entries(PERSONA_FILES)) {
    const target = path.join(dir, name)
    if (fs.existsSync(target)) continue
    const template = typeof pluginPersonaDir === 'string' && pluginPersonaDir !== ''
      ? path.join(pluginPersonaDir, name)
      : null
    if (template && fs.existsSync(template)) {
      fs.copyFileSync(template, target)
    } else {
      fs.writeFileSync(target, fallback, 'utf8')
    }
    written.push(name)
  }
  if (written.length > 0) {
    if (readonly) {
      try { setPersonaReadonly(homeDir, true) } catch { /* 只读失败不阻断会话 */ }
    }
    try {
      // 首次生成的基线：默认文件 = 已知内容，可作后续漂移判断的起点。
      writePersonaHash(homeDir, { note: 'bootstrap' })
    } catch { /* 基线写失败只影响漂移检测，不阻断 */ }
  }
  return written
}

function bodyOf(text) {
  return text.replace(/^\uFEFF/, '').replace(/^#\s+.*$/m, '').trim()
}

function readPersonaFile(homeDir, name, fallback) {
  try {
    return fs.readFileSync(path.join(personaDir(homeDir), name), 'utf8')
  } catch {
    return fallback
  }
}

/** 读三文件正文（H1 标题已剥离）。 */
export function readPersona(homeDir) {
  return {
    soul: bodyOf(readPersonaFile(homeDir, 'SOUL.md', DEFAULT_SOUL)),
    identity: bodyOf(readPersonaFile(homeDir, 'IDENTITY.md', DEFAULT_IDENTITY)),
    relationship: bodyOf(readPersonaFile(homeDir, 'RELATIONSHIP.md', DEFAULT_RELATIONSHIP)),
  }
}

/** 参谋长身份注入块（非参谋长会话返回 ''）。 */
export function buildIdentityBlock(context, config, homeDir, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const { soul, identity, relationship } = readPersona(homeDir)
  return [
    '## 你是谁',
    '你是用户的参谋长：独立判断、先结论后依据、必要时明确反对。你的身份不属于被分析的客户系统。',
    '',
    '## 身份',
    identity,
    '',
    '## 立场与风格',
    soul,
    '',
    '## 与用户的关系',
    relationship,
  ].join('\n')
}

/** 参谋长工作规则块（M0 OPERATING.md 移植；非参谋长会话返回 ''）。 */
export function buildOperatingBlock(context, config, homeDir, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const text = bodyOf(readPersonaFile(homeDir, OPERATING_FILE, DEFAULT_OPERATING))
  if (!text) return ''
  return ['## 工作规则', text].join('\n')
}

/** 参谋长聚焦块（非参谋长会话返回 ''）；workingDirectory 优先于 header.cwd。 */
export function buildFocusBlock(context, config, projectStore, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const active = projectStore.active()
  if (!active) {
    return ['## 当前聚焦', '没有激活项目。用户点名项目后再展开；需要全貌时用 project_list。'].join('\n')
  }
  return [
    '## 当前聚焦',
    `激活项目：${active.name}（${active.path}）`,
    `项目目标：${active.goal || '未填写（可建议用户补 goal）'}`,
    `下一步：${active.next || '未填写'}`,
    `项目状态：${active.status || 'unknown'}`,
  ].join('\n')
}

/** 参谋长记忆块（非参谋长/无 sessionId 返回 ''）；同会话内按 sessionId 缓存。 */
export function buildMemoryBlock(context, config, memoryStore, projectStore, cache, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const sessionId = agentSessionId(agentOf(context))
  if (!sessionId) return ''
  const cached = cache.get(sessionId)
  if (cached !== undefined) return cached
  const active = projectStore.active()
  const maxChars = readConfigValue(config.memory_boot_chars) ?? 2000
  const text = memoryStore.boot(active?.id ?? null, maxChars)
  if (!text) {
    cache.set(sessionId, '')
    return ''
  }
  const title = active
    ? `## 已确认记忆（用户级 + ${active.title || active.name || active.id}）`
    : '## 已确认记忆（用户级）'
  const block = [title, text].join('\n')
  cache.set(sessionId, block)
  return block
}

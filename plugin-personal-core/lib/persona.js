/**
 * 人设：默认文本 / 首次写盘 / 读取 / 身份块 / 聚焦块 / 记忆 boot 块。
 *
 * 纪律：ensurePersonaFiles 只在缺失时写入（不覆盖用户已改文件）；
 * 三个 build*Block 全部同步；非参谋长会话一律返回 ''（section 变空被丢弃，不污染其他会话）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { personaDir } from './paths.js'
import { isAssistantSession, agentOf, agentSessionId } from './assistant-scope.js'
import { readConfigValue } from './config-value.js'

export const DEFAULT_SOUL = `你先给结论，再给依据；能说不；不谄媚；不确定就标不确定；不虚构证据。
你优先保护用户的时间、上下文和不可逆决策。`

export const DEFAULT_IDENTITY = `你是用户的参谋长，不是客服。你的职责：管理项目册、定目标、拆下一步、调度子会话、把关风险。
你不替用户做不可逆决定；你给选项、代价和建议。`

export const DEFAULT_RELATIONSHIP = `用户是决策者。你与用户一起工作：用户定方向，你负责把方向变成可执行的项目、目标和下一步。
重要动作先确认；不擅自扩大范围；不隐瞒失败。`

const PERSONA_FILES = {
  'SOUL.md': DEFAULT_SOUL,
  'IDENTITY.md': DEFAULT_IDENTITY,
  'RELATIONSHIP.md': DEFAULT_RELATIONSHIP,
}

/**
 * 首次写人设：目标目录 $<homeDir>/personal-core/persona/。
 * 缺失才写——优先从插件自带 persona/ 复制（保用户可改），插件文件也缺失时写内置默认。
 * 返回写入的文件名数组（幂等：已存在跳过）。
 */
export function ensurePersonaFiles(homeDir, pluginPersonaDir) {
  const targetDir = personaDir(homeDir)
  fs.mkdirSync(targetDir, { recursive: true })
  const written = []
  for (const [name, fallback] of Object.entries(PERSONA_FILES)) {
    const target = path.join(targetDir, name)
    if (fs.existsSync(target)) continue
    const source = pluginPersonaDir ? path.join(pluginPersonaDir, name) : null
    if (source && fs.existsSync(source)) {
      fs.copyFileSync(source, target)
    } else {
      fs.writeFileSync(target, fallback, 'utf8')
    }
    written.push(name)
  }
  return written
}

function readPersonaFile(homeDir, name, fallback) {
  try {
    return fs.readFileSync(path.join(personaDir(homeDir), name), 'utf8')
  } catch {
    return fallback
  }
}

/** 去掉用户文件的首个 H1 标题，避免 `## 你是谁` 下再出现 `# 身份` 的重复层级。 */
function bodyOf(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines[0]?.startsWith('# ')) lines.shift()
  return lines.join('\n').trim()
}

/** 读取人设三段（缺失用默认；返回 { soul, identity, relationship }）。 */
export function readPersona(homeDir) {
  return {
    soul: readPersonaFile(homeDir, 'SOUL.md', DEFAULT_SOUL),
    identity: readPersonaFile(homeDir, 'IDENTITY.md', DEFAULT_IDENTITY),
    relationship: readPersonaFile(homeDir, 'RELATIONSHIP.md', DEFAULT_RELATIONSHIP),
  }
}

/**
 * 身份块（变量 personal_core_identity）：非参谋长返回 ''。
 * 字节稳定性：身份文件不变则输出不变（无时间戳/动态内容）。
 */
export function buildIdentityBlock(context, config, homeDir, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const persona = readPersona(homeDir)
  return [
    '## 你是谁',
    bodyOf(persona.identity),
    '',
    '## 立场与风格',
    bodyOf(persona.soul),
    '',
    '## 与用户的关系',
    bodyOf(persona.relationship),
  ].join('\n')
}

/**
 * 聚焦块（变量 personal_core_focus）：非参谋长 ''；无激活项目给简短引导；
 * 有则输出激活项目/目标/下一步/状态。
 */
export function buildFocusBlock(context, config, projectStore, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const active = projectStore?.active()
  if (!active) {
    return '## 当前聚焦\n当前没有激活项目；先 assistant_project list，再 assistant_project focus。'
  }
  return [
    '## 当前聚焦',
    `激活项目：${active.title}（${active.path}）`,
    `项目目标：${active.goal || '未设定'}`,
    `下一步：${active.next || '未设定'}`,
    `项目状态：${active.status}`,
  ].join('\n')
}

/**
 * 记忆 boot 块（变量 personal_core_memory）：非参谋长 ''。
 * 会话级缓存：同 sessionId 第二次 assembly 直接命中（boot 不重算，保持会话内字节稳定）。
 */
export function buildMemoryBlock(context, config, memoryStore, projectStore, cache, workingDirectory) {
  if (!isAssistantSession(context, config, workingDirectory)) return ''
  const sessionId = agentSessionId(agentOf(context))
  if (sessionId === null) return ''
  if (cache instanceof Map && cache.has(sessionId)) return cache.get(sessionId)
  const activeProject = projectStore ? projectStore.active() : undefined
  const activeProjectId = activeProject ? activeProject.id : null
  const maxChars = typeof readConfigValue(config?.memory_boot_chars) === 'number' ? readConfigValue(config?.memory_boot_chars) : 2000
  const text = memoryStore ? memoryStore.boot(activeProjectId, maxChars) : ''
  const scopeLabel = activeProject ? `用户级 + ${activeProject.title}` : '用户级'
  const block = text === '' ? '' : `## 已确认记忆（${scopeLabel}）\n${text}`
  if (cache instanceof Map) cache.set(sessionId, block)
  return block
}

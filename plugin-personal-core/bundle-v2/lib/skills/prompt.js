/**
 * P4-1 systemPrompt「专属技能」段。
 *
 * `skillIndexSection(context, config)` 同步返回注入文本（空目录/无 confirmed 时返回 ''，
 * section 随之被宿主丢弃，不污染非指挥官会话）。
 *
 * 纪律：
 * - 只列 confirmed 且 hash 未漂移的技能（pending/rejected 不进 prompt）；
 * - 按最近使用排序，最多 20 条；每条 name + ≤60 字 description（与 Hermes 索引同形）；
 * - 输出确定性排序（无时间戳），技能不变则字节稳定，保护 prompt 前缀缓存。
 * - 非参谋长会话（isAssistantSession=false）一律 ''。
 */
import { dshHome } from '../paths.js'
import { isAssistantSession } from '../assistant-scope.js'
import { SkillStore, INDEX_DESCRIPTION_CHARS, INDEX_RECENT } from './store.js'

export const SKILLS_SECTION_NAME = 'tool:personal-core:skills'
export const SKILLS_SECTION_ORDER = 8990
export const SKILLS_VARIABLE_NAME = 'personal_core_skills'

const USAGE_HINT =
  `使用提示：查看全文用 assistant_skill op=read；脚本用 pwsh/node 手动执行（不会被自动运行）；` +
  `描述 ≤${INDEX_DESCRIPTION_CHARS} 字，正文不进 prompt。`

/**
 * @param {object} context systemPrompt assemble 上下文（取 agent/session 判范围）
 * @param {object} config 插件 Config
 * @param {{homeDir?: string, store?: SkillStore, workingDirectory?: object}} [options]
 * @returns {string} 注入文本；不需要注入时 ''
 */
export function skillIndexSection(context, config, options = {}) {
  const workingDirectory = options.workingDirectory
    ?? (typeof context?.get === 'function' ? context.get('workingDirectory') : undefined)
  if (!isAssistantSession(context, config, workingDirectory)) return ''

  const store = options.store ?? new SkillStore({ homeDir: options.homeDir ?? dshHome() })
  let rows
  try {
    rows = store.indexConfirmed({ limit: INDEX_RECENT })
  } catch {
    // 技能目录不可读（权限/磁盘）时不注入，也不打断 prompt 组装。
    return ''
  }
  if (rows.length === 0) return ''

  const lines = rows.map((row) => `- ${row.name}：${row.description || '（无描述）'}`)
  return [
    '## 专属技能（仅指挥官会话可见）',
    `技能索引（${rows.length} 条，只列已确认；详细正文按需读取）：`,
    ...lines,
    '',
    USAGE_HINT,
  ].join('\n')
}

/**
 * 便捷注册（可选；index.js 也可以自己拆开注册 variable + section）。
 * @returns {Array<Function>} disposer 数组
 */
export function registerSkillSection(ctx, config, options = {}) {
  const disposers = []
  if (typeof ctx?.systemPrompt?.variable !== 'function' || typeof ctx?.systemPrompt?.section !== 'function') {
    return disposers
  }
  const homeDir = options.homeDir ?? dshHome()
  const getWorkingDirectory = () => (typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined)
  disposers.push(ctx.systemPrompt.variable(SKILLS_VARIABLE_NAME, (context) =>
    skillIndexSection(context, config, { homeDir, workingDirectory: getWorkingDirectory() })))
  disposers.push(ctx.systemPrompt.section({
    name: SKILLS_SECTION_NAME,
    order: SKILLS_SECTION_ORDER,
    text: `{{${SKILLS_VARIABLE_NAME}}}`,
  }))
  return disposers
}

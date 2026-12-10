/**
 * P4-1 技能工具（不自行注册，由 index.js 用 ctx.tools.register 挂载）。
 *
 *   createSkillTools(ctx, config) → [assistant_skill, assistant_skill_index]
 *
 * 工具可见性（when: isChiefAgent）与 fs-guard 由 index.js 统一处理；本层只做
 * 参数校验 + 调用 SkillStore。脚本一律不自动执行（P4-2 的 assistant_skill_run 才跑）。
 */
import { dshHome } from '../paths.js'
import { errorMessage } from '../format.js'
import {
  SkillStore,
  MAX_SKILLS,
  MAX_FILE_BYTES,
  MAX_SCRIPTS,
  SCRIPT_EXTENSIONS,
  INDEX_DESCRIPTION_CHARS,
  INDEX_LIMIT,
  MAX_READ_CHARS,
  truncateDescription,
} from './store.js'

const OPS = ['list', 'create', 'update', 'read', 'confirm', 'reject', 'delete']

function statusLabel(status) {
  if (status === 'confirmed') return 'confirmed（已确认，可执行）'
  if (status === 'rejected') return 'rejected（已拒绝，不可执行）'
  return 'pending（待人工确认，确认前不可执行）'
}

function formatList(rows) {
  if (rows.length === 0) return '还没有技能。用 assistant_skill op=create 新建；创建后状态为 pending，需人工 confirm。'
  const lines = rows.map((row) => {
    const usage = row.last_used_at ? `，最近使用 ${row.last_used_at}` : '，尚未使用'
    const scriptCount = Array.isArray(row.scripts) ? row.scripts.length : 0
    return `- [${row.status}] ${row.name}：${row.description || '（无描述）'}（脚本 ${scriptCount} 个${usage}）`
  })
  return [`技能清单（${rows.length} 个，目录上限 ${MAX_SKILLS}）：`, ...lines].join('\n')
}

function formatRead(record) {
  const lines = [
    `技能：${record.name}（${statusLabel(record.status)}）`,
    `目录：${record.dir}`,
    `描述：${record.description || '（无描述）'}`,
    `hash：${record.content_hash ?? '未记录'}${record.changed ? '（与当前文件不一致：确认已失效）' : ''}`,
    `可执行：${record.executable ? 'yes' : 'no'}（脚本不会被自动执行）`,
    `最近使用：${record.last_used_at ?? '从未'}（累计 ${record.use_count} 次）`,
    `脚本：${record.scripts.length === 0 ? '（无）' : record.scripts.map((s) => `${s.filename}（${s.bytes} B）`).join('、')}`,
    '',
    '--- SKILL.md ---',
  ]
  const content = String(record.content ?? '')
  if (content.length > MAX_READ_CHARS) {
    lines.push(content.slice(0, MAX_READ_CHARS))
    lines.push(`…（已截断：全文 ${content.length} 字符，上限 ${MAX_READ_CHARS}）`)
  } else {
    lines.push(content)
  }
  return lines.join('\n')
}

function formatIndex(entries) {
  if (entries.length === 0) return '技能索引为空（还没有任何技能）。'
  const lines = entries.map((entry) => `- [${entry.status}] ${entry.name}：${entry.description || '（无描述）'}`)
  return [
    `技能索引（${entries.length} 条，注入上限 ${INDEX_LIMIT}，描述 ≤${INDEX_DESCRIPTION_CHARS} 字）：`,
    ...lines,
    '',
    '提示：pending/rejected 不会进入 system prompt 的「专属技能」段；确认用 assistant_skill op=confirm。',
  ].join('\n')
}

function requireName(args, op) {
  const name = typeof args?.name === 'string' ? args.name.trim() : ''
  if (name === '') throw new Error(`op=${op} 需要 name 参数`)
  return name
}

/**
 * @param {object} ctx 插件上下文（只用于 logger 透传）
 * @param {object} config 插件 Config（P4-1 暂无技能专用开关）
 * @returns {Array<object>} 工具定义数组（未注册）
 */
export function createSkillTools(ctx, config) {
  const homeDir = dshHome()
  let store = null
  const skills = () => {
    if (!store) store = new SkillStore({ homeDir, logger: ctx?.logger })
    return store
  }

  const assistantSkill = {
    name: 'assistant_skill',
    description:
      '管理指挥官的专属技能（自建小工具的程序性记忆，存 ' +
      '$DSH_HOME/personal-core/skills/<name>/，与其他会话隔离）。' +
      `op：list 列表 / create 新建 / update 修改 / read 读全文 / confirm 人工确认 / reject 拒绝 / delete 移入回收站。` +
      `create 需要 description（一句话，≤200 字）与可选 content（正文 Markdown）、scripts（[{filename, content}]，仅 ${SCRIPT_EXTENSIONS.join('/')}）、tags（逗号分隔）。` +
      '新建/改正文、脚本、描述或标签后状态回落 pending，**首次执行前必须由人执行 confirm**；本工具不执行任何脚本，运行已确认技能的脚本用 assistant_skill_run（需 confirm:true，且脚本必须位于技能目录内）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', enum: OPS, description: '操作类型' },
        name: { type: 'string', description: '技能名（kebab-case，2–41 位小写字母/数字/连字符，且等于目录名）' },
        description: { type: 'string', description: '一句话描述（create 必填；≤200 字，索引里截到 60 字）' },
        content: { type: 'string', description: '技能正文（Markdown，不含 frontmatter；frontmatter 由工具生成）' },
        tags: { type: 'string', description: '标签，逗号分隔（≤12 个）' },
        scripts: {
          type: 'array',
          description: `可选脚本（≤${MAX_SCRIPTS} 个；只允许 ${SCRIPT_EXTENSIONS.join(' / ')}；单文件 ≤${MAX_FILE_BYTES} 字节）`,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              filename: { type: 'string', description: '单段文件名（无目录），例：run.mjs' },
              content: { type: 'string', description: '脚本内容（原样写入，不执行）' },
            },
            required: ['filename', 'content'],
          },
        },
      },
      required: ['op'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute(args) {
      const op = typeof args?.op === 'string' ? args.op : ''
      if (!OPS.includes(op)) throw new Error(`op 非法：${op}（允许 ${OPS.join('|')}）`)
      try {
        if (op === 'list') {
          return formatList(skills().list())
        }
        const name = requireName(args, op)
        if (op === 'create') {
          const record = skills().create({
            name,
            description: args?.description,
            content: args?.content,
            tags: args?.tags,
            scripts: args?.scripts,
          })
          return [
            `已创建技能 ${record.name}（状态 ${statusLabel(record.status)}）。`,
            `目录：${record.dir}`,
            `确认：assistant_skill op=confirm name=${record.name}（首次执行前必须由人确认）`,
            record.scripts.length > 0 ? `脚本 ${record.scripts.length} 个已写入 scripts/；本工具不执行脚本。` : null,
          ].filter(Boolean).join('\n')
        }
        if (op === 'update') {
          const record = skills().update({
            name,
            description: args?.description,
            content: args?.content,
            tags: args?.tags,
            scripts: args?.scripts,
          })
          return [
            `已更新技能 ${record.name}（状态 ${statusLabel(record.status)}）。`,
            record.trust_reset
              ? '正文/脚本/描述/标签已变更 → 信任回落 pending：首次执行前须重新 confirm。'
              : '内容未变更 → 原状态保留。',
          ].join('\n')
        }
        if (op === 'read') {
          return formatRead(skills().read(name))
        }
        if (op === 'confirm') {
          const record = skills().confirm(name)
          return [
            `已确认技能 ${record.name}（${record.status}，可执行）。`,
            '确认只表示「信任这份内容」，不会自动执行脚本；执行前仍建议先 op=read 核对。',
          ].join('\n')
        }
        if (op === 'reject') {
          const record = skills().reject(name)
          return `已拒绝技能 ${record.name}（${record.status}）：不会进入 prompt 索引，也不会被当作可信脚本。`
        }
        if (op === 'delete') {
          const result = skills().delete(name)
          return `已把技能 ${result.name} 移入回收站（不真删）：${result.trashed_to}`
        }
        return ''
      } catch (error) {
        throw new Error(errorMessage(error))
      }
    },
  }

  const assistantSkillIndex = {
    name: 'assistant_skill_index',
    description:
      `返回专属技能索引（name + ≤${INDEX_DESCRIPTION_CHARS} 字 description + status），供会话/管理区快速盘点；` +
      `上限 ${INDEX_LIMIT} 条。只看 confirmed 的 prompt 注入版由 system prompt「专属技能」段承载。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
      required: [],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text: String(text) }],
    },
    async execute() {
      try {
        return formatIndex(skills().index())
      } catch (error) {
        throw new Error(errorMessage(error))
      }
    },
  }

  return [assistantSkill, assistantSkillIndex]
}

export { truncateDescription }

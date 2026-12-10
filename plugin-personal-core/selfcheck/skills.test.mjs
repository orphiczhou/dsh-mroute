/**
 * P4-1 专属技能自检：存储 / 信任状态机 / 索引与 prompt 注入 / 工具面。
 *
 * 覆盖任务书要求的 ≥12 例：名称非法、路径穿越、frontmatter 解析、pending 不可执行、
 * confirm/reject、索引上限、原子写无 tmp 残留、trash、超大文件、脚本扩展名白名单、
 * delete 后 list、prompt 空/非空、update 回落 pending、工具接口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SkillStore,
  SkillError,
  parseFrontmatter,
  formatFrontmatter,
  truncateDescription,
  assertScriptFilename,
  MAX_SKILLS,
  MAX_FILE_BYTES,
  INDEX_DESCRIPTION_CHARS,
  skillsRoot,
  skillsTrashRoot,
} from '../lib/skills/store.js'
import { skillIndexSection } from '../lib/skills/prompt.js'
import { createSkillTools } from '../lib/skills/tools.js'

const homes = []
function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-skills-'))
  homes.push(home)
  return home
}

const ctxFor = (cwd, id = 'sess-1') => ({ agent: { session: { header: { cwd, id } } } })
const configFor = (workspace) => ({ assistant_workspace: workspace, identity_scope: 'assistant' })
const codeIs = (code) => (error) => error instanceof SkillError && error.code === code

function dirEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

test.after(() => {
  for (const home of homes) fs.rmSync(home, { recursive: true, force: true })
})

test('skills: 名称校验（非法名一律拒绝，合法名可创建）', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  const invalid = ['A', 'abC', 'a_b', 'a', '', '-ab', 'a'.repeat(42), 'a b', 'a/b', '..', 'é', null]
  for (const name of invalid) {
    assert.throws(() => store.create({ name, description: 'x' }), codeIs('E_SKILL_NAME'), `应拒绝名称 ${JSON.stringify(name)}`)
  }
  assert.equal(store.list().length, 0, '非法名不落盘')
  const ok = store.create({ name: 'ab', description: '最短合法名' })
  assert.equal(ok.name, 'ab')
  assert.equal(ok.status, 'pending')
})

test('skills: 路径穿越防护（技能名 / 脚本名 / 目录解析）', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  assert.throws(() => store.create({ name: '../evil', description: 'x' }), codeIs('E_SKILL_NAME'))
  assert.throws(() => store.get('../../etc'), codeIs('E_SKILL_NAME'))
  assert.throws(() => store.delete('../x'), codeIs('E_SKILL_NAME'))

  for (const filename of ['../evil.mjs', 'sub/run.mjs', '..\\evil.mjs', 'C:\\evil.mjs']) {
    assert.throws(
      () => store.create({ name: 'path-check', description: 'x', scripts: [{ filename, content: 'x' }] }),
      (error) => error instanceof SkillError && (error.code === 'E_SKILL_PATH' || error.code === 'E_SKILL_SCRIPT_NAME'),
      `应拒绝脚本名 ${filename}`,
    )
  }
  assert.equal(store.list().length, 0, '失败创建已回滚，无残留技能目录')
  assert.equal(fs.existsSync(path.join(skillsRoot(home), 'path-check')), false)
  const outside = path.join(home, 'personal-core', 'skills-escape.mjs')
  assert.equal(fs.existsSync(outside), false)
})

test('skills: frontmatter 解析 / 回写 / 损坏容忍', () => {
  const parsed = parseFrontmatter(formatFrontmatter({
    name: 'demo-skill',
    description: '一句话描述',
    version: '3',
    created: '2026-12-09T00:00:00.000Z',
    updated: '2026-12-09T01:00:00.000Z',
    tags: ['a', 'b'],
  }) + '\n\n# 正文\n步骤 1')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.meta.name, 'demo-skill')
  assert.equal(parsed.meta.description, '一句话描述')
  assert.equal(parsed.meta.version, '3')
  assert.deepEqual(parsed.meta.tags, ['a', 'b'])
  assert.match(parsed.body, /^# 正文/)
  assert.equal(parseFrontmatter('# 没有 frontmatter').ok, false)
  assert.equal(parseFrontmatter('---\nname: x\n').ok, false, '缺结束分隔行')
})

test('skills: create 后 pending，read 视为使用但不可执行（D4）', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  store.create({ name: 'pending-one', description: '待确认', content: '# 正文' })
  const read = store.read('pending-one')
  assert.equal(read.status, 'pending')
  assert.equal(read.executable, false, 'pending 不得标记为可执行')
  assert.equal(read.use_count, 1, 'read 记录一次使用')
  assert.ok(read.last_used_at)
  assert.match(read.content, /name: pending-one/)
})

test('skills: confirm 后 confirmed 且 executable；reject 撤销信任', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  store.create({ name: 'trust-flow', description: '信任流程' })
  const confirmed = store.confirm('trust-flow')
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.executable, true)
  assert.ok(confirmed.confirmed_at)

  const rejected = store.reject('trust-flow')
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.executable, false)
  assert.equal(rejected.confirmed_at, null)
})

test('skills: 外部改写 SKILL.md → hash 漂移，确认失效且不能再 confirm', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  const created = store.create({ name: 'drift-check', description: '漂移检查' })
  store.confirm('drift-check')
  fs.appendFileSync(path.join(created.dir, 'SKILL.md'), '\n外部追加\n', 'utf8')

  const after = store.get('drift-check')
  assert.equal(after.changed, true)
  assert.equal(after.executable, false, 'hash 不匹配即失去可执行语义')
  assert.throws(() => store.confirm('drift-check'), codeIs('E_SKILL_CHANGED'))

  const updated = store.update({ name: 'drift-check', content: '# 重新写回的正文' })
  assert.equal(updated.status, 'pending', '写回正文后回到 pending')
  assert.equal(store.confirm('drift-check').executable, true)
})

test('skills: update 正文/脚本/描述/标签任一改动回落 pending（confirmed 记 reverted_from）', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  store.create({ name: 'update-rules', description: '更新规则', content: '# v1' })
  store.confirm('update-rules')

  const bodyChange = store.update({ name: 'update-rules', content: '# v2' })
  assert.equal(bodyChange.status, 'pending')
  assert.equal(bodyChange.trust_reset, true)
  assert.equal(bodyChange.meta.version, '2')
  store.confirm('update-rules')

  const descChange = store.update({ name: 'update-rules', description: '新描述' })
  assert.equal(descChange.status, 'pending', '描述也进 prompt 注入面，改描述即回落')
  assert.equal(descChange.trust_reset, true)
  const descState = JSON.parse(fs.readFileSync(path.join(descChange.dir, 'STATE.json'), 'utf8'))
  assert.equal(descState.reverted_from, 'confirmed')
  assert.ok(descState.reverted_at, '记录回落时间')
  store.confirm('update-rules')

  const tagsChange = store.update({ name: 'update-rules', tags: 'a,b' })
  assert.equal(tagsChange.status, 'pending', '标签变更同样回落')
  assert.equal(tagsChange.trust_reset, true)

  const scriptChange = store.update({ name: 'update-rules', scripts: [{ filename: 'run.mjs', content: 'console.log(1)' }] })
  assert.equal(scriptChange.status, 'pending', '改脚本等于改可执行内容')
  assert.equal(scriptChange.scripts.length, 1)
})

test('skills: 目录数上限 200（第 201 个拒绝）与索引上限', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  for (let i = 0; i < MAX_SKILLS; i += 1) {
    store.create({ name: `s-${i}`, description: `技能 ${i}` })
  }
  assert.equal(store.list().length, MAX_SKILLS)
  assert.equal(store.index().length, MAX_SKILLS, '索引上限 200')
  assert.throws(() => store.create({ name: 's-over', description: 'x' }), codeIs('E_SKILL_LIMIT'))
})

test('skills: 原子写无 tmp 残留（create/confirm/read/update 全链路）', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  const created = store.create({ name: 'atomic-one', description: '原子写', scripts: [{ filename: 'a.mjs', content: 'x' }] })
  store.confirm('atomic-one')
  store.read('atomic-one')
  store.update({ name: 'atomic-one', description: '改描述' })

  const walk = (dir) => {
    for (const entry of dirEntries(dir)) {
      assert.equal(entry.name.includes('.tmp-'), false, `残留临时文件：${path.join(dir, entry.name)}`)
      if (entry.isDirectory()) walk(path.join(dir, entry.name))
    }
  }
  walk(skillsRoot(home))
  walk(skillsTrashRoot(home))
  assert.ok(fs.existsSync(path.join(created.dir, 'STATE.json')))
})

test('skills: delete 移入 skills-trash（不真删），list 不再包含', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  const created = store.create({ name: 'to-trash', description: '回收站' })
  const result = store.delete('to-trash')

  assert.equal(store.list().length, 0, 'delete 后 list 不含')
  assert.equal(fs.existsSync(created.dir), false, '原目录已移走')
  assert.ok(result.trashed_to.startsWith(skillsTrashRoot(home)))
  assert.ok(fs.existsSync(path.join(result.trashed_to, 'SKILL.md')), '回收站保留完整内容')
  assert.equal(dirEntries(skillsTrashRoot(home)).length, 1)
  assert.throws(() => store.get('to-trash'), codeIs('E_SKILL_NOT_FOUND'))
})

test('skills: 超大文件拒绝（脚本与 SKILL.md 单文件 >256KB）', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  assert.throws(
    () => store.create({
      name: 'too-big-script',
      description: 'x',
      scripts: [{ filename: 'big.mjs', content: 'x'.repeat(MAX_FILE_BYTES + 1) }],
    }),
    codeIs('E_SKILL_FILE_SIZE'),
  )
  assert.equal(store.list().length, 0, '失败后目录被回滚')

  assert.throws(
    () => store.create({ name: 'too-big-md', description: 'x', content: 'y'.repeat(MAX_FILE_BYTES + 1) }),
    codeIs('E_SKILL_FILE_SIZE'),
  )
  assert.equal(store.list().length, 0)
})

test('skills: scripts 扩展名白名单（.js/.mjs/.ps1/.py/.md 允许，其余拒绝）', () => {
  const store = new SkillStore({ homeDir: tempHome() })
  const allowed = ['run.js', 'run.mjs', 'run.ps1', 'run.py', 'notes.md']
  allowed.forEach((filename, index) => {
    const created = store.create({
      name: `ext-${index}`,
      description: `扩展名 ${filename}`,
      scripts: [{ filename, content: '// x' }],
    })
    assert.equal(created.scripts[0].filename, filename)
  })
  for (const filename of ['run.exe', 'run.sh', 'run.cmd', 'run', '.env', 'run.mjs.bak']) {
    assert.throws(
      () => store.create({ name: 'ext-bad', description: 'x', scripts: [{ filename, content: 'x' }] }),
      codeIs('E_SKILL_EXT'),
      `应拒绝 ${filename}`,
    )
  }
  assert.throws(() => assertScriptFilename('-evil.mjs'), codeIs('E_SKILL_SCRIPT_NAME'))
})

test('skills: prompt section 空目录不注入 / pending 不注入 / confirmed 注入并截断描述', () => {
  const home = tempHome()
  const store = new SkillStore({ homeDir: home })
  const context = ctxFor(home)
  const config = configFor(home)

  assert.equal(skillIndexSection(context, config, { homeDir: home }), '', '空目录 → 空串（不注入）')

  store.create({ name: 'prompt-pending', description: '只有 pending' })
  assert.equal(skillIndexSection(context, config, { homeDir: home }), '', 'pending 不进 prompt')

  const longDescription = '这是一个特别长的技能描述'.repeat(10)
  store.create({ name: 'prompt-confirmed', description: longDescription })
  store.confirm('prompt-confirmed')
  const section = skillIndexSection(context, config, { homeDir: home })
  assert.match(section, /## 专属技能/)
  assert.match(section, /prompt-confirmed/)
  assert.doesNotMatch(section, /prompt-pending/, 'pending 不出现')
  const truncated = truncateDescription(longDescription)
  assert.equal(truncated.length, INDEX_DESCRIPTION_CHARS, '截断后总长 ≤60')
  assert.ok(section.includes(truncated), '注入用截断描述')
  assert.match(section, /assistant_skill op=read/)

  // 非参谋长会话（cwd 不在参谋长工作区）不注入。
  assert.equal(skillIndexSection(ctxFor(path.join(home, 'other')), config, { homeDir: home }), '')
  assert.equal(store.get('prompt-confirmed').executable, true)
})

test('skills: 工具接口（create/list/read/confirm/index/delete 输出与错误）', async () => {
  const home = tempHome()
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const ctx = { logger: { warn() {} } }
    const tools = createSkillTools(ctx, {})
    assert.deepEqual(tools.map((tool) => tool.name), ['assistant_skill', 'assistant_skill_index'])
    const [skillTool, indexTool] = tools
    assert.deepEqual(skillTool.parameters.required, ['op'])
    assert.equal(skillTool.parameters.properties.op.type, 'string', 'op 为单一 type')

    const created = await skillTool.execute({
      op: 'create',
      name: 'tool-made',
      description: '工具创建的技能',
      content: '# 正文',
      scripts: [{ filename: 'run.mjs', content: 'console.log(1)' }],
    })
    assert.match(created, /已创建技能 tool-made/)
    assert.match(created, /op=confirm/)

    const listing = await skillTool.execute({ op: 'list' })
    assert.match(listing, /\[pending\] tool-made/)

    const read = await skillTool.execute({ op: 'read', name: 'tool-made' })
    assert.match(read, /可执行：no/)
    assert.match(read, /name: tool-made/)

    const confirmed = await skillTool.execute({ op: 'confirm', name: 'tool-made' })
    assert.match(confirmed, /已确认技能 tool-made/)

    const index = await indexTool.execute({})
    assert.match(index, /\[confirmed\] tool-made/)

    const deleted = await skillTool.execute({ op: 'delete', name: 'tool-made' })
    assert.match(deleted, /回收站/)
    assert.match(await indexTool.execute({}), /技能索引为空/)
    await assert.rejects(() => skillTool.execute({ op: 'nope' }), /op 非法/)
    await assert.rejects(() => skillTool.execute({ op: 'read' }), /需要 name/)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  }
})

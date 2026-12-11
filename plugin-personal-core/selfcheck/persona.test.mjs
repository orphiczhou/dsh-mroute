import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensurePersonaFiles, setPersonaReadonly, readPersona, buildIdentityBlock, buildFocusBlock, buildMemoryBlock, buildOperatingBlock } from '../lib/persona.js'
import { createBriefTool } from '../lib/tools/brief.js'
import { ProjectStore } from '../lib/projects.js'
import { MemoryStore } from '../lib/memory.js'
import { personaDir } from '../lib/paths.js'

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-'))
}

const CONFIG = {
  assistant_workspace: 'D:\\DSH助理',
  identity_scope: 'assistant',
  memory_boot_chars: 2000,
}

/** 构造 assemble context 形状：{ agent: { session: { header: { id, cwd } } } }。 */
function contextWithCwd(cwd) {
  return { agent: { session: { header: { id: 'sess-1', cwd } } } }
}

test('persona: 默认文件生成 + 幂等不覆盖', () => {
  const home = tempHome()
  const written = ensurePersonaFiles(home, null)
  assert.deepEqual([...written].sort(), ['IDENTITY.md', 'RELATIONSHIP.md', 'SOUL.md'])
  // P4-F：默认写盘后设只读（对齐 OpenClaw chmod 444）；测试改写前先解锁，断言不变。
  setPersonaReadonly(home, false)
  // 用户改写后再次 ensure 不覆盖
  fs.writeFileSync(path.join(personaDir(home), 'SOUL.md'), '用户自定义灵魂', 'utf8')
  ensurePersonaFiles(home, null)
  assert.equal(fs.readFileSync(path.join(personaDir(home), 'SOUL.md'), 'utf8'), '用户自定义灵魂')
})

test('persona: readPersona 缺文件回落默认', () => {
  const home = tempHome()
  const persona = readPersona(home)
  assert.ok(persona.soul.length > 0)
  assert.ok(persona.identity.includes('参谋长'))
})

test('persona: 非参谋长会话返回空串', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const other = contextWithCwd('D:\\别的目录')
  const projects = new ProjectStore(home)
  const memory = new MemoryStore(home)
  assert.equal(buildIdentityBlock(other, CONFIG, home), '')
  assert.equal(buildFocusBlock(other, CONFIG, projects), '')
  assert.equal(buildMemoryBlock(other, CONFIG, memory, projects, new Map()), '')
  assert.equal(buildOperatingBlock(other, CONFIG, home), '')
})

test('persona: OPERATING.md 工作规则块（参谋长会话注入，含 M0 移植内容）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  fs.writeFileSync(
    path.join(personaDir(home), 'OPERATING.md'),
    '# OPERATING\n\n## 记忆纪律\n- 写下来，不要「心里记着」。\n',
    'utf8',
  )
  const block = buildOperatingBlock(contextWithCwd('D:\\DSH助理'), CONFIG, home)
  assert.match(block, /^## 工作规则/)
  assert.match(block, /写下来/)
})

test('persona: 参谋长身份块包含三段（大小写无关路径匹配）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const block = buildIdentityBlock(contextWithCwd('d:\\dsh助理'), CONFIG, home)
  assert.ok(block.includes('## 你是谁'))
  assert.ok(block.includes('## 立场与风格'))
  assert.ok(block.includes('## 与用户的关系'))
  assert.ok(block.includes('参谋长'))
  assert.ok(!block.includes('\n# 身份'), '不应重复 H1 标题')
  assert.ok(!block.includes('\n# 灵魂'), '不应重复 H1 标题')
})

test('persona: identity_scope=all 时所有会话注入', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const block = buildIdentityBlock(contextWithCwd('D:\\任意'), { ...CONFIG, identity_scope: 'all' }, home)
  assert.ok(block.includes('## 你是谁'))
})

test('persona: focus 块无/有激活项目', () => {
  const home = tempHome()
  const projects = new ProjectStore(home)
  const ctxAssistant = contextWithCwd(CONFIG.assistant_workspace)
  const noActive = buildFocusBlock(ctxAssistant, CONFIG, projects)
  assert.ok(noActive.includes('没有激活项目'))
  const dir = path.join(home, 'p')
  fs.mkdirSync(dir, { recursive: true })
  projects.add({ path: dir, goal: '完成P0', next: '写selfcheck' })
  const withActive = buildFocusBlock(ctxAssistant, CONFIG, projects)
  assert.ok(withActive.includes('## 当前聚焦'))
  assert.ok(withActive.includes('完成P0'))
  assert.ok(withActive.includes('写selfcheck'))
})

test('persona: 记忆块含 verified 记忆且会话内缓存命中', () => {
  const home = tempHome()
  const projects = new ProjectStore(home)
  const memory = new MemoryStore(home)
  memory.remember({ text: '重要事实：用户讨厌重复确认', scope: 'user', kind: 'fact', confirm: true })
  const cache = new Map()
  const ctxAssistant = contextWithCwd(CONFIG.assistant_workspace)
  const block1 = buildMemoryBlock(ctxAssistant, CONFIG, memory, projects, cache)
  assert.ok(block1.includes('## 已确认记忆'))
  assert.ok(block1.includes('用户讨厌重复确认'))
  assert.equal(cache.size, 1)
  const block2 = buildMemoryBlock(ctxAssistant, CONFIG, memory, projects, cache)
  assert.equal(block1, block2, '缓存命中返回同值')
})

test('persona: workingDirectory 投影优先于 header.cwd（subagent 真实 cwd）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  // subagent 的 header.cwd 可能是父会话目录；有效目录由 workingDirectory 投影给出。
  const headerParent = contextWithCwd('D:\\Codes\\DSH小插件')
  const projectAssistant = { get: () => 'd:\\dsh助理' }
  assert.ok(buildIdentityBlock(headerParent, CONFIG, home, projectAssistant).includes('## 你是谁'))
  const projectOther = { get: () => 'D:\\Codes\\DSH小插件' }
  assert.equal(buildIdentityBlock(headerParent, CONFIG, home, projectOther), '')
  // 投影服务异常时回退 header（header 恰为参谋长工作区仍注入）。
  const throwing = { get() { throw new Error('projection unavailable') } }
  const headerAssistant = contextWithCwd(CONFIG.assistant_workspace)
  assert.ok(buildIdentityBlock(headerAssistant, CONFIG, home, throwing).includes('## 你是谁'))
})

test('persona: header 缺 cwd/id 时返回空（同步，不抛）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const projects = new ProjectStore(home)
  const memory = new MemoryStore(home)
  const noCwd = { agent: { session: { header: { id: 's' } } } }
  assert.equal(buildIdentityBlock(noCwd, CONFIG, home), '')
  const noId = contextWithCwd(CONFIG.assistant_workspace)
  noId.agent.session.header.id = undefined
  assert.equal(buildMemoryBlock(noId, CONFIG, memory, projects, new Map()), '')
})

test('persona: assistant_brief 人设行（正常 / 已改动 N 处）', async () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const brief = createBriefTool({
    config: CONFIG,
    projects: new ProjectStore(home),
    memory: new MemoryStore(home),
    homeDir: home,
  })
  const normal = await brief.execute({})
  assert.match(normal, /人设文件：正常/)

  setPersonaReadonly(home, false)
  fs.writeFileSync(path.join(personaDir(home), 'SOUL.md'), '用户改写后的灵魂', 'utf8')
  const drifted = await brief.execute({})
  assert.match(drifted, /人设文件：已改动（1 处）/)
})

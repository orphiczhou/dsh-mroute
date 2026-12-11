import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore, tokenize, dailyLogFile, memoryIndexFile } from '../lib/memory.js'
import { memoryFile } from '../lib/paths.js'
import { createRememberTool } from '../lib/tools/memory.js'

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-'))
}

test('memory: remember 候选/确认 + 同文去重', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const r1 = store.remember({ text: '用户偏好中文回复', scope: 'user', kind: 'preference', confirm: false })
  assert.equal(r1.entry.status, 'candidate')
  assert.equal(r1.duplicate, false)
  const r2 = store.remember({ text: '用户偏好中文回复', scope: 'user', kind: 'preference', confirm: true })
  assert.equal(r2.duplicate, true, '同 scope+text 去重')
  const r3 = store.remember({ text: '用户偏好中文回复', scope: 'project', projectId: 'p_1', kind: 'preference', confirm: true })
  assert.equal(r3.duplicate, false, '不同 scope 不算重复')
  assert.equal(store.all().length, 2)
})

test('memory: scope/kind 校验', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  assert.throws(() => store.remember({ text: 'x', scope: 'global' }), /scope 非法/)
  assert.throws(() => store.remember({ text: 'x', kind: 'vibe' }), /kind 非法/)
  assert.throws(() => store.remember({ text: 'x', scope: 'project' }), /项目级记忆必须/)
})

test('memory: 持久化追加 + 重新加载 + 坏行跳过', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: 'a fact', scope: 'user', kind: 'fact', confirm: true })
  store.remember({ text: 'b fact', scope: 'user', kind: 'fact', confirm: true })
  fs.appendFileSync(memoryFile(home), 'not json\n', 'utf8')
  const reloaded = new MemoryStore(home)
  assert.equal(reloaded.all().length, 2)
  assert.equal(reloaded.badLines, 1)
  assert.equal(reloaded.stats().bad_lines, 1)
})

test('memory: tokenize 中文 bigram 与 ASCII 词', () => {
  const tokens = tokenize('部署 DeepSeek 到 服务器')
  assert.ok(tokens.has('deepseek'))
  assert.ok(tokens.has('服务'), '中文连续段取 bigram')
  assert.ok(tokens.has('务器'))
  const tokens2 = tokenize('多渠道额度整合')
  assert.ok(tokens2.has('多渠'))
  assert.ok(tokens2.has('渠道'))
  assert.ok(tokens2.has('道额'))
  assert.ok(!tokens2.has('整合整合'))
})

test('memory: recall 中文命中 + scope 过滤 + limit', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: '用户在搞多渠道额度整合', scope: 'user', kind: 'fact', confirm: true })
  store.remember({ text: '项目甲要接入飞书', scope: 'project', projectId: 'p_1', kind: 'fact', confirm: true })
  const hit = store.recall('额度整合', { scope: 'all', limit: 5 })
  assert.equal(hit.length, 1)
  assert.equal(hit[0].entry.text, '用户在搞多渠道额度整合')
  const projectOnly = store.recall('飞书', { scope: 'project', projectId: 'p_1', limit: 5 })
  assert.equal(projectOnly.length, 1)
  const wrongProject = store.recall('飞书', { scope: 'project', projectId: 'p_2', limit: 5 })
  assert.equal(wrongProject.length, 0)
})

test('memory: recall 英文词命中 + 无命中', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: 'prefer node 24 for all builds', scope: 'user', kind: 'preference', confirm: true })
  const hit = store.recall('node build', { scope: 'all', limit: 5 })
  assert.ok(hit.length >= 1)
  const miss = store.recall('kubernetes', { scope: 'all', limit: 5 })
  assert.equal(miss.length, 0)
})

test('memory: boot 只收 verified 且按 scope 过滤 + 截断', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: '确认过的事实', scope: 'user', kind: 'fact', confirm: true })
  store.remember({ text: '候选推断不应出现在 boot', scope: 'user', kind: 'fact', confirm: false })
  store.remember({ text: '别的项目的事', scope: 'project', projectId: 'p_9', kind: 'fact', confirm: true })
  const bootText = store.boot(null, 2000)
  assert.ok(bootText.includes('确认过的事实'))
  assert.ok(!bootText.includes('候选推断'))
  assert.ok(!bootText.includes('别的项目'))
  const truncated = store.boot(null, 5)
  assert.ok(truncated.length <= 6 && truncated.endsWith('…'))
  const empty = new MemoryStore(tempHome()).boot(null, 100)
  assert.equal(empty, '')
})

test('memory: boot pinned 条目优先于 updated_at', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const normal = store.remember({ text: '普通事实', scope: 'user', kind: 'fact', confirm: true }).entry
  store.writeAll([
    { ...normal, updated_at: '2026-12-11T09:00:00.000Z' },
    {
      id: 'm0-pinned',
      scope: 'user',
      kind: 'fact',
      text: '置顶记忆',
      status: 'verified',
      pinned: true,
      created_at: '2020-01-01T00:00:00.000Z',
      updated_at: '2020-01-01T00:00:00.000Z',
    },
  ])
  const bootText = new MemoryStore(home).boot(null, 2000)
  assert.ok(bootText.indexOf('置顶记忆') >= 0)
  assert.ok(bootText.indexOf('置顶记忆') < bootText.indexOf('普通事实'))
})

test('memory: P7.8 持久倒排索引随写入失效重建', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: '索引测试：额度整合', scope: 'user', kind: 'fact', confirm: true })
  assert.equal(store.recall('额度整合', { scope: 'all', limit: 5 }).length, 1)
  const file = memoryIndexFile(home)
  assert.ok(fs.existsSync(file))
  const first = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(first.count, 1)
  assert.ok(first.digest.length >= 16)
  store.remember({ text: '索引测试：飞书机器人', scope: 'user', kind: 'fact', confirm: true })
  assert.equal(store.recall('飞书', { scope: 'all', limit: 5 }).length, 1)
  const second = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(second.count, 2)
  assert.notEqual(second.digest, first.digest)
})

test('memory: stats 汇总', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: 'u1', scope: 'user', kind: 'fact', confirm: true })
  store.remember({ text: 'p1', scope: 'project', projectId: 'p_1', kind: 'fact', confirm: false })
  const s = store.stats()
  assert.equal(s.total, 2)
  assert.equal(s.verified, 1)
  assert.equal(s.candidate, 1)
  assert.equal(s.user, 1)
  assert.equal(s.project, 1)
})

test('memory: assistant_remember 成功后写当日 daily 日志（P4-F 接线）', async () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const tool = createRememberTool({
    config: {},
    projects: {},
    memory: store,
    ctx: { logger: { debug() {} } },
  })
  const text = '每日日志接线测试事实'
  const output = await tool.execute({ text, kind: 'fact', confirm: true })
  assert.match(output, /已记忆/)

  const daily = fs.readFileSync(dailyLogFile(home), 'utf8')
  assert.match(daily, new RegExp(text))
  assert.match(daily, /\[fact\]/, 'daily 行带 kind')
})

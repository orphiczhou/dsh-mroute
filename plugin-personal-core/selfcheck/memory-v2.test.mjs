/**
 * P4-F v2 自测：向量化近似检索 / 每日日志 / 日记升级 / 容量淘汰归档 /
 * 人格只读 + hash 校验 + 漂移 diff。
 *
 * 只读既有 memory.test.mjs / persona.test.mjs 的兼容基线，不替代它们；
 * 本文件全部在 os.tmpdir() 的临时 DSH_HOME 内跑，不触真实数据。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  MemoryStore,
  archiveFile,
  dailyDir,
  dailyLogFile,
  hashVector,
  cosine,
  hybridScore,
  keywordScore,
  tokenize,
  charNGrams,
  charSetOf,
  retentionScore,
  VECTOR_DIM,
  DAILY_MAX_BYTES,
} from '../lib/memory.js'
import {
  ensurePersonaFiles,
  personaHash,
  verifyPersona,
  personaDiff,
  setPersonaReadonly,
  writePersonaHash,
  personaHashFile,
  PERSONA_FILES,
} from '../lib/persona.js'
import { memoryFile, personaDir } from '../lib/paths.js'

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-v2-'))
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/** 本地日期键（与 dailyLog 同口径，避免 UTC 跨日错位）。 */
function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/* ────────────────────────── 向量 / 混合分 ────────────────────────── */

test('v2: 向量维度与同文本余弦恒等', () => {
  const a = hashVector('部署策略：每周两次')
  const b = hashVector('部署策略：每周两次')
  assert.equal(a.length, VECTOR_DIM)
  assert.ok(Math.abs(cosine(a, b) - 1) < 1e-9)
  assert.ok(cosine(a, hashVector('完全无关的另一段内容')) < 0.3)
  // 空白/标点归一后等价
  assert.ok(Math.abs(cosine(a, hashVector('部署策略 每周两次!!')) - 1) < 1e-9)
})

test('v2: 混合分 = 0.7 向量 + 0.3 关键词，且 clamp 到 [0,1]', () => {
  assert.equal(hybridScore(1, 0), 0.7)
  assert.equal(hybridScore(0, 1), 0.3)
  assert.equal(hybridScore(1, 1), 1)
  assert.equal(hybridScore(2, -1), 0.7, '越界输入按 0/1 截断')
  assert.equal(hybridScore(Number.NaN, 0), 0)
  assert.equal(keywordScore(tokenize('飞书'), tokenize('飞书')), 1)
  assert.ok(keywordScore(tokenize('飞书 接入'), tokenize('接入飞书')) > 0.8)
  assert.equal(keywordScore(tokenize('飞书'), tokenize('完全无关')), 0)
})

test('v2: 字符 3-gram（中文/短串）与阈值常量', () => {
  assert.deepEqual(charNGrams('abcd'), ['abc', 'bcd'])
  assert.deepEqual(charNGrams('ab'), ['ab'])
  assert.deepEqual(charNGrams('  '), [])
  assert.equal(charSetOf('飞书').size, 2)
  assert.equal(DAILY_MAX_BYTES, 64 * 1024)
})

test('v2: 向量通道召回——纯关键词召回不到的同义句也能命中，且排序更合理', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const a = store.remember({ text: 'deploying twice a day', confirm: true }).entry
  const b = store.remember({ text: 'deployment requires approval', confirm: true }).entry

  const hybrid = store.recall('deploying')
  assert.deepEqual(hybrid.map((r) => r.entry.id).slice(0, 2), [a.id, b.id], '同义句排第二但不缺席')
  assert.equal(hybrid[0].why.mode, 'hybrid')
  assert.ok(hybrid[1].score > 0)
  assert.ok(hybrid[0].score > hybrid[1].score)
  assert.ok(hybrid[1].why.mode === 'vector' || hybrid[1].why.mode === 'hybrid')

  // 对照：mode='keyword' 退回旧行为，deployment 不含 deploying 词 → 不召回
  const legacy = store.recall('deploying', { mode: 'keyword' })
  assert.deepEqual(legacy.map((r) => r.entry.id), [a.id])
  assert.equal(legacy[0].why.mode, 'keyword')
})

test('v2: 项目过滤（scope=project + projectId）与 why 形状', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: 'cache 用 redis 集群', scope: 'user', confirm: true })
  const p1 = store.remember({ text: 'cache 用本地 lru', scope: 'project', projectId: 'p_1', confirm: true }).entry
  store.remember({ text: 'cache 用文件缓存', scope: 'project', projectId: 'p_2', confirm: true })

  const onlyP1 = store.recall('cache', { scope: 'project', projectId: 'p_1' })
  assert.equal(onlyP1.length, 1)
  assert.equal(onlyP1[0].entry.id, p1.id)
  assert.equal(typeof onlyP1[0].score, 'number')
  for (const key of ['mode', 'vector', 'keyword', 'hybrid', 'status_weight', 'decay']) {
    assert.ok(key in onlyP1[0].why, `why 缺 ${key}`)
  }
  assert.ok(store.recall('cache', { scope: 'all' }).length >= 3)
  assert.ok(store.recall('cache', { scope: 'user' }).every((r) => r.entry.scope === 'user'))
})

test('v2: 中文查询命中与「零共享字符」不误召回', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  store.remember({ text: '项目甲要接入飞书', scope: 'project', projectId: 'p_a', confirm: true })
  store.remember({ text: '项目乙要接入飞书', scope: 'project', projectId: 'p_b', confirm: true })
  store.remember({ text: '部署窗口在周五晚', confirm: true })

  assert.equal(store.recall('飞书', { scope: 'project' }).length, 2)
  assert.equal(store.recall('额度').length, 0)
  const plans = store.recall('飞书接入')
  assert.ok(plans.length >= 2)
  assert.ok(plans.every((r) => r.entry.text.includes('飞书')))
})

/* ────────────────────────── 每日日志 / 升级 ────────────────────────── */

test('v2: dailyLog 追加到 memory/daily/YYYY-MM-DD.md（同日多条 + 单行化）', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const day = '2026-12-09'
  const r1 = store.dailyLog(day, { text: '第一条\n带换行', kind: 'preference' })
  const r2 = store.dailyLog(day, { text: '第二条', kind: 'bogus' })
  assert.equal(r1.written, true)
  assert.equal(r2.written, true)
  assert.equal(r1.file, dailyLogFile(home, day))
  assert.ok(r1.file.startsWith(dailyDir(home)))
  const lines = readLines(r1.file)
  assert.equal(lines[0], '# 2026-12-09 每日日志')
  assert.match(lines[1], /^- \d{2}:\d{2} \[preference\] 第一条 带换行$/)
  assert.match(lines[2], /^- \d{2}:\d{2} \[fact\] 第二条$/, '非法 kind 回落 fact')
})

test('v2: dailyLog 单日上限（超限不写，返回 capped）', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const day = '2026-12-10'
  const first = store.dailyLog(day, 'x'.repeat(40), { maxBytes: 120 })
  assert.equal(first.written, true)
  const before = fs.readFileSync(first.file, 'utf8')
  const second = store.dailyLog(day, 'y'.repeat(40), { maxBytes: 120 })
  assert.equal(second.written, false)
  assert.equal(second.capped, true)
  assert.equal(fs.readFileSync(first.file, 'utf8'), before, '超限不截断/不改写已有内容')
  assert.throws(() => store.dailyLog(day, '   '), /内容不能为空/)
})

test('v2: promoteDaily 把 7 天内 ≥2 次的条目升级为候选（不自动确认、幂等）', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const today = new Date()
  const yesterday = new Date(today.getTime() - 86400000)
  store.dailyLog(today, { text: '用户偏好先给结论', kind: 'preference' })
  store.dailyLog(yesterday, { text: '用户偏好先给结论', kind: 'preference' })
  store.dailyLog(today, { text: '一次性事件', kind: 'fact' })

  const result = store.promoteDaily({ days: 7 })
  assert.equal(result.scanned.files, 2)
  assert.ok(result.scanned.entries >= 3)
  assert.equal(result.candidates.length, 1, '只升级 ≥2 次的条目')
  const cand = result.candidates[0]
  assert.equal(cand.text, '用户偏好先给结论')
  assert.equal(cand.count, 2)
  assert.deepEqual(cand.dates, [localDay(yesterday), localDay(today)].sort())
  assert.equal(cand.written, true)
  assert.equal(cand.duplicate, false)

  const stored = store.all().find((e) => e.id === cand.id)
  assert.equal(stored.status, 'candidate', '升级不自动确认')
  assert.equal(stored.source, 'daily-promote')
  assert.equal(stored.kind, 'preference')

  const again = store.promoteDaily({ days: 7 })
  assert.equal(again.candidates[0].duplicate, true)
  assert.equal(again.candidates[0].written, false)
  assert.equal(store.all().length, 1, '重复升级不重复写')
})

test('v2: promoteDaily 空库/无重复条目不产生候选', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  assert.deepEqual(store.promoteDaily({ days: 7 }), { scanned: { files: 0, entries: 0 }, candidates: [] })
  store.dailyLog('2026-12-11', '只出现一次')
  assert.equal(store.promoteDaily({ days: 7 }).candidates.length, 0)
})

test('v2: 损坏的日记行跳过，不影响升级计数', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  const day = '2026-12-12'
  store.dailyLog(day, '有效条目甲')
  const file = dailyLogFile(home, day)
  fs.appendFileSync(file, '这不是 bullet 行\n\n# 注释行\n- 有效条目甲\n', 'utf8')
  const result = store.promoteDaily({ days: 7, now: new Date('2026-12-12T10:00:00') })
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].count, 2)
})

/* ───────────────────────── 容量治理 / 归档 ───────────────────────── */

test('v2: 超 500 条按「最近使用 + 权重」淘汰到 memory-archive.jsonl（不真删）', () => {
  const home = tempHome()
  const store = new MemoryStore(home, null, { maxEntries: 3 })
  const first = store.remember({ text: 'old verified one', confirm: true }).entry
  const second = store.remember({ text: 'old candidate two', confirm: false }).entry
  const third = store.remember({ text: 'old verified three', confirm: true }).entry
  const fourth = store.remember({ text: 'fresh verified four', confirm: true }).entry
  assert.equal(store.all().length, 3)
  assert.ok(!store.all().some((e) => e.id === second.id), 'candidate 权重低先淘汰')
  assert.ok(store.all().some((e) => e.id === fourth.id))

  store.remember({ text: 'fresh verified five', confirm: true })
  const archive = readLines(archiveFile(home)).map((line) => JSON.parse(line))
  assert.ok(archive.length >= 2)
  assert.ok(archive.some((e) => e.id === second.id), '归档可追溯')
  const stats = store.stats()
  assert.equal(stats.total, 3)
  assert.equal(stats.capacity, 3)
  assert.ok(stats.archived >= 2)

  // 归档只搬不删：原始 id/正文都在
  const archived = archive.find((e) => e.id === first.id) ?? archive[0]
  assert.ok(typeof archived.text === 'string' && archived.text.length > 0)

  // 重新加载后容量仍守住（不把归档读回来）
  const reloaded = new MemoryStore(home, null, { maxEntries: 3 })
  assert.equal(reloaded.all().length, 3)
  assert.equal(reloaded.badLines, 0)
})

test('v2: touch/最近使用影响保留分；未超容量时 compact 跳过', () => {
  const now = Date.now()
  const fresh = { status: 'candidate', created_at: new Date(now).toISOString(), last_used_at: new Date(now).toISOString() }
  const stale = { status: 'verified', created_at: new Date(now - 400 * 86400000).toISOString() }
  assert.ok(retentionScore(fresh, now) > retentionScore(stale, now))

  const home = tempHome()
  const store = new MemoryStore(home)
  const a = store.remember({ text: 'a 条', confirm: true }).entry
  const skipped = store.compact({ maxEntries: 10 })
  assert.equal(skipped.skipped, true)
  assert.equal(store.touch([a.id], { when: '2026-12-09T00:00:00.000Z' }), 1)
  assert.equal(store.all().find((e) => e.id === a.id).last_used_at, '2026-12-09T00:00:00.000Z')
  assert.equal(store.touch(['nope']), 0)
})

/* ────────────────────────── 人格：只读 / hash / 漂移 ────────────────────────── */

test('v2: 三文件写盘后默认只读；可显式解锁', () => {
  const home = tempHome()
  const written = ensurePersonaFiles(home, null)
  assert.deepEqual([...written].sort(), Object.keys(PERSONA_FILES).sort())
  for (const name of Object.keys(PERSONA_FILES)) {
    const mode = fs.statSync(path.join(personaDir(home), name)).mode
    assert.equal(mode & 0o200, 0, `${name} 应默认只读`)
  }
  const unlocked = setPersonaReadonly(home, false)
  assert.equal(unlocked.degraded, false)
  assert.equal(fs.statSync(path.join(personaDir(home), 'SOUL.md')).mode & 0o200, 0o200)
  // 幂等：再次 ensure 不覆盖已存在内容
  fs.appendFileSync(path.join(personaDir(home), 'SOUL.md'), '\n追加一行', 'utf8')
  assert.deepEqual(ensurePersonaFiles(home, null), [])
  assert.ok(fs.readFileSync(path.join(personaDir(home), 'SOUL.md'), 'utf8').includes('追加一行'))
})

test('v2: personaHash 稳定；内容变化后 hash 变化', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const h1 = personaHash(home)
  const h2 = personaHash(home)
  assert.equal(h1.hash, h2.hash)
  assert.deepEqual(Object.keys(h1.files).sort(), Object.keys(PERSONA_FILES).sort())
  assert.equal(h1.files['SOUL.md'].present, true)
  assert.ok(h1.files['SOUL.md'].chars > 0)
  assert.ok(h1.files['SOUL.md'].bytes >= h1.files['SOUL.md'].chars, 'UTF-8 字节数 ≥ 字符数')
  assert.match(h1.files['SOUL.md'].hash, /^[0-9a-f]{64}$/)

  setPersonaReadonly(home, false)
  fs.appendFileSync(path.join(personaDir(home), 'SOUL.md'), '\n- 新增一条原则', 'utf8')
  const h3 = personaHash(home)
  assert.notEqual(h3.hash, h1.hash)
  assert.notEqual(h3.files['SOUL.md'].hash, h1.files['SOUL.md'].hash)
  assert.ok(h3.files['SOUL.md'].chars > h1.files['SOUL.md'].chars)
})

test('v2: verifyPersona 首次基线通过；改动后报漂移；确认后恢复', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const clean = verifyPersona(home)
  assert.equal(clean.ok, true)
  assert.equal(clean.drift, false)
  assert.equal(clean.baseline_missing, false)
  assert.deepEqual(clean.warnings, [])

  setPersonaReadonly(home, false)
  fs.appendFileSync(path.join(personaDir(home), 'IDENTITY.md'), '\n- 说话更简短', 'utf8')
  const drifted = verifyPersona(home)
  assert.equal(drifted.ok, false)
  assert.equal(drifted.drift, true)
  assert.deepEqual(drifted.changed_files, ['IDENTITY.md'])
  assert.ok(drifted.warnings.some((w) => w.includes('漂移')))
  assert.notEqual(drifted.current_hash, drifted.stored_hash)

  // 显式确认新基线 → 恢复 ok
  writePersonaHash(home, { note: 'user-approved' })
  const confirmed = verifyPersona(home)
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.drift, false)
  assert.equal(confirmed.stored_hash, confirmed.current_hash)
})

test('v2: personaDiff 形状（modified/added/removed + delta_chars）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  const before = personaDiff(home)
  assert.equal(before.changed, false)
  assert.equal(before.baseline_missing, false)
  assert.deepEqual(before.changes, [])

  setPersonaReadonly(home, false)
  fs.appendFileSync(path.join(personaDir(home), 'SOUL.md'), '\n- 追加', 'utf8')
  fs.rmSync(path.join(personaDir(home), 'RELATIONSHIP.md'))
  const after = personaDiff(home)
  assert.equal(after.changed, true)
  assert.equal(after.baseline_missing, false)
  assert.equal(typeof after.previous_at, 'string')
  const modified = after.changes.find((c) => c.file === 'SOUL.md')
  assert.equal(modified.change, 'modified')
  assert.match(modified.before_hash, /^[0-9a-f]{64}$/)
  assert.match(modified.after_hash, /^[0-9a-f]{64}$/)
  assert.ok(modified.delta_chars > 0)
  const removed = after.changes.find((c) => c.file === 'RELATIONSHIP.md')
  assert.equal(removed.change, 'removed')
  assert.equal(removed.after_hash, null)
  assert.ok(removed.delta_chars < 0)
})

test('v2: hash.json 损坏降级（不抛，报 baseline_missing）', () => {
  const home = tempHome()
  ensurePersonaFiles(home, null)
  fs.writeFileSync(personaHashFile(home), '{ 半截 json', 'utf8')
  const verified = verifyPersona(home)
  assert.equal(verified.ok, false)
  assert.equal(verified.baseline_missing, true)
  assert.equal(verified.drift, false)
  assert.ok(verified.warnings.length > 0)
  const diff = personaDiff(home)
  assert.equal(diff.baseline_missing, true)
  assert.equal(diff.changed, false)
})

/* ────────────────────────── 空库 / 损坏降级 ────────────────────────── */

test('v2: 空库全部路径可用（recall/boot/stats/upgrade）', () => {
  const home = tempHome()
  const store = new MemoryStore(home)
  assert.deepEqual(store.recall('任何查询'), [])
  assert.equal(store.boot(null, 2000), '')
  assert.deepEqual(store.stats(), {
    total: 0, verified: 0, candidate: 0, user: 0, project: 0, bad_lines: 0, capacity: 2000, archived: 0,
  })
  assert.equal(store.promoteDaily({ days: 7 }).candidates.length, 0)
  assert.equal(store.all().length, 0)
})

test('v2: memory.jsonl 损坏行降级 + markUsed 触摸最近使用', async () => {
  const home = tempHome()
  fs.mkdirSync(path.dirname(memoryFile(home)), { recursive: true })
  fs.writeFileSync(memoryFile(home), 'not json\n{"id":"broken"}\n', 'utf8')
  const store = new MemoryStore(home)
  assert.equal(store.badLines, 2)

  const entry = store.remember({ text: '检索会更新最近使用', confirm: true }).entry
  assert.equal(entry.last_used_at, entry.created_at)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const rows = store.recall('最近使用', { markUsed: true })
  assert.equal(rows.length, 1)
  assert.notEqual(store.all()[0].last_used_at, entry.created_at)
  assert.equal(store.stats().bad_lines, 2, '坏行不影响新写入')
})

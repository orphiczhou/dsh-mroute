import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore } from '../lib/projects.js'
import { projectsFile, readJson } from '../lib/paths.js'

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-'))
}

test('projects: add/get/update/remove/active 基本闭环', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  const dir = path.join(home, 'projA')
  fs.mkdirSync(dir, { recursive: true })
  const { project, created } = store.add({ path: dir, title: 'A项目', goal: '做完P0' })
  assert.equal(created, true)
  assert.match(project.id, /^p_[0-9a-f]{8}$/)
  assert.equal(store.active()?.id, project.id, '首个项目自动激活')
  assert.equal(store.get(project.id).title, 'A项目')
  assert.equal(store.get(dir).id, project.id, '按 path 查找命中')
  const updated = store.update(project.id, { goal: '做完P1', next: '写测试', status: 'paused' })
  assert.equal(updated.goal, '做完P1')
  assert.equal(updated.status, 'paused')
  const removed = store.remove(dir)
  assert.equal(removed.id, project.id)
  assert.equal(store.active(), undefined, '删激活项目后 active 清空')
})

test('projects: 重复 add 返回已有且不新建', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  const dir = path.join(home, 'dup')
  fs.mkdirSync(dir, { recursive: true })
  const first = store.add({ path: dir })
  const second = store.add({ path: dir, title: '另一个标题' })
  assert.equal(second.created, false)
  assert.equal(second.project.id, first.project.id)
  assert.equal(store.list().length, 1)
})

test('projects: 相对路径拒绝 / 非法 status 拒绝', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  assert.throws(() => store.add({ path: 'relative/path' }), /绝对路径/)
  const dir = path.join(home, 'ok')
  fs.mkdirSync(dir, { recursive: true })
  const { project } = store.add({ path: dir })
  assert.throws(() => store.update(project.id, { status: 'bogus' }), /status 非法/)
  assert.throws(() => store.update(project.id, {}), /至少提供一个/)
})

test('projects: setActive 与持久化 roundtrip', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  for (const name of ['a', 'b']) {
    const dir = path.join(home, name)
    fs.mkdirSync(dir, { recursive: true })
    store.add({ path: dir })
  }
  const b = store.get(path.join(home, 'b'))
  store.setActive(b.id)
  const reloaded = new ProjectStore(home)
  assert.equal(reloaded.active()?.id, b.id, 'active 跨实例持久')
  assert.equal(reloaded.list().length, 2)
})

test('projects: 原子写（无残留 tmp）', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  const dir = path.join(home, 'atomic')
  fs.mkdirSync(dir, { recursive: true })
  store.add({ path: dir })
  const leftovers = fs.readdirSync(path.dirname(projectsFile(home))).filter((f) => f.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
  const { value } = readJson(projectsFile(home), null)
  assert.equal(value.projects.length, 1)
})

test('projects: 损坏 JSON 备份不静默丢数据', () => {
  const home = tempHome()
  fs.mkdirSync(path.join(home, 'personal-core'), { recursive: true })
  fs.writeFileSync(projectsFile(home), '{ broken json !!!', 'utf8')
  const ctx = { logger: { warn() {} } }
  const store = new ProjectStore(home, ctx)
  assert.equal(store.list().length, 0, '损坏后回落空册')
  const backups = fs.readdirSync(path.join(home, 'personal-core')).filter((f) => f.startsWith('projects.json.corrupt-'))
  assert.equal(backups.length, 1, '损坏文件已备份')
})

test('projects: mergeWorkspaces 合并与未登记标记', () => {
  const home = tempHome()
  const store = new ProjectStore(home)
  const dirA = path.join(home, 'a')
  fs.mkdirSync(dirA, { recursive: true })
  store.add({ path: dirA })
  const rows = store.mergeWorkspaces([
    { path: dirA, title: 'a' },
    { path: path.join(home, 'unregistered'), title: 'u' },
  ])
  const aRow = rows.find((r) => r.workspace?.path === dirA)
  assert.equal(aRow.registered, true)
  assert.ok(aRow.project)
  const uRow = rows.find((r) => r.workspace?.title === 'u')
  assert.equal(uRow.registered, false)
  assert.equal(uRow.project, undefined)
  const missingRow = rows.find((r) => r.missing === true)
  assert.ok(!missingRow, '册内项目都有工作区行时无 missing 行')
})

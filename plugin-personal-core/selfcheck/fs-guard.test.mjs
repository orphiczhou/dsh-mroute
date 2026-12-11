import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFsGuard } from '../lib/fs-guard.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-guard-'))
const assistant = path.join(base, 'assistant')
const home = path.join(base, 'home')
// 登记项目根：故意不创建 —— 复现生产里「项目目录/子文件尚不存在」的写盘场景。
const project = path.join(base, 'project')
fs.mkdirSync(assistant, { recursive: true })
fs.mkdirSync(path.join(home, 'personal-core'), { recursive: true })

// 生产同形：selfcheck 直接调生产同一个 createFsGuard（extraRoots=项目册根），
// 不再用 isChief 开关区分「测试 guard / 生产 guard」（审计 S-2）。
const guard = createFsGuard({ assistantWorkspace: assistant, homeDir: home, extraRoots: [project] })
const exec = (name, args, cwd = base) => ({ name, arguments: args, agent: { session: { header: { cwd } } } })

test('allows writing inside assistant workspace', () => {
  assert.equal(guard(exec('write_file', { path: path.join(assistant, 'notes.md'), content: 'x' })), undefined)
})

test('allows writing inside personal-core memory dir', () => {
  assert.equal(guard(exec('write_file', { path: path.join(home, 'personal-core', 'notes.md') })), undefined)
})

test('allows writing inside a registered project root even when its parents do not exist yet', () => {
  // 旧 canonical() 只看一层父目录：project 不存在 → 字面量比较 → 误拒。
  assert.equal(guard(exec('write_file', { path: path.join(project, 'a.js') })), undefined)
  assert.equal(guard(exec('write_file', { path: path.join(project, 'deep', 'nested', 'b.js') })), undefined)
})

test('denies writing a path outside every root', () => {
  const reason = guard(exec('edit_file', { path: path.join(base, 'outside', 'a.js') }))
  assert.match(reason, /只能修改/)
})

test('denies traversal through a relative path', () => {
  const reason = guard(exec('write_file', { path: '..\\..\\outside.txt' }, assistant))
  assert.match(reason, /只能修改/)
})

test('denies delete/move outside roots', () => {
  assert.ok(guard(exec('delete_file', { path: path.join(base, 'x') })))
  assert.ok(guard(exec('move_file', { from: path.join(assistant, 'a'), to: path.join(base, 'b') })))
})

test('denies the current write/edit tool names too (2026-12-11 audit regression)', () => {
  // 旧 WRITE_TOOL_NAMES 只有 write_file/edit_file 形态，现行 write/edit 直接放行。
  assert.match(guard(exec('write', { file_path: path.join(base, 'outside.txt'), content: 'x' })), /只能修改/)
  assert.match(guard(exec('edit', { file_path: path.join(base, 'outside2.txt'), old_string: 'a', new_string: 'b' })), /只能修改/)
  assert.equal(guard(exec('write', { file_path: path.join(assistant, 'ok.md'), content: 'x' })), undefined)
})

test('read tools are not blocked', () => {
  assert.equal(guard(exec('read_file', { path: path.join(base, 'x') })), undefined)
})

test('guard applies to non-chief sessions too (no isChief bypass)', () => {
  const nonChief = {
    name: 'write_file',
    arguments: { path: path.join(base, 'outside.txt') },
    agent: { session: { header: { cwd: base, agentPreset: 'subagent' } } },
  }
  assert.match(guard(nonChief), /只能修改/)
})

test.after(() => fs.rmSync(base, { recursive: true, force: true }))

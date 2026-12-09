import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFsGuard } from '../lib/fs-guard.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-guard-'))
const assistant = path.join(base, 'assistant')
const home = path.join(base, 'home')
fs.mkdirSync(assistant, { recursive: true })
fs.mkdirSync(path.join(home, 'personal-core'), { recursive: true })

const guard = createFsGuard({ assistantWorkspace: assistant, homeDir: home })
const exec = (name, args, cwd = base) => ({ name, arguments: args, agent: { session: { header: { cwd } } } })

test('allows writing inside assistant workspace', () => {
  assert.equal(guard(exec('write_file', { path: path.join(assistant, 'notes.md'), content: 'x' })), undefined)
})

test('allows writing inside personal-core memory dir', () => {
  assert.equal(guard(exec('write_file', { path: path.join(home, 'personal-core', 'notes.md') })), undefined)
})

test('denies writing a project path', () => {
  const reason = guard(exec('edit_file', { path: path.join(base, 'project', 'a.js') }))
  assert.match(reason, /只能修改自己的工作区/)
})

test('denies traversal through a relative path', () => {
  const reason = guard(exec('write_file', { path: '..\\..\\outside.txt' }, assistant))
  assert.match(reason, /只能修改自己的工作区/)
})

test('denies delete/move outside roots', () => {
  assert.ok(guard(exec('delete_file', { path: path.join(base, 'x') })))
  assert.ok(guard(exec('move_file', { from: path.join(assistant, 'a'), to: path.join(base, 'b') })))
})

test('read tools are not blocked', () => {
  assert.equal(guard(exec('read_file', { path: path.join(base, 'x') })), undefined)
})

test('non-chief session is not guarded', () => {
  const chiefGuard = createFsGuard({ assistantWorkspace: assistant, homeDir: home, isChief: () => false })
  assert.equal(chiefGuard(exec('write_file', { path: path.join(base, 'outside.txt') })), undefined)
})

test('chief session is guarded', () => {
  const chiefGuard = createFsGuard({ assistantWorkspace: assistant, homeDir: home, isChief: () => true })
  assert.match(chiefGuard(exec('write_file', { path: path.join(base, 'outside.txt') })), /只能修改自己的工作区/)
})

test.after(() => fs.rmSync(base, { recursive: true, force: true }))

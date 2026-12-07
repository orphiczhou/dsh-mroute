import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildState, findAssistantAgent, focusProject } from '../lib/ui/service.js'
import { resolveElectronBinary } from '../lib/ui/launch.js'

function tempHome(identity) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-ui-'))
  fs.mkdirSync(path.join(dir, 'persona'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'persona', 'IDENTITY.md'), identity, 'utf8')
  return dir
}

const config = { assistant_workspace: 'C:\\DSH助理', identity_scope: 'assistant' }

function fakeProjects(activeId = 'p_1') {
  const rows = [
    { id: 'p_1', title: 'DSH 小插件', path: 'C:\\work\\a', goal: 'g', next: 'n', status: 'active', last_run_at: '2026-12-07T01:00:00.000Z', last_child_name: 'child-a' },
    { id: 'p_2', title: '另一个', path: 'C:\\work\\b', goal: '', next: '', status: 'paused' },
  ]
  return {
    list: () => rows.map((row) => ({ ...row })),
    active: () => rows.find((row) => row.id === activeId) ? { ...rows.find((row) => row.id === activeId) } : undefined,
    get: (ref) => rows.find((row) => row.id === ref) ? { ...rows.find((row) => row.id === ref) } : undefined,
    setActive: (ref) => {
      const found = rows.find((row) => row.id === ref)
      if (!found) throw new Error('missing')
      activeId = found.id
      return { ...found }
    },
  }
}

const memory = {
  stats: () => ({ total: 3, verified: 2, candidate: 1, user: 2, project: 1, bad_lines: 0 }),
  all: () => [
    { id: 'm1', kind: 'decision', text: '用 P0 方案', status: 'verified', updated_at: '2026-12-07T02:00:00.000Z', scope: 'user' },
    { id: 'm2', kind: 'fact', text: '候选', status: 'candidate', updated_at: '2026-12-07T03:00:00.000Z', scope: 'project' },
  ],
}

test('buildState reports assistant online and focus', () => {
  const home = tempHome('# 你是「冷静参谋长」\n')
  const agent = { session: { header: { id: 's1', cwd: 'C:\\parent' } } }
  const ctx = { agents: { list: () => [agent] } }
  const workingDirectory = { get: () => 'C:\\DSH助理' }
  const state = buildState({ config, projects: fakeProjects(), memory, homeDir: home, ctx, workingDirectory })
  assert.equal(state.assistant.online, true)
  assert.equal(state.assistant.session_id, 's1')
  assert.equal(state.assistant.name, '冷静参谋长')
  assert.equal(state.focus.id, 'p_1')
  assert.equal(state.projects.length, 2)
  assert.equal(state.memory.verified, 2)
  assert.equal(state.memory.recent.length, 1)
  assert.equal(state.memory.recent[0].id, 'm1')
  assert.equal(state.recent_runs[0].child, 'child-a')
  fs.rmSync(home, { recursive: true, force: true })
})

test('findAssistantAgent falls back to a live root when no dedicated assistant session exists', () => {
  const child = { session: { header: { id: 's2', cwd: 'C:\\work\\a', parentSession: 's0' } } }
  const ctx = { agents: { list: () => [child] } }
  const workingDirectory = { get: () => 'C:\\work\\a' }
  assert.equal(findAssistantAgent(ctx, config, workingDirectory), undefined)

  const root = { session: { header: { id: 's3', cwd: 'C:\\work\\a' } } }
  const withRoot = { agents: { list: () => [child, root] } }
  assert.equal(findAssistantAgent(withRoot, config, workingDirectory), root)
})

test('focusProject switches active project', () => {
  const projects = fakeProjects()
  const project = focusProject(projects, 'p_2')
  assert.equal(project.id, 'p_2')
  assert.equal(projects.active().id, 'p_2')
})

test('resolveElectronBinary honors env override', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-core-electron-'))
  const file = path.join(dir, 'electron.exe')
  fs.writeFileSync(file, '')
  assert.equal(resolveElectronBinary({ DSH_PERSONAL_CORE_ELECTRON: file, DSH_HOME: '' }, 'win32'), file)
  fs.rmSync(dir, { recursive: true, force: true })
})

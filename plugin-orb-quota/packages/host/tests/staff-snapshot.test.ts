import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  assembleStaffState,
  attachChildren,
  emptyStaffState,
  groupSessionsByWorkspace,
  parseProjectsFile,
  summarizeSessionRow,
  type StaffSessionNode,
} from '../src/staff-snapshot.ts'

function node(sessionId: string, fields: Partial<StaffSessionNode> = {}): StaffSessionNode {
  return { sessionId, status: 'idle', children: [], ...fields }
}

function row(fields: Record<string, unknown>): Record<string, unknown> {
  return fields
}

describe('staff snapshot rows', () => {
  it('reduces an official SessionSummary without fabricating fields', () => {
    const summary = summarizeSessionRow(row({
      sessionId: 'session-1',
      running: true,
      updatedAt: 1700000000000,
      cwd: 'D:\\work',
      parentSessionId: 'session-0',
      origin: 'subagent',
      projections: { values: { title: '修一个问题', agentPreset: 'chief' } },
    }))
    assert.ok(summary)
    assert.equal(summary.sessionId, 'session-1')
    assert.equal(summary.status, 'running')
    assert.equal(summary.title, '修一个问题')
    assert.equal(summary.cwd, 'D:\\work')
    assert.equal(summary.parentSessionId, 'session-0')
    assert.equal(summary.origin, 'subagent')
    assert.equal(summary.agentPreset, 'chief')
    assert.equal(summary.updatedAt, 1700000000000)
    assert.deepEqual(summary.children, [])
  })

  it('maps agentAvailable to idle and everything else to not-live', () => {
    assert.equal(summarizeSessionRow(row({ sessionId: 'a', agentAvailable: true }))?.status, 'idle')
    assert.equal(summarizeSessionRow(row({ sessionId: 'b' }))?.status, 'not-live')
    assert.equal(summarizeSessionRow(row({ sessionId: 'c', running: true, agentAvailable: true }))?.status, 'running')
  })

  it('drops rows without a usable sessionId and never invents titles or cwds', () => {
    assert.equal(summarizeSessionRow(row({ running: true })), undefined)
    assert.equal(summarizeSessionRow(undefined), undefined)
    assert.equal(summarizeSessionRow('text'), undefined)
    const bare = summarizeSessionRow(row({ sessionId: 'session-2', agentAvailable: true }))
    assert.ok(bare)
    assert.equal('title' in bare, false)
    assert.equal('cwd' in bare, false)
    assert.equal('updatedAt' in bare, false)
  })
})

describe('staff workspace grouping', () => {
  it('groups by registry order and puts unclaimed sessions last', () => {
    const sessions = [node('session-1'), node('session-2'), node('session-3')]
    const groups = groupSessionsByWorkspace([
      { id: 'ws-a', name: '工作区 A', sessionIds: ['session-2'] },
      { id: 'ws-b', title: '工作区 B', sessionIds: ['session-3', 'session-2'] },
    ], sessions)
    assert.equal(groups.length, 3)
    assert.deepEqual(groups.map((group) => group.workspaceId), ['ws-a', 'ws-b', null])
    assert.equal(groups[0].name, '工作区 A')
    assert.equal(groups[1].name, '工作区 B')
    assert.equal(groups[1].sessions.length, 1, 'first workspace wins the shared id')
    assert.deepEqual(groups[2].sessions.map((item) => item.sessionId), ['session-1'])
  })

  it('falls back to one ungrouped bucket without registry rows', () => {
    const groups = groupSessionsByWorkspace([], [node('session-1')])
    assert.deepEqual(groups.map((group) => group.workspaceId), [null])
    assert.equal(groups[0].name, '')
    const empty = groupSessionsByWorkspace([], [])
    assert.deepEqual(empty.map((group) => group.workspaceId), [null])
  })
})

describe('staff tree attachment', () => {
  it('nests subagent children under their parent', () => {
    const tree = attachChildren([
      node('session-parent'),
      node('session-child', { parentSessionId: 'session-parent', origin: 'subagent' }),
    ])
    assert.equal(tree.length, 1)
    assert.equal(tree[0].sessionId, 'session-parent')
    assert.deepEqual(tree[0].children.map((child) => child.sessionId), ['session-child'])
  })

  it('keeps dangling parents as roots and terminates on cycles', () => {
    const roots = attachChildren([
      node('session-orphan', { parentSessionId: 'session-missing' }),
      node('session-a', { parentSessionId: 'session-b' }),
      node('session-b', { parentSessionId: 'session-a' }),
    ])
    // Whatever the cut, the tree must contain every node exactly once and stay acyclic.
    const seen: string[] = []
    const walk = (item: StaffSessionNode): void => {
      assert.equal(seen.includes(item.sessionId), false, 'a node appears twice')
      seen.push(item.sessionId)
      for (const child of item.children) walk(child)
    }
    for (const root of roots) walk(root)
    assert.deepEqual(seen.sort(), ['session-a', 'session-b', 'session-orphan'])
    assert.equal(roots.some((root) => root.sessionId === 'session-orphan'), true, 'dangling reference stays a root')
  })

  it('sorts by status rank then recency', () => {
    const roots = attachChildren([
      node('session-idle', { updatedAt: 1 }),
      node('session-running', { status: 'running', updatedAt: 0 }),
      node('session-cold'),
    ])
    assert.deepEqual(roots.map((root) => root.sessionId), ['session-running', 'session-idle', 'session-cold'])
  })
})

describe('staff project book', () => {
  it('parses projects.json entries with fallbacks', () => {
    const projects = parseProjectsFile(JSON.stringify({
      projects: [
        { id: 'p1', title: '大肥鱼', path: 'D:\\orb', status: 'active', goal: '浮球', next: '验收', updated_at: '2026-12-01' },
        { id: 'p2', path: 'D:\\two' },
        { id: 'p3' },
        'junk',
      ],
    }))
    assert.equal(projects.length, 2)
    assert.equal(projects[0].title, '大肥鱼')
    assert.equal(projects[0].status, 'active')
    assert.equal(projects[1].title, 'p2')
    assert.equal(projects[1].status, 'unknown')
    assert.equal('goal' in projects[1], false)
  })

  it('returns an empty list for damaged or non-object JSON', () => {
    assert.deepEqual(parseProjectsFile('not json'), [])
    assert.deepEqual(parseProjectsFile('{"projects":"nope"}'), [])
    assert.deepEqual(parseProjectsFile('{}'), [])
  })
})

describe('staff state assembly', () => {
  it('keeps at least one group and stamps generatedAt', () => {
    const state = assembleStaffState([], [{ id: 'p1', title: 't', path: 'p', status: 'active' }], 'oops')
    assert.equal(state.groups.length, 1)
    assert.equal(state.groups[0].workspaceId, null)
    assert.equal(state.projects.length, 1)
    assert.equal(state.projectsError, 'oops')
    assert.equal(state.generatedAt > 0, true)
    const empty = emptyStaffState()
    assert.equal(empty.groups.length, 1)
    assert.equal(empty.generatedAt, 0)
  })
})

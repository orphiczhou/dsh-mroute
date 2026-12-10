/**
 * Read-only staff snapshot for the drawer (P2.3).
 *
 * The plan (plugin-personal-core docs/09-orb-fusion-plan.md §3.2) asks for one
 * JSON shape the helper renders as a drawer: sessions grouped by Workspace,
 * subagent children nested under their parent, and the personal-core project
 * book alongside. Everything here is pure so it can be unit-tested without a
 * Host: the runtime in `staff.ts` only collects the inputs.
 *
 * No title is fabricated: a row without a projection title stays untitled, and
 * cold rows without a `cwd` simply omit the field.
 */

/** One node of the drawer tree, as sent over `GET /.dsh-orb/staff/state`. */
export interface StaffSessionNode {
  readonly sessionId: string
  /** Projection title only; absent means untitled — never a fabricated fallback. */
  readonly title?: string
  /** Live summary: `running` beats `idle`, no live Agent means `not-live`. */
  readonly status: 'running' | 'idle' | 'not-live'
  readonly cwd?: string
  readonly parentSessionId?: string
  readonly origin?: string
  readonly agentPreset?: string
  readonly updatedAt?: number
  readonly children: StaffSessionNode[]
}

/** One Workspace group; `workspaceId: null` is the trailing ungrouped bucket. */
export interface StaffWorkspaceGroup {
  readonly workspaceId: string | null
  readonly name: string
  readonly sessions: readonly StaffSessionNode[]
  /** Ungrouped bucket only: rows dropped by the display cap. */
  readonly hiddenCount?: number
}

/** One personal-core project-book entry (projects.json), reduced for display. */
export interface StaffProject {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly status: string
  readonly goal?: string
  readonly next?: string
  readonly updatedAt?: string
}

/** Full `GET /.dsh-orb/staff/state` body. */
export interface StaffState {
  readonly groups: readonly StaffWorkspaceGroup[]
  readonly projects: readonly StaffProject[]
  readonly projectsError: string
  readonly generatedAt: number
}

const STATUS_RANK: Record<StaffSessionNode['status'], number> = { running: 0, idle: 1, 'not-live': 2 }

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function stringField(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, limit)
}

/**
 * Reduce one official `sessionController.list()` row (SessionSummary) to a node.
 * Unknown rows and rows without a usable `sessionId` are dropped.
 */
export function summarizeSessionRow(row: unknown): StaffSessionNode | undefined {
  const record = recordOf(row)
  if (record === undefined) return undefined
  const sessionId = stringField(record.sessionId, 120)
  if (sessionId === undefined) return undefined
  const projections = recordOf(record.projections)?.values
  const values = recordOf(projections)
  const status: StaffSessionNode['status'] = record.running === true
    ? 'running'
    : record.agentAvailable === true ? 'idle' : 'not-live'
  const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) && record.updatedAt > 0
    ? record.updatedAt
    : undefined
  const node: StaffSessionNode = {
    sessionId,
    status,
    children: [],
    ...(stringField(values?.title, 200) !== undefined ? { title: stringField(values?.title, 200) } : {}),
    ...(stringField(record.cwd, 4096) !== undefined ? { cwd: stringField(record.cwd, 4096) } : {}),
    ...(stringField(record.parentSessionId, 120) !== undefined ? { parentSessionId: stringField(record.parentSessionId, 120) } : {}),
    ...(stringField(record.origin, 60) !== undefined ? { origin: stringField(record.origin, 60) } : {}),
    ...(stringField(values?.agentPreset, 120) !== undefined ? { agentPreset: stringField(values?.agentPreset, 120) } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
  return node
}

/** The `sessionIds` list a Workspace row exposes, or an empty list. */
function workspaceSessionIds(row: unknown): string[] {
  const record = recordOf(row)
  const ids = record?.sessionIds
  if (!Array.isArray(ids)) return []
  return ids.filter((id): id is string => typeof id === 'string' && id !== '')
}

/**
 * Group sessions under their Workspace in registry order. Sessions no Workspace
 * claims fall into the trailing `workspaceId: null` bucket. Within each group,
 * subagent rows (`parentSessionId` pointing at another row of the same group)
 * nest under that parent; dangling or cross-group references stay roots, and
 * parent chains that loop are cut so the tree is always acyclic.
 */
export function groupSessionsByWorkspace(
  workspaceRows: readonly unknown[],
  sessions: readonly StaffSessionNode[],
): StaffWorkspaceGroup[] {
  const byId = new Map(sessions.map((node) => [node.sessionId, node]))
  const claimed = new Map<string, string | null>()
  const groups: StaffWorkspaceGroup[] = []
  for (const row of workspaceRows) {
    const record = recordOf(row)
    const workspaceId = stringField(record?.id ?? record?.workspaceId, 120)
    if (workspaceId === undefined) continue
    const ids = workspaceSessionIds(row)
    const members: StaffSessionNode[] = []
    for (const id of ids) {
      if (claimed.has(id)) continue
      const node = byId.get(id)
      if (node === undefined) continue
      claimed.set(id, workspaceId)
      members.push(node)
    }
    groups.push({
      workspaceId,
      name: stringField(record?.name ?? record?.title, 200) ?? workspaceId,
      sessions: attachChildren(members),
    })
  }
  const rest = sessions.filter((node) => !claimed.has(node.sessionId))
  if (rest.length > 0 || groups.length === 0) {
    groups.push({ workspaceId: null, name: '', sessions: attachChildren(rest) })
  }
  return groups
}

/**
 * Nest subagent rows under their parent inside one candidate set. Rows whose
 * parent is absent from the same set stay roots (the parent may live in another
 * group), and a cycle in the parent chain is broken by promoting the loop's
 * tail to a root.
 */
export function attachChildren(nodes: readonly StaffSessionNode[]): StaffSessionNode[] {
  const present = new Map(nodes.map((node) => [node.sessionId, node]))
  const childLists = new Map<string, StaffSessionNode[]>()
  for (const node of nodes) {
    childLists.set(node.sessionId, [])
  }
  const roots: StaffSessionNode[] = []
  const detach = (node: StaffSessionNode): void => {
    const parent = node.parentSessionId !== undefined ? present.get(node.parentSessionId) : undefined
    if (parent === undefined) return
    const list = childLists.get(parent.sessionId)
    if (list === undefined) return
    const index = list.indexOf(node)
    if (index >= 0) list.splice(index, 1)
  }
  for (const node of nodes) {
    const parent = node.parentSessionId !== undefined ? present.get(node.parentSessionId) : undefined
    if (parent !== undefined) childLists.get(parent.sessionId)?.push(node)
    else roots.push(node)
  }
  // Every node is either reachable from a root, has a parent outside this set
  // (already a root), or sits on a parent chain that never reaches a root — a
  // cycle or a row hanging below one. Such a node is promoted to a root and
  // detached from its parent's child list, which breaks the loop before
  // materialize() walks it.
  const settled = new Set<string>()
  for (const root of roots) markDescendants(root, settled, childLists)
  for (const node of nodes) {
    if (settled.has(node.sessionId)) continue
    detach(node)
    roots.push(node)
    markDescendants(node, settled, childLists)
  }
  roots.sort(byActivity)
  for (const list of childLists.values()) list.sort(byActivity)
  return roots.map((root) => materialize(root, childLists))
}

function markDescendants(
  root: StaffSessionNode,
  settled: Set<string>,
  childLists: ReadonlyMap<string, readonly StaffSessionNode[]>,
): void {
  const queue = [root]
  while (queue.length > 0) {
    const node = queue.pop()
    if (node === undefined || settled.has(node.sessionId)) continue
    settled.add(node.sessionId)
    for (const child of childLists.get(node.sessionId) ?? []) queue.push(child)
  }
}

function materialize(node: StaffSessionNode, childLists: ReadonlyMap<string, readonly StaffSessionNode[]>): StaffSessionNode {
  const children = (childLists.get(node.sessionId) ?? []).map((child) => materialize(child, childLists))
  return children.length === 0 && node.children.length === 0 ? { ...node, children: [] } : { ...node, children }
}

function byActivity(left: StaffSessionNode, right: StaffSessionNode): number {
  const rank = STATUS_RANK[left.status] - STATUS_RANK[right.status]
  if (rank !== 0) return rank
  return (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
}

/**
 * Parse the personal-core project book (projects.json). A damaged or missing
 * file yields an empty list plus the caller-reported error text; the file is
 * never repaired or rewritten from here.
 */
export function parseProjectsFile(text: string): StaffProject[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return []
  }
  const projects = recordOf(parsed)?.projects
  if (!Array.isArray(projects)) return []
  const items: StaffProject[] = []
  for (const entry of projects) {
    const record = recordOf(entry)
    const id = stringField(record?.id, 64)
    const path = stringField(record?.path, 4096)
    if (id === undefined || path === undefined) continue
    items.push({
      id,
      path,
      title: stringField(record?.title, 200) ?? id,
      status: stringField(record?.status, 32) ?? 'unknown',
      ...(stringField(record?.goal, 500) !== undefined ? { goal: stringField(record?.goal, 500) } : {}),
      ...(stringField(record?.next, 500) !== undefined ? { next: stringField(record?.next, 500) } : {}),
      ...(stringField(record?.updated_at, 60) !== undefined ? { updatedAt: stringField(record?.updated_at, 60) } : {}),
    })
  }
  return items
}

/** Assemble the final snapshot body. */
export function assembleStaffState(
  groups: readonly StaffWorkspaceGroup[],
  projects: readonly StaffProject[],
  projectsError: string = '',
): StaffState {
  return {
    groups: groups.length === 0 ? [{ workspaceId: null, name: '', sessions: [] }] : groups,
    projects,
    projectsError,
    generatedAt: Date.now(),
  }
}

/** The empty snapshot a Host answers with when neither service is readable. */
export function emptyStaffState(): StaffState {
  return { groups: [{ workspaceId: null, name: '', sessions: [] }], projects: [], projectsError: '', generatedAt: 0 }
}

/**
 * Read-only staff snapshot for the helper drawer (P2.3).
 * Collects the official session list, groups it by workspace, and folds in the
 * personal-core project register. Nothing here mutates host state.
 */

import { readFile } from 'node:fs/promises'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import {
  assembleStaffState,
  groupSessionsByWorkspace,
  parseProjectsFile,
  summarizeSessionRow,
  type StaffState,
} from './staff-snapshot.ts'

const LIST_TIMEOUT_MS = 15_000

/** Minimal structural type both OrbContext and the routes' RouteContext satisfy. */
export interface StaffContext {
  readonly sessionController: {
    list?(request: object, signal?: AbortSignal): Promise<unknown>
  }
  /** Optional service lookup; the desktop host exposes `workspaceRegistry` this way. */
  get?(name: string): unknown
}

/** shape of one row returned by sessionController.list(). */
type SessionRow = Record<string, unknown>

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : String(error)
}

/** Pull the array out of a list() result that is either an array or `{ items: [] }`. */
function listItems(result: unknown): unknown[] {
  if (Array.isArray(result)) return result
  const items = (result as { items?: unknown } | undefined)?.items
  return Array.isArray(items) ? items : []
}

/** workspaceRegistry is not injected: it is read live like `pluginManager`/`attachments`. */
function listWorkspaceRows(ctx: StaffContext): Promise<unknown[]> {
  return new Promise((resolve) => {
    let registry: unknown
    try {
      registry = ctx.get?.('workspaceRegistry')
    } catch {
      resolve([])
      return
    }
    const list = (registry as { list?: unknown } | null | undefined)?.list
    if (typeof list !== 'function') {
      resolve([])
      return
    }
    let settled = false
    const finish = (rows: unknown[]): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(rows)
    }
    const timer = setTimeout(() => finish([]), LIST_TIMEOUT_MS)
    timer.unref()
    try {
      const result = (list as (request?: unknown) => unknown).call(registry, {})
      if (result !== null && typeof result === 'object' && typeof (result as { then?: unknown }).then === 'function') {
        ;(result as Promise<unknown>).then(
          (value) => finish(Array.isArray(value) ? value : listItems(value)),
          () => finish([]),
        )
      } else {
        finish(Array.isArray(result) ? result : listItems(result))
      }
    } catch {
      finish([])
    }
  })
}

/**
 * The registry-global archive set: sessions the main tree hides. Read live via
 * the registry getter, which is not part of the injectable service surface.
 */
function archivedSessionIds(ctx: StaffContext): Set<string> {
  try {
    const registry = ctx.get?.('workspaceRegistry') as { archivedSessionIds?: unknown } | null | undefined
    const ids = registry?.archivedSessionIds
    if (!Array.isArray(ids)) return new Set()
    return new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))
  } catch {
    return new Set()
  }
}

/** Rows of the official session list, tolerating a missing controller. */
async function listSessionRows(ctx: StaffContext): Promise<SessionRow[]> {
  const list = ctx.sessionController?.list
  if (typeof list !== 'function') {
    console.error('dsh-orb: staff snapshot has no sessionController.list')
    return []
  }
  try {
    const result = await list.call(ctx.sessionController, {}, AbortSignal.timeout(LIST_TIMEOUT_MS))
    return listItems(result).filter((item): item is SessionRow => typeof item === 'object' && item !== null)
  } catch (error) {
    console.error(`dsh-orb: staff snapshot could not list sessions: ${messageOf(error)}`)
    return []
  }
}

/** personal-core project register; ENOENT just means "no projects". */
async function readProjects(): Promise<{ projects: StaffState['projects']; error?: string }> {
  let file: string
  try {
    file = dshHomePath('personal-core', 'projects.json')
  } catch (error) {
    return { projects: [], error: `项目册路径不可用：${messageOf(error)}` }
  }
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    const code = (error as { code?: unknown } | undefined)?.code
    if (code === 'ENOENT') return { projects: [] }
    return { projects: [], error: `项目册读取失败：${messageOf(error)}` }
  }
  const parsed = parseProjectsFile(text)
  return { projects: parsed, error: parsed.length === 0 && text.trim() !== '' ? '项目册为空或格式不可识别' : '' }
}

/** Ungrouped rows are capped: legacy and child sessions would otherwise flood the drawer. */
const UNGROUPED_LIMIT = 30

/**
 * Build one staff snapshot: sessions grouped by workspace, children attached
 * to their parents, projects folded in. Safe on every platform; a missing
 * registry or projects file only costs that section.
 */
export async function collectStaffState(ctx: StaffContext): Promise<StaffState> {
  const [rows, workspaceRows, projectResult] = await Promise.all([listSessionRows(ctx), listWorkspaceRows(ctx), readProjects()])
  const archived = archivedSessionIds(ctx)
  const summaries = rows
    // Subagent sessions appear nested under their parent; as roots they are noise.
    .filter((row) => row.origin !== 'subagent')
    // Archived sessions are hidden from the session tree; the drawer mirrors it.
    .filter((row) => !(typeof row.sessionId === 'string' && archived.has(row.sessionId)))
    .map((row) => summarizeSessionRow(row))
    .filter((item): item is NonNullable<typeof item> => item !== undefined)
  const groups = groupSessionsByWorkspace(workspaceRows, summaries).map((group) => {
    if (group.workspaceId !== null || group.sessions.length <= UNGROUPED_LIMIT) return group
    return {
      ...group,
      sessions: group.sessions.slice(0, UNGROUPED_LIMIT),
      hiddenCount: group.sessions.length - UNGROUPED_LIMIT,
    }
  })
  return assembleStaffState(groups, projectResult.projects, projectResult.error)
}

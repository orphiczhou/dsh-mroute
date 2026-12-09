/**
 * P2.4 fs 写类工具路径 guard。
 *
 * 只约束「写/改/删/移」类工具；读工具不拦（仍受沙箱读权限）。路径按绝对路径
 * 解析后比较，允许根 = assistant_workspace + $DSH_HOME/personal-core；相对路径
 * 以调用会话的 header.cwd 为基准，避免依赖进程 cwd。
 */
import fs from 'node:fs'
import path from 'node:path'

const WRITE_TOOL_NAMES = new Set([
  'write_file',
  'write_files',
  'edit_file',
  'apply_patch',
  'patch_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'copy_file',
  'create_directory',
  'mkdir',
])

const PATH_KEYS = new Set([
  'path',
  'file_path',
  'filepath',
  'filename',
  'from',
  'to',
  'source',
  'destination',
  'target',
  'paths',
  'files',
])

const isWin = process.platform === 'win32'

function collectPaths(value, out, key = '') {
  if (typeof value === 'string') {
    if (PATH_KEYS.has(key)) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, out, key)
    return
  }
  if (value && typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value)) collectPaths(childValue, out, childKey)
  }
}

function canonical(value) {
  let resolved = path.resolve(value)
  try {
    resolved = fs.realpathSync.native(resolved)
  } catch {
    // 新文件/新目录：对最近的已存在父目录做 realpath，再拼回剩余段。
    try {
      const parent = path.dirname(resolved)
      const parentReal = fs.realpathSync.native(parent)
      resolved = path.join(parentReal, path.basename(resolved))
    } catch {
      // 父目录也不存在：保留 path.resolve 结果。
    }
  }
  return isWin ? resolved.toLowerCase() : resolved
}

function within(candidate, root) {
  const normalizedRoot = canonical(root)
  if (candidate === normalizedRoot) return true
  return candidate.startsWith(normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`)
}

/**
 * @param {{ assistantWorkspace: string, homeDir: string }} options
 * @returns {(exec: { name: string, arguments: unknown, agent?: { session?: { header?: { cwd?: string } } } }) => string | undefined}
 */
export function createFsGuard({ assistantWorkspace, homeDir, isChief = () => true }) {
  const allowedRoots = [assistantWorkspace, path.join(homeDir, 'personal-core')].filter(Boolean)

  return function fsWriteGuard(exec) {
    if (typeof isChief === 'function' && !isChief(exec?.agent)) return undefined
    if (!WRITE_TOOL_NAMES.has(exec?.name)) return undefined
    const args = exec?.arguments
    const paths = []
    collectPaths(args, paths)
    if (paths.length === 0) return undefined

    const cwd = exec?.agent?.session?.header?.cwd
    for (const raw of paths) {
      if (typeof raw !== 'string' || raw.trim() === '') continue
      const base = typeof cwd === 'string' && raw.trim() !== '' && !path.isAbsolute(raw) ? cwd : process.cwd()
      const absolute = path.isAbsolute(raw) ? raw : path.resolve(base, raw)
      const candidate = canonical(absolute)
      if (!allowedRoots.some((root) => within(candidate, root))) {
        return `指挥官只能修改自己的工作区（${assistantWorkspace}）或记忆目录（${path.join(homeDir, 'personal-core')}）；拒绝写入：${raw}`
      }
    }
    return undefined
  }
}

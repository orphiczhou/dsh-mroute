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
  // 现行 DSH 工具名（2026-12-11 审计补：旧集合只有 *_file 形态，write/edit 根本没被拦住）。
  'write',
  'edit',
  'multi_edit',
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
  const absolute = path.resolve(value)
  // 逐级向上找「最近的已存在目录」做 realpath，再把不存在的尾段拼回。
  // 旧实现只看一层父目录：base/project/a.js 的父目录 base/project 不存在时直接
  // 返回字面量，子会话把 cwd 指向项目目录就会被误拒（审计 S-2）。
  const missing = []
  let current = absolute
  for (;;) {
    try {
      const real = fs.realpathSync.native(current)
      const resolved = missing.length > 0 ? path.join(real, ...missing.reverse()) : real
      return isWin ? resolved.toLowerCase() : resolved
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        // 权限/其他错误：无法证明逃逸，按字面路径比较（保持旧行为）。
        return isWin ? absolute.toLowerCase() : absolute
      }
      const parent = path.dirname(current)
      if (parent === current) {
        return isWin ? absolute.toLowerCase() : absolute
      }
      missing.push(path.basename(current))
      current = parent
    }
  }
}

function within(candidate, root) {
  const normalizedRoot = canonical(root)
  if (candidate === normalizedRoot) return true
  return candidate.startsWith(normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`)
}

/**
 * @param {{ assistantWorkspace: string, homeDir: string, extraRoots?: string[] }} options
 * @returns {(exec: { name: string, arguments: unknown, agent?: { session?: { header?: { cwd?: string } } } }) => string | undefined}
 *
 * 语义（审计 S-2）：**所有会话同一套规则**，不再按 isChief 放行/拦截——
 * selfcheck 用的就是生产同一个 `createFsGuard`，避免「测试与生产不同形」。
 * 允许根 = extraRoots（项目册全部根 + dispatch.allow_cwd_roots）
 *         + 参谋长工作区 + `$DSH_HOME/personal-core`。
 */
export function createFsGuard({ assistantWorkspace, homeDir, extraRoots = [] } = {}) {
  const allowedRoots = [
    ...(Array.isArray(extraRoots) ? extraRoots : []),
    assistantWorkspace,
    path.join(homeDir, 'personal-core'),
  ].filter((root) => typeof root === 'string' && root.trim() !== '')

  return function fsWriteGuard(exec) {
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
        return `只能修改参谋长工作区（${assistantWorkspace}）、记忆目录（${path.join(homeDir, 'personal-core')}）或已登记项目目录；拒绝写入：${raw}`
      }
    }
    return undefined
  }
}

/**
 * 路径与文件 IO 原语（P0 持久面 = $DSH_HOME/personal-core/）。
 *
 * 纪律：
 * - 原子写：tmp（含 pid 防并发撞名）+ renameSync；失败清理 tmp 再抛。
 * - 损坏 JSON：备份 `.corrupt-<ts>`（不静默丢数据），返回 fallback。
 * - Windows 路径比较统一走 canonical()（resolve + toLowerCase，仅 win32 小写）。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

export function personalCoreDir(homeDir = dshHome()) {
  return path.join(homeDir, 'personal-core')
}

export function personaDir(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'persona')
}

export function projectsFile(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'projects.json')
}

export function memoryFile(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'memory.jsonl')
}

export function stateFile(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'state.json')
}

/** 参谋长聊天会话 id（P1.1）：`{session_id, created_at}`，重启后据此恢复同一会话。 */
export function chatSessionFile(homeDir = dshHome()) {
  return path.join(personalCoreDir(homeDir), 'chat-session.json')
}

export function ensureDirs(homeDir = dshHome()) {
  fs.mkdirSync(personalCoreDir(homeDir), { recursive: true })
  fs.mkdirSync(personaDir(homeDir), { recursive: true })
}

/**
 * 规范化路径（比较用）：path.resolve；win32 下小写。保存侧保留原值。
 */
export function canonical(p) {
  if (typeof p !== 'string' || p === '') return ''
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 规范化比较：双方 resolve（win32 小写）后字符串相等。 */
export function samePath(a, b) {
  return canonical(a) !== '' && canonical(a) === canonical(b)
}

/**
 * 原子写 JSON：`file.tmp-<pid>` → renameSync。失败清理 tmp 并抛出原错误。
 */
export function atomicWriteJson(file, obj) {
  const tmp = `${file}.tmp-${process.pid}`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* best-effort cleanup */ }
    throw error
  }
}

/**
 * 读 JSON：ENOENT 返回 fallback；解析失败 → 备份 `file.corrupt-<ts>`，返回 fallback。
 * 返回 { value, corrupt }：corrupt=true 时调用方可提示用户（不静默丢数据）。
 */
export function readJson(file, fallback) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { value: fallback, corrupt: false }
    throw error
  }
  try {
    return { value: JSON.parse(raw), corrupt: false }
  } catch {
    const backup = `${file}.corrupt-${Date.now()}`
    try {
      fs.renameSync(file, backup)
    } catch {
      // rename 失败（锁定等）时保留原损坏文件在原位，fallback 继续跑但下一次启动仍会重试备份。
    }
    return { value: fallback, corrupt: true }
  }
}

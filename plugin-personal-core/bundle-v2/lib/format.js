/**
 * 纯函数工具：文本输出行、clamp、随机子会话名、ISO 时间。无第三方依赖、无副作用（randomName 除外）。
 */
import { randomBytes } from 'node:crypto'

/** 拼接非空行（跳过空串/undefined）。 */
export function line(...parts) {
  return parts.filter((p) => typeof p === 'string' && p !== '').join('\n')
}

/** 数值钳制 [min, max]。 */
export function clamp(n, min, max) {
  const v = Number(n)
  if (!Number.isFinite(v)) return min
  return Math.min(max, Math.max(min, v))
}

/** 项目行渲染：`- title（path）[status]`。 */
export function projectLine(project) {
  if (!project) return ''
  return `- ${project.title}（${project.path}）[${project.status}]` +
    (project.goal ? ` 目标：${project.goal}` : '') +
    (project.next ? ` 下一步：${project.next}` : '')
}

/** 记忆行渲染：`[scope/kind/status] text`。 */
export function memoryLine(entry) {
  if (!entry) return ''
  const status = entry.status === 'verified' ? '已确认' : '待确认'
  return `[${entry.scope}/${entry.kind}/${status}] ${entry.text}`
}

/** 随机子会话名：`proj-` + 6 位 hex。 */
export function randomName() {
  return 'proj-' + randomBytes(3).toString('hex')
}

/** 当前 ISO 时间（UTC，秒级稳定够用）。 */
export function nowIso() {
  return new Date().toISOString()
}

/** 错误消息提取（含 code）。 */
export function errorMessage(error) {
  if (error instanceof Error) {
    return error.code ? `${error.code}: ${error.message}` : error.message
  }
  return String(error)
}

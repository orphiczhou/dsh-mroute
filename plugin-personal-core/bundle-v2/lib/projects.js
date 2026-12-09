/**
 * ProjectStore：多工作区项目册（$DSH_HOME/personal-core/projects.json）。
 * 纯文件逻辑，可单测（构造参数注入目录）。原子写 + 损坏备份（lib/paths.js）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { projectsFile, atomicWriteJson, readJson, canonical } from './paths.js'
import { nowIso } from './format.js'

const STATUSES = ['active', 'paused', 'done', 'blocked']

export class ProjectStore {
  /**
   * @param {string} homeDir 持久根（测试注入临时目录）。
   * @param {object} [ctx] cordis Context（仅用于 logger 提示损坏；可缺省）。
   */
  constructor(homeDir, ctx) {
    this.homeDir = homeDir
    this.ctx = ctx
    this.corruptNotified = false
    this.load()
  }

  load() {
    const fallback = { version: 1, active_project_id: null, projects: [] }
    const { value, corrupt } = readJson(projectsFile(this.homeDir), fallback)
    let data = value
    if (corrupt) {
      this.corruptNotified = true
      this.ctx?.logger?.warn?.('[personal-core] projects.json 损坏，已备份为 .corrupt-<ts>，重建空项目册（原文件未删除）')
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.projects)) {
      data = fallback
    }
    this.data = {
      version: 1,
      active_project_id: typeof data.active_project_id === 'string' ? data.active_project_id : null,
      projects: data.projects.filter((p) => p && typeof p === 'object' && typeof p.path === 'string' && p.path !== ''),
    }
  }

  save() {
    atomicWriteJson(projectsFile(this.homeDir), this.data)
  }

  list() {
    return this.data.projects.map((p) => ({ ...p }))
  }

  /** id 精确匹配，或 path 规范化比较；找不到 undefined。 */
  get(idOrPath) {
    if (typeof idOrPath !== 'string' || idOrPath === '') return undefined
    const byId = this.data.projects.find((p) => p.id === idOrPath)
    if (byId) return { ...byId }
    const byPath = this.data.projects.find((p) => canonical(p.path) === canonical(idOrPath))
    return byPath ? { ...byPath } : undefined
  }

  active() {
    if (!this.data.active_project_id) return undefined
    return this.get(this.data.active_project_id)
  }

  /**
   * 登记项目：path 必须绝对；已存在（规范化同路径）返回已有；
   * 册为空时自动设为激活项目。返回 { project, created }。
   */
  add({ path: p, title, goal, next, status }) {
    if (typeof p !== 'string' || p === '') throw new Error('项目路径不能为空')
    if (!path.isAbsolute(p)) throw new Error(`项目路径必须是绝对路径（收到：${p}）`)
    const existing = this.get(p)
    if (existing) return { project: existing, created: false }
    const id = 'p_' + randomBytes(4).toString('hex')
    const project = {
      id,
      path: path.resolve(p),
      title: (typeof title === 'string' && title !== '') ? title : path.basename(path.resolve(p)),
      goal: typeof goal === 'string' ? goal : '',
      next: typeof next === 'string' ? next : '',
      status: STATUSES.includes(status) ? status : 'active',
      last_session_id: null,
      last_child_name: null,
      last_run_at: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    }
    this.data.projects.push(project)
    if (!this.data.active_project_id) this.data.active_project_id = id
    this.save()
    return { project: { ...project }, created: true }
  }

  /**
   * 更新 title/goal/next/status（闭集校验）+ 内部字段（last_*，工具层专用，白名单内）。
   * 至少一个可更新字段。返回更新后副本。
   */
  update(idOrPath, patch) {
    const idx = this.data.projects.findIndex((p) => p.id === idOrPath || canonical(p.path) === canonical(idOrPath))
    if (idx === -1) throw new Error(`项目不存在：${idOrPath}（先用 assistant_project add / list 核对）`)
    const allowed = ['title', 'goal', 'next', 'status', 'last_session_id', 'last_child_name', 'last_run_at']
    const keys = Object.keys(patch || {}).filter((k) => allowed.includes(k))
    if (keys.length === 0) throw new Error('至少提供一个要更新的字段（title/goal/next/status）')
    if (patch.status !== undefined && !STATUSES.includes(patch.status)) {
      throw new Error(`status 非法：${patch.status}（允许 ${STATUSES.join('|')}）`)
    }
    for (const k of keys) this.data.projects[idx][k] = patch[k]
    this.data.projects[idx].updated_at = nowIso()
    this.save()
    return { ...this.data.projects[idx] }
  }

  /** 从册中删（不删目录/工作区/会话）；删的是激活项目则清空 active。返回被删项或 undefined。 */
  remove(idOrPath) {
    const idx = this.data.projects.findIndex((p) => p.id === idOrPath || canonical(p.path) === canonical(idOrPath))
    if (idx === -1) return undefined
    const [removed] = this.data.projects.splice(idx, 1)
    if (this.data.active_project_id === removed.id) this.data.active_project_id = null
    this.save()
    return { ...removed }
  }

  /** 设激活项目（必须已存在）。返回激活项目。 */
  setActive(idOrPath) {
    const project = this.get(idOrPath)
    if (!project) throw new Error(`项目不存在：${idOrPath}（先用 assistant_project list 核对 id 或路径）`)
    this.data.active_project_id = project.id
    this.save()
    return { ...project }
  }

  /**
   * 与 DSH 工作区合并（只读，不写盘）：返回
   * `[{ project?, workspace, registered, missing }]`。
   * registered=true 表示该工作区已在本项目册中（project 字段带册内记录）。
   */
  mergeWorkspaces(workspaces) {
    const rows = []
    const seen = new Set()
    const wsList = Array.isArray(workspaces) ? workspaces : []
    for (const ws of wsList) {
      if (!ws || typeof ws !== 'object') continue
      const wsPath = typeof ws.path === 'string' ? ws.path : ''
      if (wsPath === '') continue
      const project = this.data.projects.find((p) => canonical(p.path) === canonical(wsPath))
      rows.push({ project: project ? { ...project } : undefined, workspace: ws, registered: !!project, missing: false })
      seen.add(canonical(wsPath))
    }
    for (const project of this.data.projects) {
      if (!seen.has(canonical(project.path))) {
        rows.push({ project: { ...project }, workspace: undefined, registered: true, missing: true })
      }
    }
    return rows
  }
}

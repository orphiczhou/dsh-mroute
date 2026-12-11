/**
 * assistant_watch：值守定义与只读巡检工具（P4-E / M1）。
 *
 * 只导出工厂 `createWatchTools(ctx, config)`，**由 index.js 注册**（本模块不碰 ctx.tools）。
 * op：
 * - list        列出 watcher（含有效间隔/冷却/静默/最近状态）
 * - add         新增或覆盖（id/kind/target/interval_sec/quiet_hours/cooldown_sec/max_per_day…）
 * - remove      删除
 * - enable / disable
 * - run_once    立即执行一次 check 并返回结果，**不唤醒、不写 last_run/fingerprint**
 * - events      读最近审计事件
 * - status      运行态（loop 是否在跑、预算、定义数）
 *
 * 红线：本工具不写任何业务文件、不改配置、不对外发送、不花钱、不批 gate；
 * add/remove/enable/disable 只改 $DSH_HOME/personal-core/watch/ 下的值守定义。
 */
import { errorMessage } from '../format.js'
import { dshHome } from '../paths.js'
import { readConfigValue } from '../config-value.js'
import { CHECK_KINDS, formatCheckResult, runCheck } from './checks.js'
import {
  WatchState,
  normalizeQuietHours,
  effectiveIntervalSec,
  watchersFile,
} from './state.js'
import { buildCheckContext, getWatchLoopStatus, pickWatchOption } from './runner.js'

function fail(code, message, hint) {
  const error = new Error(`${code}: ${message}${hint ? `（${hint}）` : ''}`)
  error.code = code
  throw error
}

function watchHome(config) {
  return String(pickWatchOption(config, 'home_dir', dshHome()))
}

/**
 * 创建工具数组（当前只有 assistant_watch）。
 * @param {{ctx: object, config?: object}} deps
 * @returns {Array<object>}
 */
export function createWatchTools({ ctx, config = {} } = {}) {
  const stateFor = () => new WatchState(watchHome(config), {
    ctx,
    now: typeof pickWatchOption(config, 'now', null) === 'function'
      ? pickWatchOption(config, 'now', null)
      : () => Date.now(),
  })

  const tool = {
    name: 'assistant_watch',
    description:
      '值守（主动巡检）管理：只读 check（fs-changed/git-dirty/job-failed/subagent-pending/goal-stale/schedule-due）' +
      '按间隔巡检，命中后把简报投递到专用值守会话（不占主会话）。' +
      '自动路径只读：写文件/改配置/对外发送/花钱/批 gate 永不自动。' +
      'op=list|add|remove|enable|disable|run_once|events|status。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: {
          type: 'string',
          enum: ['list', 'add', 'remove', 'enable', 'disable', 'run_once', 'events', 'status'],
          description: '操作：list/add/remove/enable/disable/run_once/events/status',
        },
        id: { type: 'string', description: 'watcher id（add/remove/enable/disable/run_once 用；小写字母/数字/_/-）' },
        kind: {
          type: 'string',
          enum: CHECK_KINDS,
          description: `check 类型：${CHECK_KINDS.join(' | ')}`,
        },
        title: { type: 'string', description: '简报标题（缺省=id）' },
        target: { type: 'string', description: '目标：fs-changed/git-dirty 为绝对路径；其它 kind 可省略' },
        interval_sec: { type: 'number', description: '巡检间隔秒（≥60，默认 300；实际=max(interval_sec,min_interval_sec)）' },
        min_interval_sec: { type: 'number', description: '最小间隔秒（≥60，默认 60）' },
        quiet_hours: { type: 'string', description: '静默时段 "23:00-08:00"（跨夜合法；空串=无静默）' },
        cooldown_sec: { type: 'number', description: '同指纹冷却秒（默认 1800，0=不去重）' },
        max_per_day: { type: 'number', description: '单 watcher 每日最多提醒次数（默认 6，1..100）' },
        hint: { type: 'string', description: '简报里的处置建议（缺省按 kind 给默认句）' },
        enabled: { type: 'boolean', description: 'add 时是否立即启用（默认 true）' },
        limit: { type: 'number', description: 'events 读取条数（默认 20，1..200）' },
      },
      required: ['op'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const op = String(args?.op ?? '')
      const state = stateFor()
      switch (op) {
        case 'list': return opList(state)
        case 'add': return opAdd(state, args)
        case 'remove': return opRemove(state, args)
        case 'enable': return opSetEnabled(state, args, true)
        case 'disable': return opSetEnabled(state, args, false)
        case 'run_once': return opRunOnce(state, args, ctx, config)
        case 'events': return opEvents(state, args)
        case 'status': return opStatus(state)
        default: fail('E_WATCH_OP', `未知 op：${op || '(空)'}`, '可用 list/add/remove/enable/disable/run_once/events/status')
      }
    },
  }
  return [tool]
}

function opList(state) {
  const list = state.list().map((watcher) => ({
    id: watcher.id,
    kind: watcher.kind,
    title: watcher.title,
    enabled: watcher.enabled,
    target: watcher.target,
    interval_sec: effectiveIntervalSec(watcher),
    quiet_hours: watcher.quiet_hours,
    cooldown_sec: watcher.cooldown_sec,
    max_per_day: watcher.max_per_day,
    last_run: watcher.last_run,
    last_notified_at: watcher.last_notified_at,
    fail_count: watcher.fail_count,
    next_retry_at: watcher.next_retry_at,
    today_notified: state.notifiedToday(watcher.id),
  }))
  return {
    ok: true,
    file: watchersFile(state.homeDir),
    count: list.length,
    watchers: list,
  }
}

function opAdd(state, args) {
  const id = String(args?.id ?? '').trim()
  if (id === '') fail('E_WATCH_PARAM', 'add 需要 id', '例：assistant_watch op=add id=docs kind=fs-changed target=D:\\repo\\docs')
  const kind = String(args?.kind ?? '').trim()
  if (!CHECK_KINDS.includes(kind)) fail('E_WATCH_PARAM', `kind 必须是 ${CHECK_KINDS.join('/')}`, String(kind))
  if ((kind === 'fs-changed' || kind === 'git-dirty') && String(args?.target ?? '').trim() === '') {
    fail('E_WATCH_PARAM', `${kind} 需要 target 路径`, 'target 必须是绝对路径（目录或 git 仓库）')
  }
  const interval = args?.interval_sec === undefined ? undefined : Number(args.interval_sec)
  if (interval !== undefined && (!Number.isFinite(interval) || interval < 60)) {
    fail('E_WATCH_PARAM', 'interval_sec 必须 ≥60', '宿主每 60s 才心跳一次')
  }
  let quietRaw
  if (args?.quiet_hours !== undefined) {
    const text = String(args.quiet_hours).trim()
    quietRaw = text === '' ? null : text
    if (quietRaw !== null) {
      try { normalizeQuietHours(quietRaw, { strict: true }) } catch (error) { fail('E_WATCH_PARAM', errorMessage(error)) }
    }
  }
  const input = {
    id,
    kind,
    title: args?.title,
    target: args?.target === undefined ? undefined : String(args.target),
    interval_sec: interval,
    min_interval_sec: args?.min_interval_sec === undefined ? undefined : Number(args.min_interval_sec),
    quiet_hours: quietRaw,
    cooldown_sec: args?.cooldown_sec === undefined ? undefined : Number(args.cooldown_sec),
    max_per_day: args?.max_per_day === undefined ? undefined : Number(args.max_per_day),
    hint: args?.hint,
    enabled: args?.enabled,
  }
  let created
  let watcher
  try {
    ;({ created, watcher } = state.add(input))
  } catch (error) {
    fail('E_WATCH_PARAM', errorMessage(error))
  }
  state.event('watcher.add', { id: watcher.id, kind: watcher.kind, updated: !created })
  const intervalNote = args?.interval_sec === undefined
    ? `未指定 interval_sec，按默认 300s（最小 60s，实际 ${effectiveIntervalSec(watcher)}s）`
    : `巡检间隔 ${effectiveIntervalSec(watcher)}s`
  return {
    ok: true,
    created,
    watcher,
    note: created
      ? `已新增；${intervalNote}；下一个 60s 心跳开始巡检`
      : `同 id 已存在，已覆盖定义（保留运行态字段）；${intervalNote}`,
  }
}

function opRemove(state, args) {
  const id = String(args?.id ?? '').trim()
  if (id === '') fail('E_WATCH_PARAM', 'remove 需要 id')
  const removed = state.remove(id)
  if (!removed) fail('E_WATCH_NOT_FOUND', `watcher 不存在：${id}`)
  state.event('watcher.remove', { id })
  return { ok: true, removed: id }
}

function opSetEnabled(state, args, enabled) {
  const id = String(args?.id ?? '').trim()
  if (id === '') fail('E_WATCH_PARAM', `${enabled ? 'enable' : 'disable'} 需要 id`)
  const watcher = state.setEnabled(id, enabled)
  if (!watcher) fail('E_WATCH_NOT_FOUND', `watcher 不存在：${id}`)
  state.event(enabled ? 'watcher.enable' : 'watcher.disable', { id })
  return { ok: true, watcher: { id: watcher.id, enabled: watcher.enabled } }
}

async function opRunOnce(state, args, ctx, config) {
  const id = String(args?.id ?? '').trim()
  if (id === '') fail('E_WATCH_PARAM', 'run_once 需要 id')
  const watcher = state.get(id)
  if (!watcher) fail('E_WATCH_NOT_FOUND', `watcher 不存在：${id}`)
  const result = await runCheck(watcher.kind, watcher, buildCheckContext(ctx, config), {})
  return {
    ok: true,
    id: watcher.id,
    kind: watcher.kind,
    hit: result.hit,
    fingerprint: result.fingerprint,
    summary: result.summary,
    evidence: result.evidence,
    text: formatCheckResult(watcher.kind, result),
    note: 'run_once 只读执行一次，不唤醒、不改变 last_run/last_fingerprint/预算',
  }
}

function opEvents(state, args) {
  const limit = Number(args?.limit ?? 20)
  const events = state.readEvents(Number.isFinite(limit) ? limit : 20)
  return {
    ok: true,
    file: state.eventsPath,
    count: events.length,
    events,
    text: events.map((event) => JSON.stringify(event)).join('\n'),
  }
}

function opStatus(state) {
  return {
    ok: true,
    loop: getWatchLoopStatus(),
    store: state.status(),
    file: watchersFile(state.homeDir),
  }
}

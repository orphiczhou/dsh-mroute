/**
 * P3 round-2：shell.js 渲染层回归断言（无 DOM）。
 *
 * - 菜单几何：从 shell.js 的 MENU-GEOMETRY 标记块抽出纯函数逐边界求值
 *   （下开 / 上翻 / 两侧都不够时封顶滚动 / 水平夹紧）。
 * - 接线：用源码正则锁定必须存在的调用链（失焦真停录、mic 点击停录走
 *   insert-only、mic 与 prompt 等高、新建会话 pending 行），防止后续重构把
 *   本轮修复悄悄拿掉。这些是"接线"断言，几何与语义分别由纯单测覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const shellSource = readFileSync(path.join(root, 'dist', 'helper', 'assets', 'shell.js'), 'utf8')
const cssSource = readFileSync(path.join(root, 'dist', 'helper', 'assets', 'floating.css'), 'utf8')

function extractBlock(source, start, end) {
  const from = source.indexOf(start)
  assert.notEqual(from, -1, `missing marker: ${start}`)
  const to = source.indexOf(end, from)
  assert.notEqual(to, -1, `missing marker: ${end}`)
  return source.slice(from + start.length, to)
}

const geometrySource = extractBlock(shellSource, '// P3 F10 MENU-GEOMETRY-START', '// P3 F10 MENU-GEOMETRY-END')
const placePermissionMenu = new Function(`${geometrySource}; return placePermissionMenu`)()

const bounds = (width = 436, height = 640) => ({ left: 0, top: 0, right: width, bottom: height })

test('菜单首选下开：下方空间足够时 top = 触发钮底 + 4px', () => {
  const box = placePermissionMenu(
    { left: 300, top: 20, width: 40, height: 24 },
    { width: 120, height: 180 },
    bounds()
  )
  assert.equal(box.placement, 'down')
  assert.equal(box.top, 48)
  assert.equal(box.maxHeight, 0)
  // 右缘对齐触发钮：300 + 40 - 120 = 220，且不越界。
  assert.equal(box.left, 220)
})

test('菜单下方不够、上方够：向上翻，菜单底边贴触发钮上方 4px', () => {
  const box = placePermissionMenu(
    { left: 300, top: 118, width: 40, height: 24 },
    { width: 120, height: 100 },
    bounds(436, 160)
  )
  assert.equal(box.placement, 'up')
  assert.equal(box.top, 14)
  assert.equal(box.top + 100, 114) // 触发钮顶 118 - gap 4
  assert.equal(box.maxHeight, 0)
})

test('两侧都不够：选空间大的一侧并封顶（菜单内滚动），bottom 不留缝', () => {
  const box = placePermissionMenu(
    { left: 300, top: 150, width: 40, height: 24 },
    { width: 120, height: 180 },
    bounds(436, 220)
  )
  assert.equal(box.placement, 'up')
  assert.equal(box.maxHeight, 138) // 150 - 4 - 8（margin）
  assert.equal(box.top, 8)
  assert.equal(box.top + box.maxHeight, 146) // 触发钮顶 150 - gap 4
  assert.ok(box.maxHeight > 0 && box.maxHeight < 180, '必须封顶并允许菜单内滚动')
})

test('水平夹紧：触发钮贴右缘时菜单不越出面板', () => {
  const box = placePermissionMenu(
    { left: 420, top: 20, width: 10, height: 24 },
    { width: 200, height: 180 },
    bounds()
  )
  assert.equal(box.left, 228) // 436 - 8 - 200
  assert.ok(box.left >= 8)
})

test('水平夹紧：窄面板下菜单从左边距开始而不是负坐标', () => {
  const box = placePermissionMenu(
    { left: 0, top: 20, width: 40, height: 24 },
    { width: 200, height: 180 },
    bounds(160, 640)
  )
  assert.equal(box.left, 8)
})

test('接线：失焦 / 切隐藏 / 会话切换 / 收面板都走真正 stop 路径', () => {
  assert.match(shellSource, /window\.addEventListener\('blur',[\s\S]{0,600}?stopVoiceFromOutside\(\)/)
  assert.match(shellSource, /document\.addEventListener\('visibilitychange',[\s\S]{0,400}?stopVoiceFromOutside\(\)/)
  assert.match(shellSource, /api\.onSession\([\s\S]{0,300}?stopVoiceFromOutside\(\)/)
  assert.match(
    shellSource,
    /async function setExpanded\(next, force = false\) \{[\s\S]{0,1800}?stopVoiceFromOutside\(\)/,
    'collapse must stop the injector hold, not only reset the gesture'
  )
})

test('接线：mic 点击与 Alt 停止同一 insert-only 语义（不再自动发送）', () => {
  const toggleVoice = extractBlock(shellSource, 'function toggleVoice() {', '\n  function ')
  assert.match(toggleVoice, /stopVoiceFromOutside\(/)
  assert.doesNotMatch(toggleVoice, /stopVoice\(\{ clipboard: true \}\)/, 'mic click must not submit')
  const action = extractBlock(shellSource, "if (action === 'stop-insert') {", 'if (action === \'stop-send\')')
  assert.match(action, /stopVoiceFromOutside\(/)
 })

test('接线：Enter 提交前消费 insert-only 窗口', () => {
  assert.match(shellSource, /consumeInsertOnlyEnter\(voiceInsertOnlyUntil/)
  assert.match(shellSource, /if \(insertOnly\.swallow\)[\s\S]{0,200}?preventDefault\(\)/)
})

test('接线：mic 尺寸由 JS 量 prompt 高度写入 --voice-size', () => {
  const sync = extractBlock(shellSource, 'function syncVoiceSize() {', '\n  function ')
  assert.match(sync, /prompt\.getBoundingClientRect\(\)\.height/)
  assert.match(sync, /setProperty\('--voice-size'/)
  const composer = extractBlock(shellSource, 'function syncComposerHeight() {', '\n  function ')
  assert.match(composer, /syncVoiceSize\(\)/)
})

test('CSS：mic 宽=高=--voice-size，prompt 左内边距跟随同一变量', () => {
  const mic = extractBlock(cssSource, '#composer #voice-button {', '\n}\n')
  assert.match(mic, /width:\s*var\(--voice-size/)
  assert.match(mic, /height:\s*var\(--voice-size/)
  assert.match(mic, /border-radius:\s*calc\(var\(--voice-size/)
  assert.match(cssSource, /#prompt \{\s*padding-left:\s*calc\(var\(--voice-size/)
})

test('接线：新建会话走 pending 行 + 对账，且创建后立即乐观插入', () => {
  assert.match(shellSource, /api\.newSession\(\)[\s\S]{0,300}?expectFreshSessionRow\(\)/)
  assert.match(shellSource, /expectStaffSession\(workspaceId, result\.sessionId\)/)
  assert.match(shellSource, /optimistic: true/)
  assert.match(shellSource, /function watchStaffSettle\(/)
  assert.match(cssSource, /\.staff-row\.pending/)
})

test('接线：菜单打开与窗口尺寸变化时重新定位', () => {
  assert.match(shellSource, /if \(permissionOpen\) positionPermissionMenu\(\)/)
  assert.match(shellSource, /positionPermissionMenu\(\)\n\s*\}\)/)
  assert.match(shellSource, /permissionMenu\.style\.maxHeight/)
})

const watchPolicySource = extractBlock(shellSource, '// P3 F9 WATCH-POLICY-START', '// P3 F9 WATCH-POLICY-END')
const staffWatchDecision = new Function(`${watchPolicySource}; return staffWatchDecision`)()

test('F9 round-2c：对账窗口 10–12s、轮询 600–800ms（覆盖宿主 ~6s 创建）', () => {
  const watch = Number(/const STAFF_CREATE_WATCH_MS = (\d+)/.exec(shellSource)?.[1])
  const poll = Number(/const STAFF_CREATE_POLL_MS = (\d+)/.exec(shellSource)?.[1])
  assert.ok(watch >= 10000 && watch <= 12000, `watch window ${watch}ms must cover the ~6s host create`)
  assert.ok(poll >= 600 && poll <= 800, `poll ${poll}ms must stay in the 600-800ms band`)
})

test('F9 round-2c：3.2s 无真实行不放弃、6s 命中才结算、11s 超窗转未确认', () => {
  // The old 3.2s deadline dropped the row at 3.2s although the real row shows at ~6s.
  assert.equal(staffWatchDecision({ elapsed: 3200, settled: false, deadline: 11000 }), 'poll')
  assert.equal(staffWatchDecision({ elapsed: 6000, settled: true, deadline: 11000 }), 'settled')
  assert.equal(staffWatchDecision({ elapsed: 11000, settled: false, deadline: 11000 }), 'unconfirmed')
  assert.equal(staffWatchDecision({ elapsed: 12000, settled: false, deadline: 11000 }), 'unconfirmed')
})

test('F9 round-2c：超窗不静默消失——mark 保留行 + showHint，watch 超窗分支不 drop', () => {
  const mark = extractBlock(shellSource, 'function markOptimisticUnconfirmed(', '\n  function ')
  assert.match(mark, /entry\.unconfirmed = true/)
  assert.match(mark, /showHint\(messages\.staffCreateSlow\)/)
  assert.doesNotMatch(mark, /dropOptimisticStaff/, 'unconfirmed rows must stay visible')
  const watch = extractBlock(shellSource, 'function watchStaffSettle(', 'function expectFreshSessionRow')
  assert.match(
    watch,
    /if \(decision === 'unconfirmed'\) \{\s*markOptimisticUnconfirmed\(token\)\s*return\s*\}/,
    'the deadline branch must keep the row'
  )
})

test('F9 round-2c：真实行出现后按 sessionId 去重，渲染前先 prune', () => {
  const prune = extractBlock(shellSource, 'function pruneOptimisticStaff(', '\n  function ')
  assert.match(prune, /staffHasSession\(entry\.sessionId, \{ real: true \}\)/)
  assert.match(prune, /optimisticStaff\.splice\(index, 1\)/)
  const render = extractBlock(shellSource, 'function renderStaffSessions() {', 'function filterStaffNodes')
  assert.match(render, /pruneOptimisticStaff\(\)/, 'render must reconcile before drawing')
})

test('F9 round-2c：超窗行渲染「未确认」类与标题，且计入行数', () => {
  const placeholder = extractBlock(shellSource, 'function appendStaffPlaceholder(', '\n  /**')
  assert.match(placeholder, /staff-row pending unconfirmed/)
  assert.match(placeholder, /messages\.staffUnconfirmed/)
  const node = extractBlock(shellSource, 'function appendStaffNode(', 'function staffStatusText')
  assert.match(node, /optimisticStateOf\(node\.sessionId\)/)
  assert.match(node, /messages\.staffCreating/)
  assert.match(cssSource, /\.staff-row\.pending\.unconfirmed/)
})

test('接线：Escape / Space 停止也走 insert-only（R9 凡停止皆插入）', () => {
  const keydown = shellSource.slice(
    shellSource.indexOf('Space stops an active voice cycle'),
    shellSource.indexOf("newConversation.addEventListener('click'")
  )
  assert.ok(keydown.length > 0, 'keydown block must exist')
  assert.match(keydown, /event\.key === 'Escape'[\s\S]{0,240}?stopVoiceFromOutside\(\)/)
  assert.match(keydown, /event\.code !== 'Space'[\s\S]{0,400}?stopVoiceFromOutside\(\)/)
  assert.doesNotMatch(keydown, /voiceGesture\.reset\(\)/, 'reset() alone bypasses the insert-only window')
  assert.doesNotMatch(keydown, /stopVoice\(\{ clipboard: true \}\)/, 'direct stop() auto-submits')
})

import { renderMarkdown } from './markdown.js'
import {
  processLabel, reasoningSummary, processTitle, toolTitle, toolLabels, classifyTool, deriveSummary,
  formatToolBody, terminalCardModel, terminalFailed, terminalCopyText, readCardModel, readCopyText,
  searchCardModel, searchCopyText, webCardModel, diffCardModel, diffTotals, diffLines,
  usageLabels, tokenUsageTotal, formatTokenCount,
} from './transcript-model.js'
import { upgradeCodeBlocks } from './highlight.js'
import { typesetMath } from './math.js'
import {
  icon, THINK, CHEVRON_DOWN, CHEVRON_UP, SEARCH, GLOBE, BROWSE, EDIT, CODE, API, SPARKLE, COPY, CHECK, CLOSE, stateSpinner,
} from './icons.js'
// P3 R9: alt/ctrl tap semantics come from the shared voice gesture module
// (lib/voice/voice-gesture.js, owned by voice-core).
import {
  createVoiceGesture,
  externalStopAction,
  consumeInsertOnlyEnter,
} from '../../../lib/voice/voice-gesture.js'

const api = window.dshOrb
/** P3 R9: one gesture tracker for the right-Alt / right-Ctrl hotkey edges. */
const voiceGesture = createVoiceGesture({ now: () => Date.now() })
const COLLAPSE_MS = 180
const ANIMATION_MS = 300
const HINT_MS = 2600
const FOCUS_RECHECK_MS = 600
const STAFF_SYNC_MS = 800
const STAFF_RECONCILE_MS = 1500
const QUOTA_PEEK_CLOSE_MS = 300
// P3 F3: how long a board expand may be deferred so a fast ball entry (12px ring
// -> ball) can still resolve into a quota peek instead of the whole panel.
const EXPAND_INTENT_DELAY_MS = 150
// P3 F9: after a staff session is created through the host, poll for its row.
// The host staff cache (STAFF_CACHE_MS=1500 in dist/host/index.js) can serve a
// pre-create snapshot, and the post-create forced read may still land on it.
const STAFF_CREATE_WATCH_MS = 11000
const STAFF_CREATE_POLL_MS = 700
const VOICE_INSERT_ONLY_MS = 3000
// P6: how long a stop waits for WeChat to finish dictating into the composer, the
// poll step (was 250ms), and how long the text must stay unchanged before a
// Ctrl-release stop submits it (WeChat streams fragments, so sending on the first
// fragment would cut the sentence).
const VOICE_SETTLE_MS = 2500
const VOICE_STOP_POLL_MS = 60
const VOICE_SEND_SETTLE_MS = 120
// P6: a start request that never answers must not leave the composer busy forever.
const VOICE_START_TIMEOUT_MS = 6000
const DOCK_HOVER_DELAY_MS = 800
const DOCK_DRAG_OFF_PX = 24
const COMPOSER_MIN_PX = 72
const COMPOSER_LINE_PX = 20
// P3 R7: the growth cap is now derived from the live prompt line height
// (COMPOSER_MIN_PX + 3 lines), so the old fixed MAX constant is gone.
const RECOMMENDED_SUFFIX = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i
const PERMISSION_PRESETS = ['read-only', 'workspace-write', 'danger-full-access']
const AGENT_STOP_ICON = '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" stroke="none"></rect>'
const AGENT_ALERT_ICON = '<path d="M8 2.2L14.6 13.4H1.4L8 2.2Z" stroke="currentColor" stroke-linejoin="round"></path><path d="M8 6.6V9.4" stroke="currentColor"></path><path d="M8 11.4V11.5" stroke="currentColor" stroke-linecap="round"></path>'

const zh = {
  title: '桌面 agent',
  stop: '停止',
  fresh: '新建',
  history: '历史',
  historyEmpty: '还没有 Computer Use 对话。',
  untitled: '未命名对话',
  staff: '项目/会话',
  tabSessions: '会话',
  tabProjects: '项目',
  staffEmpty: '暂无会话',
  staffNoMatch: '没有匹配的会话',
  staffSearch: '搜索会话…',
  timeJustNow: '刚刚',
  timeMinuteUnit: ' 分钟前',
  timeHourUnit: ' 小时前',
  timeDayUnit: ' 天前',
  staffMoreSessions: '另有 {count} 个较早会话未列出',
  staffChildCount: '{count} 个子会话',
  staffRunningCount: '{count} 个运行中',
  staffNewSession: '在此工作区新建会话',
  staffNewSessionFailed: '新建会话失败：{reason}',
  staffCreating: '正在创建会话…',
  staffUnconfirmed: '未确认的新会话（稍后自动刷新）',
  staffCreateSlow: '新会话已创建，但会话列表还没同步（通常数秒），稍后会自动刷新',
  untitledWorkspace: '未分组工作区',
  staffProjects: '项目册',
  staffLoadFailed: '会话快照加载失败：{reason}',
  staffOpenFailed: '会话面板暂时打不开：{reason}',
  staffClose: '关闭',
  voiceTitle: '语音输入：点一下开始，再点或空格停止，Esc 也可停止',
  pinOn: '取消钉住（失焦自动收起）',
  pinOff: '钉在最上层（失焦不收起）',
  windowMaximize: '最大化面板',
  windowRestore: '还原面板',
  voiceActiveTitle: '停止语音输入',
  voiceStartFailed: '语音输入没能开始：{reason}',
  voiceStopFailed: '语音输入没能停止：{reason}',
  clipboardRecovered: '已从剪贴板取回',
  clipboardEmpty: '微信转写没有落到输入框，剪贴板里也没有可用文本',
  clipboardStale: '没有检测到新的语音文本（剪贴板内容未变化，已跳过）',
  placeholder: '向桌面 agent 发送消息…',
  accessReadOnly: '仅可查看',
  accessWrite: '工作区内修改',
  accessFull: '完全权限',
  cancel: '放弃',
  skip: '跳过',
  next: '下一题',
  submit: '提交',
  prev: '上一题',
  recommended: '推荐',
  custom: '输入你的答案',
  incomplete: '请先完成这道问题。',
  unanswered: '请选择一个选项或填写自定义答案。',
  think: '思考',
  running: '运行中',
  stopped: '已停止',
  failed: '失败',
  tooLong: '最多 8000 个字符，已保留输入。',
  truncated: '已截断',
  chipDismiss: '移除',
  lassoTitle: '圈选截图',
  lassoMeta: '{w} × {h}',
  lassoReject: '没有闭合，再画一圈',
  lassoDismissed: '已取消圈选截图',
  quotaTitle: '多渠道额度',
  quotaRefreshed: '更新于 {at}',
  quotaOpen: '在主窗口打开额度面板',
  quotaUnavailable: '额度快照暂不可用',
  workLocked: '悬浮球 Agent 执行期间不能切换对话',
  historyLocked: 'Agent 执行期间不能查看历史对话',
  newLocked: 'Agent 执行期间不能新建对话',
  tccTitle: '使用桌面 agent 需要两项 Mac 权限',
  tccAppHint: '在列表里打开 {name}。',
  tccScreenName: '屏幕录制',
  tccScreenReason: '让 agent 看见当前窗口。',
  tccScreenPath: '系统设置 → 隐私与安全性 → 屏幕录制',
  tccScreenOpen: '打开「屏幕录制」设置',
  tccAccessibilityName: '辅助功能',
  tccAccessibilityReason: '让 agent 点击和输入。',
  tccAccessibilityPath: '系统设置 → 隐私与安全性 → 辅助功能',
  tccAccessibilityOpen: '打开「辅助功能」设置',
  tccStatusMissing: '未开启',
  tccStatusGranted: '已开启',
  tccStatusNeedsRelaunch: '已开启，请退出后重开',
  tccFooter: '打开开关后，请完全退出 {name} 再打开。只关主窗口无效。插件不能替你重启官方应用。',
  tccLater: '稍后',
  tccDismiss: '关闭',
  agentRunning: '运行中',
  agentDone: '已完成',
  agentStopped: '已停止',
  agentEnded: '已结束',
  agentFrom: '来自对话',
  agentDir: '工作目录',
  agentOpen: '点击在主窗口打开',
  agentDismiss: '移除这张书签（不打开主窗口）',
  noticeTitle: '后台任务报告',
  localBadge: '未计入对话',
  localBadgeTitle: '这段内容只在屏幕上，不进入对话历史，模型也看不到',
  jumpToLatest: '回到底部',
}
const en = {
  title: 'Desktop agent',
  stop: 'Stop',
  fresh: 'New',
  history: 'History',
  historyEmpty: 'No Computer Use chats yet.',
  untitled: 'Untitled',
  staff: 'Projects/sessions',
  tabSessions: 'Sessions',
  tabProjects: 'Projects',
  staffEmpty: 'No sessions',
  staffNoMatch: 'No matching sessions',
  staffSearch: 'Search sessions…',
  timeJustNow: 'just now',
  timeMinuteUnit: 'm ago',
  timeHourUnit: 'h ago',
  timeDayUnit: 'd ago',
  staffMoreSessions: '{count} older sessions not listed',
  staffChildCount: '{count} sub-sessions',
  staffRunningCount: '{count} running',
  staffNewSession: 'New session in this workspace',
  staffNewSessionFailed: 'Could not create a session: {reason}',
  staffCreating: 'Creating session…',
  staffUnconfirmed: 'New session not confirmed yet (will refresh)',
  staffCreateSlow: 'The session was created but the list has not caught up yet (usually a few seconds); it will refresh automatically',
  untitledWorkspace: 'Ungrouped workspace',
  staffProjects: 'Project book',
  staffLoadFailed: 'Session snapshot failed: {reason}',
  staffOpenFailed: 'The session drawer is unavailable: {reason}',
  staffClose: 'Close',
  voiceTitle: 'Voice input: click to start, click again or Space to stop, Esc works too',
  pinOn: 'Unpin (auto-hide when focus leaves)',
  pinOff: 'Pin on top (keep open without focus)',
  windowMaximize: 'Maximize panel',
  windowRestore: 'Restore panel',
  voiceActiveTitle: 'Stop voice input',
  voiceStartFailed: 'Voice input could not start: {reason}',
  voiceStopFailed: 'Voice input could not stop: {reason}',
  clipboardRecovered: 'Recovered from the clipboard',
  clipboardEmpty: 'The transcription did not land in the input and the clipboard has no usable text',
  clipboardStale: 'No new speech text detected (clipboard unchanged, skipped)',
  placeholder: 'Ask the desktop agent…',
  accessReadOnly: 'Read Only',
  accessWrite: 'Workspace Write',
  accessFull: 'Full access',
  cancel: 'Dismiss',
  skip: 'Skip',
  next: 'Next',
  submit: 'Submit',
  prev: 'Previous question',
  recommended: 'Recommended',
  custom: 'Type your answer',
  incomplete: 'Please complete this question first.',
  unanswered: 'Please select an option or enter a custom answer.',
  think: 'Think',
  running: 'Running',
  stopped: 'Stopped',
  failed: 'Failed',
  tooLong: 'Limit is 8000 characters. The text was kept.',
  truncated: 'truncated',
  chipDismiss: 'Remove',
  lassoTitle: 'Screen selection',
  lassoMeta: '{w} × {h}',
  lassoReject: 'Stroke did not close — circle again',
  lassoDismissed: 'Screen selection removed',
  quotaTitle: 'Multi-channel quota',
  quotaRefreshed: 'Updated {at}',
  quotaOpen: 'Open the quota panel in the main window',
  quotaUnavailable: 'Quota snapshot unavailable',
  workLocked: 'Cannot switch conversations while the floating-ball agent is working',
  historyLocked: 'History is unavailable while the agent is working',
  newLocked: 'A new conversation cannot start while the agent is working',
  tccTitle: 'Desktop agent needs two Mac permissions',
  tccAppHint: 'In the list, turn on {name}.',
  tccScreenName: 'Screen Recording',
  tccScreenReason: 'Lets the agent see the current window.',
  tccScreenPath: 'System Settings → Privacy & Security → Screen Recording',
  tccScreenOpen: 'Open Screen Recording settings',
  tccAccessibilityName: 'Accessibility',
  tccAccessibilityReason: 'Lets the agent click and type.',
  tccAccessibilityPath: 'System Settings → Privacy & Security → Accessibility',
  tccAccessibilityOpen: 'Open Accessibility settings',
  tccStatusMissing: 'Off',
  tccStatusGranted: 'On',
  tccStatusNeedsRelaunch: 'On — quit and reopen',
  tccFooter: 'After the switches are on, quit {name} completely and open it again. Closing the main window does not quit. This plugin cannot restart the official app.',
  tccLater: 'Later',
  tccDismiss: 'Dismiss',
  agentRunning: 'Running',
  agentDone: 'Done',
  agentStopped: 'Stopped',
  agentEnded: 'Ended',
  agentFrom: 'From chat',
  agentDir: 'Folder',
  agentOpen: 'Click to open in the main window',
  agentDismiss: 'Remove this bookmark without opening the main window',
  noticeTitle: 'Background task report',
  localBadge: 'Not in the conversation',
  localBadgeTitle: 'This stays on screen only. It never enters the chat history, and the model cannot see it.',
  jumpToLatest: 'Jump to latest',
}

const PROMPT_LIMIT = 8000
// The UI language mirrors the main window's, delivered on the appearance
// message; until it arrives the page follows the system like the web client.
let messages = (navigator.language || '').toLowerCase().startsWith('zh') ? zh : en
let chatLabels = toolLabels(messages === zh)
let usageText = usageLabels(messages === zh)

/** Switch the page dictionary; refreshers re-render from the new one. */
function applyLocale(locale) {
  if (locale !== 'zh' && locale !== 'en') return
  const next = locale === 'zh' ? zh : en
  if (next === messages) return
  messages = next
  chatLabels = toolLabels(messages === zh)
  usageText = usageLabels(messages === zh)
  document.documentElement.lang = locale
}

function applyColorScheme(dark) {
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  // Theme sheets key dark overrides on body[data-ds-dark-theme], as in Harness.
  document.body.toggleAttribute('data-ds-dark-theme', dark)
}

const colorScheme = window.matchMedia('(prefers-color-scheme: dark)')
applyColorScheme(colorScheme.matches)
colorScheme.addEventListener('change', () => applyColorScheme(colorScheme.matches))

function promptText(prompt) {
  return (prompt.innerText ?? prompt.textContent ?? '').replaceAll('\u00a0', ' ')
}

function composeSend(instruction, selection) {
  if (selection === '') return instruction
  const joiner = '\n\n'
  const room = PROMPT_LIMIT - instruction.length - joiner.length
  if (room <= 0) return instruction
  const mark = `\n${messages.truncated}`
  let body = selection
  if (body.length > room) {
    const kept = Math.max(0, room - mark.length)
    body = kept === 0 ? mark.slice(0, room) : `${selection.slice(0, kept)}${mark}`
  }
  return `${instruction}${joiner}${body}`
}

function insertPlainText(prompt, text) {
  if (text === '') return
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return
  prompt.append(text)
}

function editableTarget(node) {
  const element = node?.nodeType === 1 ? node : node?.parentElement
  if (element == null || typeof element.closest !== 'function') return false
  return element.closest('input, textarea, [contenteditable="true"]') !== null
}

function isComposing(event) {
  return event.isComposing === true || event.keyCode === 229
}

function parseRecommendedLabel(label) {
  return RECOMMENDED_SUFFIX.test(label)
    ? { label: label.replace(RECOMMENDED_SUFFIX, ''), recommended: true }
    : { label, recommended: false }
}

function emptyDrafts(questions) {
  return questions.map(() => ({ selected: [], custom: '', skipped: false }))
}

function draftAnswered(draft) {
  return draft.selected.length > 0 || draft.custom.trim() !== ''
}

function draftCompleted(draft) {
  return draftAnswered(draft) || draft.skipped
}

function buildAnswer(questions, drafts) {
  return {
    answers: questions.map((item, index) => {
      const value = drafts[index]
      if (value.skipped) return { id: item.id, selected: [] }
      const custom = value.custom.trim()
      return {
        id: item.id,
        selected: custom === '' || item.multiSelect === true ? value.selected : [],
        ...(custom === '' ? {} : { custom }),
      }
    }),
  }
}

function permissionText(preset) {
  if (preset === 'read-only') return messages.accessReadOnly
  if (preset === 'workspace-write') return messages.accessWrite
  return messages.accessFull
}

/** Page zoom, persisted locally; 1 = the shipped size. */
let fontScale = 1
let fontDec = null
let fontInc = null
const FONT_SCALE_MIN = 0.8
const FONT_SCALE_MAX = 1.4
const FONT_SCALE_STEP = 0.1
const FONT_SCALE_KEY = 'personal-core:font-scale'

function applyFontScale(next) {
  const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, Math.round(next * 10) / 10))
  fontScale = clamped
  // Only the conversation body scales; the top function bar must stay at a
  // fixed size (zoom on <body> used to enlarge the toolbar as well).
  const transcript = document.querySelector('#transcript')
  if (transcript !== null) transcript.style.zoom = String(clamped)
  // P3 R7: the composer input follows the same scale so the prompt stays readable.
  document.body.style.setProperty('--prompt-font-scale', String(clamped))
  if (fontDec !== null) fontDec.disabled = clamped <= FONT_SCALE_MIN + 0.001
  if (fontInc !== null) fontInc.disabled = clamped >= FONT_SCALE_MAX - 0.001
  try { localStorage.setItem(FONT_SCALE_KEY, String(clamped)) } catch { /* storage may be disabled */ }
}

function restoreFontScale() {
  let stored = NaN
  try { stored = Number(localStorage.getItem(FONT_SCALE_KEY)) } catch { /* storage may be disabled */ }
  applyFontScale(Number.isFinite(stored) && stored > 0 ? stored : 1)
}

function main() {
  document.documentElement.lang = messages === zh ? 'zh' : 'en'
  const stop = document.querySelector('#stop')
  const newConversation = document.querySelector('#new-conversation')
  const historyButton = document.querySelector('#history')
  const permissionRoot = document.querySelector('#permission')
  const permissionButton = document.querySelector('#permission-button')
  const permissionLabel = document.querySelector('#permission-label')
  const permissionMenu = document.querySelector('#permission-menu')
  const ball = document.querySelector('#ball')
  const dockTab = document.querySelector('#dock-tab')
  const panel = document.querySelector('#panel')
  const transcript = document.querySelector('#transcript')
  const jumpToLatest = document.querySelector('#transcript-jump')
  /** Whether new content should pull the transcript to the bottom. */
  let followBottom = true
  /** Scroll events caused by our own writes must not be read as the reader scrolling up. */
  let programmaticScrollUntil = 0
  let bottomFrame
  const BOTTOM_EPSILON_PX = 24
  const questionRoot = document.querySelector('#question')
  const questionEyebrow = document.querySelector('#question-eyebrow')
  const questionTitle = document.querySelector('#question-title')
  const questionDetail = document.querySelector('#question-detail')
  const questionOptions = document.querySelector('#question-options')
  const questionCustom = document.querySelector('#question-custom')
  const questionError = document.querySelector('#question-error')
  const questionPager = document.querySelector('#question-pager')
  const questionProgress = document.querySelector('#question-progress')
  const questionPrev = document.querySelector('#question-prev')
  const questionNextNav = document.querySelector('#question-next-nav')
  const questionSkip = document.querySelector('#question-skip')
  const questionContinue = document.querySelector('#question-continue')
  const questionCancel = document.querySelector('#question-cancel')
  const historyList = document.querySelector('#history-list')
  const sessionSearch = document.querySelector('#session-search')
  const sessionSearchInput = document.querySelector('#session-search-input')
  const sessionListBody = document.querySelector('#session-list-body')
  const staffButton = document.querySelector('#staff')
  const staffDrawer = document.querySelector('#staff-drawer')
  const staffDrawerBody = document.querySelector('#staff-drawer-body')
  const sidebar = document.querySelector('#sidebar')
  const sidebarTabHistory = document.querySelector('#sidebar-tab-history')
  const sidebarTabStaff = document.querySelector('#sidebar-tab-staff')
  const sidebarClose = document.querySelector('#sidebar-close')
  const pinButton = document.querySelector('#pin')
  const windowMaximizeButton = document.querySelector('#window-maximize')
  fontDec = document.querySelector('#font-dec')
  fontInc = document.querySelector('#font-inc')
  const voiceButton = document.querySelector('#voice-button')
  const agentStrip = document.querySelector('#agent-strip')
  const status = document.querySelector('#status')
  const ctxUsage = document.querySelector('#ctx-usage')
  // P6: the meter is the DSH session-header shape — an SVG ring plus the percentage,
  // so the text lives next to the ring instead of replacing it.
  const ctxUsageText = document.querySelector('#ctx-usage-text')
  const ctxUsageRing = document.querySelector('#ctx-usage .ctx-ring-value')
  const hint = document.querySelector('#hint')
  const modelChannelsRoot = document.querySelector('#model-channels')
  const modelChannelsToggle = document.querySelector('#model-channels-toggle')
  const modelChannelsLabel = document.querySelector('#model-channels-label')
  const modelChannelsCurrent = document.querySelector('#model-channels-current')
  const modelChannelsBody = document.querySelector('#model-channels-body')
  const modelChannelsEmpty = document.querySelector('#model-channels-empty')
  const modelChannelsGroups = document.querySelector('#model-channels-groups')
  /** Model catalog plus the two tracks the ball can route (overlay and background). */
  let modelCatalog = { groups: [] }
  let overlayModel
  let backgroundModel
  let modelChannelsOpen = false
  const prompt = document.querySelector('#prompt')
  const composer = document.querySelector('#composer')
  applyStaticText()
  restoreFontScale()
  // Verification hook only: the helper appends `?selftest=<tab>` when
  // PERSONAL_CORE_SELFTEST is set, so the sidebar can be inspected headlessly.
  const selftestTab = new URLSearchParams(window.location.search).get('selftest')
  if (selftestTab === 'history' || selftestTab === 'staff') {
    window.setTimeout(() => { setSidebarTab(selftestTab) }, 500)
  }

  let expanded = false
  let resizing = false
  wireResizeGrips()
  let pinned = false
  /** P6.3: a pin the user set by hand outlives the host idle unpin. */
  let userPinned = false
  let voiceHold = false
  let pointerInside = false
  let running = false
  let workLocked = false
  let hintTimer
  let attachedSelection = ''
  /** The lasso screenshot waiting to be sent with the next instruction. */
  let attachedLasso
  let lassoPressing = false
  let lassoActive = false
  let lassoPointerId
  let lassoEnabled = true
  const LASSO_SKINS = ['classic', 'glass', 'theme', 'avatar']
  const LASSO_POSITIONS = [
    'top-left', 'top', 'top-right', 'left', 'right', 'bottom-left', 'bottom', 'bottom-right',
  ]
  const LASSO_MIN_LENGTH = 26
  const LASSO_MAX_LENGTH = 56
  /** A balance needs more room than the length slider's cap; this still fits the ball window. */
  const LASSO_BALANCE_MAX_WIDTH = 72
  const LASSO_DIRECTIONS = {
    'top-left': [-Math.SQRT1_2, -Math.SQRT1_2],
    top: [0, -1],
    'top-right': [Math.SQRT1_2, -Math.SQRT1_2],
    left: [-1, 0],
    right: [1, 0],
    'bottom-left': [-Math.SQRT1_2, Math.SQRT1_2],
    bottom: [0, 1],
    'bottom-right': [Math.SQRT1_2, Math.SQRT1_2],
  }
  let lassoSatellite = {
    skin: 'classic',
    position: 'bottom',
    length: LASSO_MIN_LENGTH,
    balance: true,
    balanceText: null,
  }
  /** Multi-quota rows from the host; empty until the multi source publishes them. */
  let quotaRows = []
  let quotaRefreshedAt = ''
  let quotaPopoverOpen = false
  let quotaBallHover = false
  let quotaPeekCloseTimer
  /** P3 F5: when the last peek retraction started (0 = never). */
  let quotaPeekClosedAt = 0
  /** P3 F3: pending board-expand intent from a collapsed-body entry. */
  let expandIntentTimer
  let tccGateVisible = false
  let processGroup
  let processClock
  let dragging = false
  let skipClick = false
  let skipDockCommit = false
  let suppressExpand = false
  let docked
  let dockHoverArmed = true
  let dockPointerInside = false
  let dockHoverTimer
  let collapseTimer
  let collapseFrame
  let focusRecheckTimer
  /**
   * Pointer bookkeeping. `pointerHeld` spans the whole time a button is down, so
   * enter/leave cannot flip the panel while a gesture is in flight. The renderer
   * never computes a window position: the main process reads the OS cursor on every
   * drag signal, so `pressAt` (client coordinates) only serves the drag threshold
   * and the dock tab's pull-out distance, both measured while the window is static.
   */
  let pointerHeld = false
  let pointerPointerId
  let pressAt = { x: 0, y: 0 }
  let permission = 'danger-full-access'
  let permissionOpen = false
  let historyOpen = false
  /** Which sidebar tab is showing: 'history' | 'staff' | null (closed). */
  let sidebarTab = null
  let agentItems = []
  let agentClock
  let pending
  let sessionId = ''
  let avatarSrc = 'deepseek-avatar-square.gif'
  let historyItems = []
  /** Staff drawer (P2.3): last `GET /.dsh-orb/staff/state` payload. */
  let staffOpen = false
  let staffState
  /** Session pane filters (P2.4): text query and the workspace groups the user folded. */
  let sessionQuery = ''
  const foldedGroups = new Set()
  /** Voice badge (P2.3a): one press is one start/stop cycle; never overlaps. */
  let voiceActive = false
  let voiceBusy = false
  /** P3 B1/M2: a stop is in flight; duplicate external stops must not double-send. */
  let voiceStopPending = false
  /** P3 B1: bumps on every start/stop so a late start response cannot resurrect capture. */
  let voiceCycle = 0
  /** P3 R9: after an alt-stop the trailing WeChat Enter is swallowed once in this window. */
  let voiceInsertOnlyUntil = 0
  /** Push-to-talk state while a right Ctrl/Alt is held. */
  let pttHold
  /** Prompt text when the last voice cycle started — the clipboard fallback key. */
  let voicePromptBefore = ''
  /** Clipboard snapshot at start: only recover text that actually changed. */
  let voiceClipboardBefore = ''
  const blocks = new Map()
  // Last message per block key: the locale refresh re-renders from it.
  const blockData = new Map()
  /** Image refs riding user bubbles, and their already-fetched thumbnails. */
  const userImages = new Map()
  const userImageSrc = new Map()
  let lastTccStatus

  function modelText(zh, en) {
    return messages === zh ? zh : en
  }

  function modelOfSelection(selection) {
    if (selection === null || typeof selection !== 'object') return undefined
    const groups = Array.isArray(modelCatalog?.groups) ? modelCatalog.groups : []
    for (const group of groups) {
      if (group?.id !== selection.provider) continue
      for (const model of Array.isArray(group.models) ? group.models : []) {
        if (model?.id === selection.model) return { group, model }
      }
    }
    return undefined
  }

  function selectedModelName(selection) {
    const found = modelOfSelection(selection)
    if (found !== undefined) return found.model.name || found.model.id
    if (selection === null || typeof selection !== 'object') return ''
    return `${selection.provider || '—'} / ${selection.model || '—'}`
  }

  function effortLabel(selection) {
    const found = modelOfSelection(selection)
    if (found === undefined || typeof selection?.reasoningEffort !== 'string' || selection.reasoningEffort === '') return ''
    const efforts = Array.isArray(found.model.reasoning?.efforts) ? found.model.reasoning.efforts : []
    const match = efforts.find((effort) => effort?.id === selection.reasoningEffort)
    return match?.name || selection.reasoningEffort
  }

  function renderModelChannels() {
    if (modelChannelsRoot === null) return
    const groups = Array.isArray(modelCatalog?.groups) ? modelCatalog.groups : []
    const current = selectedModelName(overlayModel)
    const currentEffort = effortLabel(overlayModel)
    modelChannelsLabel.textContent = '模型渠道'
    modelChannelsCurrent.textContent = current
      ? `${current}${currentEffort ? ` · ${currentEffort}` : ''}`
      : '未选择'
    modelChannelsToggle.setAttribute('aria-expanded', String(modelChannelsOpen))
    if (overlayModel !== null && typeof overlayModel === 'object') {
      modelChannelsToggle.title = `${overlayModel.provider || ''} / ${overlayModel.model || ''}`
    } else {
      modelChannelsToggle.removeAttribute('title')
    }
    modelChannelsBody.hidden = !modelChannelsOpen
    // R1: the pill's text just changed; re-measure whether row 1 can host it.
    syncModelInline()

    if (!modelChannelsOpen) return
    modelChannelsGroups.textContent = ''
    if (groups.length === 0) {
      modelChannelsEmpty.hidden = false
      modelChannelsEmpty.textContent = '没有可用的模型渠道。'
      return
    }
    modelChannelsEmpty.hidden = true

    const appendTrack = (role, selection, title) => {
      const heading = document.createElement('p')
      heading.className = 'model-channel-role'
      heading.textContent = title
      modelChannelsGroups.append(heading)
      const apply = (next) => {
        if (role === 'overlay') overlayModel = next
        else backgroundModel = next
        api.selectModel?.(role, next)
        // Picking a model (or its effort) is the end of the interaction: close the
        // dropdown instead of leaving it hanging open over the conversation.
        modelChannelsOpen = false
        renderModelChannels()
      }
      for (const group of groups) {
        if (group === null || typeof group !== 'object') continue
        const groupTitle = document.createElement('h4')
        groupTitle.textContent = group.name || group.id || ''
        const wrap = document.createElement('div')
        wrap.className = 'model-channel-group'
        wrap.append(groupTitle)
        for (const model of Array.isArray(group.models) ? group.models : []) {
          if (model === null || typeof model !== 'object') continue
          const selected = selection !== null && typeof selection === 'object' &&
            selection.provider === group.id && selection.model === model.id
          const efforts = Array.isArray(model.reasoning?.efforts) ? model.reasoning.efforts : []
          const defaultEffort = typeof model.reasoning?.defaultEffort === 'string'
            ? model.reasoning.defaultEffort
            : (typeof efforts[0]?.id === 'string' ? efforts[0].id : undefined)
          const currentEffort = selected && typeof selection?.reasoningEffort === 'string'
            ? selection.reasoningEffort
            : defaultEffort

          const row = document.createElement('div')
          row.className = 'model-channel-row'
          row.setAttribute('aria-current', String(selected))
          const pick = document.createElement('button')
          pick.type = 'button'
          pick.className = 'model-channel-pick'
          const check = document.createElement('span')
          check.className = 'model-channel-check'
          check.textContent = '✓'
          const name = document.createElement('span')
          name.className = 'model-channel-name'
          name.textContent = model.name || model.id || ''
          const provider = document.createElement('span')
          provider.className = 'model-channel-provider'
          provider.textContent = group.id || ''
          pick.append(check, name, provider)
          pick.addEventListener('click', () => {
            const next = { provider: group.id, model: model.id }
            if (typeof pick.parentElement?.querySelector('select')?.value === 'string') {
              next.reasoningEffort = pick.parentElement.querySelector('select').value
            } else if (defaultEffort !== undefined) {
              next.reasoningEffort = defaultEffort
            }
            apply(next)
          })
          row.append(pick)

          if (efforts.length > 0) {
            const select = document.createElement('select')
            select.className = 'model-channel-effort'
            select.title = '思考深度'
            select.setAttribute('aria-label', `${model.name || model.id} 思考深度`)
            for (const effort of efforts) {
              if (effort === null || typeof effort !== 'object' || typeof effort.id !== 'string') continue
              const option = document.createElement('option')
              option.value = effort.id
              option.textContent = effort.name || effort.id
              select.append(option)
            }
            select.value = currentEffort || ''
            select.addEventListener('change', () => {
              const next = { provider: group.id, model: model.id }
              if (select.value !== '') next.reasoningEffort = select.value
              apply(next)
            })
            row.append(select)
          }
          wrap.append(row)
        }
        modelChannelsGroups.append(wrap)
      }
    }

    appendTrack('overlay', overlayModel, '对话模型')
    appendTrack('background', backgroundModel, '后台模型')
  }

  /**
   * R1: keep the model pill on row 1 (col 5) only while the measured row-1 cluster plus
   * the pill's natural width still fit the bar. Re-runs on every model/permission text
   * change and on every #topbar resize (ResizeObserver below); a static media query
   * would misfire whenever the model name or the permission label changes length.
   */
  /**
   * P6.5: below this many device pixels a single row cannot hold seven controls
   * plus the permission chip — the grid would overflow and the chip would paint
   * over the meter. Stack into three rows instead.
   */
  function syncTopbarLayout() {
    const bar = document.querySelector('#topbar')
    if (bar === null) return
    const narrow = bar.clientWidth > 0 && bar.clientWidth < 380
    document.body.classList.toggle('topbar-narrow', narrow)
    syncModelInline()
  }

  function syncModelInline() {
    const bar = document.querySelector('#topbar')
    const pill = document.querySelector('#model-channels')
    if (bar === null || pill === null) return
    const others = ['#history', '#staff', '#pin', '#permission', '#font-size', '#new-conversation', '#window-controls']
    const used = others.reduce((sum, selector) => {
      const el = document.querySelector(selector)
      return sum + (el === null ? 0 : el.offsetWidth)
    }, 0)
    const gaps = 7 * 6 // 8 grid columns => 7 gaps at the 6px column-gap
    const pillNatural = pill.scrollWidth
    document.body.classList.toggle('model-inline', !document.body.classList.contains('topbar-narrow') && used + gaps + pillNatural <= bar.clientWidth)
  }

  /**
   * Re-apply every static label. Called at startup and on locale changes;
   * dynamic regions (permission, history, question, TCC gate, transcript) are
   * refreshed separately from their stored state.
   */
  /** Drag the panel edges ourselves: the transparent frameless window has no native resize border. */
  function wireResizeGrips() {
    const grips = document.querySelector('#resize-grips')
    if (!grips) return
    let active = null
    for (const grip of grips.querySelectorAll('[data-dir]')) {
      grip.addEventListener('pointerdown', (event) => {
        if (!expanded) return
        active = { dir: grip.dataset.dir, id: event.pointerId }
        resizing = true
        if (collapseTimer !== undefined) {
          clearTimeout(collapseTimer)
          collapseTimer = undefined
        }
        try { grip.setPointerCapture(event.pointerId) } catch {}
        api.resizeStart?.(active.dir, event.screenX, event.screenY)
        event.preventDefault()
      })
      grip.addEventListener('pointermove', (event) => {
        if (!active || event.pointerId !== active.id) return
        api.resizeMove?.(event.screenX, event.screenY)
      })
      const end = (event) => {
        if (!active || event.pointerId !== active.id) return
        active = null
        resizing = false
        api.resizeEnd?.()
      }
      grip.addEventListener('pointerup', end)
      grip.addEventListener('pointercancel', end)
      grip.addEventListener('lostpointercapture', end)
    }
  }

  function applyStaticText() {
    document.querySelector('#page-title').textContent = messages.title
    const stopButton = document.querySelector('#stop')
    stopButton.setAttribute('aria-label', messages.stop)
    stopButton.title = messages.stop
    const newConversationButton = document.querySelector('#new-conversation')
    newConversationButton.setAttribute('aria-label', messages.fresh)
    newConversationButton.title = messages.fresh
    const historyToggle = document.querySelector('#history')
    historyToggle.setAttribute('aria-label', messages.history)
    historyToggle.title = messages.history
    if (staffButton !== null) {
      staffButton.setAttribute('aria-label', messages.staff)
      staffButton.title = messages.staff
    }
    if (sidebarTabHistory !== null) sidebarTabHistory.textContent = messages.tabSessions
    if (sidebarTabStaff !== null) sidebarTabStaff.textContent = messages.tabProjects
    if (sessionSearchInput !== null) {
      sessionSearchInput.placeholder = messages.staffSearch
      sessionSearchInput.setAttribute('aria-label', messages.staffSearch)
    }
    if (sidebarClose !== null) {
      sidebarClose.setAttribute('aria-label', messages.staffClose)
      sidebarClose.title = messages.staffClose
    }
    if (voiceButton !== null) {
      voiceButton.setAttribute('aria-label', messages.voiceTitle)
      voiceButton.title = messages.voiceTitle
    }
    document.querySelector('#input-label').textContent = messages.placeholder
    prompt.dataset.placeholder = messages.placeholder
    if (jumpToLatest !== null) {
      jumpToLatest.textContent = messages.jumpToLatest
      jumpToLatest.setAttribute('aria-label', messages.jumpToLatest)
      jumpToLatest.title = messages.jumpToLatest
    }
    questionCancel.textContent = messages.cancel
    questionSkip.textContent = messages.skip
    questionPrev.setAttribute('aria-label', messages.prev)
    questionNextNav.setAttribute('aria-label', messages.next)
    questionPrev.textContent = '‹'
    questionNextNav.textContent = '›'
    const chipDismiss = document.querySelector('#selection-chip-dismiss')
    chipDismiss.setAttribute('aria-label', messages.chipDismiss)
    chipDismiss.title = messages.chipDismiss
    document.querySelector('#tcc-screen-name').textContent = messages.tccScreenName
    document.querySelector('#tcc-screen-reason').textContent = messages.tccScreenReason
    document.querySelector('#tcc-screen-path').textContent = messages.tccScreenPath
    document.querySelector('#tcc-screen-open').textContent = messages.tccScreenOpen
    document.querySelector('#tcc-accessibility-name').textContent = messages.tccAccessibilityName
    document.querySelector('#tcc-accessibility-reason').textContent = messages.tccAccessibilityReason
    document.querySelector('#tcc-accessibility-path').textContent = messages.tccAccessibilityPath
    document.querySelector('#tcc-accessibility-open').textContent = messages.tccAccessibilityOpen
    document.querySelector('#tcc-title').textContent = messages.tccTitle
    document.querySelector('#tcc-later').textContent = messages.tccLater
    const tccClose = document.querySelector('#tcc-dismiss')
    tccClose.setAttribute('aria-label', messages.tccDismiss)
    tccClose.title = messages.tccDismiss
    for (const option of permissionMenu.querySelectorAll('button')) {
      option.textContent = permissionText(option.dataset.preset)
    }
    renderModelChannels()
  }

  /** Re-render every text surface after the dictionary switched. */
  function refreshAllText() {
    applyStaticText()
    applyLockedLabels()
    renderPermission()
    renderHistory()
    renderAgentStrip()
    renderStaff()
    applyVoiceBadge()
    renderQuotaCard()
    renderQuotaPopover()
    if (quotaCardHead !== null) {
      quotaCardHead.setAttribute('aria-label', messages.quotaOpen)
      quotaCardHead.title = messages.quotaOpen
    }
    if (pending !== undefined) renderQuestion()
    if (tccGateVisible && lastTccStatus) showTccGate(lastTccStatus)
    refreshProcessLabel(processGroup)
    refreshTranscriptLocale()
  }

  /** Locale-dependent labels inside the transcript, from the stored messages. */
  function refreshTranscriptLocale() {
    for (const [key, node] of blocks) {
      const block = blockData.get(key)
      if (block === undefined) continue
      // The badge is the one label a user block carries, so it refreshes before the early
      // return that skips user rows.
      syncLocalBadge(node, block)
      if (block.kind === 'user') continue
      if (block.kind === 'notice') {
        const title = node.querySelector('.think-title')
        if (title !== null) title.textContent = messages.noticeTitle
        continue
      }
      if (block.kind === 'reasoning') {
        node.querySelector('.think-title').textContent = messages.think
        node.querySelector('.visually-hidden').textContent = block.running ? messages.running : ''
      } else if (block.kind === 'tool') {
        updateToolNode(node, block)
      } else {
        updateAssistantNode(node, block)
      }
    }
    refreshProcessLabel(processGroup)
  }

  function pageClosed() {
    return globalThis.document?.body == null
  }

  function freezeGif(gif) {
    const still = () => {
      if (gif.dataset.mode !== 'still' || gif.naturalWidth === 0) return
      const canvas = document.createElement('canvas')
      canvas.width = gif.naturalWidth
      canvas.height = gif.naturalHeight
      const context = canvas.getContext('2d')
      if (context === null) return
      context.drawImage(gif, 0, 0)
      try {
        gif.src = canvas.toDataURL()
      } catch {
        // The GIF already reset to its first frame.
      }
    }
    if (gif.complete && gif.naturalWidth > 0) still()
    else gif.addEventListener('load', still, { once: true })
  }

  function asking() {
    return pending !== undefined
  }

  function syncGif() {
    if (pageClosed()) return
    syncLassoBall()
    const gif = document.querySelector('#ball-gif')
    const play = expanded || running || asking() || tccGateVisible || attachedSelection !== '' || attachedLasso !== undefined
    if (play) {
      if (gif.dataset.mode !== 'play') {
        gif.dataset.mode = 'play'
        gif.src = avatarSrc
      }
      return
    }
    if (gif.dataset.mode === 'still') return
    gif.dataset.mode = 'still'
    gif.src = avatarSrc
    freezeGif(gif)
    syncLassoBall()
  }

  function setRunning(next, interrupted = false) {
    running = next
    if (pageClosed()) return
    // A turn starting while the lasso confirm frame is still open must not let the
    // agent's first screenshot include this chrome. Cancel the frame first.
    if (next && document.body.classList.contains('lassoing')) api.lassoCancel?.()
    document.body.classList.toggle('running', running)
    stop.hidden = !stopShown()
    setWorkLocked(running)
    syncGif()
    if (next) {
      // The conversation on screen is the one that may operate the desktop and the shell, so its
      // work must be visible: a wake turn from a background Code agent used to run behind a
      // collapsed ball, where nothing on screen said the agent was busy.
      void showWorkPanel()
      const group = ensureProcess()
      if (!group.live) {
        group.live = true
        group.startedAt = Date.now()
        group.elapsedMs = undefined
        setProcessOpen(group, false)
        refreshProcessLabel(group)
        startProcessClock()
      }
      return
    }
    if (interrupted) {
      for (const node of blocks.values()) {
        if (node.dataset.kind === 'tool' && node.dataset.state === 'running') {
          node.dataset.state = 'stopped'
          const summary = node.querySelector('.tool-summary')
          summary?.classList.add('tool-stopped-summary')
        }
      }
    }
    if (processGroup) {
      stopProcessClock()
      freezeProcess(processGroup)
      setProcessOpen(processGroup, false)
      refreshProcessLabel(processGroup)
    }
    if (!pinned && !pointerInside) {
      scheduleCollapse()
      queueFocusRecheck()
    }
  }

  function applyDirection(state) {
    document.body.classList.toggle('expand-left', state.horizontal === 'left')
    document.body.classList.toggle('expand-right', state.horizontal === 'right')
    document.body.classList.toggle('expand-up', state.vertical === 'up')
    document.body.classList.toggle('expand-down', state.vertical === 'down')
    // The strip rides the expansion side: the window reserves its width on the
    // far edge, the panel shifts in by the same amount.
    const strip = typeof state.strip === 'number' && Number.isFinite(state.strip) ? Math.max(0, Math.round(state.strip)) : 0
    document.body.classList.toggle('has-strip', strip > 0)
    document.body.classList.toggle('strip-left', strip > 0 && state.horizontal === 'left')
    document.body.classList.toggle('strip-right', strip > 0 && state.horizontal === 'right')
    // On the root, not the body: `--panel-left` is declared there and computes with this
    // value, so the panel and the strip are placed from one number.
    document.documentElement.style.setProperty('--strip-w', `${strip}px`)
    syncSidebarSide()
    requestAnimationFrame(() => { syncLassoSatellitePosition() })
  }

  function clearDockHoverTimer() {
    if (dockHoverTimer === undefined) return
    clearTimeout(dockHoverTimer)
    dockHoverTimer = undefined
  }

  function applyDocked(side) {
    const next = side === 'left' || side === 'right' ? side : undefined
    const becameDocked = docked === undefined && next !== undefined
    docked = next
    document.body.classList.toggle('docked', next !== undefined)
    document.body.classList.toggle('docked-left', next === 'left')
    document.body.classList.toggle('docked-right', next === 'right')
    syncSidebarSide()
    clearDockHoverTimer()
    if (next === undefined) {
      dockTab.hidden = true
      dockHoverArmed = true
      return
    }
    if (becameDocked) {
      dockHoverArmed = false
      dockHoverTimer = setTimeout(() => {
        dockHoverTimer = undefined
        dockHoverArmed = true
        if (dockPointerInside) void unsnapDocked()
      }, DOCK_HOVER_DELAY_MS)
    }
    dockTab.hidden = false
  }

  function applyDockedFrom(result) {
    if (result == null) return
    // A release can re-anchor an open panel to the other side; the page follows the result.
    if (result.expanded === true) applyDirection(result)
    applyDocked(result.docked)
  }

  /**
   * Press on `element`: keep the client point the drag threshold and the dock tab's
   * pull are measured from (both while the window is still static), and capture the
   * pointer so the gesture survives the window moving out from under the cursor.
   */
  function beginPointer(element, event) {
    pressAt = { x: event.clientX, y: event.clientY }
    pointerPointerId = event.pointerId
    pointerHeld = true
    element.setPointerCapture(event.pointerId)
  }

  function ownsPointer(event) {
    if (pointerPointerId === undefined) return false
    return event.pointerId === undefined || event.pointerId === pointerPointerId
  }

  // A gesture that ends outside the window (or while the compositor holds the
  // capture) must never leave the panel locked shut.
  window.addEventListener('blur', () => {
    if (pointerHeld) void finishGesture()
    if (lassoPressing || lassoActive) finishLassoGesture(true)
    // P3 B1: focus loss must *stop* capture, not just reset the gesture. The main
    // process synthesizes a key-up on blur, but the alt-up edge is ignored by
    // design (voice-gesture tap table), so reset() alone leaves the injector
    // holding Ctrl+Win. This path is a real insert-only stop and is idempotent:
    // an idle blur is a no-op.
    stopVoiceFromOutside()
    // P6: focus loss also closes the topbar menus — a dropdown left over another
    // app's edge is the panel's most obvious stray state.
    closeTopbarMenus()
    // A hover panel must not become a stray always-on-top window: losing focus
    // collapses it unless the user pinned it or a turn is still running.
    collapseOnBlur()
  })
  // P3 B1: a hidden tab is an external stop too — no blur edge reaches the
  // satellite when the OS hides the helper window, and capture must not continue
  // while the user cannot see or stop it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    stopVoiceFromOutside()
    collapseOnBlur(true)
  })

  /**
   * The gesture is over. A drag is committed by the main process, which places the
   * ball under the OS cursor and decides the dock. A press without a drag is left to
   * the click handler, so this returns false.
   */
  async function finishGesture() {
    const moved = dragging
    pointerHeld = false
    pointerPointerId = undefined
    dragging = false
    if (!moved) return false
    skipClick = true
    const skipDock = skipDockCommit
    skipDockCommit = false
    if (!skipDock) applyDockedFrom(await api.dragEnd(!(running || asking())))
    return true
  }

  /**
   * The ball gesture passed the motion threshold. A free panel collapses first: its
   * DOM now, its window in the main process, before any move signal goes out. A
   * running or asking agent keeps the panel open and the ball simply follows.
   */
  function startBallDrag() {
    dragging = true
    if (!(running || asking())) {
      assignPinned(false)
      void setExpanded(false, true)
    }
    api.dragBegin()
  }

  function syncExpand(event) {
    if (pointerHeld || dragging) return
    if (docked !== undefined) {
      if (dockHoverArmed) void unsnapDocked()
      return
    }
    if (suppressExpand) return
    if (expanded) {
      cancelExpandIntent()
      return
    }
    // P3 R5/F3: entering over the collapsed ball peeks the quota popover instead
    // of expanding (the ball's own mouseenter owns that lifecycle).
    if (event !== undefined && quotaHoverPeekable(event)) return
    // P3 F3: a normal-speed entry starts in the 12px transparent ring, not over
    // the ball, so expanding immediately made the peek unreachable. Defer the
    // board briefly; a pointermove onto the ball resolves the intent into a peek.
    if (quotaRows.length > 0 && ball !== null) {
      scheduleExpandIntent(event)
      return
    }
    void setExpanded(true)
  }

  /**
   * P3 F3: short-deferred board expand. Cancelable, idempotent, and re-checks the
   * pointer before acting so a passing hover never morphs the window.
   */
  function scheduleExpandIntent(event) {
    cancelExpandIntent()
    // P3 F5: retire an open peek before the morph and remember when its
    // retraction started; the expand waits for it instead of painting the
    // popover over the fresh panel.
    if (quotaBallHover || quotaPeekCloseTimer !== undefined) closeQuotaPeekView()
    const point = event === undefined ? undefined : { x: event.clientX, y: event.clientY }
    // P3 F5: do not start the board morph while the peek popover is still
    // retracting — that produced the peek-shaped ghost over the fresh panel.
    const sinceClose = quotaPeekClosedAt === 0 ? Number.POSITIVE_INFINITY : Date.now() - quotaPeekClosedAt
    const wait = Math.max(EXPAND_INTENT_DELAY_MS, ANIMATION_MS - sinceClose)
    expandIntentTimer = setTimeout(() => {
      expandIntentTimer = undefined
      if (pointerInside === false || expanded) return
      if (point !== undefined && pointOverBall(point)) {
        openQuotaPeekView()
        return
      }
      void setExpanded(true)
    }, wait)
  }

  function cancelExpandIntent() {
    if (expandIntentTimer === undefined) return
    clearTimeout(expandIntentTimer)
    expandIntentTimer = undefined
  }

  async function unsnapDocked() {
    if (docked === undefined) return
    suppressExpand = true
    if (dragging) skipDockCommit = true
    applyDocked(undefined)
    applyDockedFrom(await api.unsnap())
  }

  let ctxUsageTimer

  /**
   * P5: context-window usage of the session this window shows, mirrored from the
   * host's last assistant usage. Rendered as `上下文 12%`; hidden without data.
   */
  function renderCtxUsage(value) {
    if (ctxUsage === null) return
    const percent = value !== null && typeof value === 'object' && typeof value.percent === 'number' ? value.percent : undefined
    if (percent === undefined) {
      ctxUsage.hidden = true
      if (ctxUsageText !== null) ctxUsageText.textContent = ''
      if (ctxUsageRing !== null) ctxUsageRing.style.strokeDashoffset = ''
      ctxUsage.removeAttribute('title')
      return
    }
    const rounded = String(Math.round(percent * 10) / 10)
    const clamped = Math.max(0, Math.min(100, percent))
    ctxUsage.hidden = false
    if (ctxUsageText !== null) ctxUsageText.textContent = `${rounded}%`
    if (ctxUsageRing !== null) {
      const circumference = 2 * Math.PI * 8
      ctxUsageRing.style.strokeDashoffset = String(circumference * (1 - clamped / 100))
    }
    ctxUsage.setAttribute('title', (messages.ctxUsageTitle ?? '上下文 {used} / {window} tokens')
      .replace('{used}', String(value.usedTokens ?? '?'))
      .replace('{window}', String(value.contextWindow ?? '?')))
  }

  async function refreshCtxUsage() {
    if (ctxUsage === null || typeof api.requestUsage !== 'function') return
    // P6.5: a page reload can beat the host's session event; fall back to the
    // helper's remembered session instead of hiding the meter forever.
    try {
      const response = await api.requestUsage(sessionId === '' ? undefined : sessionId)
      const parsed = response !== null && typeof response === 'object' && response.ok === true ? response.parsed : undefined
      if (!pageClosed()) renderCtxUsage(parsed)
    } catch {
      if (!pageClosed()) renderCtxUsage(undefined)
    }
  }

  function startCtxUsage() {
    stopCtxUsage()
    void refreshCtxUsage()
    ctxUsageTimer = setInterval(() => {
      if (!pageClosed() && expanded) void refreshCtxUsage()
    }, 5e3)
  }

  function stopCtxUsage() {
    if (ctxUsageTimer !== undefined) {
      clearInterval(ctxUsageTimer)
      ctxUsageTimer = undefined
    }
  }

  async function setExpanded(next, force = false) {
    if (pageClosed()) return
    // P3 R5: any explicit expand/collapse path retires the ball's quota peek
    // view first, so the window never morphs from peek bounds.
    closeQuotaPeekView()
    if (collapseTimer !== undefined) {
      clearTimeout(collapseTimer)
      collapseTimer = undefined
    }
    if (collapseFrame !== undefined) {
      clearTimeout(collapseFrame)
      collapseFrame = undefined
    }
    if (next) {
      const state = await api.setExpanded(true)
      applyDocked(undefined)
      applyDirection(state)
      panel.hidden = false
      expanded = true
      startCtxUsage()
      document.body.classList.add('expanded')
      stop.hidden = !stopShown()
      renderAgentStrip()
      syncGif()
      positionJumpToLatest()
      if (followBottom) scheduleScrollToLatest()
      // P3 M1: the composer only has a measurable height once the panel is laid
      // out; the mic is sized from it (equal height, bottom-anchored).
      requestAnimationFrame(() => { syncComposerHeight() })
      return
    }
    if (!force && (pinned || running || asking() || voiceHold)) return
    // P3 B1: collapsing the panel is an external stop — the user can no longer
    // see the recording badge, and the injector must not stay pressed.
    stopVoiceFromOutside()
    expanded = false
    stopCtxUsage()
    document.body.classList.remove('expanded')
    renderAgentStrip()
    if (docked !== undefined) dockTab.hidden = false
    stop.hidden = true
    syncGif()
    if (force) {
      panel.hidden = true
      await api.setExpanded(false)
      requestAnimationFrame(() => { syncLassoSatellitePosition() })
      return
    }
    collapseFrame = setTimeout(() => {
      collapseFrame = undefined
      panel.hidden = true
      void api.setExpanded(false).then(() => {
        requestAnimationFrame(() => { syncLassoSatellitePosition() })
      })
    }, ANIMATION_MS)
  }

  function scheduleCollapse() {
    // R4b: schedule regardless of the expanded state — the guards are re-checked when
    // the timer fires, so a pointer that came back (or a turn that started, or a pin
    // that landed) cancels the collapse instead of being locked out by a stale check.
    if (collapseTimer !== undefined) clearTimeout(collapseTimer)
    collapseTimer = setTimeout(() => {
      collapseTimer = undefined
      if (pinned || running || asking() || dragging || voiceHold || resizing) return
      if (pointerInside || document.hasFocus()) return
      void setExpanded(false)
    }, COLLAPSE_MS)
  }

  /**
   * R4b: the renderer can miss window blur events (focus steal without a visible
   * blur, or a race between collapse and re-focus). After the pointer leaves the
   * panel, ask the main process whether the window is really focused; if it is not
   * and the pointer is still outside, collapse then.
   */
  function queueFocusRecheck() {
    if (focusRecheckTimer !== undefined) clearTimeout(focusRecheckTimer)
    focusRecheckTimer = setTimeout(() => {
      focusRecheckTimer = undefined
      if (!expanded) return
      if (pointerInside || pinned || running || asking() || dragging || voiceHold || resizing) return
      void Promise.resolve(api.isFocused?.()).then((focused) => {
        if (focused === true) return
        if (pointerInside || pinned || running || asking() || dragging || voiceHold || resizing) return
        void setExpanded(false)
      })
    }, FOCUS_RECHECK_MS)
  }

  /** Focus left the panel: collapse a hover panel unless the user pinned it. */
  function collapseOnBlur(force) {
    if (pinned || asking() || voiceHold || resizing) return
    // R4a: a maximized panel behaves like a pinned one — losing focus does not
    // shrink it back to the ball.
    if (document.body.classList.contains('maximized')) return
    if (!force && document.hasFocus()) return
    void setExpanded(false)
  }

  /**
   * Lock the two conversation-switch controls while this conversation's agent works.
   *
   * A turn belongs to the conversation the panel shows, and that conversation is the only one
   * allowed to operate the desktop: switching away mid-turn would hand the screen to another
   * conversation and strip this one's tools halfway through its work. Everything else on the panel
   * — the composer, the permission chip, history rows already on screen — stays usable.
   * @param locked - whether the agent currently holds a turn.
   */
  function setWorkLocked(locked) {
    if (pageClosed()) return
    workLocked = locked
    document.body.classList.toggle('work-locked', locked)
    applyLockedLabels()
  }

  /** Tooltips are the only explanation available to a pointer that never clicks. */
  function applyLockedLabels() {
    historyButton.title = workLocked ? messages.historyLocked : messages.history
    newConversation.title = workLocked ? messages.newLocked : messages.fresh
  }

  /**
   * One inline notice, never a dialog: `#hint` sits over the panel's top edge and clears itself.
   * A second click restarts the timer instead of stacking notices.
   */
  function showHint(text) {
    if (pageClosed() || text === '') return
    hint.textContent = text
    hint.hidden = false
    if (hintTimer !== undefined) clearTimeout(hintTimer)
    hintTimer = setTimeout(() => {
      hintTimer = undefined
      hint.hidden = true
    }, HINT_MS)
  }

  /**
   * A turn started in the conversation on screen: bring the ball back from the screen edge and show
   * the panel, pinned. Pinning is what makes it survive the pointer, matching a hover-expanded panel
   * the user clicked; unpinning stays a click on the ball.
   *
   * A turn for any other conversation never reaches this page — the host streams the displayed
   * conversation only — so this cannot fire for a background conversation's agent.
   */
  async function showWorkPanel() {
    if (pageClosed()) return
    // The unsnap slide is an animation this page does not own: growing the window mid-slide would
    // fight the frames the main process is still writing.
    if (docked !== undefined) await unsnapDocked()
    await setExpanded(true)
    pinBall()
  }

  function stopShown() {
    return expanded && (running || voiceHold)
  }

  function reportPinned() {
    if (typeof api.reportPinned === 'function') api.reportPinned(pinned)
  }

  function assignPinned(next, explicit = false) {
    // P6.5: only a gesture the user made on purpose (ball click, pin button) is
    // remembered; implicit pins (prompt submit, host pin) may still fold on the
    // host's idle unpin. A hand-pinned panel must never fold under the user.
    if (explicit) userPinned = next
    else if (!next) userPinned = false
    if (pinned === next) return
    pinned = next
    document.body.classList.toggle('pinned', pinned)
    if (pinButton !== null) {
      pinButton.setAttribute('aria-pressed', String(pinned))
      pinButton.title = pinned ? messages.pinOn : messages.pinOff
      pinButton.setAttribute('aria-label', pinButton.title)
    }
    reportPinned()
  }

  /** Input clicks only pin; unpinning stays a ball click (or drag). */
  function pinBall() {
    assignPinned(true)
  }

  async function pinFromHost() {
    assignPinned(true)
    await setExpanded(true)
  }

  function unpinFromHost() {
    assignPinned(false)
    if (!pointerInside) scheduleCollapse()
  }

  function applyVoiceHold(hold) {
    voiceHold = hold === true
    document.body.classList.toggle('voice-hold', voiceHold)
    stop.hidden = !stopShown()
    if (voiceHold) {
      void setExpanded(true)
      return
    }
    if (!pinned && !running && !asking() && !pointerInside) scheduleCollapse()
  }

  async function acceptVoicePrompt(text) {
    if (typeof text !== 'string' || text.trim() === '') return
    const ready = await refreshTccGate({ forceShow: true })
    if (!ready) {
      await setExpanded(true)
      return
    }
    const payload = composeSend(text.trim(), attachedSelection)
    const lassoId = attachedLasso?.selectionId
    setAttachedSelection('')
    clearLassoChip()
    pinToLatest()
    api.send(payload, lassoId)
    scheduleStaffSync()
  }

  function draftOverflows() {
    return prompt.scrollHeight > prompt.clientHeight + 1
  }

  function syncComposerHeight() {
    const empty = promptText(prompt).trim() === ''
    prompt.classList.toggle('prompt-empty', empty)
    if (empty) {
      document.body.classList.remove('composer-capped')
      document.body.style.setProperty('--composer-height', 'var(--ball)')
      syncVoiceSize()
      return
    }
    document.body.classList.remove('composer-capped')
    // P3 R7: the line step follows the live prompt font scale instead of the
    // fixed 20px step, so the growth cap also scales with the font.
    const linePx = parseFloat(getComputedStyle(prompt).lineHeight) || COMPOSER_LINE_PX
    const maxHeight = COMPOSER_MIN_PX + linePx * 3
    let height = COMPOSER_MIN_PX
    for (;;) {
      document.body.style.setProperty('--composer-height', `${height}px`)
      if (!draftOverflows() || height >= maxHeight) break
      height = Math.min(maxHeight, height + linePx)
    }
    document.body.classList.toggle('composer-capped', draftOverflows())
    syncVoiceSize()
  }

  /**
   * P3 M1: the mic is exactly as tall as the prompt and bottom-aligned. CSS reads
   * --voice-size for width, height and radius (a grown 2-3 line composer keeps the
   * mic flush with its bottom edge instead of a fixed 72x72 square). Measuring is
   * safe: the mic is absolutely positioned, so it never feeds back into layout.
   */
  function syncVoiceSize() {
    if (voiceButton === null) return
    const height = Math.round(prompt.getBoundingClientRect().height)
    if (!(height > 0)) return
    document.body.style.setProperty('--voice-size', `${height}px`)
  }

  function clearPrompt() {
    prompt.textContent = ''
    prompt.classList.add('prompt-empty')
    document.body.classList.remove('composer-capped')
    document.body.style.setProperty('--composer-height', 'var(--ball)')
    syncVoiceSize()
  }

  function refreshProcessLabel(group) {
    if (!group) return
    const elapsedMs = group.live
      ? group.startedAt === undefined ? undefined : Date.now() - group.startedAt
      : group.elapsedMs
    const title = !group.live && group.tools.size > 0
      ? processTitle([...group.tools], messages === zh)
      : undefined
    group.label.textContent = processLabel({
      zh: messages === zh,
      running: group.live,
      elapsedMs,
      title,
    })
  }

  function setProcessOpen(group, open) {
    if (!group) return
    group.preferredOpen = open
    const foldable = group.bodies.some((body) => body.childElementCount > 0)
    const shown = open && foldable
    group.section.toggleAttribute('data-open', shown)
    group.header.toggleAttribute('data-open', shown)
    group.header.disabled = !foldable
    group.chevron.hidden = !foldable
    if (foldable) group.header.setAttribute('aria-expanded', String(shown))
    else group.header.removeAttribute('aria-expanded')
  }

  function freezeProcess(group) {
    if (!group?.live) return
    group.elapsedMs = group.startedAt === undefined ? undefined : Date.now() - group.startedAt
    group.live = false
  }

  function stopProcessClock() {
    if (processClock === undefined) return
    clearInterval(processClock)
    processClock = undefined
  }

  function startProcessClock() {
    stopProcessClock()
    processClock = setInterval(() => {
      if (processGroup?.live) refreshProcessLabel(processGroup)
    }, 1000)
  }

  function closeProcess() {
    const group = processGroup
    if (!group) return
    stopProcessClock()
    freezeProcess(group)
    refreshProcessLabel(group)
    setProcessOpen(group, false)
    processGroup = undefined
  }

  function ensureProcess() {
    if (processGroup) return processGroup
    const section = document.createElement('section')
    section.className = 'turn'
    const header = document.createElement('button')
    header.type = 'button'
    header.className = 'process'
    const label = document.createElement('span')
    label.className = 'process-label'
    const chevron = icon(CHEVRON_DOWN)
    chevron.classList.add('process-chevron')
    header.append(label, chevron)
    section.append(header)
    const loose = []
    let anchor = null
    for (const child of transcript.children) {
      if (child.dataset?.kind === 'user') {
        loose.length = 0
        anchor = null
        continue
      }
      if (child.dataset?.kind === 'assistant') {
        if (anchor === null) anchor = child
        loose.push(child)
      }
    }
    if (anchor) transcript.insertBefore(section, anchor)
    else transcript.append(section)
    for (const node of loose) section.append(node)
    const live = running
    const group = {
      section, header, label, chevron, bodies: [], current: undefined, live,
      startedAt: live ? Date.now() : undefined,
      elapsedMs: undefined,
      // P7.11: a live process run starts folded like the main window; the header
      // keeps streaming the one-line summary, and a click opens the details.
      preferredOpen: false,
      tools: new Set(),
    }
    processGroup = group
    header.addEventListener('click', () => {
      if (header.disabled) return
      setProcessOpen(group, !section.hasAttribute('data-open'))
    })
    setProcessOpen(group, false)
    refreshProcessLabel(group)
    if (live) startProcessClock()
    return group
  }

  function syncThinkPreview(node) {
    const summary = node.querySelector('.think-summary-text')?.textContent ?? ''
    node.toggleAttribute('data-preview', !node.hasAttribute('data-expanded') && summary !== '')
  }

  function createThink(node, options = {}) {
    const iconMarkup = options.iconMarkup ?? THINK
    node.dataset.variant = 'think'
    const status = document.createElement('span')
    status.className = 'visually-hidden'
    const disclosure = document.createElement('div')
    disclosure.className = 'think-disclosure'
    const row = document.createElement('div')
    row.className = 'think-row'
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.setAttribute('aria-expanded', 'false')
    const leading = document.createElement('span')
    leading.className = 'think-leading'
    const idle = document.createElement('span')
    idle.className = 'think-icon-idle'
    idle.append(icon(iconMarkup))
    const hover = document.createElement('span')
    hover.className = 'think-chevron-hover'
    hover.append(icon(CHEVRON_DOWN))
    const openChevron = document.createElement('span')
    openChevron.className = 'think-chevron-open'
    openChevron.append(icon(CHEVRON_UP))
    leading.append(idle, hover, openChevron)
    const title = document.createElement('span')
    title.className = 'think-title'
    title.textContent = options.title ?? messages.think
    const separator = document.createElement('span')
    separator.className = 'think-separator'
    separator.setAttribute('aria-hidden', 'true')
    const summary = document.createElement('span')
    summary.className = 'think-summary'
    const summaryText = document.createElement('span')
    summaryText.className = 'think-summary-text'
    summary.append(summaryText)
    row.append(leading, title, separator, summary)
    const body = document.createElement('div')
    body.className = 'think-body'
    disclosure.append(row, body)
    node.append(status, disclosure)
    // A notice card ships settled: its one-line summary and body are filled here.
    if (options.summary !== undefined) {
      summaryText.textContent = options.summary
      node.dataset.preview = 'true'
    }
    if (options.body !== undefined) renderMarkdownBody(body, options.body, { compact: true })
    const toggle = () => {
      const open = !node.hasAttribute('data-expanded')
      node.toggleAttribute('data-expanded', open)
      disclosure.toggleAttribute('data-open', open)
      row.setAttribute('aria-expanded', String(open))
      syncThinkPreview(node)
    }
    row.addEventListener('click', toggle)
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      toggle()
    })
  }

  /**
   * Chronological placement, as in Harness: replies sit between the process
   * runs that produced them. Thinking and tool blocks join the trailing
   * process body; a reply closes that run, so later tools open a new one.
   */
  function placeBlock(node, kind) {
    if (kind === 'user' || kind === 'notice') {
      closeProcess()
      transcript.append(node)
      return
    }
    // With no turn section at all a reply stays loose; the next thinking/tool block scoops it in.
    if (kind === 'assistant' && processGroup === undefined) {
      transcript.append(node)
      return
    }
    const group = ensureProcess()
    if (kind === 'assistant') {
      group.current = undefined
      group.section.append(node)
      return
    }
    let body = group.current
    if (body === undefined) {
      body = document.createElement('div')
      body.className = 'process-body'
      group.section.append(body)
      group.bodies.push(body)
      group.current = body
    }
    body.append(node)
    setProcessOpen(group, group.preferredOpen === true)
  }

  const CHAT_READ_MAX_LINES = 8
  const CHAT_SEARCH_MAX_LINES = 8
  const CHAT_DIFF_MAX_LINES = 9

  function toolIcon(name) {
    if (name === 'web_search') return icon(GLOBE)
    if (name === 'web_fetch' || name === 'read' || name === 'read_image') return icon(BROWSE)
    switch (classifyTool(name)) {
      case 'bash': return icon(API)
      case 'search': return icon(SEARCH)
      case 'write':
      case 'edit': return icon(EDIT)
      case 'code': return icon(CODE)
      default: return icon(SPARKLE)
    }
  }

  async function writeClipboard(text) {
    // Main-process write: renderer clipboard APIs reject while the ball window
    // rests unfocused ("Document is not focused").
    if (typeof api?.copy === 'function') {
      api.copy(text)
      return true
    }
    if (navigator.clipboard?.writeText !== undefined) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    }
    area.remove()
    return copied
  }

  function copyToClipboard(text, button) {
    const restore = () => {
      button.textContent = chatLabels.copy
      delete button.dataset.copied
    }
    const done = () => {
      button.textContent = chatLabels.copied
      button.dataset.copied = 'true'
      setTimeout(restore, 1600)
    }
    void writeClipboard(text).then((ok) => {
      if (ok) done()
      else restore()
    })
  }

  /**
   * Icon copy button for message chrome (MessageIconActions): copy glyph,
   * brief check mark once the clipboard write resolves.
   */
  function messageCopyButton(getText) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'msg-copy'
    button.title = chatLabels.copy
    button.append(icon(COPY))
    let revertTimer
    const reset = () => {
      delete button.dataset.copied
      button.title = chatLabels.copy
      button.replaceChildren(icon(COPY))
    }
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (button.dataset.copied === 'true') return
      void writeClipboard(getText()).then((ok) => {
        if (!ok) return
        clearTimeout(revertTimer)
        button.dataset.copied = 'true'
        button.title = chatLabels.copied
        button.replaceChildren(icon(CHECK))
        revertTimer = setTimeout(reset, 1200)
      })
    })
    return button
  }

  /** Usage pill text: "12.3K tok", hidden entirely when no usage arrived. */
  function usagePill(node, block) {
    const pill = node.querySelector('.am-usage')
    const total = block.running ? null : tokenUsageTotal(block.usage)
    pill.hidden = total === null
    if (total !== null) {
      pill.textContent = usageText.count(formatTokenCount(total))
      pill.title = usageText.title
    }
  }

  /**
   * Wire a card's own copy button (terminal, read, search) to the text it owns.
   * Cards are rebuilt on every update, so the binding happens at construction;
   * the wired flag keeps the markdown pass from re-binding the button. The
   * reader runs at click time, so the clipboard follows the rows on screen.
   */
  function copyText(button, read) {
    button.dataset.wired = 'true'
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      copyToClipboard(read(), button)
    })
  }

  function wireCopyButtons(root) {
    for (const button of root.querySelectorAll('.cb-copy, .term-copy, .search-copy')) {
      if (button.dataset.wired === 'true') continue
      button.dataset.wired = 'true'
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        const block = button.closest('.cb, .term, .search')
        const code = block?.querySelector('pre')?.textContent ?? ''
        copyToClipboard(code, button)
      })
    }
  }

  function renderMarkdownBody(element, text, { compact = false, live = false } = {}) {
    element.innerHTML = renderMarkdown(text, { compact, copyLabel: chatLabels.copy, live })
    wireCopyButtons(element)
    // Shiki and KaTeX run on settled content only; re-highlighting and
    // re-typesetting every delta is too costly while streaming, and a
    // half-arrived `$` or `\frac{` would flash a typeset error mid-stream.
    if (!live) {
      void upgradeCodeBlocks(element)
      void typesetMath(element)
    }
  }

  function shimmer(element, active) {
    if (active) element.setAttribute('data-text-shimmer', '')
    else element.removeAttribute('data-text-shimmer')
  }

  /** Bounded row list with the primitives' ghost "… N more" expander. */
  function cappedRows(target, rows, cap) {
    target.replaceChildren()
    const show = rows.slice(0, cap)
    for (const row of show) target.append(row)
    if (rows.length <= cap) return
    const hidden = rows.slice(cap)
    const expand = document.createElement('button')
    expand.type = 'button'
    expand.className = 'card-expand'
    expand.textContent = `… ${hidden.length}`
    let open = false
    expand.addEventListener('click', (event) => {
      event.stopPropagation()
      open = !open
      for (const row of hidden) {
        if (open) target.insertBefore(row, expand)
        else row.remove()
      }
      expand.textContent = open ? chatLabels.collapse : `… ${hidden.length}`
    })
    target.append(expand)
  }

  function buildTerminalCard(model) {
    const card = document.createElement('div')
    card.className = 'term'
    card.setAttribute('data-body', 'true')
    const header = document.createElement('div')
    header.className = 'term-header'
    const prompt = document.createElement('div')
    prompt.className = 'term-prompt'
    const line = document.createElement('div')
    line.className = 'term-prompt-line'
    const command = document.createElement('span')
    command.className = 'term-command'
    command.textContent = model.command
    line.append(command)
    const failed = terminalFailed(model)
    const status = document.createElement('span')
    status.className = 'term-status'
    if (model.signal !== undefined) status.textContent = chatLabels.signal(model.signal)
    else if (model.exitCode === undefined || model.exitCode === null) status.textContent = chatLabels.noExitCode
    else {
      status.textContent = chatLabels.exitCode(model.exitCode)
      if (model.exitCode === 0 && !failed) status.setAttribute('data-ok', 'true')
    }
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'term-copy'
    copy.textContent = chatLabels.copy
    prompt.append(line)
    header.append(prompt, status, copy)
    card.append(header)
    const output = document.createElement('div')
    output.className = 'term-output'
    const text = model.output ?? ''
    if (text === '') {
      const empty = document.createElement('div')
      empty.className = 'term-empty'
      empty.textContent = chatLabels.noOutput
      card.append(empty)
    } else {
      for (const row of text.split('\n')) {
        const lineEl = document.createElement('div')
        lineEl.className = 'term-line'
        lineEl.textContent = row
        output.append(lineEl)
      }
      card.append(output)
    }
    copyText(copy, () => terminalCopyText(
      card.querySelector('.term-command')?.textContent ?? '',
      [...card.querySelectorAll('.term-line')].map((line) => line.textContent ?? ''),
    ))
    return card
  }

  function buildDiffCard(model) {
    const card = document.createElement('div')
    card.className = 'diff'
    const body = document.createElement('div')
    body.className = 'diff-body'
    const rows = []
    for (const hunk of model.diffs) {
      const path = document.createElement('div')
      path.className = 'diff-line diff-path'
      path.textContent = hunk.path
      rows.push(path)
      for (const line of diffLines(hunk)) {
        const row = document.createElement('div')
        row.className = `diff-line diff-${line.kind}`
        row.textContent = line.text
        rows.push(row)
      }
    }
    cappedRows(body, rows, CHAT_DIFF_MAX_LINES)
    card.append(body)
    return card
  }

  function buildReadCard(model) {
    const card = document.createElement('div')
    card.className = 'cb'
    card.setAttribute('data-code-lang', model.lang ?? '')
    const bannerWrap = document.createElement('div')
    bannerWrap.className = 'cb-banner-wrap'
    const banner = document.createElement('div')
    banner.className = 'cb-banner'
    banner.setAttribute('data-code-block-banner', '')
    const info = document.createElement('div')
    info.className = 'cb-infostring'
    info.textContent = `${model.label} · ${chatLabels.readWindow(Math.min(model.lines.length, CHAT_READ_MAX_LINES), model.totalLines)}`
    const action = document.createElement('div')
    action.className = 'cb-action'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'cb-copy'
    copy.textContent = chatLabels.copy
    action.append(copy)
    banner.append(info, action)
    bannerWrap.append(banner)
    card.append(bannerWrap)
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    const rows = model.lines.map((line) => {
      const row = document.createElement('div')
      row.className = 'read-line'
      const gutter = document.createElement('span')
      gutter.className = 'read-gutter'
      gutter.textContent = String(line.number)
      const content = document.createElement('span')
      content.className = 'read-content'
      content.textContent = line.text
      row.append(gutter, content)
      return row
    })
    const gutterWidth = `${String(model.totalLines).length + 1}ch`
    card.style.setProperty('--dsl-read-gutter', gutterWidth)
    cappedRows(code, rows, CHAT_READ_MAX_LINES)
    pre.append(code)
    card.append(pre)
    copyText(copy, () => readCopyText(
      [...card.querySelectorAll('.read-content')].map((content) => content.textContent ?? ''),
    ))
    return card
  }

  function buildSearchCard(cardModel) {
    const card = document.createElement('div')
    card.className = 'search'
    const header = document.createElement('div')
    header.className = 'search-header'
    const summary = document.createElement('div')
    summary.className = 'search-summary'
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'search-copy'
    copy.textContent = chatLabels.copy
    header.append(summary, copy)
    card.append(header)
    const body = document.createElement('div')
    body.className = 'search-body'
    const rows = []
    if (cardModel.kind === 'matches') {
      const shown = cardModel.files.reduce((total, file) => total + file.matches.length, 0)
      summary.textContent = chatLabels.matchesSummary(shown, cardModel.total, cardModel.files.length, cardModel.truncated)
      for (const file of cardModel.files) {
        const group = document.createElement('div')
        group.className = 'search-file-header'
        const path = document.createElement('span')
        path.className = 'search-file-path'
        path.textContent = file.path
        const count = document.createElement('span')
        count.className = 'search-file-count'
        count.textContent = String(file.matches.length)
        group.append(path, count)
        rows.push(group)
        for (const match of file.matches) {
          const line = document.createElement('div')
          line.className = 'search-line'
          const number = document.createElement('span')
          number.className = 'search-line-number'
          number.textContent = `${match.lineNumber}  `
          line.append(number)
          line.append(document.createTextNode(match.line))
          rows.push(line)
        }
      }
    } else {
      summary.textContent = chatLabels.pathsSummary(cardModel.paths.length, cardModel.total, cardModel.truncated)
      for (const path of cardModel.paths) {
        const line = document.createElement('div')
        line.className = 'search-line'
        line.textContent = path
        rows.push(line)
      }
    }
    if (rows.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'search-empty'
      empty.textContent = chatLabels.noResults
      card.append(empty)
    } else {
      cappedRows(body, rows, CHAT_SEARCH_MAX_LINES)
      card.append(body)
    }
    copyText(copy, () => searchCopyText(
      summary.textContent,
      [...card.querySelectorAll('.search-file-path, .search-line')].map((row) => row.textContent ?? ''),
    ))
    return card
  }

  function linkOrText(className, url, label) {
    if (!/^https?:\/\//i.test(url)) return document.createTextNode(label)
    const link = document.createElement('a')
    link.className = className
    link.href = url
    link.textContent = label
    return link
  }

  function buildWebCard(model) {
    const card = document.createElement('div')
    card.className = 'web'
    if (model.kind === 'fetch') {
      const fetch = document.createElement('div')
      fetch.className = 'web-fetch'
      fetch.append(linkOrText('web-fetch-url', model.url, model.url))
      const meta = document.createElement('div')
      meta.className = 'web-fetch-meta'
      const status = document.createElement('span')
      status.className = 'web-status'
      status.textContent = `HTTP ${model.statusCode}`
      meta.append(status)
      if (model.truncated) {
        const truncated = document.createElement('span')
        truncated.className = 'web-truncated'
        truncated.textContent = chatLabels.contentTruncated
        meta.append(truncated)
      }
      fetch.append(meta)
      card.append(fetch)
      return card
    }
    if (model.answer) {
      const answer = document.createElement('div')
      answer.className = 'web-answer'
      renderMarkdownBody(answer, model.answer)
      card.append(answer)
    }
    if (model.sources.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'web-empty'
      empty.textContent = chatLabels.webNoResults
      card.append(empty)
      return card
    }
    const sources = document.createElement('ol')
    sources.className = 'web-sources'
    for (const source of model.sources) {
      const item = document.createElement('li')
      item.className = 'web-source'
      item.append(linkOrText('web-source-link', source.url, source.title !== undefined && source.title !== '' ? source.title : source.url))
      if (source.snippet !== undefined && source.snippet !== '') {
        const snippet = document.createElement('div')
        snippet.className = 'web-snippet'
        snippet.textContent = source.snippet
        item.append(snippet)
      }
      if (source.publishedAt !== undefined && source.publishedAt !== '') {
        const published = document.createElement('div')
        published.className = 'web-published'
        published.textContent = source.publishedAt
        item.append(published)
      }
      sources.append(item)
    }
    card.append(sources)
    if (model.truncated) {
      const truncated = document.createElement('div')
      truncated.className = 'web-truncated'
      truncated.textContent = chatLabels.sourcesTruncated
      card.append(truncated)
    }
    return card
  }

  function buildIoCard(inputText, outputText, isError) {
    const card = document.createElement('div')
    card.className = 'tool-io-card'
    if (inputText !== null) {
      const section = document.createElement('div')
      section.className = 'tool-io-section'
      const label = document.createElement('span')
      label.className = 'tool-io-label'
      label.textContent = chatLabels.input
      const text = document.createElement('span')
      text.className = 'tool-io-text'
      text.textContent = inputText
      section.append(label, text)
      card.append(section)
    }
    if (inputText !== null && outputText !== null) {
      const divider = document.createElement('span')
      divider.className = 'tool-io-divider'
      card.append(divider)
    }
    if (outputText !== null) {
      const section = document.createElement('div')
      section.className = 'tool-io-section'
      const label = document.createElement('span')
      label.className = 'tool-io-label'
      label.textContent = chatLabels.output
      const text = document.createElement('span')
      text.className = 'tool-io-text'
      text.textContent = outputText
      if (isError) text.setAttribute('data-error', 'true')
      section.append(label, text)
      card.append(section)
    }
    return card
  }

  function updateToolNode(node, block) {
    const detail = block.detail
    const name = block.text
    const root = node.querySelector('.tool')
    const variant = classifyTool(name)
    const state = block.running === true
      ? detail?.args ? 'running' : 'preparing'
      : detail?.isError === true ? 'error' : node.dataset.state === 'stopped' ? 'stopped' : 'ok'
    root.dataset.tool = name
    root.dataset.variant = variant
    root.dataset.state = state
    node.dataset.state = state

    node.querySelector('.visually-hidden').textContent = state === 'error' ? messages.failed
      : state === 'stopped' ? messages.stopped
        : state === 'running' || state === 'preparing' ? messages.running
          : ''

    const title = node.querySelector('.tool-title')
    title.textContent = toolTitle(name, messages === zh)
    shimmer(title, state === 'running' || state === 'preparing')

    const meta = parseMeta(detail?.meta)
    const terminal = terminalCardModel(name, detail?.args ?? '', detail?.result ? [{ type: 'text', text: detail.result }] : [])
    const read = terminal === null ? readCardModel(meta, detail?.result ? [{ type: 'text', text: detail.result }] : []) : null
    const search = read === null && terminal === null ? searchCardModel(meta) : null
    const web = search === null && read === null && terminal === null ? webCardModel(meta) : null
    const diff = terminal === null && read === null && search === null && web === null
      ? diffCardModel(name, detail?.args ?? '', detail?.isError === true, meta)
      : null

    const expandable = state !== 'preparing'
      && (Boolean(detail?.args) || Boolean(detail?.result) || terminal !== null || read !== null || search !== null || web !== null || diff !== null)
    const row = node.querySelector('.tool-row')
    root.toggleAttribute('data-expandable', expandable)
    row.toggleAttribute('data-expandable', expandable)
    if (!expandable) {
      root.removeAttribute('data-open')
      row.setAttribute('aria-expanded', 'false')
    }

    let summaryText
    if (state === 'error') {
      const first = firstLineOf(detail?.result ?? '')
      summaryText = first !== '' ? first : summaryFor(name, detail?.args ?? '')
    } else if (state === 'stopped') {
      summaryText = summaryFor(name, detail?.args ?? '')
    } else {
      summaryText = summaryFor(name, detail?.args ?? '')
    }
    const sep = node.querySelector('.tool-sep')
    const summary = node.querySelector('.tool-summary')
    const fileLink = node.querySelector('.tool-file-link')
    const suffix = node.querySelector('.tool-summary-suffix')
    const showCollapsed = summaryText !== '' && state !== 'preparing'
    sep.hidden = !showCollapsed
    summary.hidden = !showCollapsed
    summary.textContent = summaryText
    fileLink.hidden = true
    shimmer(summary, state === 'running')

    if (diff !== null && state !== 'error' && state !== 'stopped') {
      const totals = diffTotals(diff.diffs)
      suffix.hidden = false
      suffix.textContent = `+${totals.added} -${totals.removed}`
      suffix.className = 'tool-summary-suffix tool-diff-stat'
    } else {
      suffix.hidden = true
      suffix.textContent = ''
      suffix.className = 'tool-summary-suffix'
    }

    const bodyWrap = node.querySelector('.tool-body')
    bodyWrap.replaceChildren()
    if (terminal !== null) {
      bodyWrap.className = 'tool-body tool-terminal-body'
      bodyWrap.append(buildTerminalCard(terminal))
    } else if (diff !== null) {
      bodyWrap.className = 'tool-body tool-diff-body'
      bodyWrap.append(buildDiffCard(diff))
    } else if (read !== null) {
      bodyWrap.className = 'tool-body tool-read-body'
      bodyWrap.append(buildReadCard(read))
    } else if (search !== null) {
      bodyWrap.className = 'tool-body tool-search-body'
      bodyWrap.append(buildSearchCard(search.card))
      if (search.recovery !== undefined) {
        const recovery = document.createElement('div')
        recovery.className = 'tool-search-recovery'
        recovery.textContent = search.recovery
        bodyWrap.append(recovery)
      }
    } else if (web !== null) {
      bodyWrap.className = 'tool-body tool-web-body'
      bodyWrap.append(buildWebCard(web))
    } else {
      bodyWrap.className = 'tool-body'
      const input = formatToolBody(variant, detail?.args ?? '')
      const output = detail?.result ? detail.result : null
      if (input !== null || output !== null) {
        bodyWrap.append(buildIoCard(input, output, detail?.isError === true))
      }
    }
    if (processGroup !== undefined) processGroup.tools.add(name)
    refreshProcessLabel(processGroup)
  }

  function parseMeta(text) {
    if (typeof text !== 'string' || text === '') return null
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }

  function firstLineOf(text) {
    const newline = text.indexOf('\n')
    return newline === -1 ? text : text.slice(0, newline)
  }

  function summaryFor(name, argsRaw) {
    const variant = classifyTool(name)
    const base = deriveSummary(variant, argsRaw)
    if (variant !== 'others') return base
    return base === '' ? name : `${name} · ${base}`
  }

  function createToolNode(block) {
    const node = document.createElement('article')
    node.className = 'block'
    node.dataset.kind = 'tool'
    const root = document.createElement('div')
    root.className = 'tool'
    const status = document.createElement('span')
    status.className = 'visually-hidden'
    const row = document.createElement('div')
    row.className = 'tool-row'
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.setAttribute('aria-expanded', 'false')
    const leading = document.createElement('span')
    leading.className = 'tool-leading'
    const idle = document.createElement('span')
    idle.className = 'tool-icon-idle'
    idle.append(toolIcon(block.text))
    const hover = document.createElement('span')
    hover.className = 'tool-chevron-hover'
    hover.append(icon(CHEVRON_DOWN))
    const open = document.createElement('span')
    open.className = 'tool-chevron-open'
    open.append(icon(CHEVRON_UP))
    leading.append(idle, hover, open)
    const title = document.createElement('span')
    title.className = 'tool-title'
    const sep = document.createElement('span')
    sep.className = 'tool-sep'
    sep.setAttribute('aria-hidden', 'true')
    const summary = document.createElement('span')
    summary.className = 'tool-summary'
    const suffix = document.createElement('span')
    suffix.className = 'tool-summary-suffix'
    suffix.hidden = true
    const fileLink = document.createElement('span')
    fileLink.className = 'tool-file-link'
    fileLink.hidden = true
    row.append(leading, title, sep, summary, suffix, fileLink)
    const body = document.createElement('div')
    body.className = 'tool-body'
    root.append(status, row, body)
    node.append(root)
    const toggle = () => {
      if (root.hasAttribute('data-expandable') === false) return
      const isOpen = !root.hasAttribute('data-open')
      root.toggleAttribute('data-open', isOpen)
      row.setAttribute('aria-expanded', String(isOpen))
    }
    row.addEventListener('click', toggle)
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      toggle()
    })
    return node
  }

  /** Per-node raw text the message copy button writes (raw markdown, as Harness). */
  const messageCopyText = new WeakMap()

  function updateAssistantNode(node, block) {
    const body = node.querySelector('.am-body')
    renderMarkdownBody(body, block.text, { live: block.running === true })
    const record = messageCopyText.get(node)
    if (record) record.text = block.text
    const actions = node.querySelector('.am-actions')
    if (actions) actions.hidden = block.running === true
    usagePill(node, block)
    const existing = node.querySelector('.am-stopped')
    if (block.interrupted === true) {
      const chip = existing ?? document.createElement('span')
      chip.className = 'am-stopped'
      chip.textContent = messages.stopped
      if (existing === null) body.append(chip)
    } else {
      existing?.remove()
    }
  }

  /** The notice card's one-line summary: its first non-empty line. */
  function noticeSummary(text) {
    return String(text).split('\n').find((line) => line.trim() !== '') ?? ''
  }

  /**
   * Mark a block as display-only.
   *
   * A translation is shown like any other exchange but is not in the conversation, so the
   * reader needs one visible cue that the model cannot see it. The badge lives inside the
   * block, which keeps it moving with the block through folding and re-renders.
   */
  function syncLocalBadge(node, block) {
    const wanted = block.local === true
    let badge = node.querySelector('.local-badge')
    if (!wanted) {
      badge?.remove()
      return
    }
    if (badge === null) {
      badge = document.createElement('span')
      badge.className = 'local-badge'
      node.append(badge)
    }
    badge.textContent = messages.localBadge
    badge.title = messages.localBadgeTitle
  }

  function userImageKey(image) {
    return `${image.attachmentId}:${image.bytes}`
  }

  function syncUserImage(node, image) {
    const shot = node.querySelector('.user-shot')
    if (shot === null) return
    if (image === null || typeof image !== 'object' || typeof image.attachmentId !== 'string') {
      shot.hidden = true
      userImages.delete(node)
      return
    }
    userImages.set(node, image)
    shot.hidden = false
    const picture = shot.querySelector('img')
    const key = userImageKey(image)
    if (picture.dataset.imageKey === key) return
    picture.dataset.imageKey = key
    picture.removeAttribute('src')
    const cached = userImageSrc.get(key)
    if (cached !== undefined) {
      picture.src = cached
      return
    }
    void api.loadImage?.(image, true).then((src) => {
      if (typeof src !== 'string' || src === '') return
      userImageSrc.set(key, src)
      if (picture.dataset.imageKey === key) picture.src = src
    })
  }

  function upsertBlock(block) {
    if (typeof block?.key !== 'string' || typeof block.text !== 'string') return
    blockData.set(block.key, block)
    let node = blocks.get(block.key)
    if (node === undefined) {
      if (block.kind === 'user') {
        node = document.createElement('div')
        node.className = 'user-row'
        node.dataset.kind = 'user'
        const shot = document.createElement('button')
        shot.type = 'button'
        shot.className = 'user-shot'
        shot.hidden = true
        const picture = document.createElement('img')
        picture.alt = ''
        shot.append(picture)
        shot.addEventListener('click', () => {
          const image = userImages.get(node)
          if (image !== undefined) void api.previewImage?.(image)
        })
        const bubble = document.createElement('div')
        bubble.className = 'user-bubble'
        const actions = document.createElement('div')
        actions.className = 'user-actions'
        actions.append(messageCopyButton(() => bubble.textContent ?? ''))
        node.append(shot, bubble, actions)
      } else if (block.kind === 'notice') {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'notice'
        // Folded like the main window's process cards: one summary line until clicked.
        createThink(node, {
          iconMarkup: SPARKLE,
          title: messages.noticeTitle,
          summary: noticeSummary(block.text),
          body: block.text,
        })
      } else if (block.kind === 'assistant') {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'assistant'
        const root = document.createElement('div')
        root.className = 'am'
        const body = document.createElement('div')
        body.className = 'am-body'
        const actions = document.createElement('div')
        actions.className = 'am-actions'
        actions.hidden = true
        const copyRecord = { text: '' }
        messageCopyText.set(node, copyRecord)
        actions.append(messageCopyButton(() => copyRecord.text))
        const usage = document.createElement('span')
        usage.className = 'am-usage'
        usage.hidden = true
        actions.append(usage)
        root.append(body, actions)
        node.append(root)
      } else if (block.kind === 'tool') {
        node = createToolNode(block)
      } else {
        node = document.createElement('article')
        node.className = 'block'
        node.dataset.kind = 'reasoning'
        createThink(node)
      }
      blocks.set(block.key, node)
      placeBlock(node, block.kind)
      // Late layout inside a block (highlighting, math, an image) must re-anchor the
      // transcript bottom; observing each block catches that without polling.
      transcriptResize.observe(node)
    }
    if (block.kind !== 'tool') node.dataset.state = block.running ? 'running' : 'ok'
    // A local block is display-only: a translation the ball rendered without putting it
    // in the conversation. The badge is what tells the reader the model never saw it.
    node.toggleAttribute('data-local', block.local === true)
    syncLocalBadge(node, block)
    // A folded turn keeps only the final answer visible (Harness turn-process fold).
    node.toggleAttribute('data-response', block.response === true)
    if (block.kind === 'user') {
      node.querySelector('.user-bubble').textContent = block.text
      syncUserImage(node, block.image)
    } else if (block.kind === 'notice') {
      // Settled at creation; nothing per-update.
    } else if (block.kind === 'reasoning') {
      const summary = reasoningSummary(block.text, block.running === true)
      node.querySelector('.think-summary-text').textContent = summary
      const preview = node.querySelector('.think-summary')
      if (block.running) preview.setAttribute('data-streaming', 'true')
      else preview.removeAttribute('data-streaming')
      node.querySelector('.visually-hidden').textContent = block.running ? messages.running : ''
      renderMarkdownBody(node.querySelector('.think-body'), block.text, { compact: true, live: block.running === true })
      syncThinkPreview(node)
    } else if (block.kind === 'tool') {
      updateToolNode(node, block)
    } else {
      updateAssistantNode(node, block)
    }
  }

  /**
   * Transcript events apply in arrival order on one animation frame, so a turn
   * marker never lands before the blocks queued ahead of it. The view follows the
   * newest content while the reader is at the bottom; scrolling up pauses it and
   * brings back the "jump to latest" pill.
   */
  const staged = []
  let stagedFrame

  function positionJumpToLatest() {
    if (jumpToLatest === null || jumpToLatest.hidden) return
    // Offsets are layout values, so the pill keeps its place while the panel scales in
    // or out; getBoundingClientRect would apply that transform twice.
    jumpToLatest.style.right = `${Math.max(12, panel.clientWidth - transcript.offsetLeft - transcript.offsetWidth + 12)}px`
    jumpToLatest.style.bottom = `${Math.max(12, panel.clientHeight - transcript.offsetTop - transcript.offsetHeight + 12)}px`
  }

  function updateJumpToLatest() {
    if (jumpToLatest === null) return
    const overflowing = transcript.scrollHeight > transcript.clientHeight + 1
    jumpToLatest.hidden = !overflowing || followBottom
    /* While the pill floats over the transcript, reserve its height at the end of
     * the scroll content so it never sits on top of the newest line. */
    document.body.classList.toggle('has-jump-pill', !jumpToLatest.hidden)
    if (!jumpToLatest.hidden) positionJumpToLatest()
  }

  function scrollToLatest({ smooth = false } = {}) {
    if (!followBottom) return
    programmaticScrollUntil = performance.now() + (smooth ? 600 : 120)
    transcript.scrollTo({
      top: transcript.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    })
    updateJumpToLatest()
  }

  function scheduleScrollToLatest() {
    if (bottomFrame !== undefined) return
    bottomFrame = requestAnimationFrame(() => {
      bottomFrame = undefined
      if (followBottom) scrollToLatest()
    })
  }

  /** Force the next frames to follow the bottom, even if the reader was scrolled up. */
  function pinToLatest({ smooth = false } = {}) {
    followBottom = true
    updateJumpToLatest()
    if (smooth) scrollToLatest({ smooth: true })
    else scheduleScrollToLatest()
  }

  updateJumpToLatest()

  transcript.addEventListener('scroll', () => {
    if (performance.now() < programmaticScrollUntil) return
    const next = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= BOTTOM_EPSILON_PX
    if (next === followBottom) return
    followBottom = next
    updateJumpToLatest()
  }, { passive: true })

  // A block can grow after its frame (Shiki, KaTeX, images, a tool card), and the
  // transcript itself changes size when the composer or the panel grows. Re-anchor on
  // either so a late layout pass cannot leave the newest line below the fold.
  const transcriptResize = new ResizeObserver(() => {
    positionJumpToLatest()
    if (followBottom) scheduleScrollToLatest()
    else updateJumpToLatest()
  })
  transcriptResize.observe(transcript)

  if (jumpToLatest !== null) {
    jumpToLatest.addEventListener('click', () => { pinToLatest() })
  }

  function stage(message) {
    staged.push(message)
    stagedFrame ??= requestAnimationFrame(() => {
      stagedFrame = undefined
      const list = staged.splice(0)
      let forceFollow = false
      for (const item of list) {
        // A card that fails to render must not swallow the rest of the frame.
        try {
          // A user block is something the reader just did: their message, a translation,
          // or the echo of a send. It must be brought into view even if they were reading
          // older content when it arrived.
          if (item.type === 'block' && item.kind === 'user') forceFollow = true
          if (item.type === 'block') upsertBlock(item)
          else if (item.type === 'block-drop') removeBlock(item.key)
          else if (item.type === 'turn') setRunning(item.running === true, item.interrupted === true)
          else if (item.type === 'reset') clearTranscript()
        } catch (error) {
          console.error('dsh-orb: transcript frame item failed', item, error)
        }
      }
      if (forceFollow) followBottom = true
      if (followBottom) scrollToLatest()
      else updateJumpToLatest()
    })
  }

  function removeBlock(key) {
    const node = blocks.get(key)
    if (node === undefined) return
    blocks.delete(key)
    blockData.delete(key)
    transcriptResize.unobserve(node)
    node.remove()
  }

  function renderHistory() {
    // P2.3：「会话」面板已改为 staff 快照的工作区会话树（sessionListBody）。
    // 旧的 Computer Use 列表只在旧 HTML（没有 session-list-body 节点）时兜底，
    // 否则这里的 replaceChildren 会把搜索框和列表容器一起清空。
    if (sessionListBody !== null) return
    historyList.replaceChildren()
    if (historyItems.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'history-empty'
      empty.textContent = messages.historyEmpty
      historyList.append(empty)
      return
    }
    for (const item of historyItems) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = item.sessionId === sessionId ? 'history-row current' : 'history-row'
      button.setAttribute('role', 'option')
      button.setAttribute('aria-selected', String(item.sessionId === sessionId))
      button.textContent = typeof item.title === 'string' && item.title !== '' ? item.title : messages.untitled
      button.addEventListener('click', () => {
        setHistoryOpen(false)
        if (item.sessionId !== sessionId) api.openSession(item.sessionId)
      })
      historyList.append(button)
    }
  }

  function agentStateText(state) {
    if (state === 'completed') return messages.agentDone
    if (state === 'stopped') return messages.agentStopped
    if (state === 'ended') return messages.agentEnded
    return messages.agentRunning
  }

  function agentDurationText(totalMs) {
    const minutes = Math.floor(Math.max(0, totalMs) / 60_000)
    if (minutes < 1) return '<1m'
    if (minutes < 100) return `${minutes}m`
    return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
  }

  function agentElapsedText(item) {
    const start = typeof item.startedAt === 'number' ? item.startedAt : 0
    const end = item.state === 'running'
      ? Date.now()
      : (typeof item.endedAt === 'number' ? item.endedAt : Date.now())
    return agentDurationText(end - start)
  }

  function agentTip(item) {
    const parts = [`${agentStateText(item.state)} · ${agentElapsedText(item)}`]
    if (typeof item.task === 'string' && item.task !== '') parts.push(item.task)
    if (typeof item.callerTitle === 'string' && item.callerTitle !== '') parts.push(`${messages.agentFrom}: ${item.callerTitle}`)
    if (typeof item.cwd === 'string' && item.cwd !== '') parts.push(`${messages.agentDir}: ${item.cwd}`)
    if (typeof item.outcome === 'string' && item.outcome !== '') parts.push(item.outcome)
    parts.push(messages.agentOpen)
    if (item.unread === true) parts.push(messages.agentDismiss)
    return parts.join('\n')
  }

  function agentChip(item) {
    // The chip is a row, not a button: a finished stretch carries a second control (the dismiss
    // ×), and a button inside a button is invalid markup and swallows the inner click. So each
    // control is its own button and the row is only the hover target that expands them.
    const chip = document.createElement('div')
    chip.className = 'agent-chip'
    chip.dataset.state = typeof item.state === 'string' ? item.state : 'running'
    const color = Number(item.colorIndex)
    chip.style.setProperty('--agent-color', `var(--agent-c${Number.isFinite(color) ? Math.abs(color) % 4 : 0})`)
    chip.setAttribute('role', 'listitem')
    const status = document.createElement('span')
    status.className = 'agent-chip-status'
    if (item.state === 'completed') {
      status.replaceChildren(icon(CHECK))
    } else if (item.state === 'stopped') {
      status.replaceChildren(icon(AGENT_STOP_ICON))
    } else if (item.state === 'ended') {
      status.replaceChildren(icon(AGENT_ALERT_ICON))
    } else {
      const spinner = document.createElement('span')
      spinner.className = 'agent-spinner'
      status.append(spinner)
    }
    const time = document.createElement('span')
    time.className = 'agent-chip-time'
    time.dataset.state = chip.dataset.state
    time.dataset.startedAt = String(item.startedAt ?? '')
    time.dataset.endedAt = String(item.endedAt ?? '')
    time.textContent = agentElapsedText(item)
    const name = document.createElement('span')
    name.className = 'agent-chip-name'
    name.textContent = typeof item.task === 'string' ? item.task : ''
    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'agent-chip-open'
    open.title = agentTip(item)
    open.setAttribute('aria-label', `${agentStateText(item.state)}: ${name.textContent}`)
    open.append(status, time, name)
    open.addEventListener('click', () => {
      if (typeof item.sessionId === 'string') api.openAgent?.(item.sessionId)
    })
    chip.append(open)
    // Only a finished stretch can be dismissed: while it runs, the chip is the only trace of the
    // task. The × sits where the unread marker used to be, which is why it replaces it.
    if (item.unread === true) {
      chip.dataset.dismiss = 'true'
      const dismiss = document.createElement('button')
      dismiss.type = 'button'
      dismiss.className = 'agent-chip-dismiss'
      dismiss.title = messages.agentDismiss
      dismiss.setAttribute('aria-label', messages.agentDismiss)
      dismiss.append(icon(CLOSE, 12))
      dismiss.addEventListener('click', () => {
        if (typeof item.sessionId === 'string') api.dismissAgent?.(item.sessionId)
      })
      chip.append(dismiss)
    }
    return chip
  }

  function renderAgentStrip() {
    if (agentStrip === null) return
    agentStrip.replaceChildren()
    const visible = expanded && agentItems.length > 0
    agentStrip.hidden = !visible
    // The reserved strip width lives in the host while the chips live here, and the two
    // travel on different messages: if they disagree (a state message can be missed across
    // a page load), the panel would sit over the chips or leave a gap beside them. Ask the
    // host for the geometry it actually applied. Checked even while the strip is hidden,
    // because the reservation follows the chip list, not the panel.
    if (document.body.classList.contains('has-strip') !== (agentItems.length > 0)) void syncStrip()
    if (!visible) {
      stopAgentClock()
      return
    }
    for (const item of agentItems) agentStrip.append(agentChip(item))
    startAgentClock()
  }

  /** Re-apply the host's current geometry, so a missed state message heals on the spot. */
  async function syncStrip() {
    try {
      const state = await api.syncStrip?.()
      if (state !== null && typeof state === 'object') applyDirection(state)
    } catch {
      // The host is gone; the strip stays as it is until the next expand.
    }
  }

  function startAgentClock() {
    stopAgentClock()
    agentClock = setInterval(refreshAgentTimes, 1000)
  }

  function stopAgentClock() {
    if (agentClock === undefined) return
    clearInterval(agentClock)
    agentClock = undefined
  }

  function refreshAgentTimes() {
    if (agentStrip === null) return
    for (const time of agentStrip.querySelectorAll('.agent-chip-time')) {
      const start = Number(time.dataset.startedAt)
      const endedAt = Number(time.dataset.endedAt)
      const end = time.dataset.state === 'running' || !Number.isFinite(endedAt) || endedAt <= 0
        ? Date.now()
        : endedAt
      time.textContent = agentDurationText(end - (Number.isFinite(start) ? start : 0))
    }
  }

  function sortAgentItems(items) {
    items.sort((left, right) => {
      const leftRunning = left.state === 'running'
      const rightRunning = right.state === 'running'
      if (leftRunning !== rightRunning) return leftRunning ? -1 : 1
      if (leftRunning) return (left.startedAt ?? 0) - (right.startedAt ?? 0)
      return (right.endedAt ?? 0) - (left.endedAt ?? 0)
    })
    return items
  }

  function clearTranscript() {
    stopProcessClock()
    processGroup = undefined
    for (const node of blocks.values()) transcriptResize.unobserve(node)
    blocks.clear()
    blockData.clear()
    transcript.replaceChildren()
    // A fresh conversation opens on its latest message, not on whatever scroll offset
    // the previous transcript happened to have.
    followBottom = true
    programmaticScrollUntil = 0
    updateJumpToLatest()
    pending = undefined
    clearLassoChip(true)
    setLassoing(false)
    syncQuestion()
    // A switch can land while the previous conversation's turn was still running: the host sends
    // `turn: false` right behind this, but the lock must not outlive the transcript it described.
    setRunning(false)
  }

  /**
   * One left sidebar with two tabs (sessions / projects), mirroring the DSH
   * right-panel shape: the topbar buttons and the sidebar tab strip both drive
   * the same `sidebarTab` state, so exactly one pane is ever visible.
   */
  function setSidebarTab(tab) {
    sidebarTab = tab
    historyOpen = tab === 'history'
    staffOpen = tab === 'staff'
    if (sidebar !== null) sidebar.hidden = tab === null
    // Lets the transcript give up the sidebar's width, so the two panes share the
    // layer instead of the drawer floating over the conversation.
    document.body.classList.toggle('has-sidebar', tab !== null)
    syncSidebarSide()
    historyList.hidden = tab !== 'history'
    if (staffDrawer !== null) staffDrawer.hidden = tab !== 'staff'
    historyButton.setAttribute('aria-pressed', String(historyOpen))
    if (staffButton !== null) staffButton.setAttribute('aria-pressed', String(staffOpen))
    if (sidebarTabHistory !== null) sidebarTabHistory.setAttribute('aria-selected', String(historyOpen))
    if (sidebarTabStaff !== null) sidebarTabStaff.setAttribute('aria-selected', String(staffOpen))
    if (tab === 'history') {
      // 「会话」: Workspace session tree from the staff snapshot (P2.3).
      setPermissionOpen(false)
      renderStaffSessions()
      void loadStaff()
    } else if (tab === 'staff') {
      // 「项目」: the personal-core project book, same snapshot.
      setPermissionOpen(false)
      renderStaff()
      void loadStaff()
    }
    syncQuestion()
  }

  function setHistoryOpen(next) {
    setSidebarTab(next ? 'history' : (sidebarTab === 'history' ? null : sidebarTab))
  }

  /**
   * Staff drawer (P2.3): a read-only snapshot of every Workspace, its session
   * tree, and the personal-core project book, fetched through the main process
   * from the host's HTTP face.
   */
  function setStaffOpen(next) {
    if (staffDrawer === null) return
    setSidebarTab(next ? 'staff' : (sidebarTab === 'staff' ? null : sidebarTab))
  }

  async function runLoadStaff() {
    if (typeof api.requestStaff !== 'function') {
      staffErrorText = messages.staffOpenFailed.replace('{reason}', 'api unavailable')
      renderStaffSessions()
      renderStaff()
      return
    }
    try {
      const response = await api.requestStaff()
      if (!pageClosed() && sidebarTab !== null) {
        if (response !== null && typeof response === 'object' && response.ok === true
          && typeof response.parsed === 'object' && response.parsed !== null) {
          staffState = response.parsed
          staffErrorText = ''
        } else {
          staffErrorText = messages.staffLoadFailed.replace('{reason}', staffReasonText(response))
        }
        renderStaffSessions()
        renderStaff()
      }
    } catch (error) {
      if (!pageClosed() && sidebarTab !== null) {
        staffErrorText = messages.staffLoadFailed.replace('{reason}', error instanceof Error ? error.message : String(error))
        renderStaffSessions()
        renderStaff()
      }
    }
  }

  /**
   * R6: concurrent callers share one flight — the snapshot walk takes seconds, and
   * the debounce below can fire while a tab switch already started a load.
   */
  function loadStaff() {
    if (staffLoadPromise !== undefined) return staffLoadPromise
    staffLoadPromise = runLoadStaff().finally(() => { staffLoadPromise = undefined })
    return staffLoadPromise
  }

  /**
   * R6: session-switch and send events both invalidate the staff snapshot. The host
   * re-reads it on a 1500ms cache anyway; this debounced refresh only runs while
   * the pane is open, so closed-pane chatter costs nothing.
   */
  function scheduleStaffSync() {
    if (sidebarTab === null) return
    if (staffSyncTimer !== undefined) clearTimeout(staffSyncTimer)
    staffSyncTimer = setTimeout(() => {
      staffSyncTimer = undefined
      void loadStaff()
    }, STAFF_SYNC_MS)
  }

  function staffReasonText(response) {
    if (response !== null && typeof response === 'object') {
      const reason = response.error
      if (typeof reason === 'string' && reason !== '') return reason
      if (typeof response.status === 'number') return `HTTP ${response.status}`
    }
    return 'unknown error'
  }

  let staffErrorText = ''
  let staffLoadPromise
  let staffSyncTimer
  let staffReconcileTimer
  /**
   * P3 F9: sessions the renderer knows about but the host snapshot has not
   * returned yet. The host serves /staff/state from a 1500ms cache and the
   * orb:new / orb:new-in-workspace paths do not always invalidate it, so a new
   * session can be missing from the next snapshots. Entries keep a pending row on
   * screen and re-read the snapshot until the host's own copy contains it.
   */
  const optimisticStaff = []
  let staffOptimisticToken = 0
  let staffGrowthTimer

  /** Total rows the current snapshot would render (sessions + children). */
  function staffNodeCount() {
    const groups = staffState !== null && typeof staffState === 'object' && Array.isArray(staffState.groups)
      ? staffState.groups
      : []
    let total = 0
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node === null || typeof node !== 'object') continue
        total += 1
        if (Array.isArray(node.children)) walk(node.children)
      }
    }
    for (const group of groups) {
      if (group === null || typeof group !== 'object' || !Array.isArray(group.sessions)) continue
      walk(group.sessions)
    }
    return total
  }

  /**
   * True when the snapshot contains `id`. `real` ignores the renderer's own
   * optimistic guesses (staff rows patched in ahead of the host snapshot).
   */
  function staffHasSession(id, { real = false } = {}) {
    if (typeof id !== 'string' || id === '') return false
    const groups = staffState !== null && typeof staffState === 'object' && Array.isArray(staffState.groups)
      ? staffState.groups
      : []
    const found = (nodes) => nodes.some((node) => {
      if (node === null || typeof node !== 'object') return false
      if (String(node.sessionId ?? '') === id && !(real && node.optimistic === true)) return true
      return Array.isArray(node.children) && found(node.children)
    })
    for (const group of groups) {
      if (group === null || typeof group !== 'object' || !Array.isArray(group.sessions)) continue
      if (found(group.sessions)) return true
    }
    return false
  }

  /** The workspace group that currently holds `id`, or '' when it is not listed. */
  function staffGroupKeyOf(id) {
    if (typeof id !== 'string' || id === '') return ''
    const groups = staffState !== null && typeof staffState === 'object' && Array.isArray(staffState.groups)
      ? staffState.groups
      : []
    const found = (nodes) => nodes.some((node) => {
      if (node === null || typeof node !== 'object') return false
      if (String(node.sessionId ?? '') === id) return true
      return Array.isArray(node.children) && found(node.children)
    })
    for (const group of groups) {
      if (group === null || typeof group !== 'object' || !Array.isArray(group.sessions)) continue
      if (found(group.sessions)) return String(group.workspaceId ?? '')
    }
    return ''
  }

  // P3 F9 WATCH-POLICY-START
  /**
   * P3 F9 round-2c: what the optimistic-row watcher does on one tick. Pure so the
   * "create takes ~6s" clock can be exercised without timers/DOM.
   * `settled` = the host snapshot now carries the row; `elapsed`/`deadline` in ms
   * since the watcher started.
   */
  function staffWatchDecision({ settled = false, elapsed = 0, deadline = 0 } = {}) {
    if (settled === true) return 'settled'
    if (elapsed >= deadline) return 'unconfirmed'
    return 'poll'
  }
  // P3 F9 WATCH-POLICY-END

  function optimisticEntryOf(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    return optimisticStaff.find((entry) => entry.sessionId === sessionId)
  }

  /** 'creating' | 'unconfirmed' | '' for a row that may still be a guess. */
  function optimisticStateOf(sessionId) {
    const entry = optimisticEntryOf(sessionId)
    if (entry === undefined) return ''
    return entry.unconfirmed === true ? 'unconfirmed' : 'creating'
  }

  /**
   * P3 F9: draw the new row at once and reconcile with the host snapshot.
   * An empty `newSessionId` is the topbar 「新建」 path (orb:new never returns an
   * id), which settles on row growth instead of an id match.
   */
  function expectStaffSession(groupKey, newSessionId) {
    const id = typeof newSessionId === 'string' ? newSessionId : ''
    const token = ++staffOptimisticToken
    // Baseline is the host snapshot *before* any optimistic patch, so row growth
    // can settle the id-less topbar path later (the create may take ~6s).
    const baseline = staffNodeCount()
    optimisticStaff.push({ groupKey: groupKey ?? '', sessionId: id, token, baseline, unconfirmed: false })
    if (sidebarTab !== null) renderStaffSessions()
    const settled = () => id !== '' ? staffHasSession(id, { real: true }) : staffNodeCount() > baseline
    watchStaffSettle(token, settled, Date.now() + STAFF_CREATE_WATCH_MS)
  }

  /** The host never listed the row inside the window: keep it, mark it, say so. */
  function markOptimisticUnconfirmed(token) {
    const entry = optimisticStaff.find((item) => item.token === token)
    if (entry === undefined) return
    entry.unconfirmed = true
    if (sidebarTab !== null) renderStaffSessions()
    // Never silent: the row stays visible with a pending/unconfirmed marker.
    showHint(messages.staffCreateSlow)
  }

  /**
   * Drop optimistic guesses the host snapshot now proves. Runs on every staff
   * render so a late (≈6s) real row replaces the guess instead of duplicating it;
   * id-less guesses settle on row growth over their captured baseline.
   */
  function pruneOptimisticStaff() {
    let removed = false
    for (let index = optimisticStaff.length - 1; index >= 0; index -= 1) {
      const entry = optimisticStaff[index]
      const hit = entry.sessionId !== ''
        ? staffHasSession(entry.sessionId, { real: true })
        : staffNodeCount() > entry.baseline
      if (!hit) continue
      optimisticStaff.splice(index, 1)
      removed = true
    }
    return removed
  }

  function dropOptimisticStaff(token) {
    for (let index = optimisticStaff.length - 1; index >= 0; index -= 1) {
      if (optimisticStaff[index].token === token) optimisticStaff.splice(index, 1)
    }
    if (sidebarTab !== null) renderStaffSessions()
  }

  /**
   * Re-read the host snapshot until `settled()` holds, bounded by `deadline`. The
   * host create path can take ~6s (session scan), longer than the old 3.2s window,
   * so the window is 11s and an expired watch *keeps* the row as unconfirmed
   * instead of silently removing it.
   */
  function watchStaffSettle(token, settled, deadline) {
    const alive = () => optimisticStaff.some((entry) => entry.token === token)
    const start = Date.now()
    const poll = () => {
      staffGrowthTimer = undefined
      if (pageClosed() || !alive()) return
      const decision = staffWatchDecision({ settled: settled(), elapsed: Date.now() - start, deadline: deadline - start })
      if (decision === 'settled') {
        dropOptimisticStaff(token)
        return
      }
      if (decision === 'unconfirmed') {
        markOptimisticUnconfirmed(token)
        return
      }
      void loadStaff()
      staffGrowthTimer = setTimeout(poll, STAFF_CREATE_POLL_MS)
    }
    staffGrowthTimer = setTimeout(poll, STAFF_CREATE_POLL_MS)
  }

  /**
   * P3 F9: after the topbar 「新建」 the main process creates the session through
   * orb:new, which the host cache does not invalidate. Anchor the pending row to
   * the current session's group (or the first listed one) and reconcile.
   */
  /**
   * P7.10: the host decides whether "new" reused the blank draft or created a
   * session. A reuse never grows the staff list, so drop the id-less guess (and
   * its "list has not synced" hint) instead of leaving a phantom pending row.
   */
  function settleNewSession(payload) {
    const created = payload !== null && typeof payload === 'object' && payload.created === true
    const createdId = created && typeof payload.sessionId === 'string' ? payload.sessionId : ''
    let removed = false
    for (let index = optimisticStaff.length - 1; index >= 0; index -= 1) {
      if (optimisticStaff[index].sessionId === '') {
        optimisticStaff.splice(index, 1)
        removed = true
      }
    }
    if (created && createdId !== '' && !optimisticStaff.some((entry) => entry.sessionId === createdId)) {
      // P7.10b: the host now names the created session. Promote the guess to the
      // real id so it settles against the host snapshot instead of waiting for
      // row growth — a created session can never trip the "list has not synced"
      // hint. A silent timeout keeps a phantom row from living forever.
      const token = ++staffOptimisticToken
      optimisticStaff.push({ groupKey: staffGroupKeyOf(createdId), sessionId: createdId, token, baseline: staffNodeCount(), unconfirmed: false })
      setTimeout(() => dropOptimisticStaff(token), STAFF_CREATE_WATCH_MS)
      removed = true
    }
    if (removed && sidebarTab !== null) renderStaffSessions()
    hint.hidden = true
    if (hintTimer !== undefined) {
      clearTimeout(hintTimer)
      hintTimer = undefined
    }
    if (created) void loadStaff()
  }

  function expectFreshSessionRow() {
    let key = staffGroupKeyOf(sessionId)
    if (key === '') {
      const groups = staffState !== null && typeof staffState === 'object' && Array.isArray(staffState.groups)
        ? staffState.groups
        : []
      const first = groups.find((group) => group !== null && typeof group === 'object' && Array.isArray(group.sessions))
      key = first === undefined ? '' : String(first.workspaceId ?? '')
    }
    expectStaffSession(key, '')
  }

  /** One dimmed placeholder row that counts toward the pane's row count. */
  function appendStaffPlaceholder(list, pending) {
    const unconfirmed = pending.unconfirmed === true
    const button = document.createElement('button')
    button.type = 'button'
    button.className = unconfirmed ? 'staff-row pending unconfirmed' : 'staff-row pending'
    button.setAttribute('aria-busy', unconfirmed ? 'false' : 'true')
    button.dataset.pending = 'true'
    button.dataset.unconfirmed = unconfirmed ? 'true' : 'false'
    const head = document.createElement('span')
    head.className = 'staff-row-head'
    const title = document.createElement('span')
    title.className = 'staff-row-title'
    title.textContent = unconfirmed ? messages.staffUnconfirmed : messages.staffCreating
    head.append(title)
    const meta = document.createElement('span')
    meta.className = 'staff-row-meta'
    const time = document.createElement('span')
    time.className = 'staff-row-time'
    time.textContent = pending.sessionId === '' ? '…' : ''
    meta.append(time)
    button.append(head, meta)
    list.append(button)
  }

  /**
   * Session pane (sidebar tab 「会话」): every Workspace with its session tree.
   * Same snapshot the project pane reads, rendered into the left pane so the
   * two tabs split "which conversations exist" from "which projects are open".
   */
  function renderStaffSessions() {
    const host = sessionListBody !== null ? sessionListBody : historyList
    if (host === null) return
    // P3 F9 round-2c: a real row that arrived late (host create can take ~6s) must
    // replace its optimistic twin instead of coexisting with it.
    pruneOptimisticStaff()
    host.replaceChildren()
    const searchVisible = staffState !== undefined && Array.isArray(staffState.groups) &&
      staffState.groups.some((group) => group !== null && typeof group === 'object' && Array.isArray(group.sessions) && group.sessions.length > 0)
    if (sessionSearch !== null) sessionSearch.hidden = !searchVisible
    if (staffErrorText !== '') {
      const error = document.createElement('p')
      error.className = 'staff-error'
      error.textContent = staffErrorText
      host.append(error)
      return
    }
    const state = staffState
    if (state === undefined) {
      const loading = document.createElement('p')
      loading.className = 'staff-empty'
      loading.textContent = '…'
      host.append(loading)
      return
    }
    // R6: the host reports snapshot failures as `sessionsError` (empty string when
    // fine) while still delivering whatever else it could read. Show the failure as
    // its own line instead of pretending the (possibly empty) list is the truth.
    const sessionsError = typeof state.sessionsError === 'string' ? state.sessionsError : ''
    if (sessionsError !== '') {
      const error = document.createElement('p')
      error.className = 'staff-error'
      error.textContent = sessionsError
      host.append(error)
    }
    const groups = Array.isArray(state.groups) ? state.groups : []
    const query = sessionQuery.trim().toLowerCase()
    let sessionCount = 0
    let matchedGroups = 0
    for (const group of groups) {
      if (group === null || typeof group !== 'object') continue
      if (!Array.isArray(group.sessions) || group.sessions.length === 0) continue
      const name = typeof group.name === 'string' && group.name !== '' ? group.name : messages.untitledWorkspace
      // 命中工作区名时整组保留（用户常按工作区找人），否则按会话标题/路径过滤。
      const groupHit = query !== '' && name.toLowerCase().includes(query)
      const visibleSessions = query === '' || groupHit ? group.sessions : filterStaffNodes(group.sessions, query)
      if (query !== '' && !groupHit && visibleSessions.length === 0) continue
      matchedGroups += 1
      const key = String(group.workspaceId ?? '')
      const folded = query === '' && foldedGroups.has(key)
      const heading = document.createElement('button')
      heading.type = 'button'
      heading.className = folded ? 'staff-group-title folded' : 'staff-group-title'
      heading.setAttribute('aria-expanded', folded ? 'false' : 'true')
      const caret = document.createElement('span')
      caret.className = 'staff-group-caret'
      caret.setAttribute('aria-hidden', 'true')
      const label = document.createElement('span')
      label.className = 'staff-group-name'
      label.textContent = name
      const count = document.createElement('span')
      count.className = 'staff-group-count'
      count.textContent = String(visibleSessions.length)
      const add = document.createElement('span')
      add.className = 'staff-group-add'
      add.setAttribute('role', 'button')
      add.setAttribute('tabindex', '0')
      add.setAttribute('aria-label', messages.staffNewSession)
      add.title = messages.staffNewSession
      add.textContent = '+'
      add.addEventListener('click', (event) => {
        event.stopPropagation()
        void createStaffSession(key)
      })
      add.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        void createStaffSession(key)
      })
      heading.append(caret, label, add, count)
      heading.addEventListener('click', () => {
        if (foldedGroups.has(key)) foldedGroups.delete(key)
        else foldedGroups.add(key)
        renderStaffSessions()
      })
      host.append(heading)
      const list = document.createElement('ul')
      list.className = 'staff-group'
      if (folded) list.hidden = true
      for (const node of visibleSessions) sessionCount += appendStaffNode(list, node)
      // P3 F9: pending rows stay visible until the host snapshot catches up; a row
      // the snapshot already shows (real or the renderer's patched guess) is not
      // drawn twice.
      if (query === '' && !folded && optimisticStaff.length > 0) {
        for (const pending of optimisticStaff) {
          if (pending.groupKey !== key) continue
          if (pending.sessionId !== '' && staffHasSession(pending.sessionId)) continue
          appendStaffPlaceholder(list, pending)
          sessionCount += 1
        }
      }
      if (list.childElementCount > 0) host.append(list)
      const hiddenCount = typeof group.hiddenCount === 'number' && group.hiddenCount > 0 ? group.hiddenCount : 0
      if (hiddenCount > 0 && query === '') {
        const more = document.createElement('p')
        more.className = 'staff-empty'
        more.textContent = messages.staffMoreSessions.replace('{count}', String(hiddenCount))
        host.append(more)
      }
    }
    if (sessionCount === 0 && sessionsError === '') {
      const empty = document.createElement('p')
      empty.className = 'staff-empty'
      empty.textContent = query === '' ? messages.staffEmpty : messages.staffNoMatch
      host.append(empty)
    }
  }

  /** Depth-first filter over a session tree: keep a node when it or a child matches. */
  function filterStaffNodes(nodes, query) {
    const matched = []
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      const title = typeof node.title === 'string' ? node.title : ''
      const cwd = typeof node.cwd === 'string' ? node.cwd : ''
      const children = Array.isArray(node.children) ? node.children : []
      const keptChildren = filterStaffNodes(children, query)
      const hit = title.toLowerCase().includes(query) || cwd.toLowerCase().includes(query)
      if (hit || keptChildren.length > 0) matched.push({ ...node, children: keptChildren })
    }
    return matched
  }

  /** Project pane (sidebar tab 「项目」): the personal-core project book only. */
  function renderStaff() {
    if (staffDrawerBody === null) return
    staffDrawerBody.replaceChildren()
    if (staffErrorText !== '') {
      const error = document.createElement('p')
      error.className = 'staff-error'
      error.textContent = staffErrorText
      staffDrawerBody.append(error)
      return
    }
    const state = staffState
    if (state === undefined) {
      const loading = document.createElement('p')
      loading.className = 'staff-empty'
      loading.textContent = '…'
      staffDrawerBody.append(loading)
      return
    }
    const projects = Array.isArray(state.projects) ? state.projects : []
    const projectsError = typeof state.projectsError === 'string' ? state.projectsError : ''
    if (projects.length > 0 || projectsError !== '') {
      if (projectsError !== '') {
        const error = document.createElement('p')
        error.className = 'staff-error'
        error.textContent = projectsError
        staffDrawerBody.append(error)
      }
      const list = document.createElement('ul')
      list.className = 'staff-group staff-projects'
      for (const project of projects) appendStaffProject(list, project)
      if (list.childElementCount > 0) staffDrawerBody.append(list)
    } else {
      const empty = document.createElement('p')
      empty.className = 'staff-empty'
      empty.textContent = messages.staffEmpty
      staffDrawerBody.append(empty)
    }
  }

  /** "+" on a workspace group: create a session there (chief preset) and open it. */
  async function createStaffSession(workspaceId) {
    if (workLocked) {
      showHint(messages.workLocked)
      return
    }
    if (typeof api.newSessionInWorkspace !== 'function') {
      showHint(messages.staffNewSessionFailed.replace('{reason}', '此版本不支持'))
      return
    }
    if (workspaceId === '') {
      showHint(messages.staffNewSessionFailed.replace('{reason}', '该工作区不可用'))
      return
    }
    try {
      const result = await api.newSessionInWorkspace(workspaceId)
      if (result === null || typeof result !== 'object' || result.ok !== true) {
        const reason = result !== null && typeof result === 'object' && typeof result.error === 'string' && result.error !== '' ? result.error : 'unknown'
        showHint(messages.staffNewSessionFailed.replace('{reason}', reason))
        return
      }
      // The staff snapshot walks every session and takes seconds; patch the
      // cached groups so the new row shows up at once. The next natural load
      // replaces it with the host's own copy.
      staffErrorText = ''
      // P3 F9: hold a pending row until the host's own snapshot lists the id — the
      // staff cache can keep answering with a pre-create snapshot for ~1.5s.
      expectStaffSession(workspaceId, result.sessionId)
      const state = staffState
      let patched = false
      if (state !== undefined && Array.isArray(state.groups)) {
        for (const group of state.groups) {
          if (group === null || typeof group !== 'object') continue
          if (String(group.workspaceId ?? '') !== workspaceId) continue
          if (!Array.isArray(group.sessions)) group.sessions = []
          group.sessions.unshift({
            sessionId: result.sessionId,
            title: '',
            status: '',
            updatedAt: Date.now(),
            cwd: '',
            // Renderer guess: staffHasSession(id, { real: true }) ignores it so the
            // pending row drops only when the host snapshot carries the session.
            optimistic: true
          })
          if (typeof group.hiddenCount === 'number' && group.hiddenCount > 0) group.hiddenCount += 1
          patched = true
          break
        }
        if (patched) {
          renderStaffSessions()
          // R6: the optimistic row is a renderer guess; reconcile against the
          // host's own snapshot right after its cache window would refresh.
          if (staffReconcileTimer !== undefined) clearTimeout(staffReconcileTimer)
          staffReconcileTimer = setTimeout(() => {
            staffReconcileTimer = undefined
            void loadStaff()
          }, STAFF_RECONCILE_MS)
        }
      }
      if (!patched) void loadStaff()
    } catch (error) {
      showHint(messages.staffNewSessionFailed.replace('{reason}', error instanceof Error ? error.message : String(error)))
    }
  }

  /** One session row (plus its nested children); returns the rows appended. */
  function appendStaffNode(list, node) {
    if (node === null || typeof node !== 'object' || typeof node.sessionId !== 'string') return 0
    const item = document.createElement('li')
    item.className = 'staff-node'
    const optimisticState = node.optimistic === true ? optimisticStateOf(node.sessionId) : ''
    const baseClass = node.sessionId === sessionId ? 'staff-row current' : 'staff-row'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = optimisticState === ''
      ? baseClass
      : `${baseClass} pending${optimisticState === 'unconfirmed' ? ' unconfirmed' : ''}`
    if (optimisticState !== '') {
      button.dataset.pending = 'true'
      button.dataset.unconfirmed = optimisticState === 'unconfirmed' ? 'true' : 'false'
      button.setAttribute('aria-busy', optimisticState === 'creating' ? 'true' : 'false')
    }
    button.setAttribute('data-status', typeof node.status === 'string' ? node.status : 'not-live')
    const title = document.createElement('span')
    title.className = 'staff-row-title'
    title.textContent = optimisticState !== ''
      ? (optimisticState === 'unconfirmed' ? messages.staffUnconfirmed : messages.staffCreating)
      : (typeof node.title === 'string' && node.title !== '' ? node.title : messages.untitled)
    const head = document.createElement('span')
    head.className = 'staff-row-head'
    head.append(title)
    const status = document.createElement('span')
    status.className = 'staff-row-status'
    status.textContent = staffStatusText(node.status)
    const time = document.createElement('span')
    time.className = 'staff-row-time'
    time.textContent = relativeTime(node.updatedAt)
    const meta = document.createElement('span')
    meta.className = 'staff-row-meta'
    const dot = document.createElement('span')
    dot.className = 'staff-row-dot'
    meta.append(dot, time, status)
    const kids = Array.isArray(node.children) ? node.children : []
    if (kids.length > 0) {
      const chip = document.createElement('span')
      chip.className = 'staff-row-kids'
      chip.textContent = messages.staffChildCount.replace('{count}', String(kids.length))
      meta.append(chip)
    }
    button.append(head, meta)
    const preset = typeof node.agentPreset === 'string' ? node.agentPreset : ''
    button.title = [title.textContent, preset !== '' ? preset : '', typeof node.cwd === 'string' ? node.cwd : '']
      .filter((part) => part !== '')
      .join('\n')
    button.addEventListener('click', () => {
      if (workLocked) {
        showHint(messages.workLocked)
        return
      }
      setStaffOpen(false)
      if (node.sessionId !== sessionId) api.openSession(node.sessionId)
    })
    item.append(button)
    let appended = 1
    const children = Array.isArray(node.children) ? node.children : []
    if (children.length > 0) {
      const childList = document.createElement('ul')
      childList.className = 'staff-children'
      for (const child of children) appended += appendStaffNode(childList, child)
      if (childList.childElementCount > 0) item.append(childList)
    }
    list.append(item)
    return appended
  }

  function staffStatusText(status) {
    if (status === 'running') return messages.running
    if (status === 'idle') return messages.agentDone
    return '·'
  }

  /** "3 天前" / "刚刚" / "11-28" for the session rows; empty when the time is unknown. */
  function relativeTime(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
    const delta = Date.now() - value
    if (delta < 60000) return messages.timeJustNow
    if (delta < 3600000) return Math.floor(delta / 60000) + messages.timeMinuteUnit
    if (delta < 86400000) return Math.floor(delta / 3600000) + messages.timeHourUnit
    if (delta < 7 * 86400000) return Math.floor(delta / 86400000) + messages.timeDayUnit
    const date = new Date(value)
    return String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
  }

  function appendStaffProject(list, project) {
    if (project === null || typeof project !== 'object') return
    const item = document.createElement('li')
    item.className = 'staff-node staff-project'
    const row = document.createElement('div')
    row.className = 'staff-row static'
    const title = document.createElement('span')
    title.className = 'staff-row-title'
    title.textContent = typeof project.title === 'string' && project.title !== '' ? project.title : String(project.id ?? messages.untitled)
    const status = document.createElement('span')
    status.className = 'staff-row-status'
    status.textContent = typeof project.status === 'string' ? project.status : ''
    row.append(title, status)
    if (typeof project.path === 'string' && project.path !== '') row.title = project.path
    item.append(row)
    list.append(item)
  }

  // P6 VOICE-STOP-SETTLE-START
  /**
   * P6: wait for WeChat to finish dictating into the composer after a stop.
   *
   * Ctrl release must submit (`send`), an Alt/mic stop must only leave the text
   * in place. WeChat streams fragments, so a send waits until the text has been
   * unchanged for `settleMs`; when nothing lands before `timeoutMs` the clipboard
   * recovery runs. Every dependency is injectable so the settle loop is tested
   * with a fake clock (no DOM, no real timers).
   *
   * @returns {Promise<'sent' | 'inserted' | 'recovered' | 'timeout' | 'cancelled'>}
   */
  async function settleVoiceStop({
    send = false,
    isCancelled = () => false,
    readText = () => '',
    recover = async () => false,
    submit = async () => {},
    baseline = voicePromptBefore,
    timeoutMs = VOICE_SETTLE_MS,
    settleMs = VOICE_SEND_SETTLE_MS,
    pollMs = VOICE_STOP_POLL_MS,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  } = {}) {
    const deadline = now() + timeoutMs
    let last = ''
    let stableSince = 0
    while (true) {
      if (isCancelled()) return 'cancelled'
      const text = (readText() ?? '').trim()
      if (text !== '' && text !== baseline) {
        if (!send) return 'inserted'
        if (text === last) {
          if (now() - stableSince >= settleMs) {
            await submit()
            return 'sent'
          }
        } else {
          last = text
          stableSince = now()
        }
      }
      if (now() >= deadline) break
      await sleep(pollMs)
    }
    const recovered = await recover()
    if (send && recovered === true) {
      await submit()
      return 'recovered'
    }
    return 'timeout'
  }
  // P6 VOICE-STOP-SETTLE-END

  /**
   * P6: WeChat types into the focused app, so the panel must be open and the
   * composer focused before start *and* before stop — otherwise the dictation
   * lands in whatever window has focus, and the user cannot edit it afterwards.
   */
  async function focusComposer() {
    if (!expanded) {
      try {
        await setExpanded(true)
      } catch { /* the panel stays collapsed; focus still goes to the composer */ }
    }
    panel.hidden = false
    try {
      prompt.focus()
    } catch { /* focus needs a live window; the composer is still editable */ }
  }

  /** P6: bound a host request so a hung start cannot pin the composer busy. */
  function withVoiceTimeout(promise, ms) {
    let timer
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`voice start timeout (${ms}ms)`)), ms)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
  }

  async function startVoice() {
    if (voiceBusy || voiceActive || voiceStopPending) return
    if (typeof api.voiceStart !== 'function') {
      showHint(messages.voiceStartFailed.replace('{reason}', 'api unavailable'))
      return
    }
    const cycle = ++voiceCycle
    voiceBusy = true
    voicePromptBefore = prompt.textContent ?? ''
    voiceClipboardBefore = ''
    // P6: a stale insert-only window (an earlier stop whose text never landed)
    // must not swallow this utterance's Enter.
    voiceInsertOnlyUntil = 0
    try {
      const before = await api.readClipboard?.()
      if (typeof before === 'string') voiceClipboardBefore = before
    } catch { /* clipboard read is best-effort; the fallback will skip stale text */ }
    // P6: WeChat types into the focused window, so a collapsed ball must expand
    // and focus the composer before the injector presses Ctrl+Win.
    await focusComposer()
    try {
      const response = await withVoiceTimeout(api.voiceStart(), VOICE_START_TIMEOUT_MS)
      // P3 B1: blur/session/collapse stopped us while this start was in flight —
      // do not resurrect the recording state.
      if (cycle !== voiceCycle) return
      if (response !== null && typeof response === 'object' && response.ok === true) {
        voiceActive = true
        applyVoiceBadge()
      } else {
        showHint(messages.voiceStartFailed.replace('{reason}', voiceReasonText(response)))
      }
    } catch (error) {
      if (cycle === voiceCycle) {
        showHint(messages.voiceStartFailed.replace('{reason}', error instanceof Error ? error.message : String(error)))
        // P6: the host may still be pressing the hotkey after our timeout. A stop
        // is a no-op when nothing was held, and releases the keys when it was.
        try {
          void api.voiceStop?.()
        } catch { /* best effort; the injector also releases on child exit */ }
      }
    } finally {
      if (cycle === voiceCycle) voiceBusy = false
    }
  }

  async function stopVoice(options) {
    const checkClipboard = options?.clipboard === true
    const send = options?.send === true
    const wantFocus = options?.focus === true
    if (voiceStopPending) return
    if (typeof api.voiceStop !== 'function') {
      showHint(messages.voiceStopFailed.replace('{reason}', 'api unavailable'))
      return
    }
    voiceStopPending = true
    const cycle = ++voiceCycle
    voiceBusy = true
    try {
      // P6: WeChat types into whatever holds focus when it finishes dictating, so
      // expand and focus before releasing Ctrl+Win instead of after the text left.
      if (wantFocus) await focusComposer()
      const response = await api.voiceStop()
      if (response !== null && typeof response === 'object' && response.ok !== true) {
        showHint(messages.voiceStopFailed.replace('{reason}', voiceReasonText(response)))
      }
    } catch (error) {
      showHint(messages.voiceStopFailed.replace('{reason}', error instanceof Error ? error.message : String(error)))
    } finally {
      if (cycle === voiceCycle) {
        voiceStopPending = false
        voiceBusy = false
        voiceActive = false
        applyVoiceBadge()
      }
    }
    if (cycle !== voiceCycle || pageClosed()) return
    if (!checkClipboard) return
    // P6: a Ctrl release submits wait-for-text-then-send; an Alt tap or mic click
    // only leaves the text in the composer (insert-only, one Enter is swallowed).
    const outcome = await settleVoiceStop({
      send,
      isCancelled: () => cycle !== voiceCycle || pageClosed(),
      readText: () => prompt.textContent ?? '',
      recover: () => recoverFromClipboard(),
      submit: () => submitComposer()
    })
    if (send) {
      voiceInsertOnlyUntil = 0
    } else if (outcome === 'inserted' || outcome === 'recovered') {
      voiceInsertOnlyUntil = Date.now() + VOICE_INSERT_ONLY_MS
    }
  }

  /**
   * P3 B1/M2: a *real* external stop. Window blur, hidden tab, session switch,
   * panel collapse and a click on the mic all funnel through here, so they share
   * one insert-only semantic: the dictation keeps landing in the composer, and a
   * single Enter within VOICE_INSERT_ONLY_MS is swallowed instead of submitting
   * half a sentence. Idle calls are no-ops (externalStopAction), and an in-flight
   * stop is not duplicated (voiceStopPending inside stopVoice).
   *
   * @param {{focus?: boolean}} [options]
   * @returns {boolean} true when a stop was actually issued
   */
  function stopVoiceFromOutside({ focus = false } = {}) {
    if (externalStopAction({ active: voiceActive, busy: voiceBusy }) === 'ignore') return false
    voiceGesture.reset()
    if (focus) prompt.focus()
    // P6: focus=true (Alt tap / mic click) must also expand the panel before the
    // injector releases Ctrl+Win, otherwise WeChat finishes typing nowhere.
    void stopVoice({ clipboard: true, focus })
    voiceInsertOnlyUntil = Date.now() + VOICE_INSERT_ONLY_MS
    return true
  }

  async function recoverFromClipboard() {
    let text = ''
    try {
      if (typeof api.readClipboard === 'function') {
        text = await api.readClipboard()
      } else {
        text = await navigator.clipboard.readText()
      }
    } catch { /* focus may be gone — treat as empty */ }
    if (typeof text !== 'string' || text.trim() === '' || text.length > 8000) {
      showHint(messages.clipboardEmpty)
      return false
    }
    if (text === voiceClipboardBefore) {
      showHint(messages.clipboardStale)
      return false
    }
    insertPlainText(prompt, text)
    syncComposerHeight()
    showHint(messages.clipboardRecovered)
    return true
  }

  function voiceReasonText(response) {
    if (response !== null && typeof response === 'object') {
      const reason = response.error
      if (typeof reason === 'string' && reason !== '') return reason
      if (typeof response.status === 'number') return `HTTP ${response.status}`
    }
    return 'unknown error'
  }

  function applyVoiceBadge() {
    if (voiceButton === null) return
    voiceButton.setAttribute('aria-pressed', String(voiceActive))
    voiceButton.title = voiceActive ? messages.voiceActiveTitle : messages.voiceTitle
    voiceButton.setAttribute('aria-label', voiceButton.title)
  }

  function toggleVoice() {
    if (voiceActive || voiceBusy) {
      // P3 M2: a click-stop is the same insert-only stop as the alt tap — it must
      // never auto-send the trailing WeChat Enter (previously this passed straight
      // to stopVoice, leaving insertOnly unset and submitting on the next Enter).
      stopVoiceFromOutside({ focus: true })
    } else {
      void startVoice()
    }
  }

  /**
   * P3 R9: apply one edge action from the shared voice gesture module.
   * `start` arms the mic; `stop-insert` stops with the clipboard fallback and
   * blocks the WeChat trailing Enter for a single press inside a 3s window;
   * `stop-send` stops and lets the trailing Enter send as before.
   */
  function applyVoiceGestureAction(action) {
    if (action === 'start') {
      if (!voiceActive && !voiceBusy) void startVoice()
      return
    }
    if (action === 'stop-insert') {
      // P3 M2/B1: one shared insert-only stop for the alt tap, the mic click and
      // every external interruption (blur / session / collapse / hidden tab).
      stopVoiceFromOutside({ focus: true })
      return
    }
    if (action === 'stop-send') {
      // P6: Ctrl release submits explicitly after the text settles. Swallow the
      // trailing WeChat Enter for this window so it cannot submit a half sentence
      // first; stopVoice clears the window once the send (or its fallback) is done.
      if (voiceActive || voiceBusy) {
        voiceInsertOnlyUntil = Date.now() + VOICE_INSERT_ONLY_MS
        void stopVoice({ clipboard: true, send: true, focus: true })
      }
    }
  }

  // P3 F10 MENU-GEOMETRY-START
  /**
   * P3 F10: place a popup inside `bounds`, flipping vertically when the preferred
   * side has no room and capping the height (scroll inside the menu) when neither
   * side fits. Pure (no DOM access) so the geometry is unit-testable: the test
   * extracts this block between the two markers and evaluates it.
   *
   * anchor/bounds/size use the same coordinate space (the popup's containing
   * block); `bounds` is the visible box the popup must stay inside.
   */
  function placePermissionMenu(anchor, size, bounds, options = {}) {
    const margin = Number.isFinite(options.margin) ? options.margin : 8
    const gap = Number.isFinite(options.gap) ? options.gap : 4
    const width = Math.max(0, Number(size.width) || 0)
    const height = Math.max(0, Number(size.height) || 0)
    const minLeft = bounds.left + margin
    const maxLeft = Math.max(minLeft, bounds.right - margin - width)
    // Right-align to the trigger, then clamp into the panel horizontally.
    const left = Math.min(Math.max(anchor.left + anchor.width - width, minLeft), maxLeft)
    const downTop = anchor.top + anchor.height + gap
    const upTop = anchor.top - gap - height
    const downSpace = Math.max(0, bounds.bottom - margin - downTop)
    const upSpace = Math.max(0, anchor.top - gap - (bounds.top + margin))
    if (height <= downSpace) return { left, top: downTop, maxHeight: 0, placement: 'down' }
    if (height <= upSpace) return { left, top: upTop, maxHeight: 0, placement: 'up' }
    if (upSpace > downSpace) {
      const capped = Math.floor(upSpace)
      return { left, top: anchor.top - gap - capped, maxHeight: capped, placement: 'up' }
    }
    return { left, top: downTop, maxHeight: Math.floor(downSpace), placement: 'down' }
  }
  // P3 F10 MENU-GEOMETRY-END

  /**
   * P3 F10: position the permission menu against the panel, not the window. The
   * panel clips with `overflow: hidden`, so a menu that leaves it is cut off; the
   * button sits in the topbar, where opening downward usually runs past the panel
   * bottom in compact mode — flip up first when there is room, else scroll.
   */
  function positionPermissionMenu() {
    if (!permissionOpen || permissionMenu.hidden) return
    const panelRect = panel.getBoundingClientRect()
    const frameRect = permissionRoot.getBoundingClientRect()
    const buttonRect = permissionButton.getBoundingClientRect()
    if (panelRect.width <= 0 || buttonRect.width <= 0) return
    const anchor = {
      left: buttonRect.left - frameRect.left,
      top: buttonRect.top - frameRect.top,
      width: buttonRect.width,
      height: buttonRect.height
    }
    const bounds = {
      left: panelRect.left - frameRect.left,
      top: panelRect.top - frameRect.top,
      right: panelRect.right - frameRect.left,
      bottom: panelRect.bottom - frameRect.top
    }
    const size = { width: permissionMenu.offsetWidth, height: permissionMenu.offsetHeight }
    const box = placePermissionMenu(anchor, size, bounds)
    permissionMenu.style.left = `${Math.round(box.left)}px`
    permissionMenu.style.top = `${Math.round(box.top)}px`
    // Neutralize the stylesheet's expand-down anchor: with both top and bottom
    // set an absolutely positioned element would stretch instead of scroll.
    permissionMenu.style.bottom = 'auto'
    // The stylesheet centers with translateX(-50%); inline coordinates replace it.
    permissionMenu.style.transform = 'none'
    permissionMenu.style.maxHeight = box.maxHeight > 0 ? `${box.maxHeight}px` : ''
    permissionMenu.style.overflowY = box.maxHeight > 0 ? 'auto' : ''
    permissionMenu.dataset.placement = box.placement
  }

  function setPermissionOpen(next) {
    permissionOpen = next
    permissionMenu.hidden = !permissionOpen
    permissionButton.setAttribute('aria-expanded', String(permissionOpen))
    if (permissionOpen) positionPermissionMenu()
  }

  /** P6: a focus loss closes both topbar menus, same as a press outside them. */
  function closeTopbarMenus() {
    if (modelChannelsOpen) {
      modelChannelsOpen = false
      renderModelChannels()
    }
    if (permissionOpen) setPermissionOpen(false)
  }

  function renderPermission() {
    permissionLabel.textContent = permissionText(permission)
    for (const option of permissionMenu.querySelectorAll('button')) {
      option.setAttribute('aria-selected', String(option.dataset.preset === permission))
    }
    // R1: the permission label's width is part of the row-1 measurement.
    syncModelInline()
  }

  function syncContinue() {
    const draft = pending.drafts[pending.index]
    questionContinue.textContent = pending.index === pending.questions.length - 1
      ? messages.submit
      : messages.next
    questionContinue.disabled = pending.busy || !draftAnswered(draft)
    questionSkip.disabled = pending.busy
    questionCancel.disabled = pending.busy
    questionPrev.disabled = pending.busy || pending.index === 0
    questionNextNav.disabled = pending.busy || pending.index === pending.questions.length - 1
    questionCustom.disabled = pending.busy
    questionCustom.hidden = false
    questionCustom.placeholder = messages.custom
    if (document.activeElement !== questionCustom) questionCustom.value = draft.custom
  }

  function renderQuestion() {
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    const hasHeader = typeof item.header === 'string' && item.header !== ''
    questionEyebrow.hidden = !hasHeader
    questionEyebrow.textContent = hasHeader ? item.header : ''
    questionTitle.textContent = item.question
    const hasDetail = typeof item.detail === 'string' && item.detail !== ''
    questionDetail.hidden = !hasDetail
    questionDetail.textContent = hasDetail ? item.detail : ''
    questionOptions.replaceChildren()
    const options = item.options ?? []
    questionOptions.setAttribute('role', item.multiSelect === true ? 'group' : 'radiogroup')
    for (const [optionIndex, option] of options.entries()) {
      const selected = draft.selected.includes(option.label)
      const display = parseRecommendedLabel(option.label)
      const button = document.createElement('button')
      button.type = 'button'
      button.className = selected ? 'question-option selected' : 'question-option'
      button.setAttribute('role', item.multiSelect === true ? 'checkbox' : 'radio')
      button.setAttribute('aria-checked', String(selected))
      button.disabled = pending.busy
      const mark = document.createElement('span')
      mark.className = 'question-option-mark'
      mark.textContent = item.multiSelect === true ? (selected ? '\u2713' : '') : String(optionIndex + 1)
      const copy = document.createElement('span')
      copy.className = 'question-option-copy'
      const label = document.createElement('span')
      label.className = 'question-option-label'
      label.textContent = display.label
      copy.append(label)
      if (display.recommended) {
        const badge = document.createElement('span')
        badge.className = 'question-recommended'
        badge.textContent = messages.recommended
        copy.append(badge)
      }
      if (typeof option.description === 'string' && option.description !== '') {
        const description = document.createElement('span')
        description.className = 'question-option-description'
        description.textContent = option.description
        copy.append(description)
      }
      button.append(mark, copy)
      button.addEventListener('click', () => { chooseOption(option.label) })
      questionOptions.append(button)
    }
    questionPager.hidden = pending.questions.length <= 1
    questionProgress.textContent = `${String(pending.index + 1)} / ${String(pending.questions.length)}`
    const hasError = typeof pending.error === 'string' && pending.error !== ''
    questionError.hidden = !hasError
    questionError.textContent = hasError ? pending.error : ''
    syncContinue()
  }

  function syncQuestion() {
    const showCard = pending !== undefined && !historyOpen && !staffOpen
    document.body.classList.toggle('asking', pending !== undefined)
    questionRoot.hidden = !showCard
    // The sidebar overlays the conversation like the DSH side panel; the
    // transcript stays mounted so closing the sidebar reveals it instantly.
    transcript.hidden = false
    if (showCard) renderQuestion()
    syncGif()
  }

  function chooseOption(label) {
    if (pending === undefined || pending.busy) return
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    if (item.multiSelect === true) {
      draft.selected = draft.selected.includes(label)
        ? draft.selected.filter((entry) => entry !== label)
        : [...draft.selected, label]
    } else {
      draft.selected = [label]
      draft.custom = ''
      if (pending.index < pending.questions.length - 1) pending.index += 1
    }
    draft.skipped = false
    pending.error = undefined
    renderQuestion()
  }

  function submitPending() {
    const missing = pending.drafts.findIndex((draft) => !draftCompleted(draft))
    if (missing >= 0) {
      pending.index = missing
      pending.error = messages.incomplete
      renderQuestion()
      return
    }
    pending.busy = true
    pending.error = undefined
    renderQuestion()
    api.answerQuestion(pending.id, buildAnswer(pending.questions, pending.drafts).answers)
  }

  function continueFlow() {
    if (pending === undefined || pending.busy) return
    const draft = pending.drafts[pending.index]
    if (!draftAnswered(draft)) {
      pending.error = messages.unanswered
      renderQuestion()
      return
    }
    if (pending.index < pending.questions.length - 1) {
      pending.index += 1
      pending.error = undefined
      renderQuestion()
      return
    }
    submitPending()
  }

  function skipQuestion() {
    if (pending === undefined || pending.busy) return
    pending.drafts[pending.index] = { selected: [], custom: '', skipped: true }
    pending.error = undefined
    if (pending.index < pending.questions.length - 1) {
      pending.index += 1
      renderQuestion()
      return
    }
    submitPending()
  }

  function cancelQuestion() {
    if (pending === undefined || pending.busy) return
    pending.busy = true
    pending.error = undefined
    renderQuestion()
    api.cancelQuestion(pending.id)
  }

  function showQuestion(payload) {
    if (!payload || typeof payload.id !== 'string' || !Array.isArray(payload.questions) || payload.questions.length === 0) return
    if (pending?.id === payload.id) {
      syncQuestion()
      return
    }
    pending = { id: payload.id, questions: payload.questions, drafts: emptyDrafts(payload.questions), index: 0, busy: false }
    setHistoryOpen(false)
    syncQuestion()
    void setExpanded(true)
  }

  function clearQuestion(id) {
    if (pending === undefined || pending.id !== id) return
    pending = undefined
    syncQuestion()
  }

  function isPrimaryButton(event) {
    return event.button === 0
  }

  function primaryButtonHeld(event) {
    return (event.buttons & 1) === 1
  }

  document.body.addEventListener('pointerenter', (event) => {
    pointerInside = true
    dockPointerInside = true
    // A dropped pointerup (capture stolen, window hidden mid-gesture) would leave the
    // press flags stuck and the panel permanently unable to expand. Only a reported
    // "no buttons" counts: an absent field must not end a live drag.
    if (pointerHeld && typeof event.buttons === 'number' && event.buttons === 0) void finishGesture()
    syncExpand(event)
  })
  document.body.addEventListener('pointerleave', () => {
    pointerInside = false
    dockPointerInside = false
    suppressExpand = false
    // P3 F3: the deferred board expand is tied to this hover.
    cancelExpandIntent()
    if (pointerHeld || dragging) return
    scheduleCollapse()
    queueFocusRecheck()
  })
  // P3 F3: the deferred expand is resolved continuously, not just via the ball's
  // mouseenter — a fast axis crossing can arrive after the deferral timer starts.
  document.body.addEventListener('pointermove', (event) => {
    if (expandIntentTimer === undefined) return
    if (!pointOverBall({ x: event.clientX, y: event.clientY })) return
    cancelExpandIntent()
    openQuotaPeekView()
  })

  ball.addEventListener('pointerdown', (event) => {
    if (!isPrimaryButton(event)) return
    closeQuotaPeekView()
    dragging = false
    skipClick = false
    beginPointer(ball, event)
    api.dragPress()
  })
  ball.addEventListener('pointermove', (event) => {
    if (!ownsPointer(event)) return
    if (!primaryButtonHeld(event)) {
      void finishGesture()
      return
    }
    if (!dragging) {
      if (Math.hypot(event.clientX - pressAt.x, event.clientY - pressAt.y) <= 4) return
      startBallDrag()
    }
    api.dragMove(!(running || asking()))
  })
  ball.addEventListener('pointerup', async (event) => {
    if (!isPrimaryButton(event)) {
      void finishGesture()
      return
    }
    const dragged = await finishGesture()
    if (dragged || skipClick) {
      skipClick = false
      return
    }
    // P6: pin is sticky — clicking the ball only expands/collapses the panel;
    // unpinning happens through the pin button so a pinned panel never collapses by accident.
    if (!pinned) {
      assignPinned(true, true)
      await setExpanded(true)
      return
    }
    if (expanded) void setExpanded(false, true)
    else await setExpanded(true)
  })
  ball.addEventListener('pointercancel', () => { void finishGesture() })
  ball.addEventListener('lostpointercapture', () => { void finishGesture() })

  // P3 R5: hovering the collapsed ball shows the quota popover in a widened
  // peek window instead of expanding the whole panel.
  ball.addEventListener('mouseenter', () => {
    if (docked !== undefined || dragging || expanded || pointerHeld) return
    if (quotaRows.length === 0) return
    // P3 F3: reaching the ball resolves the deferred board expand into a peek.
    cancelExpandIntent()
    openQuotaPeekView()
  })
  ball.addEventListener('mouseleave', (event) => {
    if (!quotaBallHover) return
    const into = event.relatedTarget
    if (into !== null && quotaPopover !== null && quotaPopover.contains(into)) return
    scheduleQuotaPeekClose()
  })

  dockTab.addEventListener('pointerdown', (event) => {
    if (!isPrimaryButton(event)) return
    dragging = false
    skipClick = true
    beginPointer(dockTab, event)
  })
  dockTab.addEventListener('pointermove', (event) => {
    if (!ownsPointer(event) || docked === undefined) return
    if (!primaryButtonHeld(event)) {
      void finishGesture()
      return
    }
    const pulled = docked === 'right' ? pressAt.x - event.clientX : event.clientX - pressAt.x
    if (pulled <= DOCK_DRAG_OFF_PX) return
    dragging = true
    void unsnapDocked()
  })
  dockTab.addEventListener('pointerup', () => { void finishGesture() })
  dockTab.addEventListener('pointercancel', () => { void finishGesture() })
  dockTab.addEventListener('lostpointercapture', () => { void finishGesture() })

  // P6: the top bar doubles as the window title bar. Pressing empty space on it
  // (never a button, menu or the font group) drags the whole helper window; the
  // main process keeps the panel anchored to the same corner while it moves.
  const topDragBar = document.querySelector('#topbar')
  const topDragIgnored = 'button, a, input, textarea, select, [role="listbox"], #permission, #model-channels, #font-size, #window-controls, #ctx-usage'
  function topDragExcluded(target) {
    return target instanceof Element && target.closest(topDragIgnored) !== null
  }
  topDragBar?.addEventListener('pointerdown', (event) => {
    if (!isPrimaryButton(event)) return
    if (docked !== undefined) return
    if (topDragExcluded(event.target)) return
    closeQuotaPeekView()
    dragging = false
    skipClick = false
    beginPointer(topDragBar, event)
    api.dragPress()
  })
  topDragBar?.addEventListener('pointermove', (event) => {
    if (!ownsPointer(event)) return
    if (!primaryButtonHeld(event)) {
      void finishGesture()
      return
    }
    if (!dragging) {
      if (Math.hypot(event.clientX - pressAt.x, event.clientY - pressAt.y) <= 4) return
      dragging = true
      closeTopbarMenus()
      api.dragBegin()
    }
    api.dragMove(true)
  })
  topDragBar?.addEventListener('pointerup', async (event) => {
    if (!isPrimaryButton(event)) {
      void finishGesture()
      return
    }
    await finishGesture()
    skipClick = false
  })
  topDragBar?.addEventListener('pointercancel', () => { void finishGesture() })
  topDragBar?.addEventListener('lostpointercapture', () => { void finishGesture() })

  const selectionChip = document.querySelector('#selection-chip')
  const selectionChipText = document.querySelector('#selection-chip-text')
  const selectionChipDismiss = document.querySelector('#selection-chip-dismiss')
  selectionChipDismiss.textContent = '\u00d7'
  const lassoBall = document.querySelector('#lasso-ball')
  const lassoBalance = document.querySelector('#lasso-balance')
  const quotaPopover = document.querySelector('#quota-popover')
  const quotaPopoverHead = document.querySelector('#quota-popover-head')
  const quotaPopoverRows = document.querySelector('#quota-popover-rows')
  const quotaCard = document.querySelector('#quota-card')
  const quotaCardHead = document.querySelector('#quota-card-head')
  const quotaCardTitle = document.querySelector('#quota-card-title')
  const quotaCardRefreshed = document.querySelector('#quota-card-refreshed')
  const quotaCardRows = document.querySelector('#quota-card-rows')
  const lassoChip = document.querySelector('#lasso-chip')
  const lassoChipImage = document.querySelector('#lasso-chip-image')
  const lassoChipTitle = document.querySelector('#lasso-chip-title')
  const lassoChipMeta = document.querySelector('#lasso-chip-meta')
  const lassoChipDismiss = document.querySelector('#lasso-chip-dismiss')
  lassoChipDismiss.textContent = '\u00d7'
  const tccGate = document.querySelector('#tcc-gate')
  const tccDismiss = document.querySelector('#tcc-dismiss')
  const tccTitle = document.querySelector('#tcc-title')
  const tccApp = document.querySelector('#tcc-app')
  const tccScreenStatus = document.querySelector('#tcc-screen-status')
  const tccScreenOpen = document.querySelector('#tcc-screen-open')
  const tccAccessibilityStatus = document.querySelector('#tcc-accessibility-status')
  const tccAccessibilityOpen = document.querySelector('#tcc-accessibility-open')
  const tccFooter = document.querySelector('#tcc-footer')
  const tccLater = document.querySelector('#tcc-later')
  tccDismiss.textContent = '\u00d7'
  document.querySelector('#tcc-relaunch').hidden = true

  function setAttachedSelection(text) {
    attachedSelection = text
    const show = text !== ''
    selectionChip.hidden = !show
    document.body.classList.toggle('has-selection-chip', show)
    selectionChipText.textContent = text
    syncGif()
  }

  function syncLassoBall() {
    const button = document.querySelector('#lasso-ball')
    if (button === null) return
    const hidden = !lassoEnabled
    const disabled = hidden || running || asking() || tccGateVisible || lassoActive
    const wasHidden = button.classList.contains('is-hidden')
    button.classList.toggle('is-hidden', hidden)
    button.setAttribute('aria-hidden', String(hidden))
    button.classList.toggle('disabled', disabled)
    button.setAttribute('aria-disabled', String(disabled))
    // A re-enabled handle may have missed a window resize while it was display:none.
    if (wasHidden && !hidden) requestAnimationFrame(() => { syncLassoSatellitePosition() })
  }

  function readLassoSatellite(payload) {
    if (payload === null || typeof payload !== 'object') return undefined
    const length = payload.length
    return {
      skin: LASSO_SKINS.includes(payload.skin) ? payload.skin : 'classic',
      position: LASSO_POSITIONS.includes(payload.position) ? payload.position : 'bottom-right',
      length: typeof length === 'number' && Number.isFinite(length)
        ? Math.min(LASSO_MAX_LENGTH, Math.max(LASSO_MIN_LENGTH, Math.round(length)))
        : LASSO_MIN_LENGTH,
      balance: typeof payload.balance === 'boolean' ? payload.balance : true,
      balanceText: typeof payload.balanceText === 'string' && payload.balanceText !== '' ? payload.balanceText : null,
    }
  }

  /** Apply the chosen skin, length, balance, and rim position to the lasso handle. */
  function syncLassoSatellite() {
    if (lassoBall === null) return
    const showBalance = lassoSatellite.balance && lassoSatellite.balanceText !== null
    lassoBall.dataset.skin = lassoSatellite.skin
    lassoBall.classList.toggle('has-balance', showBalance)
    lassoBalance.textContent = showBalance ? lassoSatellite.balanceText : ''
    if (showBalance) {
      lassoBall.style.width = ''
      lassoBall.style.minWidth = `${lassoSatellite.length}px`
      lassoBall.style.maxWidth = `${LASSO_BALANCE_MAX_WIDTH}px`
      lassoBall.style.padding = ''
    } else {
      lassoBall.style.width = `${lassoSatellite.length}px`
      lassoBall.style.minWidth = ''
      lassoBall.style.maxWidth = ''
      lassoBall.style.padding = '0'
    }
    lassoBall.style.backgroundImage = lassoSatellite.skin === 'avatar'
      ? `url("${avatarSrc.replaceAll('"', '%22')}")`
      : ''
    lassoBall.setAttribute('aria-label', showBalance
      ? `${messages.lassoTitle} · ${lassoSatellite.balanceText}`
      : messages.lassoTitle)
    syncLassoSatellitePosition()
  }

  /**
   * Which side edge the ball window is parked on. The main process owns the window
   * position and mirrors it into the body classes (`orb:expand-state`), so this
   * never reads a renderer-side window position that would go stale during a drag.
   */
  function ballSideEdge() {
    if (document.body.classList.contains('expand-left') || document.body.classList.contains('docked-right')) return 'right'
    if (document.body.classList.contains('expand-right') || document.body.classList.contains('docked-left')) return 'left'
    return undefined
  }

  /**
   * R2: the side pane lives on the edge opposite the ball, so it never covers the
   * composer→ball corner the pointer uses. Recomputed on every expand-direction or
   * dock change and whenever the pane opens.
   */
  function syncSidebarSide() {
    const side = ballSideEdge()
    document.body.classList.toggle('sidebar-left', side === 'right')
    document.body.classList.toggle('sidebar-right', side === 'left')
  }

  /**
   * Put the handle on the main ball's rim. The ball moves inside the window as the
   * panel expands to one side, so this reads the live ball rect instead of relying
   * on the static right/bottom corner rules.
   */
  function syncLassoSatellitePosition() {
    if (lassoBall === null || ball === null) return
    const width = lassoBall.offsetWidth || lassoSatellite.length
    const height = lassoBall.offsetHeight || LASSO_MIN_LENGTH
    const base = LASSO_DIRECTIONS[lassoSatellite.position] ?? LASSO_DIRECTIONS['bottom-right']
    // A patch on the screen-edge side would grow off-screen: mirror it horizontally
    // so it always opens toward the interior of the display.
    const side = ballSideEdge()
    const dx = (side === 'right' && base[0] > 0) || (side === 'left' && base[0] < 0) ? -base[0] : base[0]
    const rect = ball.getBoundingClientRect()
    const radius = rect.width / 2
    const targetX = rect.left + rect.width / 2 + dx * radius
    const targetY = rect.top + rect.height / 2 + base[1] * radius
    /* While the panel is expanded its rounded frame sits --chrome inside the window, so a
     * 2px window clamp left the quota satellite hanging ~10px below the frame. Clamp to
     * the frame instead; the collapsed orb keeps the tighter window clamp. */
    const clamp = document.body.classList.contains('expanded') ? 14 : 2
    const maxLeft = Math.max(clamp, window.innerWidth - width - clamp)
    const maxTop = Math.max(clamp, window.innerHeight - height - clamp)
    lassoBall.style.left = `${Math.min(maxLeft, Math.max(clamp, targetX - width / 2))}px`
    lassoBall.style.top = `${Math.min(maxTop, Math.max(clamp, targetY - height / 2))}px`
    lassoBall.style.right = 'auto'
    lassoBall.style.bottom = 'auto'
    if (quotaPopoverOpen) positionQuotaPopover()
  }

  /** One row element shared by the hover popover and the panel card. */
  function quotaRowElement(row) {
    const item = document.createElement('li')
    item.className = 'quota-row'
    item.dataset.tier = row.tier
    item.dataset.state = row.state
    const dot = document.createElement('span')
    dot.className = 'quota-row-dot'
    const label = document.createElement('span')
    label.className = 'quota-row-label'
    label.textContent = row.label
    const text = document.createElement('span')
    text.className = 'quota-row-text'
    text.textContent = row.text
    item.append(dot, label, text)
    return item
  }

  /** Locale clock time for the snapshot stamp; '' when the host sent nothing parseable. */
  function quotaRefreshedText(at) {
    if (typeof at !== 'string' || at === '') return ''
    const parsed = Date.parse(at)
    if (!Number.isFinite(parsed)) return ''
    return messages.quotaRefreshed.replace('{at}', new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
  }

  /** Fold the host payload into rows; malformed entries drop out one by one. */
  function readQuotaRows(payload) {
    if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.rows)) return undefined
    const rows = []
    for (const raw of payload.rows.slice(0, 40)) {
      if (raw === null || typeof raw !== 'object') continue
      if (typeof raw.id !== 'string' || raw.id === '') continue
      rows.push({
        id: raw.id,
        label: typeof raw.label === 'string' && raw.label !== '' ? raw.label : raw.id,
        text: typeof raw.text === 'string' ? raw.text : '',
        percent: typeof raw.percent === 'number' && Number.isFinite(raw.percent) ? raw.percent : null,
        tier: raw.tier === 'red' || raw.tier === 'yellow' || raw.tier === 'plain' ? raw.tier : 'plain',
        state: raw.state === 'ok' || raw.state === 'error' || raw.state === 'missing-key' || raw.state === 'missing-mcp' ? raw.state : 'error',
      })
    }
    return {
      rows,
      refreshedAt: typeof payload.refreshedAt === 'string' ? payload.refreshedAt : '',
    }
  }

  /** The panel card: every healthy and failing row, one line each. */
  function renderQuotaCard() {
    if (quotaCard === null) return
    const show = quotaRows.length > 0
    quotaCard.hidden = !show
    if (!show) return
    quotaCardTitle.textContent = messages.quotaTitle
    quotaCardRefreshed.textContent = quotaRefreshedText(quotaRefreshedAt)
    quotaCardRows.replaceChildren(...quotaRows.map((row) => quotaRowElement(row)))
  }

  /** The quota popover, on the satellite or over a peeked ball; a lasso press closes it. */
  function renderQuotaPopover() {
    if (quotaPopover === null) return
    const show = quotaPopoverOpen && quotaRows.length > 0 && !lassoPressing && !lassoActive && !dragging
    quotaPopover.hidden = !show
    if (!show) return
    quotaPopoverHead.textContent = messages.quotaTitle
    quotaPopoverRows.replaceChildren(...quotaRows.map((row) => quotaRowElement(row)))
    positionQuotaPopover()
  }

  /** Anchor the popover above its source ball, clamped into the window. */
  function positionQuotaPopover() {
    if (quotaPopover === null) return
    const anchor = quotaBallHover && ball !== null ? ball : lassoBall
    if (anchor === null) return
    const rect = anchor.getBoundingClientRect()
    const height = quotaPopover.offsetHeight || 80
    const width = quotaPopover.offsetWidth || 170
    const left = Math.min(Math.max(2, rect.left + rect.width / 2 - width / 2), Math.max(2, window.innerWidth - width - 2))
    let top = rect.top - height - 6
    if (top < 2) top = Math.min(rect.bottom + 6, Math.max(2, window.innerHeight - height - 2))
    quotaPopover.style.left = `${Math.round(left)}px`
    quotaPopover.style.top = `${Math.round(top)}px`
  }

  /**
   * P3 R5: the collapsed ball widens the window through the main process just
   * enough to host this popover; these helpers own the hover lifecycle.
   */
  function cancelQuotaPeekClose() {
    if (quotaPeekCloseTimer !== undefined) {
      clearTimeout(quotaPeekCloseTimer)
      quotaPeekCloseTimer = undefined
    }
  }

  function closeQuotaPeekView() {
    cancelQuotaPeekClose()
    if (!quotaBallHover) {
      if (!quotaPopoverOpen) return
      quotaPopoverOpen = false
      quotaPeekClosedAt = Date.now()
      renderQuotaPopover()
      return
    }
    quotaBallHover = false
    quotaPopoverOpen = false
    // P3 F5: retraction time is remembered so the next board expand waits for it.
    quotaPeekClosedAt = Date.now()
    void api.quotaPeek?.(false)
    renderQuotaPopover()
  }

  function scheduleQuotaPeekClose() {
    cancelQuotaPeekClose()
    quotaPeekCloseTimer = setTimeout(() => {
      quotaPeekCloseTimer = undefined
      closeQuotaPeekView()
    }, QUOTA_PEEK_CLOSE_MS)
  }

  function openQuotaPeekView() {
    cancelQuotaPeekClose()
    quotaBallHover = true
    quotaPopoverOpen = true
    void api.quotaPeek?.(true).then((result) => {
      // The widened viewport lands when the main process applies the peek
      // bounds; re-anchor once it has.
      if (quotaPopoverOpen) {
        anchorQuotaPeekBall(result)
        positionQuotaPopover()
      }
    })
    renderQuotaPopover()
  }

  /**
   * P3 R5: pin the ball to its screen position while the window is peek-sized.
   * The peek grows the 96x96 window toward one side; the ball's CSS anchor (the
   * expand-* body classes left over from the last expand) must match that growth
   * direction, or the ball drifts with the window edge it is attached to. The
   * next real expand calls applyDirection() which rewrites all four classes, so
   * the temporary anchor cannot leak into panel geometry.
   */
  function anchorQuotaPeekBall(result) {
    if (result === null || typeof result !== 'object' || result.peeking !== true) return
    const grewLeft = result.grewLeft === true
    const grewUp = result.grewUp === true
    document.body.classList.toggle('expand-left', grewLeft)
    document.body.classList.toggle('expand-right', !grewLeft)
    document.body.classList.toggle('expand-up', grewUp)
    document.body.classList.toggle('expand-down', !grewUp)
  }

  /** P3 F3: a viewport point is inside the ball's animated frame. */
  function pointOverBall(point) {
    if (ball === null) return false
    if (point === null || point === undefined) return false
    if (typeof point.x !== 'number' || typeof point.y !== 'number') return false
    const rect = ball.getBoundingClientRect()
    return point.x >= rect.left && point.x <= rect.right
      && point.y >= rect.top && point.y <= rect.bottom
  }

  /** P3 R5: an entry over the collapsed ball peeks the quota instead of expanding. */
  function quotaHoverPeekable(event) {
    if (expanded || docked !== undefined || pointerHeld || dragging) return false
    if (quotaRows.length === 0 || ball === null) return false
    return pointOverBall({ x: event.clientX, y: event.clientY })
  }

  function setLassoing(next) {
    document.body.classList.toggle('lassoing', next)
    if (next) {
      closeQuotaPeekView()
      quotaPopoverOpen = false
      renderQuotaPopover()
    }
  }

  function clearLassoChip(notifyHost = false) {
    if (attachedLasso !== undefined && notifyHost && typeof api.lassoDismiss === 'function') {
      api.lassoDismiss(attachedLasso.selectionId)
    }
    attachedLasso = undefined
    lassoChip.hidden = true
    lassoChipImage.removeAttribute('src')
    document.body.classList.remove('has-lasso-chip')
    syncGif()
    syncLassoBall()
  }

  function setLassoChip(payload) {
    if (payload === null || typeof payload !== 'object') return
    if (typeof payload.selectionId !== 'string' || typeof payload.image !== 'object' || payload.image === null) return
    attachedLasso = payload
    lassoChip.hidden = false
    document.body.classList.add('has-lasso-chip')
    lassoChipTitle.textContent = messages.lassoTitle
    const width = typeof payload.size?.width === 'number' ? Math.round(payload.size.width) : Math.round(payload.image.width ?? 0)
    const height = typeof payload.size?.height === 'number' ? Math.round(payload.size.height) : Math.round(payload.image.height ?? 0)
    lassoChipMeta.textContent = messages.lassoMeta.replace('{w}', String(width)).replace('{h}', String(height))
    lassoChipImage.removeAttribute('src')
    const selectionId = payload.selectionId
    void api.loadImage?.(payload.image, true).then((src) => {
      if (attachedLasso?.selectionId === selectionId && typeof src === 'string' && src !== '') {
        lassoChipImage.src = src
      }
    })
    syncGif()
    syncLassoBall()
  }

  function tccReady(tccStatus) {
    return tccStatus == null || tccStatus.applicable === false
      || (tccStatus.screen === 'granted' && tccStatus.accessibility === 'granted')
  }

  function tccStatusLabel(state) {
    if (state === 'granted') return messages.tccStatusGranted
    if (state === 'needsRelaunch') return messages.tccStatusNeedsRelaunch
    return messages.tccStatusMissing
  }

  function hideTccGate() {
    tccGateVisible = false
    tccGate.hidden = true
    document.body.classList.remove('tcc-gating')
    syncGif()
  }

  function showTccGate(tccStatus) {
    tccGateVisible = true
    lastTccStatus = tccStatus
    const name = typeof tccStatus.appName === 'string' ? tccStatus.appName : ''
    tccApp.textContent = messages.tccAppHint.replaceAll('{name}', name)
    tccFooter.textContent = messages.tccFooter.replaceAll('{name}', name)
    tccScreenStatus.textContent = tccStatusLabel(tccStatus.screen)
    tccAccessibilityStatus.textContent = tccStatusLabel(tccStatus.accessibility)
    tccScreenOpen.hidden = tccStatus.screen === 'granted'
    tccAccessibilityOpen.hidden = tccStatus.accessibility === 'granted'
    tccGate.hidden = false
    document.body.classList.add('tcc-gating')
    syncGif()
  }

  async function refreshTccGate(options = {}) {
    if (typeof api.tccStatus !== 'function') return true
    let tccStatus
    try {
      tccStatus = await api.tccStatus()
    } catch {
      return true
    }
    if (tccReady(tccStatus)) {
      hideTccGate()
      return true
    }
    if (options.forceShow || tccGateVisible) showTccGate(tccStatus)
    return false
  }

  async function openTccRight(right) {
    if (typeof api.openTcc !== 'function') return
    let tccStatus
    try {
      tccStatus = await api.openTcc(right)
    } catch {
      return
    }
    if (tccReady(tccStatus)) hideTccGate()
    else showTccGate(tccStatus)
  }

  composer.addEventListener('submit', (event) => {
    event.preventDefault()
    void submitComposer()
  })
  async function submitComposer() {
    const text = promptText(prompt).trim()
    if (text === '') return
    if (text.length > PROMPT_LIMIT) {
      status.textContent = messages.tooLong
      return
    }
    const ready = await refreshTccGate({ forceShow: true })
    if (!ready) {
      await setExpanded(true)
      return
    }
    const payload = composeSend(text, attachedSelection)
    const lassoId = attachedLasso?.selectionId
    clearPrompt()
    setAttachedSelection('')
    clearLassoChip()
    setHistoryOpen(false)
    setPermissionOpen(false)
    pinToLatest()
    api.send(payload, lassoId)
    scheduleStaffSync()
  }
  prompt.addEventListener('input', () => {
    syncComposerHeight()
    if (typeof api.reportActivity === 'function') api.reportActivity()
  })
  prompt.addEventListener('keydown', (event) => {
    if (typeof api.reportActivity === 'function') api.reportActivity()
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    // P3 R9/M2: after an insert stop the trailing Enter only inserts text —
    // swallow exactly one press inside the window, then clear the flag. The
    // deadline state machine lives in the shared gesture module so the mic-click
    // path and every external stop share one rule.
    const insertOnly = consumeInsertOnlyEnter(voiceInsertOnlyUntil, Date.now())
    voiceInsertOnlyUntil = insertOnly.deadline
    if (insertOnly.swallow) {
      event.preventDefault()
      return
    }
    event.preventDefault()
    if (typeof composer.requestSubmit === 'function') composer.requestSubmit()
    else composer.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  prompt.addEventListener('paste', (event) => {
    event.preventDefault()
    insertPlainText(prompt, event.clipboardData?.getData('text/plain') ?? '')
    syncComposerHeight()
    if (typeof api.reportActivity === 'function') api.reportActivity()
  })
  // Clicking into the input pins the panel, so a draft survives the pointer leaving.
  prompt.addEventListener('click', () => { pinBall() })
  composer.addEventListener('click', (event) => {
    if (event.target === composer) {
      prompt.focus()
      pinBall()
    }
  })

  for (const preset of PERMISSION_PRESETS) {
    const item = document.createElement('li')
    const option = document.createElement('button')
    option.type = 'button'
    option.dataset.preset = preset
    option.setAttribute('role', 'option')
    option.textContent = permissionText(preset)
    option.addEventListener('click', () => {
      permission = preset
      setPermissionOpen(false)
      renderPermission()
      api.setPermission(preset)
    })
    item.append(option)
    permissionMenu.append(item)
  }
  renderPermission()
  if (modelChannelsToggle !== null) {
    modelChannelsToggle.addEventListener('click', (event) => {
      event.stopPropagation()
      // R1: the two dropdowns are mutually exclusive; opening one closes the other.
      setPermissionOpen(false)
      modelChannelsOpen = !modelChannelsOpen
      renderModelChannels()
    })
  }

  permissionButton.addEventListener('click', (event) => {
    event.stopPropagation()
    setHistoryOpen(false)
    // R1: opening permission closes the model dropdown — z-index alone cannot fix the
    // overlap when both drop-down bodies render at the same time.
    if (!permissionOpen && modelChannelsOpen) {
      modelChannelsOpen = false
      renderModelChannels()
    }
    setPermissionOpen(!permissionOpen)
  })
  document.addEventListener('pointerdown', (event) => {
    if (permissionRoot.contains(event.target)) return
    setPermissionOpen(false)
    // P6: the model drop-down follows the same rule as the permission menu — any
    // press outside its own pill closes it, so it never hangs over the conversation.
    if (modelChannelsOpen && (modelChannelsRoot === null || !modelChannelsRoot.contains(event.target))) {
      modelChannelsOpen = false
      renderModelChannels()
    }
  })
  // R1: width-driven row placement for the model pill. Any topbar resize (window drag,
  // strip toggling, locale change) re-runs the measurement; observe() also fires once
  // up front, which bootstraps the initial decision.
  const topbarElement = document.querySelector('#topbar')
  if (topbarElement !== null && typeof ResizeObserver === 'function') {
    const modelInlineObserver = new ResizeObserver(() => { syncTopbarLayout() })
    modelInlineObserver.observe(topbarElement)
  }
  historyButton.addEventListener('click', () => {
    if (workLocked) {
      showHint(messages.workLocked)
      return
    }
    setSidebarTab(sidebarTab === 'history' ? null : 'history')
  })
  if (staffButton !== null) {
    staffButton.addEventListener('click', () => {
      if (workLocked) {
        showHint(messages.workLocked)
        return
      }
      setSidebarTab(sidebarTab === 'staff' ? null : 'staff')
    })
  }
  if (sidebarTabHistory !== null) {
    sidebarTabHistory.addEventListener('click', () => { setSidebarTab('history') })
  }
  if (sidebarTabStaff !== null) {
    sidebarTabStaff.addEventListener('click', () => { setSidebarTab('staff') })
  }
  if (sidebarClose !== null) {
    sidebarClose.addEventListener('click', () => { setSidebarTab(null) })
  }
  if (sessionSearchInput !== null) {
    sessionSearchInput.addEventListener('input', () => {
      sessionQuery = sessionSearchInput.value
      renderStaffSessions()
    })
  }
  if (voiceButton !== null) {
    voiceButton.addEventListener('click', () => { toggleVoice() })
  }
  if (pinButton !== null) {
    pinButton.addEventListener('click', () => {
      const next = !pinned
      userPinned = next
      assignPinned(next)
      if (next) void setExpanded(true)
      else if (!pointerInside) scheduleCollapse()
    })
  }
  if (windowMaximizeButton !== null) {
    windowMaximizeButton.addEventListener('click', () => { void api.windowMaximizeToggle?.() })
  }
  if (fontDec !== null) {
    fontDec.addEventListener('click', () => {
      applyFontScale(fontScale - FONT_SCALE_STEP)
      syncComposerHeight()
    })
  }
  if (fontInc !== null) {
    fontInc.addEventListener('click', () => {
      applyFontScale(fontScale + FONT_SCALE_STEP)
      syncComposerHeight()
    })
  }
  if (typeof api.onVoiceHotkey === 'function') {
    // P3 R9: hotkey edges go through the shared gesture module — one alt tap
    // starts, a second stops in insert mode; ctrl press+release sends (voice-gesture.js).
    api.onVoiceHotkey((payload) => {
      if (payload === null || typeof payload !== 'object') return
      if (payload.key !== 'control' && payload.key !== 'alt') return
      const source = payload.key
      const edge = payload.down === true ? voiceGesture.down(source) : voiceGesture.up(source)
      applyVoiceGestureAction(edge?.action)
    })
  }
  // Space stops an active voice cycle — but only when it would not type: the
  // composer, the custom-answer box, and IME composition all keep the key.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (voiceActive || voiceBusy)) {
      event.preventDefault()
      // P3 R9/B1 round-2: Escape is just another external stop — same insert-only
      // semantic as Alt/mic, so the WeChat trailing Enter cannot auto-submit.
      stopVoiceFromOutside()
      return
    }
    if (event.code !== 'Space' || event.repeat || !(voiceActive || voiceBusy)) return
    if (event.isComposing === true) return
    event.preventDefault()
    stopVoiceFromOutside()
  })
  newConversation.addEventListener('click', () => {
    if (workLocked) {
      showHint(messages.workLocked)
      return
    }
    setHistoryOpen(false)
    setStaffOpen(false)
    setPermissionOpen(false)
    api.newSession()
    // P3 F9: orb:new creates the session in the main process and the host staff
    // cache is not invalidated by that path, so draw the pending row immediately
    // and reconcile until the real row lands.
    expectFreshSessionRow()
    prompt.focus()
  })
  stop.addEventListener('click', () => { api.stop() })
  questionCancel.addEventListener('click', cancelQuestion)
  questionSkip.addEventListener('click', skipQuestion)
  questionContinue.addEventListener('click', continueFlow)
  questionPrev.addEventListener('click', () => {
    if (pending === undefined || pending.busy || pending.index === 0) return
    pending.index -= 1
    pending.error = undefined
    renderQuestion()
  })
  questionNextNav.addEventListener('click', () => {
    if (pending === undefined || pending.busy || pending.index === pending.questions.length - 1) return
    pending.index += 1
    pending.error = undefined
    renderQuestion()
  })
  questionCustom.addEventListener('input', () => {
    if (pending === undefined || pending.busy) return
    const item = pending.questions[pending.index]
    const draft = pending.drafts[pending.index]
    draft.custom = questionCustom.value
    draft.skipped = false
    if (item.multiSelect !== true) draft.selected = []
    pending.error = undefined
    questionError.hidden = true
    syncContinue()
  })
  questionCustom.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return
    event.preventDefault()
    continueFlow()
  })

  api.onBlock((block) => { stage(block) })
  api.onBlockDrop((key) => { stage({ type: 'block-drop', key }) })
  api.onTurn((turn) => { stage({ type: 'turn', ...(turn ?? {}) }) })
  api.onSession((id) => {
    // P3 B1: a session switch changes where dictation would land — stop capture
    // before the composer is reused by the next session.
    stopVoiceFromOutside()
    sessionId = typeof id === 'string' ? id : ''
    void refreshCtxUsage()
    // R6: the current-session highlight in the pane follows the host's switch.
    scheduleStaffSync()
  })
  api.onHistory((items) => {
    historyItems = Array.isArray(items) ? items : []
    if (historyOpen) renderHistory()
  })
  api.onAgents?.((items) => {
    agentItems = sortAgentItems(Array.isArray(items)
      ? items.filter((item) => item !== null && typeof item === 'object' && typeof item.sessionId === 'string')
      : [])
    renderAgentStrip()
  })
  api.onExpandState?.((state) => {
    if (state !== null && typeof state === 'object') applyDirection(state)
  })
  api.onMaximize?.((maximized) => {
    document.body.classList.toggle('maximized', maximized === true)
    windowMaximizeButton?.setAttribute('aria-pressed', String(maximized === true))
    if (windowMaximizeButton !== null) {
      windowMaximizeButton.title = maximized ? messages.windowRestore : messages.windowMaximize
      windowMaximizeButton.setAttribute('aria-label', windowMaximizeButton.title)
    }
  })
  // P3 B1: the host's explicit blur edge must stop capture as well — window blur
  // does not fire when the satellite is hidden behind another app's activation.
  api.onBlur?.(() => {
    stopVoiceFromOutside()
    closeTopbarMenus()
    collapseOnBlur(true)
  })
  api.onPermission((preset) => {
    if (typeof preset !== 'string') return
    permission = preset
    renderPermission()
  })
  api.onModels?.((payload) => {
    if (payload === null || typeof payload !== 'object') return
    modelCatalog = payload.catalog !== null && typeof payload.catalog === 'object'
      ? payload.catalog
      : { groups: [] }
    overlayModel = payload.overlay
    backgroundModel = payload.background
    renderModelChannels()
  })
  api.onReset(() => { stage({ type: 'reset' }) })
  api.onNewSession?.((payload) => settleNewSession(payload))
  api.onPin?.(() => { void pinFromHost() })
  api.onUnpin?.(() => {
    // P6.3: the host unpins on an idle ball, but a pin the user chose by hand
    // must not collapse the panel under them; report it back so the host stops
    // waiting for an idle hand-back.
    if (userPinned) {
      reportPinned()
      return
    }
    unpinFromHost()
  })
  api.onVoiceHold?.((hold) => { applyVoiceHold(hold) })
  // P3 R8: the onVoiceMode/onVoiceLevel/onVoiceSpeech events fed the removed
  // voice-input meter; the mic state is the badge, so the renderer ignores them.
  api.onVoicePrompt?.((text) => { void acceptVoicePrompt(text) })
  api.onAttach((text) => {
    if (typeof text !== 'string' || text === '') return
    // "Send to Agent" is the user asking to talk to it, so this must land where a turn does:
    // expanded *and* pinned. Pinning is what opens voice input, so the user can speak straight
    // away without touching the ball again; it also keeps the panel from collapsing as soon as
    // the pointer leaves. showWorkPanel also lifts a docked ball off the screen edge, which a
    // bare setExpanded would skip and leave the panel misplaced.
    void showWorkPanel().then(() => {
      setAttachedSelection(text)
      prompt.focus()
    })
  })
  selectionChipDismiss.addEventListener('click', () => { setAttachedSelection('') })
  api.onLassoAttach?.((payload) => {
    setLassoing(false)
    void showWorkPanel().then(() => {
      setLassoChip(payload)
      prompt.focus()
    })
  })
  api.onLassoDone?.(() => {
    setLassoing(false)
    syncGif()
    syncLassoBall()
    if (!pinned && !pointerInside) scheduleCollapse()
  })
  api.onLassoReject?.(() => {
    setLassoing(false)
    showHint(messages.lassoReject)
    syncGif()
    syncLassoBall()
    if (!pinned && !pointerInside) scheduleCollapse()
  })
  api.onLassoEnabled?.((enabled) => {
    lassoEnabled = enabled === true
    syncLassoBall()
  })
  api.onLassoSatellite?.((payload) => {
    const next = readLassoSatellite(payload)
    if (next === undefined) return
    lassoSatellite = next
    syncLassoSatellite()
  })
  api.onQuotaRows?.((payload) => {
    const next = readQuotaRows(payload)
    if (next === undefined) return
    quotaRows = next.rows
    quotaRefreshedAt = next.refreshedAt
    renderQuotaCard()
    renderQuotaPopover()
  })
  lassoChipDismiss.addEventListener('click', () => { clearLassoChip(true) })
  lassoChipImage.addEventListener('click', () => {
    if (attachedLasso !== undefined && typeof api.previewImage === 'function') {
      void api.previewImage(attachedLasso.image)
    }
  })

  /**
   * Lasso drag. The satellite owns the pointer capture; the main process draws the
   * trail in its own overlay and runs the closure geometry. We keep the panel hidden
   * from the moment the stroke passes the threshold until the confirm frame reports.
   */
  function finishLassoGesture(cancel = false) {
    if (!lassoPressing && !lassoActive) return
    const wasActive = lassoActive
    lassoPressing = false
    lassoActive = false
    pointerHeld = false
    pointerPointerId = undefined
    lassoPointerId = undefined
    if (wasActive) {
      if (cancel) api.lassoCancel?.()
      else api.lassoEnd?.()
    }
    syncGif()
    syncLassoBall()
  }

  lassoBall.addEventListener('pointerdown', (event) => {
    if (!isPrimaryButton(event)) return
    if (!lassoEnabled || running || asking() || tccGateVisible || lassoActive) return
    event.preventDefault()
    event.stopPropagation()
    lassoPressing = true
    lassoActive = false
    lassoPointerId = event.pointerId
    beginPointer(lassoBall, event)
  })
  lassoBall.addEventListener('pointermove', (event) => {
    if (!lassoPressing || event.pointerId !== lassoPointerId) return
    if (!primaryButtonHeld(event)) {
      finishLassoGesture()
      return
    }
    if (!lassoActive) {
      if (Math.hypot(event.clientX - pressAt.x, event.clientY - pressAt.y) <= 4) return
      lassoActive = true
      setLassoing(true)
      syncGif()
      syncLassoBall()
      api.lassoStart?.()
      return
    }
    // The main process reads the OS cursor for every point; the renderer only
    // reports that the pointer moved, exactly like the ball drag.
    api.lassoPoint?.()
  })
  lassoBall.addEventListener('pointerup', (event) => {
    if (!lassoPressing) return
    if (!isPrimaryButton(event)) {
      finishLassoGesture()
      return
    }
    finishLassoGesture()
  })
  lassoBall.addEventListener('pointercancel', () => finishLassoGesture(true))
  lassoBall.addEventListener('lostpointercapture', () => {
    if (lassoPressing) finishLassoGesture(true)
  })
  // Multi-quota hover: the popover opens on plain hover and closes when the pointer
  // leaves both the satellite and the popover. A press that turns into a lasso closes
  // it for the gesture (setLassoing does that); a plain click never sees it.
  lassoBall.addEventListener('mouseenter', () => {
    quotaPopoverOpen = true
    renderQuotaPopover()
  })
  lassoBall.addEventListener('mouseleave', (event) => {
    const into = event.relatedTarget
    if (into !== null && quotaPopover !== null && quotaPopover.contains(into)) return
    quotaPopoverOpen = false
    renderQuotaPopover()
  })
  if (quotaPopover !== null) {
    quotaPopover.addEventListener('mouseleave', (event) => {
      const into = event.relatedTarget
      if (into !== null && lassoBall !== null && lassoBall.contains(into)) return
      // P3 R5: leaving the popover back onto the peeking ball keeps it open.
      if (into !== null && ball !== null && ball.contains(into)) return
      if (quotaBallHover) {
        scheduleQuotaPeekClose()
        return
      }
      quotaPopoverOpen = false
      renderQuotaPopover()
    })
  }
  window.addEventListener('resize', () => {
    if (quotaPopoverOpen) positionQuotaPopover()
    // P3 F10: a resize (or the compact/expanded transition) changes the panel
    // box, so an open permission menu must be re-placed rather than left clipped.
    positionPermissionMenu()
  })
  if (quotaCardHead !== null) {
    quotaCardHead.addEventListener('click', () => {
      if (typeof api.openMain === 'function') api.openMain()
    })
    quotaCardHead.setAttribute('role', 'button')
    quotaCardHead.setAttribute('aria-label', messages.quotaOpen)
    quotaCardHead.title = messages.quotaOpen
  }
  syncLassoBall()
  syncLassoSatellite()
  renderQuotaCard()
  window.addEventListener('resize', () => { syncLassoSatellitePosition() })
  requestAnimationFrame(() => { syncLassoSatellitePosition() })
  tccDismiss.addEventListener('click', () => { hideTccGate() })
  tccLater.addEventListener('click', () => { hideTccGate() })
  tccScreenOpen.addEventListener('click', () => { void openTccRight('screen') })
  tccAccessibilityOpen.addEventListener('click', () => { void openTccRight('accessibility') })
  api.onAvatar((src) => {
    avatarSrc = typeof src === 'string' && src !== '' ? src : 'deepseek-avatar-square.gif'
    const gif = document.querySelector('#ball-gif')
    if (!gif) return
    delete gif.dataset.mode
    syncGif()
    syncLassoSatellite()
  })
  api.onStatus((text) => { status.textContent = typeof text === 'string' ? text : '' })
  // The theme arrives as the helper's nativeTheme (the prefers-color-scheme
  // query above follows it); the locale switches the whole page dictionary.
  if (typeof api.onAppearance === 'function') {
    api.onAppearance((appearance) => {
      if (appearance !== null && typeof appearance === 'object') {
        applyLocale(appearance.locale)
        refreshAllText()
      }
    })
  }
  transcript.addEventListener('click', (event) => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (anchor === null) return
    const localPath = anchor.getAttribute('data-local-path') ?? ''
    if (localPath !== '') {
      event.preventDefault()
      api.openPath(localPath)
      return
    }
    const href = anchor.getAttribute('href') ?? ''
    if (!/^https?:\/\//i.test(href)) return
    event.preventDefault()
    api.openExternal(href)
  })
  api.onQuestion((payload) => { showQuestion(payload) })
  api.onQuestionClear((id) => { clearQuestion(id) })
  api.onQuestionError((payload) => {
    if (pending === undefined || pending.id !== payload?.id) return
    pending.busy = false
    pending.error = typeof payload.text === 'string' ? payload.text : messages.incomplete
    renderQuestion()
  })
  syncGif()
  // A fresh page starts unpinned. Say so even when nothing changed here: the host may still
  // hold the previous page's pin, and a pinned host would listen for commands with no page.
  reportPinned()
  // A fresh page starts with no expansion or strip classes while the window keeps whatever
  // the host applied: ask for the geometry once, before the first hover, so the panel is
  // placed correctly even if the load raced the state message.
  void syncStrip()
}

main()

# P3 实施任务书（layout / voice / host 三线并行）

基线：`plugin-personal-core` **0.6.2-p2.6**（已备份 `tmp/p3-baseline-20261209-113259.zip`；helper 资产不入 git）。
目标版本：**0.7.0-p3.0**。默认宽 436×728，球在屏幕右侧、收起态球窗 96×96（72px 球 + 12px chrome）。
分析报告（必读，按需读对应章节）：
- `docs/briefs/p3-a-layout.md`（R1/R3/R4，34KB）
- `docs/briefs/p3-b-sidebar.md`（R2/R5/R6/R8，25KB）
- `docs/briefs/p3-c-voice.md`（R7/R9）

## 0. 环境与硬纪律

- 只改 `plugin-personal-core/` 下文件；**禁止**改 `plugin-orb-quota`。
- **权限**：所有改动用 node 脚本或 write/edit（pwsh 内联中文/引号易炸）；写文件必须 UTF-8 无 BOM、LF；每个 JS 改完 `node --check`。
- 不装依赖、不改 package.json 里现有依赖；不碰宿主 profile/`cordis.patch.yml`。
- 热重载流程：改 `dist/helper/**` → 杀 `electron.exe`（路径含 `dsh-orb\electron-runtime`，先 `plugin_manager set_plugin target:'include:personal-core' enabled:false`，杀完再 `enabled:true`）；改 `dist/host/index.js` 直接 `enabled:false→true`。**交付前不得留调试端口**。
- 自检：`npm run check`（exit 0）+ `node --test selfcheck/*.test.mjs`（基线 60/61；唯一失败是锁屏下 `SendInput` 的 win32 5，未锁屏应 61/61，或加 `--test-skip-pattern="协议真跑"`）。
- 只在本人负责的文件内改；**跨文件契约严格按下表**，需要变更先报告 lead。

## 1. 文件所有权与契约

| 线 | 负责人 | 独占文件 |
|---|---|---|
| A 布局/行为 | ui-layout | `dist/helper/assets/floating.html`、`floating.css`、`shell.js`、`lib/preload.cjs`（若存在路径为 `dist/helper/lib/preload.cjs`）、`dist/helper/lib/main.js` |
| B 语音内核 | voice-core | `lib/voice/voice-gesture.js`（新）、`selfcheck/voice-gesture.test.mjs`（新）、`lib/voice/injector.ps1`（仅当必需） |
| C 宿主 | host-fix | `dist/host/index.js` |

产物路径都要同步到 `bundle-v2/` 同名相对路径（如 `bundle-v2/dist/helper/assets/shell.js`），A/C 各自收尾时用脚本复制并比对字节。

### 固定 DOM/IPC 契约（A 实现，B/C 只读依赖）

- 新按钮：`<div id="window-controls"><button id="window-maximize" type="button" title="最大化" aria-label="最大化"></button></div>`；body 类 `maximized`。
- 窗口：`preload` 暴露 `windowMaximizeToggle()`、`onMaximize(cb)`、`isFocused()`、`quotaPeek(open)`；IPC 通道 `orb:window-maximize`、`orb:maximized`、`orb:is-focused`、`orb:quota-peek`（全部过 `fromBall(event)`）。
- 边栏：`body.sidebar-left` / `body.sidebar-right`（默认 right 现状不变，球在右→加 sidebar-left）；CSS 用这两类镜像 `#sidebar` 的 `left/right/border` 与 `body.has-sidebar #transcript` 的对应 padding。
- 布局：`body.model-inline`（pill 并入行 1，`--hdr-h:28px`）；默认（436 宽）pill 独占行 2。
- 语音：`lib/voice/voice-gesture.js` 导出
  ```js
  export const VOICE_TAP_MS = 400
  export function createVoiceGesture({ now = () => Date.now() } = {})
  // 返回 { down(source), up(source), reset() }，source ∈ 'control' | 'alt'
  // down/up 返回 { action: 'start' | 'stop-insert' | 'stop-send' | 'ignore' }
  ```
  语义：`alt` 按下（down）→ `start`（未录音时）或 `stop-insert`（录音中）；`alt` 抬起只 `ignore`。`control` down → `start`（未录音）或 `ignore`；`control` up → `stop-send`（录音中）或 `ignore`。同一次录音只认一个 source。`reset()` 清状态。

## 2. 九项实现要点（禁止扩 scope）

**R1 模型下拉不遮挡权限、按宽度自适应同排**
- 权限与模型两菜单互斥（打开一个关另一个）；`#topbar > #permission { z-index:23 }`。
- `syncModelInline()`：测量行 1 固定簇 + pill 自然宽 ≤ topbar 宽度才 `body.model-inline`；`ResizeObserver` 监听 `#topbar` + 模型/权限文案变化时调用。
- grid 重排为 8 列 `28 28 28 auto auto auto auto auto`，默认 pill `grid-area:2/1/3/9`，`model-inline` 时 `1/5/2/6`；删 `@media (max-width:420px)` 字号掉行旧规则；`--hdr-h` 联动。
- 436 默认宽允许仍在第二行（用户已同意按宽自适应）。

**R2 边栏在球对侧**
- 球在右 → `body.sidebar-left`；球在左/上/下按 `ballSideEdge()` 语义镜像；边栏开合/球停靠/拖动后都要重算。

**R3 A−/A+ 放大并靠拢**
- 按钮 28×28、字号 13px；行 1 顺序 `[history][staff][pin][permission][model?][A−][A+][+][max]`；permission 列改 auto+ellipsis。

**R4a 最大化/还原**
- 原 font-size 位置放 `#window-maximize`；自定义 `setBounds(workArea)`（不走 `win.maximize()`）；先存 `savedPanelBounds`，还原时 `setBounds` 回原尺寸。
- 收缩/拖球前 `restoreFromMaximize()`；`resize` 持久化与 `orb:resize-start` 在 `maximized` 时跳过；`body.maximized #panel{inset:0;border-radius:0;box-shadow:none}`、隐藏 `#resize-grips`。

**R4b 失焦收缩可靠**
- 球 pointerup：`pinned` 变 true → 展开；变 false → **立即 `setExpanded(false,true)`**。
- `scheduleCollapse` 删 `if (expanded) return`，改到点复核（`pointerInside/pinned/running/asking` 都不收）。
- 新增 `queueFocusRecheck()`（pointerleave 后 600ms 查 `api.isFocused()`，未聚焦且指针不在才收）。
- `setRunning(false)` 且未 pin 且指针在外 → `scheduleCollapse()+queueFocusRecheck()`。
- 保留 pin/running/asking/voiceHold 阻断（「发消息后切走仍 pin」是既有语义）。

**R5 球上 hover 出计费浮层**
- 主球 `mouseenter`：`quotaPopoverOpen=true` + `api.quotaPeek(true)`，`mouseleave` 300ms 延迟收回；`docked`/`dragging` 不 peek。
- main 进程 `orb:quota-peek`：`!expanded && !docked` 时把窗口从 96×96 扩到 `max(200, 球宽+popover 宽)` × `≥140`，保持球原点；关闭收回 96×96；失焦/收缩前先收 peek。
- 复用 `#quota-popover` 与 `quotaRows`；球态 popover 定位以球 rect 为锚并 clamp 到窗口内；扩展到窗口后重算一次位置。

**R6 会话列表可靠**
- C（host）：`STAFF_CACHE_MS` 10s→**1500ms**；`listSessionRows` 异常/超时透传 `sessionsError` 字段（空数组 + error），不改其他语义。
- A（renderer）：`api.onSession(id)` 且侧栏开着 → 800ms 去抖 `loadStaff()`；`composeSend` 成功后同样去抖；`loadStaff` 加 in-flight 复用；`renderStaffSessions` 在 `sessionsError` 非空时显示错误行（复用 `.staff-error`）；`createStaffSession` 乐观插入后 1500ms 对账。
- 不改 subagent 过滤、不改兜底组 30 条截断。

**R7 语音外观**
- 麦克风与输入框**等高**（高度=输入框内容区高度，宽度=高度，圆形/圆角一致），不再 23px 小钮、也不要 72px 宽帽形。
- `#prompt` 字号 `calc(var(--dsh-content-font-size,14px) * var(--prompt-font-scale,1))`；`applyFontScale` 设 `--prompt-font-scale`；`syncComposerHeight` 用 computed line-height。

**R8 移除残留语音圆点**
- 删 `floating.html` 的 `#voice-meter` 与 `floating.css:700-724` 全部 `#voice-meter*`/`body.voice-hold` 相关点样式；`shell.js` 里 dot 渲染逻辑与引用一并删（保留麦克风按钮和 voiceHold 状态类中仍被使用的部分，删前 grep 确认）。

**R9 右 Alt 插入不发送 / 右 Ctrl 保持**
- 接 B 的 `createVoiceGesture`：右 Alt down=start / 再 down=stop-insert；stop 后走 `insertPlainText(prompt,text)`（含现有 clipboard 兜底）**不调用 send**，`prompt.focus()` 并把光标放到末尾。
- 为防微信尾随 Enter 触发发送：Alt 停止后置 `voiceInsertOnlyUntil = now+3000`；`#prompt` keydown Enter 处理器在该窗口内 `preventDefault()` 并清除标志（只吞一次）。
- 右 Ctrl down/up=start/stop-send，行为与现在一致（由手势模块返回 stop-send，走原发送路径）。

## 3. 交付物与验收

每条：实现 + `node --check` + 相关 selfcheck + 真机/CDP 证据（写进 `docs/14-p3-implementation.md` 对应小节，含锚点与数值）。A 额外：
- `npm run check` exit 0；selfcheck 全绿（锁屏例外注明）；
- CDP 验收（临时 9223 钩子）后**必须删除钩子并重载验证 `cdp: closed`**；
- 版本升 `0.7.0-p3.0`；README/AGENTS §8 同步；`bundle-v2/` 同步；
- 报告结尾列「未做/已知限制」。

上报：完成或遇阻立即 `send_message` 给 lead（≤5 行结论 + 文件清单 + 测试数字 + 风险/未做）。

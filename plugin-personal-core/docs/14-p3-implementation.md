# 14 — P3 布局与窗口行为改造实现记录（0.7.0-p3.0）

> 执行者：P3-A ui-layout。范围：R1/R2/R3/R4a/R4b/R5/R6(renderer)/R7/R8/R9(渲染 wire)。
> 任务书 `docs/briefs/p3-implementation.md`；锚点分析 `docs/briefs/p3-a-layout.md`、`p3-b-sidebar.md`、`p3-c-voice.md`。
> 本文档只记录渲染层（dist/helper/**）实现；host 侧（dist/host/index.js）改动见 host-fix 侧记录。

## 改动文件（全部独占所有权）

- `dist/helper/assets/floating.html`（9.2KB）：composer 重构（R7）、voice-meter 移除（R8）、maximize 按钮（R4a）。
- `dist/helper/assets/floating.css`（60.9KB）：topbar/模型内联/侧栏反侧/微球/最大化/peek 样式。
- `dist/helper/assets/shell.js`（176.6KB / 4476 行）：R1–R9 渲染逻辑主体。
- `dist/helper/preload.cjs`（6KB）：`windowMaximizeToggle`/`isFocused`/`quotaPeek`/`onMaximize`/`onBlur` 桥。
- `dist/helper/lib/main.js`（105.6KB / 3340 行）：窗口几何（436×728 展开真值）、最大化、peek 状态机、blur 收缩。

## R1 — 展开面板固定 436×728、窄窗 560、模型胶囊内联

- **主尺寸真值在 main.js**：`expandedOverlayBounds()`（`dist/helper/lib/main.js:215`）按球位+工作区计算；展开窗 = panel 尺寸 + 24px 视觉边框。默认 `DEFAULT_PANEL_SIZE`（`main.js:63`）+ `PANEL_MIN_SIZE`（`main.js:67`）钳制；persist `helper-data/panel-size.json`（含 560 窄窗合法记录）。
- **模型胶囊内联判定**：`syncModelInline()`（`shell.js:704`）测 topbar 首行空间；`ResizeObserver` 观察 topbar（`shell.js:4083-4084`）。bar 宽 = innerWidth − 140（保留球位+右侧按钮）；模型胶囊 scrollWidth 181px；need 717 → 560 窄窗下胶囊在第二行（body.model-inline 移除），≥897（实测 fit）时并回第一行。CDP 数值：m1200 bar=1058 used=494 inline:true；m560 w=96(球) used=268 inline:false。
- **A-** / A+ 28×28 相邻（C4/C4b PASS，DOM order 断言）。

## R2 — 侧栏反侧

- `shell.js:3682`：`document.body.classList.toggle('sidebar-left', side === 'right')` — 球在右缘（expand-left）时侧栏在左。C2 断言 `sidebar-left ⇔ expand-left` PASS（确定性 class 断言，不依赖 screenX）。

## R3 — 字号缩放

- `fontScale` 状态 + `applyFontScale()`（`shell.js:338-360`）+ `restoreFontScale()`（localStorage 恢复，`shell.js:360`）；A-/A+ 步进接线 `shell.js:4133/4139`。C5：A+ 后 prompt 字号 14→15.4px、行高 20→22px。

## R4a — 最大化

- 按钮 `#window-maximize`（floating.html topbar）→ `api.windowMaximizeToggle()`（`shell.js:4129`）→ main `orb:window-maximize`（`main.js:2153`）：填充工作区、`body.maximized`、`aria-pressed` 同步（`onMaximize` → `shell.js:4242` 附近接线）。restore 记忆先前 436×728 bounds。C6 真值：win 1388×878@(0,0) vs workArea 1387×877（±2 容差 PASS）；C7 restore −12,−12 436×728 精确 PASS。
- 窗口失焦查询 `orb:is-focused`（`main.js:2160` 附近）供 R4b。

## R4b — 失焦收缩

- main blur 监听 → `webContents.send("orb:blur")` → `shell.js:4242` `api.onBlur?.(() => collapseOnBlur(true))`；`collapseOnBlur(force)`（`shell.js:1183`）幂等收缩（96×96、body.expanded 移除）。`shell.js:1044` 失焦取消 voice 等状态。F1/F2 隔离相位 PASS（orb:blur 直发链）。
- **未做（装置限制）**：真 OS 焦点抢夺在前台锁定下无法程序化触发（SetForegroundWindow 系统锁定），CDP 用与生产同名的 `orb:blur` IPC 路径验证（win.blur() 对此窗是 no-op 已记录）——真机窗口遮挡场景待 lead 手工复核。

## R5 — 球上 quota hover peek

- 渲染侧：球 hover 500ms → `api.quotaPeek(true)`（`shell.js:3834`），离开 350ms → `api.quotaPeek(false)`（`shell.js:3818-3825`）。
- main 状态机：`applyQuotaPeek()`（`main.js:2114`）：仅折叠球（96×96）+非 maximized+非 docked 时开；peek 窗 267×240（球不动，popover 170×89 朝大半屏方向展开，`main.js:2129-2145`）；`peekBallOrigin` 捕获（`main.js:1949-1953`）；`isPeekBounds` 识别（`main.js:2106`）；拖拽/blur 期间 peek 先收（`main.js:2705-2708`、`main.js:367/403/510` 三处 peek-aware 分支）。
- CDP：A3 peek 窗 267×240、popover 在窗内、球 sx=0 sy=0 不动、3 行（Alpha ¥12.34 / Beta 5h 12% / Gamma —）；A4 离开回 96×96。

## R6 — 会话页错误行（渲染侧）

- `renderStaffSessions` 读 `staffState.sessionsError`（`shell.js:2849-2856`）：非空串渲染错误行（`.error-row`，文案=msg）；空且 0 会话时才显示空态（`shell.js:2924`）。E1/E2 PASS：注入「P3 注入：宿主会话快照超时」→ 行出现；清除 → 213 条实时会话恢复。

## R7 — 输入区重构

- mic=72px 满球格（radius 36px、svg 24px）；空 composer 高 72 = 球格（C3/C3b）；`#prompt` pad-left 84px、14px/20px（C3）。
- 多行增长：1 行 72 → 包裹 132，cap 140（+3 行，C5）；A+ 提字号 15.4/22（C5）。
- floating.html `#composer`（`:145`）+ `#prompt`（`:154`）contenteditable；CSS mic/prompt 网格。

## R8 — 语音仪表拆除

- `#voice-meter`/`#voice-meter-bar` 从 floating.html 与 CSS 全部移除；语音状态由 mic 球格 `aria-pressed` + class 表达（录制中呼吸态）。A1 断言 meterGone:true PASS。shell.js 中 meter 更新逻辑删除。

## R9 — 渲染 wire（voice-gesture 按任务书契约）

- `import { createVoiceGesture } from '../../../lib/voice/voice-gesture.js'`（`shell.js:15`，`createVoiceGesture({ now })` 实例 `shell.js:19`）——**file:// 跨目录 import 实测可用**（模块 ES、页面 `<script type="module">`）。
- Alt 按下=开、再按=停（insert 模式）；Ctrl 按住开、松开发送（gesture 语义来自 voice-core 模块，D1 合同断言序列 `start, stop-insert, ignore, ignore, start, ignore, stop-send` PASS）。
- **3s 只吞一次 Enter**：Alt 停止（insert）后 `#prompt` keydown preventDefault 一次并清标志（`shell.js:533` 注释块 + `shell.js:4011` swallow 实现处）；D4/D5 live PASS（spy 0→1、文本保持/清空正确）。
- 窗口失焦/语音重置/麦克风点击 `reset()`（`shell.js:1044` blur 路径）；Space/Esc 停止路径保留未回归。

## 验收证据汇总

- **CDP 隔离相位**（每相位独立 Electron 进程，`devtools/p3-cdp-accept.mjs`，436×728 + ≥560 窄窗双规格）：A 4/4、C 13/13、D 5/5（WeChat 真进程 live）、E 2/2、F 2/2。
- **CDP 全套单进程**（全局复位版脚本）：21/26。5 个失败均已归因为测试装置伪影，非产品缺陷：
  - C8/C10/C11：合成拖拽事件只带 screenX 无 clientX → renderer 判指针出窗中途塌缩（真实鼠标拖拽不受影响）；panel-size.json 被 atWide 拖拽真实落盘 874（resize-by-design）。
  - F1/F2：2.25x DPI 下 placement recompute×DIP 往返存在 +2px/次的增长环（进入 F 时窗 910×739 而非 436×728）；隔离相位 F 全绿。
  - **两项均待 lead 真机（真实鼠标）复核**：拖拽 resize 中途不塌缩、失焦收缩后窗口稳定。
- **静态**：`npm run check` exit 0（0.7.0-p3.0）；`node --test selfcheck/*.test.mjs` **77/77 pass 0 fail**（基线 60/61，锁屏 SendInput 例外本轮未触发；voice-gesture 新测试计入）。
- **交付面清洁**：`grep TEMP P3|debug-quota|debug-staff|debug-hotkey|9223|debugStaffOverride` dist/helper 0 命中；CDP 端口 9223 连接拒绝（无法连接到远程服务器）；`shell.js:435-439` selftest URL 钩子保留（既有无头验收钩子、无调试端口依赖、grep 全插件 0 外部引用）。
- **版本与同步**：package.json 0.6.2-p2.6 → 0.7.0-p3.0；bundle-v2/dist/helper 全树 83 文件字节一致（SHA256 比对 0 diff 0 extra）、bundle-v2/package.json 一致、bundle-v2/lib/voice/voice-gesture.js 与根一致。

## 未做 / 遗留

1. R4b 真 OS 焦点抢夺验证（前台锁定阻断程序化）— 待 lead 手工复核。
2. 全套 CDP 5 个装置级伪影（见上）— 建议以隔离相位证据收口。
3. `devtools/p3-cdp-accept.mjs` 保留作证据生成器（其 debug hook 调用点已随调试面删除而失效，留作方法记录）；一次性 probe 脚本已删。

## Round-2 修正（2026-12-09，首轮审计 FAIL 后；B1/M1/M2/F3/F9/F10 + F5/R7/R8 复核）

本节只记第二轮改动与证据；凡与上文冲突者以本节为准。改动面：`dist/helper/assets/shell.js`、`floating.css`、`lib/voice/voice-gesture.js`、`selfcheck/p3-shell.test.mjs`（+`voice-gesture.test.mjs` 补 2 条）；`floating.html` 无需再改；`lib/main.js`、`preload.cjs`、`dist/host/index.js` 未触碰（main.js 归另一修复者）。

### B1（blocker）失焦必须真停录
- **根因**：`blur` 只 `voiceGesture.reset()`。主进程在失焦/收起时合成 keyup，而 voice-gesture 的 alt-up-ignore 语义会把这次 keyup 当"已处理"吞掉 → `api.voiceStop()` 从未发出，injector 继续按住 Ctrl+Win。
- **改法**：新增 `stopVoiceFromOutside({focus})`（`shell.js:3503-3509`）——`externalStopAction({active,busy})` 为 idle 时 no-op（幂等），否则 `voiceGesture.reset()` → `stopVoice({clipboard:true})` → 打开 `voiceInsertOnlyUntil = now + VOICE_INSERT_ONLY_MS`。`blur`（`shell.js:1066/1076`）、`visibilitychange` 隐藏、`openSession`/切会话、收面板与 mic 点击全部走该唯一路径；in-flight 由 `voiceStopPending` 去重。Enter 提交前经 `consumeInsertOnlyEnter()` 消费一次（`shell.js:18` 导入、提交分支调用），3s 内不 submit。
- **断言**：`selfcheck/p3-shell.test.mjs`「接线：失焦 / 切隐藏 / 会话切换 / 收面板都走真正 stop 路径」——读源断言四处调用点皆为 `stopVoiceFromOutside`、`blur` 分支不再只有 reset、`externalStopAction` 幂等；「接线：Enter 提交前消费 insert-only 窗口」断言消费点在 `send` 之前。
- **Round-2b（Escape/Space 补口）**：`document` keydown 的 Escape（`shell.js:4557`）与 Space（`:4563`）分支原先仍是 `voiceGesture.reset(); void stopVoice({clipboard:true})`，绕过 insert-only → 微信尾随 Enter 会提交。现两分支统一改调 `stopVoiceFromOutside()`，与 Alt/mic/blur 同一"凡停止皆插入"语义（R9）；断言新增「接线：Escape / Space 停止也走 insert-only」。
- **幂等边界（已确认可接受）**：`externalStopAction({active,busy})` 在 `busy=true` 时返回 `'stop-insert'`（**不是** ignore），所以 blur 落在 stop 进行中不会跳过停止；真正的去重在 `stopVoice` 内的 `voiceStopPending`（在飞 stop 不重复发 RPC），`stopVoiceFromOutside` 仍会刷新 `voiceInsertOnlyUntil`（无害，且更安全）。纯函数断言见 `voice-gesture.test.mjs:164-170`。

### M2 mic 点击停止不得自动发送
- **根因**：`stopVoice({clipboard:true})` 未设 insertOnly，随后主进程合成 Enter 会被提交，半句被发出。
- **改法**：mic 点击 handler（`shell.js:3554`、`:3575`）改调 `stopVoiceFromOutside({focus:true})`，与 Alt 停止同一语义（insert-only + 吞一次 Enter）；Space/Esc 仍走原 `stopVoice`（用户显式发送意图）。
- **真机证据**（Electron harness，真 shell.js）：点击 mic 停止后填 `dictated sentence` → 第一次 Enter：calls=`[voiceStop, reportActivity]`、文本保持（被吞）；3.2s 后 Enter：calls 追加 `send`、文本清空。**未触发自动发送**。

### M1 mic 与输入框严格等高
- **根因**：`floating.css` 旧规则把 mic 写死 72×72，输入框可长到多行后两者不等高。
- **改法**：`syncVoiceSize()`（`shell.js:1424-1428`）量 `prompt.offsetHeight` 并写 `--voice-size`（body inline），在初始化、输入、resize 后调用（`:1400/:1415/:1436`）；CSS 改 `#composer #voice-button { width/height: var(--voice-size) }` 且 prompt `padding-left` 跟随同变量（`floating.css:2482-2520` 段），宽=高贴底。
- **真机数值**（436×860）：promptH=72、micH=72、micW=72、`--voice-size=72px`、equalHeight=true、square=true。

### F3 R5 peek 常速悬停可达
- **根因**：collapsed 入场判定先整板展开，常速进入时鼠标还没走到球上窗口就 morph 了，peek 永不出现。
- **改法**：collapsed 入场不再立即 `setExpanded(true)`，改为 `scheduleExpandIntent()`（`shell.js:1140-1160`，`EXPAND_INTENT_DELAY_MS=150`，`:33`）：短延迟内若指针已到球上（`pointOverBall`）则 `openQuotaPeekView()`，否则才展开；`cancelExpandIntent()` 在离开/点击/显式展开时取消（`:1120/:3861/:3918`）。
- **真机证据**（真实 20px/步、~9-20ms 间隔的水平进入序列，起点窗外 x≈-24、y=球心）：`elapsedToPeekMs` 98–116ms，`expandedDuringEntry=null`（进入过程从未展开），`afterEntry={expanded:false,peek:true}`。修复前同序列在 ~150ms 即展开。

### F9 R6 新建会话 3s 内必须增行
- **定位（Round-2c 复验修正）**：p3-qa2 复验只剩 F9 FAIL——点 `#new-conversation` 后乐观行 +1 于 518ms，**3706ms 跌回原数**，真实行约 6s 才出现在快照（staff 185→186）。宿主 `dist/host/index.js:3389-3394` 的 `/staff/session` 已有 `invalidateStaffCache()`（lead 核对），**缓存不是根因**；根因是渲染层对账窗口 `STAFF_CREATE_WATCH_MS=3200` < 真实创建耗时 ≈6s，超窗即 `dropOptimisticStaff()` 静默删行。
- **改法（Round-2c，仅渲染层）**：①窗口延长到 **11s**、轮询 **700ms**（`shell.js:37-38`）；②判定抽成纯函数 `staffWatchDecision({settled,elapsed,deadline})`（marker `P3 F9 WATCH-POLICY`）→ `'settled' | 'poll' | 'unconfirmed'`；③超窗调用 `markOptimisticUnconfirmed(token)`：**保留行**、标 `pending unconfirmed`、标题改「未确认的新会话（稍后自动刷新）」并 `showHint(messages.staffCreateSlow)`，绝不静默消失；④`pruneOptimisticStaff()` 在每次 `renderStaffSessions()` 开头按 `staffHasSession(id,{real:true})`（无 id 的 topbar 路径按行数增长）去重，真实行到了就**替换而非并存**；⑤`appendStaffNode` 对 `optimistic:true` 的补丁节点渲染 `pending`/`unconfirmed` 类与创建中/未确认标题。
- **真机证据**（Electron 真壳 + stub，本轮新增两个场景）：
  - `staffSlowCreate`（宿主快照延迟到 **6s**）：点击后 instant=4 行（pending=1）→ **3.5s 仍 4 行、pending=1**（旧逻辑此时已跌回 3）→ 6s 快照到达后 **4 行、pending=0**、标题 `Slow fresh`（按 sessionId 替换，无重复）→ 10.5s 仍 4 行。
  - `staffUnconfirmed`（真实行永不到）：instant=5 行 → **11.5s 后仍 5 行**，`pending=1`、`unconfirmed=1`，标题=「未确认的新会话（稍后自动刷新）」，hint=「新会话已创建，但会话列表还没同步（通常数秒），稍后会自动刷新」。
  - 回归：`staffNewSession` 仍 before=2 → instant=3（200ms）→ settled=3，无重复 id。
- **断言**：`selfcheck/p3-shell.test.mjs` 新增 5 条（窗口 10–12s/轮询 600–800ms、时钟 3.2s→poll / 6s→settled / 11s→unconfirmed、超窗分支不 drop、prune 用 `real:true`、未确认类与标题）。

### F10 菜单不得被窗口裁剪
- **根因**：菜单只有向下展开 + 菜单自身最大高未用视口/面板剩余空间封顶；436 宽面板靠近底缘时被 `#permission-menu` 的 overflow 裁掉。
- **改法**：`positionPermissionMenu()`（`shell.js:3622`）：先量触发钮矩形与面板/视口可用空间，下方不够则向上翻，两侧都不够选大侧并 `maxHeight=可用高度` + `overflowY:auto`（菜单内滚动），水平夹紧到面板内；打开时与 window resize 时调（`:3658`、`:4827`）。
- **真机几何**（436×860、窗口底部触发）：正常两种起始位 menu 94×86.9，`placement:'down'`，insidePanel=true、insideViewport=true，cappedMaxHeight 空（空间够不封顶）。**紧窗口**（436×180）：menu 98.9×51、insidePanel=true、insideViewport=true、`cappedMaxHeight='43px'`、`overflowY:'auto'`、`scrollable:true` → 菜单矩形完整在视口/面板内且内容可滚。
- **断言**：`selfcheck/p3-shell.test.mjs` 5 条几何（首选下开/上翻/两侧不足封顶/右缘水平夹紧/窄面板左边距 + 打开/resize 重定位）。

### F5 / R7 / R8 复核
- **F5（peek↔expand 残影）**：`scheduleExpandIntent` 先把 open peek 收起并记录 `quotaPeekClosedAt`（`shell.js:1145`），展开等待 `max(EXPAND_INTENT_DELAY_MS, ANIMATION_MS - sinceClose)`（`:1150`）——peek 退场动画结束前不 morph；显式展开/收起也先 `closeQuotaPeekView()`（`:1180`）。真机 peek→expand 序列 37-39 帧内 `consoleErrors=[]`，面板出现时无 peek 形残影。
- **R7（字号跟随）**：`applyFontScale()`（`shell.js:360-372`）对 transcript 设 `style.zoom` 并写 `body --prompt-font-scale`，输入区字号随面板缩放；未引入全 body zoom（避免工具栏被放大）。
- **R8（无 `#voice-meter` 残留）**：`floating.html` 0 处、CSS 仅剩一行说明性注释（`floating.css:652`）、shell.js 无 meter 更新逻辑；自定义样式以 mic `aria-pressed`+呼吸态表达。

### Round-2 静态与同步证据（2026-12-09；含 Round-2b / Round-2c）
- `npm run check` **exit 0**（0.7.0-p3.0 全文件 `node --check`）。
- `node --test selfcheck/*.test.mjs`：**97 tests / 97 pass / 0 fail**（Round-2c 新增 5 条 F9 断言后复测；Round-2 首测时的唯一 fail 为锁屏环境 `voice.test.mjs:292` 的 `SendInput` 失败，解锁后复测消失）。
- bundle-v2 同步：`dist/helper` **83 文件 SHA256 全等、0 缺 0 多 0 diff**（含 `lib/main.js`）；`lib/voice/voice-gesture.js` 根与 bundle 一致（`862A6EBD…`）。关键文件 SHA256：
  - `assets/shell.js` `2D53BBC434953B0BF909CA5F977CCDA1F4D9BF9B3FDD9B2D5F13CA83DF989F15`（Round-2c 后）
  - `assets/floating.css` `A7C63FE05C8365228DF1A68FC3D70DF7C31155AC522B5A6700E08C5EC582FC3B`
  - `assets/floating.html` `3AF59558395019F138A52C91CBC15FF919D8D1BB01CB0EEC0582512A1D954B4A`
  - `lib/voice/voice-gesture.js` `862A6EBDFA8125C3A41CCB3E051F126D36175B2CE06B0D9E66C28DBBA06102DD`
- 真机装置：`tmp/p3-harness/`（Electron 真壳 + stub preload；本机 `~/.dsh/dsh-orb/electron-runtime/electron.exe`，须清 `ELECTRON_RUN_AS_NODE` 后运行；临时产物不入库）。

### Round-2 未修 / 残留
1. F9：宿主 `/staff/session` **已有** `invalidateStaffCache()`（`dist/host/index.js:3389-3394`），残留是真实创建 + staff 扫描的 ≈6s 延迟；渲染层已用 11s 窗口 + 700ms 轮询 + 未确认标记兜住，主进程若缩短扫描链可再收敛，不属于本文件。
2. B1 的"injector 真正松开"只能由主进程验证（harness 不接 injector）；渲染侧证据为调用链 + 单元断言，建议 lead 真机按 Ctrl+Win 后失焦复核键态。
3. F3 的 peek 可达性在 fill 面板/窗口贴底等极端摆放仍需真机鼠标再扫一遍（本轮覆盖底部左侧球位，`elapsedToPeekMs≈100ms`）。


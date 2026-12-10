# P3 独立审计报告 1 — 布局与行为实现（R1–R5/R8 + R6 渲染层）

- 审计员：p3-audit-ui（只读，未改任何产品文件；本报告为唯一新增文件）
- 日期：2026-12-09 14:15 (UTC+8)
- 审计对象：`plugin-personal-core` **0.7.0-p3.0**，`dist/helper/assets/floating.html`、`floating.css`、`shell.js`（4476 行）、`dist/helper/preload.cjs`（237 行）、`dist/helper/lib/main.js`（3340 行）
- 方法：任务书 §2 逐项 grep/read 锚点核对（以现文件为准，不信报告声称）＋主动回归推演（球位漂移/resize 持久化/peek↔expand 竞态/blur 顺序/stacking/`--hdr-h`/镜像/model-inline 阈值/collapse 误收）＋交付卫生全树 grep＋dist↔bundle-v2 SHA256 全树比对（122 vs 121 文件逐一哈希）＋impl 记录声明复核。

---

## 一、结论

**verdict：FAIL（交付树被污染，含 2 个 blocker）**

功能实现本身质量相当高：R1/R2/R3/R4a/R4b/R5 的窗口状态机、R6 渲染层、R7 字号联动、R8 删表、R9 手势接线**全部与契约逐锚点吻合**（详见「已验证清单」，含一处 main 侧双端到端 blur 先收 peek 的顺序核对）。主动回归推演仅发现 1 个 major（R5 peek 在慢速悬停路径下不可达）＋3 个低危 minor。

但**交付卫生违反任务书 §3 硬性要求**：`dist/helper/lib/main.js:2` 残留无条件执行的 CDP 调试钩子（`remote-debugging-port 9223`），且 dist 与 bundle-v2 的 main.js **字节不一致**——impl 记录 `docs/14-p3-implementation.md:74-75` 的「清洁 0 命中 / 83 文件字节一致」声明在**其核查时刻（13:43）为真**，但 17 分钟后（14:00:13 mtime）dist 的 main.js 被再次写入带钩子版本，交付物处于脏状态。blocker 清零前不得收口。

| 严重级 | 数量 |
|---|---|
| blocker | 2 |
| major | 1 |
| minor | 4（＋2 条备注级观察） |

---

## 二、Findings

### F1 【blocker】交付树残留 9223 CDP 调试钩子——helper 每次启动对外开放调试端口

- **位置**：`dist/helper/lib/main.js:2`
- **原文**：`app.commandLine.appendSwitch("remote-debugging-port", "9223"); // P3-QA-TEMP-DEBUG-HOOK`
- **事实链**：该行位于模块顶层、无任何环境变量守卫，import 即执行 → 只要用户浮球在跑，本机 **9223 端口常开**，任意本地进程可通过 CDP 接管该 Electron 实例的**全部窗口**（含浮球面板：读改 DOM、执行 JS、触发 `orb:*` IPC、读剪贴板通道）。任务书 §3 明确「CDP 验收后必须删除钩子并重载验证 `cdp: closed`」。
- **与声明矛盾**：`docs/14-p3-implementation.md:74` 声称「grep …9223 dist/helper 0 命中；CDP 端口 9223 连接拒绝」。现文件 grep 命中；声明失效（见 F2 的时间线解释）。
- **复现**：read 任意会话读 `dist/helper/lib/main.js` 第 2 行即见；`Select-String -Pattern 'remote-debugging|9223'` 全 dist 唯一命中此处。
- **修法**：从干净源重新产出 dist（或直接用 `bundle-v2/dist/helper/lib/main.js`（已验证无此行）覆盖），然后 ①重跑全树卫生 grep（应 0 命中）②启动 helper 后验证 9223 连接拒绝（`cdp: closed`）③重做 SHA256 比对并更新 docs/14:74-75 为复验后的真实状态。修复须由实现会话/lead 执行，本审计只读。

### F2 【blocker】dist ≠ bundle-v2：main.js 字节不一致，「字节一致」交付声明破裂

- **位置**：`dist/helper/lib/main.js`（105,716 B，mtime 2026-12-09 **14:00:13**）vs `bundle-v2/dist/helper/lib/main.js`（105,628 B，mtime **13:43:45**）——差 88 字节 ≈ 恰好一行钩子。
- **证据**（SHA256 抽查 5 文件）：

| 文件 | dist | bundle-v2 | 结果 |
|---|---|---|---|
| helper/assets/floating.html | 3AF59558… | 同 | SAME |
| helper/assets/floating.css | C3E9A14B… | 同 | SAME |
| helper/assets/shell.js | D3707149… | 同 | SAME |
| helper/preload.cjs | AAC80CC5… | 同 | SAME |
| helper/lib/main.js | D0BCE7DC80B1 | 383979B0D7AF | **DIFF** |

- **全树比对**：dist 122 文件 vs bundle-v2 121 文件：120 SAME、1 DIFF（main.js）、dist 多 1 文件（见 F7）。`dist/helper` 子树两侧各 83 文件——与 docs/14:75 的「83 文件」口径吻合，即**当时的核查为真**；13:43 bundle 落盘后，14:00 dist 的 main.js 又被写回带钩子版本（时间戳即证据链）。
- **影响**：dist 是插件运行时实际加载的树 → **用户拿到的就是脏版**；bundle-v2 的干净版未被用于交付。同时意味着「dist 为 bundle 的字节副本」这一同步纪律在最后一 步失守。
- **修法**：同 F1（清干净后重新全树比对，0 diff 0 extra 才算过），并把「交付后不得再改 dist」写进收口纪律。

### F3 【major】R5 quota peek 在「慢速悬停」主路径不可达——ring 入场先触发整板展开

- **位置**：`shell.js:3477-3485`（body pointerenter → `syncExpand(event)`）＋ `:1086-1089`（`quotaHoverPeekable(event)` 用**入场事件坐标**做球矩形判定，未命中即 `setExpanded(true)`）＋ `:3534-3538`（ball mouseenter 的 `expanded` guard）。
- **机理**：收缩窗 96×96（`main.js:87` collapsedWindowBounds、`:125-131` isCollapsed），球元素 top/left 12px、72×72（`floating.css:960-973`）→ 窗口四周有一圈 12px 透明环。指针以常速（~300px/s，每帧 5px）入窗时**必然先在环上产生首个 pointerenter 采样**：该坐标不在球矩形内 → `quotaHoverPeekable` 返 false → `syncExpand` 直接 `setExpanded(true)` 整板展开；随后的 ball mouseenter 被 `expanded` guard 挡掉 → **peek 永不出现**。只有指针速度 ≳720px/s（12px 环在一帧内跨过，首采样直接落球区）或窗口已收缩且指针由窗内环区滑入（不再触发 pointerenter）等窄路径才能触发 peek。收缩窗 `setIgnoreMouseEvents` 无 click-through（`main.js` 仅 4 处：球 :754/:758 agent cloak、非球窗 :1250/:1842 `{forward:true}`）→ 环确实接收鼠标事件。
- **为何 CDP 验收测不出**：合成事件直接派发在球中心（A3 通过＝装置伪影），不经过「从窗外穿环而入」的真实轨迹。
- **影响**：R5 的产品语义（「悬停看额度弹层，不打扰」）在最常见的慢速悬停下退化为 P2 的整板展开——功能在真机上基本观察不到，但无崩溃、无状态污染（main 侧几何守卫完备，见已验证清单）。
- **修法**（任选其一）：
  1. `syncExpand` 未命中球时**不立即展开**：`quotaRows.length>0 && collapsed` 时先走 peek 探测（或延迟 ~150ms），延迟窗口内 ball mouseenter 到达则取消展开、由 peek 接管；
  2. `quotaHoverPeekable` 改为跟随 `pointermove` 当前坐标连续判定，而非只认入场事件；
  3. 判定矩形外扩到窗口内 80% 中心区（环宽 12px → 容差取 ≥16px）。
  同时补一条真机（非合成事件）慢速悬停的验收用例。

### F4 【minor】resize 持久化 debounce 回调不复查 maximized → 300ms 窗口内可污染 panel-size.json

- **位置**：`main.js:2681-2702`。事件时查 `if (maximized) return`（:2685），但 :2687 的 300ms 回调只复查 isDestroyed/isResizable/isCollapsed/docked/minSize，**不复查 `maximized`**；且 maximize 的 `setBounds` 触发的 resize 事件因 :2685 早退**不会**走到 :2686 的 `clearTimeout`，旧 timer 原样存活。
- **时序**：用户拖 grip resize（timer 武装）→ 300ms 内点最大化（`maximized=true`、`setBounds(workArea)`）→ 旧 timer 到点读**全屏 bounds** → `panelSize = {width: min(1400, …), height: min(1000, …)}` 落盘 `panel-size.json`。
- **影响**：低概率（resize 后 300ms 内最大化）；本 session 的还原用内存 `savedPanelBounds` 不受影响；污染跨重启残留（下次 expand 变全屏尺寸），用户再 resize 一次即自愈。
- **修法**：回调开头补 `if (maximized) return`；或 maximize toggle 时 `clearTimeout(resizeTimer)`。

### F5 【minor】peek↔expand 竞态余渣：popover 悬浮在已展开面板上（自愈）

- **位置**：`shell.js:3534-3538` 的 guard 读 `expanded`，而 `setExpanded(true)` 在 `await api.setExpanded(true)` **之后**才置 `expanded=true`（:1113-1118）→ IPC 在途的 ~5-15ms 内 ball mouseenter 仍可触发 `openQuotaPeekView`。
- **后果**：main 侧守卫（`applyQuotaPeek` guard maximized/docked/!isCollapsed，`main.js:2120`）使几何**不会**被污染（expand 先到则 `quotaPeek` 返 `{peeking:false}`，`anchorQuotaPeekView`（shell.js:3853-3861）安全跳过）；但 `quotaPopoverOpen` 留 true、popover 已渲染 → 弹层盖在正在展开的面板上，到 mouseleave+300ms 才收。窗口极窄、无持久状态、自动恢复。
- **修法**：`setExpanded` 展开完成段（:1118 后）再调一次 `closeQuotaPeekView()`；或 `openQuotaPeekView` 的 `.then` 里复查 `expanded`。

### F6 【minor】impl 记录两处数字失真（代码对、报告错）

- `docs/14-p3-implementation.md` 描述「球 hover 500ms→peek、离开 350ms 收」——实际代码 mouseenter 即开、`QUOTA_PEEK_CLOSE_MS = 300`（`shell.js:26`）；**任务书本身就是「立即开＋300ms 收」，代码正确**，报告抄错数。
- `docs/14:74-75` 清洁/字节一致声明与现物矛盾（时间线见 F2——声明在其时为真，后被回写打破）。两处均应随 F1/F2 修复一并更正，避免后续轮次以失真记录为据。

### F7 【minor】dist 树残留诊断备份文件

- **位置**：`dist/host/index.js.bak-diag`（836,656 B，mtime 2026-12-08 12:27，P3 开始前；与现行 `dist/host/index.js`（840,703 B，12-09 11:56）内容不同）。
- **影响**：不被加载（host 显式加载 index.js），纯死重（~817KB）＋暴露中间版本；bundle-v2 正确地不含它。
- **修法**：删掉；同步纪律补「dist 只允许交付产物，备份/诊断文件放 plugin 外」。

### 备注（不构成 finding，防后续误读）

- **Escape 不关侧栏/下拉**：全 shell.js 仅 `:4157-4161` 一个 Escape 处理器（停语音）——这是 P2 既有行为，P3 未要求改，非回归；下拉靠互斥＋外点关闭（`:4053-4077`）。若产品上想要 Esc 关菜单，另立需求。
- **`collapseOnBlur`(:1183-1190) 不含 `dragging` guard**：球拖拽时面板本已收缩（expand=false，重复收缩幂等无害）；expanded 态的原生 topbar 拖拽中失焦极罕见且后果仅一次多余收缩——与任务书要求的 voiceHold/asking/pinned guards（全部在场）不冲突，维持现状可接受。

---

## 三、已验证清单（逐项带锚点）

> 以下均经现文件 grep/read 逐条核对；「✔」＝与任务书 §2 契约一致。

**R1 双下拉互斥与布局** ✔
- DOM 行序：`floating.html:17-61`＝history/staff/pin/permission/new-conversation/model-channels/font-size/window-controls，与契约行 1 顺序一致（model 胶囊第二行 `:44-56`，A−A+ `:57-60`）。
- 互斥两向：model toggle 先 `setPermissionOpen(false)`（`shell.js:4053-4060`）；permission 点击先关 model（`:4063-4073`）；外点关权限（`:4074-4077`）。
- 阈值判定：`syncModelInline`（shell.js:704 附近）`ResizeObserver` 观察 `#topbar`（`:4081-4085`，observe 自启动）；`bar.clientWidth` 常量（不随行切换变化）→ **无阈值抖动/振荡**：行高变化触发的 RO 回调用同一 clientWidth 复算，结论稳定；pill 用 scrollWidth（fit-content 内容宽）两行同值。
- CSS 落点：`body.model-inline { --hdr-h: 28px }`（floating.css:2709-2710）＋胶囊上移 row1 col5（`:2713`）；窄窗回落注释 `:2691`。
- **stacking 足够**：#permission z-index 23（floating.css:2250-2256，注释自述「须盖过 model 下拉 z20/21」）；model 菜单 z 20（:2366）、permission 菜单 z 21（:2377）——grid item 静态定位下 z-index 依 CSS Grid §9 生效；topbar 内全部层级 ≤23，无更高竞争者（#status 20 :2003）。`--hdr-h` 消费者：:604（锁定通知）、:2580（jump pill 位置）✔。
- 行 2 折行（A−/A+/+ 落第二行）由 grid-template 天然支持，`--hdr-h` 62→28 由 model-inline 类驱动，无硬编码错位。

**R2 侧栏与镜像** ✔
- history/staff 切换：`setSidebarTab`（shell.js:2712-2739）双向 `aria-pressed`（:2723-2724）、切 tab 时关权限菜单、切到 history/staff 触发对应加载（`:2731/:2736`）；historyButton/staffButton click toggle（`:4086-4099`）；tab pills（`:4103-4106`）；sidebarClose（`:4109`）。
- 镜像覆盖**两侧＋随动件**：`body.sidebar-left` 规则集 floating.css:2626-2651——#sidebar（2626）、#transcript（2631）、#selection-chip/#lasso-chip（2636-2637）、#status/#agent-strip/#question（2642-2644）、#transcript-jump（2651）——任务书点名的 `#sidebar` 与 `#transcript` 两侧都在，伴生浮层同步换侧，无单侧遗漏。
- `syncSidebarSide`/`ballSideEdge` 主侧一致（main 侧 ballSideEdge 联动，详见 b6 摘要锚点）；`has-sidebar` 类驱动 transcript 收让。

**R3 球位与收缩窗** ✔
- 球矩形：floating.css:960-973 `#ball` top/left `var(--chrome)`=12px；peek 展宽时 `expand-left`（:975-978 `left:auto;right:var(--chrome)`）与 `expand-up`（:985-988 钉底）两类可叠加（不同属性，右下生长角组合正确）——**窗向左/向下生长时球屏幕坐标不动（无漂移）**，收回 `setBounds(collapsedWindowBounds(peekBallOrigin))`（main.js:2149）球回 12px 内缩位。
- `isCollapsed` 96±4（main.js:125-131）；`expandState`（main.js:538-544）expanded=!collapsed&&!peek&&!docked。
- topbar 角球让位：`body.expand-down.expand-left #topbar { margin-right: calc(var(--ball)+12px) }`（floating.css:2265-2267）及对称分支——顶角球不与控件重叠。

**R4a 最大化状态机** ✔（与 FloatingPlacement 交互五处守卫齐备）
- `applyWindowMaximizeToggle`（main.js:2079-2094）：docked/收缩/**isPeekBounds**（266×240 peek 亦被 96..270×96..244 判据覆盖，:2111-2113）→ 拒绝从 peek/dock 最大化（:2086）；快照 `savedPanelBounds`＋`setResizable(true)`＋`setBounds(workArea)`＋`orb:maximized`（:2087-2092）。`restoreFromMaximize`（:2096-2103）还原＋清态＋发 false。
- `FloatingPlacement.setExpanded` 入口 `restoreFromMaximize`（main.js:310）→ **收缩前先退出最大化**（任务书 R4a 第 4 点）；`move`（:395-409）先还原再走 peek/收缩分支（:398/:406）；`setStrip`（:358-390）guard `!maximized`（:370）；`clamp`（:472-489）peek→collapsed 路径（:479）；`currentBallOrigin`（:508-516）peek 返 `peekBallOrigin`（:513）。
- `orb:resize-start` handler guard maximized（main.js:2177）。
- 渲染侧：`#window-maximize` 双态 SVG/aria-pressed（floating.html:61）；click→`api.windowMaximizeToggle?.()`（shell.js:4128-4130）；`onMaximize`（:4234-4241）body.maximized＋aria-pressed＋title/aria-label 双语切换。CSS `body.maximized`（floating.css:2751-2764）：win-max/win-restore path 显隐互换、**resize grips display:none**（:2760）、#panel 全屏化。preload 四桥（preload.cjs:128-137）`windowMaximizeToggle/isFocused/quotaPeek/onMaximize` 全部 `orb:*` 命名精确。
- **resize 持久化不受 maximize 污染的主防御在场**（:2683-2685 注释＋guard；残余竞态见 F4）。

**R4b 外部失焦收缩** ✔（voiceHold/asking/pinned/resizing/maximized 全 guard，无误收路径）
- `collapseOnBlur`（shell.js:1183-1190）：pinned/asking()/voiceHold/resizing 直接 return（:1184）；maximized 类同 pinned（:1185-1187）；`!force && hasFocus()` return（:1188）→ 强制（真 blur）与轮询路径语义分开。
- `queueFocusRecheck`（:1168-1180，`FOCUS_RECHECK_MS=600`）：出窗后向 main 问真焦点（`api.isFocused`），两段 guard（定时器到点＋IPC 回包后各查一次 pointerInside/pinned/running/asking/dragging/voiceHold/resizing）→ 修「渲染器漏收 blur」的缺口。
- `scheduleCollapse`（:1149-1159）：到点重查（含 dragging）——注释明确「guard 在触发时复查而非锁死」。
- `applyVoiceHold`（:1281-1290）：voiceHold 松开时 guard 后才 scheduleCollapse；ball pointerup unpin→`setExpanded(false,true)` 立即收（:3515-3527）；pinButton unpin 且指针不在面板→scheduleCollapse（hover 浏览语义保留）。
- main 侧 blur（main.js:2704-2712）：**先 `applyQuotaPeek(false)` 收 peek 再发 `orb:blur`**——任务书「blur 与 peek 回收顺序」双端到端正确。

**R5 quota peek（main 侧＋几何）** ✔（renderer 入口可达性缺陷见 F3，几何与回收完备）
- `applyQuotaPeek`（main.js:2115-2153）：幂等（已 peek 返 `{peeking:true}`）；guard maximized/docked/!isCollapsed（:2120）；`peekBallOrigin = bounds + 12`（:2121-2124）；窗 266×240（:2109-2110，满足任务书 ≥200×≥140）；朝大半屏生长 `toLeft`（:2130）；收回 96×96 且 guard docked/!maximized/isPeekBounds（:2149）。`isPeekBounds` 判据 100..270×100..244＋SLOP=4。
- 渲染：`openQuotaPeekView`（shell.js:3830-3843）复用 `renderQuotaPopover`＋quotaRows；`anchorQuotaPeekView`（:3853-3861）`peeking!==true` 安全跳过（防 expand 竞态几何漂移）；mouseleave 300ms 收（`QUOTA_PEEK_CLOSE_MS=300`，:26；`scheduleQuotaPeekClose`）；popover mouseleave/resize 兜底收；dock/拖拽不 peek（ball mouseenter guard `:3535`；ball pointerdown 先 `closeQuotaPeekView` :3497）。
- blur 先收（见 R4b 末条）——「失焦/收缩前先收 peek」契约满足。

**R6 渲染层（侧栏面板数据）** ✔
- `loadStaff`（shell.js:2788-2792）in-flight 复用 `staffLoadPromise`（防并发风暴）；`scheduleStaffSync`（:2799-2806）`STAFF_SYNC_MS=800`（:24）去抖＋guard `sidebarTab!==null`（面板关着不拉）。
- 触发点齐：`api.onSession`（:4216-4220，当前会话高亮跟随宿主切换）、composeSend 成功（:4001）、`acceptVoicePrompt`（:1305）。
- `sessionsError`→`.staff-error` 行（:2849-2858，宿主快照失败显错不显旧数据）＋HTTP 级 `staffErrorText` 行（:2834-2840）；空态/搜索可见性（:2831-2833、:2924）。
- 「+」新建：`createStaffSession`（:2988-3045）乐观插入（:3019-3025）＋`STAFF_RECONCILE_MS=1500`（:25）对账 timer（:3034-3038）＋未命中分组直接全量 load（:3041）＋失败 showHint（:3003-3006）——任务书「乐观行＋对账」契约完整。键盘可达性（row/「+」的 keydown Enter/Space，:2898/:1506/:2201）在位。

**R7 字号联动（p3-c-voice §3）** ✔
- `applyFontScale`（shell.js:346-358）：transcript `zoom` 保留＋`--prompt-font-scale` 落 body（:354）；0.8–1.4 钳制 step 0.1；localStorage 持久（:357）＋restore（:360-364）。
- `syncComposerHeight`（:1312-1332）：行高改用 `parseFloat(getComputedStyle(prompt).lineHeight) || COMPOSER_LINE_PX`（:1323），增长上限 `COMPOSER_MIN_PX + linePx*3`（:1324）——输入框随字号缩放，增长帽同缩 ✔；A−/A+ 点击后同步调高（:4131-4142）。

**R8 语音表删除** ✔
- `#voice-meter` 实体：floating.html 0 命中（composer 仅 mic 按钮 :145-155）；floating.css 仅 :652 一条**说明性注释**（「P3 R8: the decorative voice-input meter (#voice-meter) was removed」）；shell.js 0 命中。`preload` 通道保留、shell 侧显式忽略（shell.js:4261-4262 注释 mic badge 即状态）——「保留仍被使用的部分（voiceHold 状态类）」合规（`applyVoiceHold` :1283 仍用 body.voice-hold 控制 stop 可见性）。

**R9 手势接线（voice 审计员范围的 renderer 面，顺带核）** ✔
- `import { createVoiceGesture } from '../../../lib/voice/voice-gesture.js'`（shell.js:15）＋实例（:19）；`onVoiceHotkey`（:4143-4153）ctrl/alt→down/up→`applyVoiceGestureAction`；三动作（:3267-3283）：start→startVoice；stop-insert→`prompt.focus()`＋stopVoice(clipboard)＋`voiceInsertOnlyUntil = now + 3000`（`VOICE_INSERT_ONLY_MS=3000`，:27）；stop-send→原路径。Enter 处理器只吞一次（:4012-4016 preventDefault＋清标志）；Escape/Space 停语音（:4157-4167，isComposing/229 防误吞）；click-stop 先 `voiceGesture.reset()`（:3250-3259）。剪贴板回收链（WeChat 异步键入轮询 2500ms＋防陈旧剪贴板 ：3197-3231）在位。

**交付卫生（部分通过）**
- ✔ `package.json:3` = `0.7.0-p3.0`；docs/14:1 同版本号。
- ✔ helper 五文件 grep `TEMP|P3-QA|debug-quota`：除 F1 的 :2 一行外 0 残留（main.js:2960 `DSH_ORB_DOCK_DEBUG` 为 P2 既有环境变量门控诊断，默认关，非 P3 引入；host/index.js:34376+ 语音 debug 为 tmpdir marker 门控，同前）。
- ✘ 9223 钩子在（F1）；✘ main.js dist↔bundle 不一致（F2）；✘ dist 多 `.bak-diag`（F7）。

**窗口/IPC 面新增通道**（对照契约全齐）：`orb:window-maximize`（main.js:2154）、`orb:is-focused`（:2158）、`orb:quota-peek`（:2162）、`orb:maximized`（:2092/:2101）、`orb:blur`（:2711）；新通道全部过 `fromBall` 白名单（:2155/:2159/:2163）。

---

## 四、未验证项（留 lead / 他人复核）

1. **`npm run check` / `node --test selfcheck/*.test.mjs` 未复跑**：check 链会重建 dist（写操作），与本审计「只读」边界冲突，且会抹掉 F1/F2 的现场证据；静态声明（exit 0、77/77）采信 docs/14:73 但未独立复验。
2. **CDP 动态验收未复跑**：启动 helper 本身就会开 9223（恰是 F1），不应在脏树上复跑；F1 修复后按 impl 记录的隔离相位脚本（`devtools/p3-cdp-accept.mjs`）重验。
3. **真机焦点抢夺/窗口遮挡**（SetForegroundWindow 锁定下不可程序化触发）：与 impl 记录 :37 同款限制，留 lead 手工复核。
4. **`lib/voice/voice-gesture.js` 模块本体**（B 面 voice 审计员范围）：本审计只核了 shell.js 的接线与动作语义。
5. **host 侧 `requestStaff`/`sessionsError` 的生成逻辑**（dist/host/index.js，39k 行）：renderer 契约面已核，host 侧数据来源未逐行核。
6. **R3 窄窗阈值（717/897/560）数值**：代码判定逻辑已核（无振荡），具体像素数值未真机复测（CDP 数值取自 impl 记录 :18，属其自测口径）。
7. **`voiceHold` 期间 dock/strip 与 voice 的组合**：guard 在场推演无误，未逐组合实跑。

---

## 五、裁决建议

- **FAIL，不得收口**：F1/F2 必须先修（清 dist→重验 grep＋`cdp: closed`→重做 SHA256 全树比对→更正 docs/14:74-75 与 hover 时长数字（F6）→删 `.bak-diag`（F7））。
- F3（R5 可达性）建议本轮修（一行判定逻辑级别的改动＋一条慢速悬停真机用例），若 lead 裁决推迟须在 docs/14 立 follow-up。
- F4/F5 低危可随下轮清理；修后 `tree_verify` 重跑本审计清单的锚点抽查即可（锚点已在本文固定）。

*本报告由独立只读审计会话产出；审计期间未修改任何产品文件（含 dist/bundle-v2/docs 既有文件）。*

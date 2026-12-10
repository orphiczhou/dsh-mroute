# P3 修复轮（round 2）——首轮审计 blocker/major 清零

> 执行者：p3-fix（单会话，拥有本文件列出的全部文件）
> 上游证据：`docs/briefs/p3-audit-voice.md`、`docs/briefs/p3-audit-ui.md`、`docs/briefs/p3-qa-runtime.md`（若存在）
> 契约不变：`docs/briefs/p3-implementation.md` 不变；本轮只修缺陷，不扩需求。

## 0. 纪律

- 先 `node --check` 受改文件；改完 `npm run check` + 全量 `node --test selfcheck/*.test.mjs`（voice.test.mjs 会发 SendInput，屏幕锁定时允许 1 条既有失败，其余必须 0 fail）。
- 每处修复必须**新增能抓住该缺陷的断言**（先证明旧代码会失败、新代码通过；不允许只改代码不补测试）。
- 完成后同步 bundle-v2 并做全树 SHA256 比对（dist 与 bundle-v2，允许 0 差异；不得有 `.bak*`/临时文件）。
- 更新 `docs/14-p3-implementation.md`：修正 D4/D5 声明失真、补 round-2 节；不改写历史段落，只追加「修正」并标注原说法作废。

## 1. Blocker（必修，失败即不可交付）

### B1 失焦不停录（回归，安全）
现状：`dist/helper/assets/shell.js:1036-1045` 的 blur 只 `voiceGesture.reset()` + `collapseOnBlur()`；主进程 `dist/helper/lib/main.js:1979-1988` 合成的 keyup 被 `lib/voice/voice-gesture.js:104` 的 alt-up-ignore 吃掉 → injector 仍按住左 Ctrl+Win，微信继续录音。
要求：失焦/窗口隐藏/切会话时**必须真正停录**：调用与「停止」相同的路径（动作为 insert-only，不发送），并保证 injector 释放修饰键（`stop()` 幂等）。断言：blur 时 onStop 被调用一次、insertOnly 生效、再次录音可正常开始。

### F1 残留调试端口
`dist/helper/lib/main.js:2` 的 `app.commandLine.appendSwitch("remote-debugging-port","9223") // P3-QA-TEMP-DEBUG-HOOK` 必删；全树 grep `9223|remote-debugging|P3-QA-TEMP|debugHotkey|debugStaff` 必须 0 命中（测试/文档中说明性文字除外，但不得是有效代码）。
验证：重载后 `http://127.0.0.1:9223/json/list` 拒连。

### F2 dist↔bundle-v2 漂移
`dist/helper/lib/main.js`（105716B）vs `bundle-v2`（105628B）不一致；`dist/host/index.js.bak-diag` 残留。修复后全树比对 0 差异、无 bak。

### F8 球启动跳到 (0,0)（QA 阻断，必修）
现象：helper 每次启动后球从右缘 (1315,473) 跳到 (0,0)，2/2 复现、零交互；终值精确等于 `collapsedWindowBounds({x:0,y:0})`。
嫌疑：`main.js:513/1954` 的 `currentBallOrigin()` 在 `isPeekBounds` 为真时返回未初始化的 `peekBallOrigin`（{0,0}）。
要求：球位来源必须单一可信——peek 期间用「peek 前的 ball origin」；启动时若未持久化则用默认停靠（右缘居中），**任何路径不得写 (0,0)**。断言：冷启动 + 进入/退出 peek + 拖球 + 最大化/还原四序列后 ball origin 保持预期。

### F9 R6 新建会话侧栏不 +1（QA FAIL，必修或给根因证据）
现象：点 `#new-conversation` 后 3s 内 `.staff-row` 189→189；`requestStaff` 24ms/19ms 很快。
要求：定位（宿主 POST 是否真的建了会话？孤儿会话被 `origin==='subagent'`/blank 过滤？1.5s TTL 内读到旧快照？）并修到「3s 内可见且状态为 running/新建」。若确认是宿主侧建会话失败，给出 `/staff/session` 响应与宿主日志证据，改为调用正确的服务（`ctx.agents.start` 等）并把证据写进报告。

### F10 R1 菜单上开被裁剪（QA FAIL，随 F8/几何一起修）
现象：菜单向上展开时被窗口上边界裁剪（436 宽档）。要求：菜单可用空间不足时向下开，或临时抬高窗口/滚动菜单；断言菜单矩形完整在 `window.innerHeight` 内。

## 2. Major（必修）

### M1 麦克风未与输入框等高（用户明确要求）
`floating.css:2484-2503` 固定 72×72，多行时 composer 132/156，仍是「帽形」。
要求：高度严格等于 `#prompt` 的 border-box 高度（含多行）、宽=高、`align-self:flex-end` 贴底；`syncComposerHeight` 后同步 mic 尺寸；断言：1 行/2 行/3 行三态下 `mic.getBoundingClientRect().height === prompt.getBoundingClientRect().height ±2`。

### M2 点麦克风停止＝自动发送（违反 R9）
`shell.js:3250-3258` 走 `stopVoice({clipboard:true})` 未设 insertOnly。
要求：点 mic 停止 = 插入不发送，与 Alt 停止同一语义；断言：点击停止后 `submit` 未触发、文案已插入、3s 内 Enter 被吞一次、之后 Enter 正常。

### F3 R5 peek 常速悬停不可达
`shell.js:3477-3485/1086-1089` 用入场坐标判定，常速入窗首个 pointerenter 落 12px 透明环 → 整板展开，ball 的 peek 被 expanded guard 挡掉。
要求：指针进入窗口但未命中球且 `quotaRows` 非空时，延迟 ~120-180ms 再决定 expand；若期间命中球则走 peek；或改 pointermove 连续判定（含透明环→球中心）。断言（CDP 装置需模拟真实进入序列：先在窗外 20px，向球中心匀速移动 8-10 步，每步 20ms）：popover 可见、窗口外扩、球矩形不动。

## 3. Minor（修或书面记录取舍）

- F4 `resize` 300ms 去抖回调不复查 `maximized` → 不得在最大化期间写 `panel-size.json`。
- F5 peek↔expand 残影：popover 收起后再允许 expand 动画，或收起时清 transition。
- F6 docs/14 的 hover 时长与代码不符（代码：立即开/300ms 收）——改文档或改代码，二者一致。
- R8 复查：`#voice-meter` 与 CSS 700-724 已删，确保全树无引用（grep `voice-meter`）。
- R6 复查：`p3-qa` 若报 `requestStaff` 超时或行数不增，按 `p3-host` 的快照/SWR 逻辑复现并修。

## 4. 验收口径（交付时逐条贴证据）

1. `npm run check` exit 0；`node --test selfcheck/*.test.mjs` 全绿（除锁定屏幕的 1 条既有失败，需给出错误原文）。
2. 新增断言清单（每条：文件名 + 用例名 + 它能抓的缺陷）。
3. 全树 SHA256 dist==bundle-v2（0 diff，文件数一致）。
4. grep 调试残留 0；9223 拒连。
5. 真机一张 436 宽截图：mic 与输入框等高、顶栏两行、侧栏与正文不重叠；`tmp/p3-fix-*.png`。
6. `docs/14` 追加 round-2 修正节。

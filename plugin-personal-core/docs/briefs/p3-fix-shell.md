# P3 round-2 stage-2 修复交付简报（shell.js / floating.css / voice-gesture.js）

- 日期：2026-12-09
- 版本：0.7.0-p3.0（本轮不改版本号）
- 改动面（严格按任务书）：`dist/helper/assets/shell.js`、`dist/helper/assets/floating.css`、`lib/voice/voice-gesture.js`、`selfcheck/p3-shell.test.mjs`（新增）、`selfcheck/voice-gesture.test.mjs`（补 2 条）、`docs/14-p3-implementation.md`（追加 Round-2 节）。`floating.html` 经核查无需再改。未触碰 `dist/helper/lib/main.js`、`preload.cjs`、`dist/host/index.js`。
- 真机装置：`tmp/p3-harness/`（Electron 真壳 + stub preload，不接 injector/CDP；临时产物不入库）。运行方式：`Remove-Item Env:ELECTRON_RUN_AS_NODE` 后 `electron.exe tmp/p3-harness/main.cjs`（`show:true`；隐藏窗口输入 ~120ms/击、可见窗 ~7-9ms/击）。

## 逐项

### 1. B1 失焦真停录（blocker）✅
- **根因**：`shell.js:1036-1045` 的 blur 只 `voiceGesture.reset()`；主进程失焦时合成 keyup，voice-gesture 的 alt-up-ignore 把它吞掉 → 未发 `api.voiceStop()` → injector 仍按住 Ctrl+Win。
- **改法**：唯一外部停止路径 `stopVoiceFromOutside({focus})`（`shell.js:3503-3509`）：`externalStopAction` idle 时 no-op（幂等）；否则 `voiceGesture.reset()` → `stopVoice({clipboard:true})` → 打开 `voiceInsertOnlyUntil`。`blur`/`visibilitychange`(hidden)/`openSession`/收面板/mic 点击全部接入；`voiceStopPending` 去重。Enter 提交前 `consumeInsertOnlyEnter()` 消费一次。
- **断言**：p3-shell「失焦/切隐藏/会话切换/收面板都走真正 stop 路径」+「Enter 提交前消费 insert-only 窗口」。
- **Round-2b 补口（Escape/Space）**：keydown 的 Escape（`shell.js:4557`）与 Space（`:4563`）原仍 `voiceGesture.reset(); void stopVoice({clipboard:true})`（绕过 insert-only），现统一改调 `stopVoiceFromOutside()`，与 Alt/mic/blur 一致；新增断言「接线：Escape / Space 停止也走 insert-only」。
- **voiceBusy 幂等边界**：`externalStopAction({active,busy})` 在 busy=true 时返回 `'stop-insert'`（非 ignore），blur 撞上进行中的 stop 不会跳过；去重由 `stopVoice` 的 `voiceStopPending` 完成，`stopVoiceFromOutside` 仍刷新 insert-only 窗口（无害且更安全）。纯函数断言见 `voice-gesture.test.mjs:164-170`。
- **真机**：harness 不接 injector，键态释放需主进程侧复核；渲染侧证据=调用链断言 + M2 的 Enter 行为实测。

### 2. M2 mic 停止不得自动发送 ✅
- **根因**：`stopVoice({clipboard:true})`（原 `shell.js:3250-3258`）未设 insertOnly → 自动发送。
- **改法**：mic 点击（`shell.js:3554`、`:3575`）改调 `stopVoiceFromOutside({focus:true})`；Space/Esc 保留原发送语义。
- **真机**：点击停止 + 填入 `dictated sentence` → 首次 Enter calls=`[voiceStop, reportActivity]`、文本保留；3.2s 后 Enter 才 `send` 并清空。

### 3. M1 mic 与 `#prompt` 等高 ✅
- **根因**：CSS 写死 72×72（原 `floating.css:2484-2503`）。
- **改法**：`syncVoiceSize()`（`shell.js:1424-1428`）量 `prompt.offsetHeight` 写 `--voice-size`，初始化/输入/resize 调用；CSS `#voice-button` 宽高与 prompt `padding-left` 共用该变量（`floating.css:2482-2520` 段）。
- **真机（436×860）**：promptH=72、micH=72、micW=72、voiceSize=`72px`、equalHeight=true、square=true。
- **断言**：p3-shell「mic 尺寸由 JS 量 prompt 高度写入 `--voice-size`」+「CSS mic 宽=高=变量」。

### 4. F3 R5 peek 常速悬停可达 ✅
- **根因**：collapsed 入场先整板展开，常速进入时鼠标未到球窗口已 morph。
- **改法**：`scheduleExpandIntent()`（`shell.js:1140-1160`，`EXPAND_INTENT_DELAY_MS=150`）：延迟内若 `pointOverBall` → `openQuotaPeekView()`，否则展开；离开/点击/显式展开 `cancelExpandIntent()`（`:1120/:3861/:3918`）。
- **真机**（窗外 20px、球心 y、8-10 步×~20ms）：`elapsedToPeekMs` 98–116ms，`expandedDuringEntry=null`，`afterEntry={expanded:false,peek:true}`，37-39 帧采样。修复前同序列 ~150ms 即展开。

### 5. F9 R6 新建会话即时增行 ✅（渲染层；Round-2c 收口）
- **定位**：宿主 `STAFF_CACHE_MS=1500` 的 staff 快照 TTL + `orb:new` fire-and-forget 不 invalidate → 800ms 同步命中旧快照，行数不增。宿主属 `lib/main.js`（非本文件）。
- **改法（渲染层）**：乐观插入 `expectStaffSession()`（`:2994/:3294`）→ 创建成功按 id 插真实行（`:3278`）→ 600ms 轮询 `loadStaff` 对账（`:3021-3032`）→ 1.5s reconcile 强制刷新 → `staffHasSession(id,{real:true})` 防重（`:2961`）。
- **真机**：before=2 → +200ms instant=3（乐观行）→ 宿主快照 300ms 后含 new-2 → settled 3 行 `[Fresh session, Alpha, Beta]`、无重复 id、staffCalls=3。
- **装置陷阱（已排除）**：首跑 4 行是 stub 自身把同 id push 两次（`hostIds=[new-2,s1,s2,new-2]`）的伪影；改确定性快照后消失，产品无重复。
- **Round-2c（p3-qa2 复验 FAIL 后）— 根因修正**：p3-qa2 实测点 `#new-conversation` 后乐观行 +1 于 518ms、**3706ms 跌回原数**，真实行约 6s 才出现在快照（staff 185→186）。宿主 `dist/host/index.js:3389-3394` 的 `/staff/session` **已调用 `invalidateStaffCache()`**（lead 核对），缓存不是根因；真因是窗口 `STAFF_CREATE_WATCH_MS=3200` < 真实创建 ≈6s，超窗静默 `dropOptimisticStaff()`。
- **Round-2c 改法**：窗口 **11s**、轮询 **700ms**（`shell.js:37-38`）；判定抽纯函数 `staffWatchDecision({settled,elapsed,deadline})` → `'settled' | 'poll' | 'unconfirmed'`（marker `P3 F9 WATCH-POLICY`）；超窗 `markOptimisticUnconfirmed(token)` **保留行** + `pending unconfirmed` 类 + 标题「未确认的新会话（稍后自动刷新）」+ `showHint(staffCreateSlow)`；`pruneOptimisticStaff()` 在每次 render 开头按 `real:true`（topbar 无 id 路径按行数增长）去重替换；`appendStaffNode` 对 `optimistic:true` 渲染 creating/unconfirmed 态。
- **Round-2c 真机证据**（Electron 真壳，快照延迟 6s）：instant=4 行 pending=1 → **3.5s 仍 4 行**（旧逻辑已跌回 3）→ 6s 快照后 **4 行 pending=0** 标题 `Slow fresh`（按 id 替换）→ 10.5s 仍 4 行；真实行永不到场景：11.5s 后仍 5 行、`pending=1`、`unconfirmed=1`、标题「未确认的新会话（稍后自动刷新）」、hint 出现。回归：`staffNewSession` 2→3 settled=3、无重复。
- **Round-2c 断言**：p3-shell 新增 5 条（窗口 10–12s/轮询 600–800ms；时钟 3.2s→poll / 6s→settled / 11s→unconfirmed；超窗分支不得 drop；prune 用 `real:true`；未确认类/标题）。


### 6. F10 436 宽菜单裁剪 ✅
- **根因**：菜单只向下 + 无剩余空间封顶，底缘时被裁。
- **改法**：`positionPermissionMenu()`（`shell.js:3622`）：量触发钮/面板/视口，下方不足向上翻；两侧都不足选大侧 + `maxHeight` + `overflowY:auto`；水平夹紧；打开/resize 重定位（`:3658/:4827`）。
- **真机**：正常 94×86.9、placement=down、insidePanel/insideViewport=true、不封顶；紧窗口 436×180 → 98.9×51、insidePanel/insideViewport=true、cappedMaxHeight=`43px`、overflowY=`auto`、scrollable=true。
- **断言**：p3-shell 5 条几何测试（下开/上翻/两侧不足封顶/右缘夹紧/窄面板左距 + 重定位）。

### 7. F5 / R7 / R8 复核 ✅
- F5：展开等待 `max(EXPAND_INTENT_DELAY_MS, ANIMATION_MS - sinceClose)`，peek 先退场再 morph（`:1145/:1150/:1180`）；peek→expand 37-39 帧 `consoleErrors=[]`。
- R7：`applyFontScale()` transcript `zoom` + `body --prompt-font-scale`，输入区跟随、工具栏不被放大。
- R8：`floating.html` 0 处 `voice-meter`；CSS 仅剩说明性注释（`floating.css:652`）；shell.js 无 meter 逻辑。

## 测试与静态
- 新增断言：`selfcheck/p3-shell.test.mjs` **18 条**（几何 5、B1/M2/Enter/mic 等高/Escape+Space/F9/重定位 8、Round-2c F9 5）+ `voice-gesture.test.mjs` **2 条**（Round-2 失焦停录语义；`externalStopAction` busy 语义原有 164-170 行覆盖）。
- `node --test selfcheck/*.test.mjs`：**97 tests / 97 pass / 0 fail**（Round-2c 复测；Round-2 首测唯一 fail 为锁屏 `SendInput`，解锁后消失）。
- `node --test selfcheck/p3-shell.test.mjs selfcheck/voice-gesture.test.mjs`：**36 tests / 36 pass / 0 fail**。
- `npm run check`：**exit 0**。

## bundle-v2 同步与 SHA256
`dist/helper` 对比 `bundle-v2/dist/helper`：**83 文件 SHA256 全等、0 diff、0 missing、0 extra**（含 `lib/main.js`）；`lib/voice/voice-gesture.js` 根与 bundle 一致。

| 文件 | SHA256 |
|---|---|
| `dist/helper/assets/shell.js`（Round-2c 后） | `2D53BBC434953B0BF909CA5F977CCDA1F4D9BF9B3FDD9B2D5F13CA83DF989F15` |
| `dist/helper/assets/floating.css` | `A7C63FE05C8365228DF1A68FC3D70DF7C31155AC522B5A6700E08C5EC582FC3B` |
| `dist/helper/assets/floating.html` | `3AF59558395019F138A52C91CBC15FF919D8D1BB01CB0EEC0582512A1D954B4A` |
| `lib/voice/voice-gesture.js`（=bundle） | `862A6EBDFA8125C3A41CCB3E051F126D36175B2CE06B0D9E66C28DBBA06102DD` |

## 未修 / 交回
1. **宿主 F9 根因（已修正判断）**：`dist/host/index.js:3389-3394` 的 `/staff/session` **已有** `invalidateStaffCache()`；残留是真实创建 + staff 扫描的 ≈6s 延迟（非本文件域）。渲染层已用 11s 窗口 + 700ms 轮询 + 未确认标记兜住，主进程若缩短扫描链可再收敛。
2. **B1 键态释放**：injector 真松开只能主进程真机验证（harness 不接 injector），建议 lead 真机 Ctrl+Win 后失焦复核。
3. **F3 极端摆放**：fill 面板/贴底等摆放建议真实鼠标再扫（本轮覆盖底部左侧球位，`elapsedToPeekMs≈100ms`）。

# P3 独立审计报告 2：语音（R7/R9）与宿主快照（R6 host）

- 审计人：p3-audit-voice（独立审计员 2，只读）
- 审计时间：2026-12-09
- 被审版本：`dsh-personal-core` **0.7.0-p3.0**（root 与 `bundle-v2` 同版本）
- 审计范围：`lib/voice/voice-gesture.js`、`lib/voice/injector.js`、`selfcheck/voice*.test.mjs`、`dist/helper/assets/shell.js`（voice 接线 / R7 / R6 渲染）、`dist/helper/assets/floating.html|css`、`dist/host/index.js`，以及 `docs/14-p3-implementation.md` 与 `docs/briefs/p3-*.md` 的一致性
- 方法：静态审读（以当前文件为准）+ 只读 SHA256/字节比对 + 单测复跑（仅 `voice-gesture.test.mjs`，16/16）；未改任何产品文件，也未触发真实语音注入
- 结论：**不通过（REJECT）**。1 blocker、6 major、7 minor；其中 blocker 与 R9 的「失焦即停录」直接冲突，且属 P2.3 行为回归，必须在收口前修复

## 1. 结论摘要

语音按下/抬起的状态机映射、stop-insert 的「只插入不发送」、Enter 只吞一次、R7 字号跟随、R6 的 TTL/SWR/epoch/single-flight 与 `sessionsError` 渲染，主体实现是对的，证据见 §4。

不能收口的原因：

1. 面板失焦（Alt+Tab、点其他窗口、通知抢焦点）时只复位手势，**不停录音**；主机侧合成的 keyup 被状态机 `ignore` 吃掉，注入器继续按住左 Ctrl+Win，微信继续录音——系统级修饰键卡住 + 状态泄漏，且旧 P2.3 的 blur→stop 被删（B1）。
2. 用户**点麦克风停止**走的是 `stopVoice({clipboard:true})`（发送语义），没有 3s 插入保护，微信尾随 Enter 会直接把话发出去（M2），与 R9「停=插入」及设计稿 p3-c §4.1.3 明确要求冲突。
3. R7 要求「麦克风与输入框等高」，实现取的是设计稿备选 72×72 固定；多行输入框 132/156 时麦克风仍 72，正是用户否掉的「72px 帽形」观感（M1）。
4. 测试面完全覆盖不到上述三类缺陷；CDP 验收脚本依赖已删除的 debug hook，D/E 证据不可复现（M6）。

## 2. Findings（按级别）

| ID | 级别 | 主题 | 证据（当前文件:行） | 影响 | 建议 |
|---|---|---|---|---|---|
| B1 | **blocker** | 失焦只 reset 不停录，注入器可能长期按住左 Ctrl+Win | `shell.js:1036-1045`（blur → `voiceGesture.reset()` + `collapseOnBlur()`，无 stopVoice）；`voice-gesture.js:101-109`（`up('alt')`/idle `up('control')` 恒 ignore）；`main.js:1979-1988`（失焦合成 `down:false`）；`injector.ps1:6-7`（VOICE start=左 Ctrl+Win down，stop=up）；对照 `docs/briefs/p3-voice-core.md` §7.4「失焦若在录，必须 stop」；旧兼容层 `voice-gesture.js:223-230` 的 `blur()` 会 `stopNow()` | 录音中切到别的应用：注入器不释放，左 Ctrl+Win 处于按下态，其他应用键盘输入被修饰键污染（Win 组合会开系统界面）；微信侧继续录音；面板失焦后 Esc/快捷键收不到，用户须先点回面板才能停；恢复路径还可能是 M2 的「点击停止=自动发送」 | blur 与 `visibilitychange` 统一处理：若 `voiceActive || voiceBusy`，按当前 gesture source 执行对应 stop（control→stop-send、alt→stop-insert 并设 `voiceInsertOnlyUntil`），再 `voiceGesture.reset()`；同时给 `up()` 增加「voiceActive 仍在却 idle 的兜底 stop」 |
| M1 | major | R7 麦克风未与输入框等高：固定 72×72，多行时输入框 132/156 | `floating.css:2484-2503`（`width/height: var(--ball)`=72、`top:0`、radius 36）；`shell.js:1312-1332`（多行 `--composer-height: 72 + lineHeight*3`，scale 1 → 132）；契约 `docs/briefs/p3-implementation.md:80-81`（高度=输入框内容区高度，宽度=高度）；验收 `p3-c-voice.md:211`（两行后断言 `height === getComputedStyle(#composer).height`）；`docs/14-p3-implementation.md:51` 仅记录 72 | 多行输入时麦克风只覆盖顶部 72px，下方 60px 空白，视觉仍是「帽形/悬浮钮」，未满足用户明确的 R7 要求；同一面板空态/多行态比例突变 | 首选：`top:0; bottom:0; height:100%; width: var(--composer-height)`（或 `aspect-ratio:1/1; height:100%`），`#prompt` 左内边距改为随 `--composer-height` 派生；若坚持 72 备选，须在 docs/14 明示偏离并取得用户确认（当前两件事都没做） |
| M2 | major | 麦克风点击「停止」= 自动发送，无插入保护 | `shell.js:3250-3258`（录音中 `voiceGesture.reset(); void stopVoice({ clipboard: true })`，未设 `voiceInsertOnlyUntil`）；`p3-c-voice.md:90`（点击路径若要保留 toggleVoice，需把停止改为「插入模式」）；`p3-voice-core.md` §7.4 同义 | 用户点麦克风停顿（最常用收尾动作）→ 微信尾随 Enter 直接触发 `requestSubmit` 发送；与「点一下=开/停，停=插入」的 R9 语义相反；误发消息不可撤销 | 点击停止改走 stop-insert 分支：`prompt.focus()`（并置光标末尾）→ `stopVoice({clipboard:true})` → `voiceInsertOnlyUntil = now + 3000`；点击启动同步告知手势（见 M5） |
| M3 | major | 语音进行中切换会话/关面板，录音不停止、不复位、快照跨会话 | `shell.js:4216-4220`（`onSession` 仅改 `sessionId` + `scheduleStaffSync`）；`shell.js:534`（`voiceInsertOnlyUntil` 不随会话清理）；`voicePromptBefore`/`voiceClipboardBefore` 在 start 时快照旧会话草稿 | 录音中切会话：录音继续；停止时插入目标变成新会话输入框，`after !== before` 判定可能直接 return（文本丢失）或把 3s 吞键窗口留给新会话；关面板同理，注入器状态残留 | 会话切换/面板收起前统一 `abortVoice()`：按 source 停止（插入语义）、reset、清 `voiceInsertOnlyUntil` 与快照；`onSession` 开头调用 |
| M4 | major | R6 单次去抖读不做二次回读，SWR 后台刷新结果不回灌，列表/错误行可长期停旧值 | `shell.js:2788-2806`（800ms 去抖后只调一次 `loadStaff`，不检查 `staffState.at` 是否前进）；`host/index.js:3264-3270`（命中缓存立即返回，仅 `now-at>1500` 才后台刷新；800ms<1500ms 时连刷新都不触发）；`p3-host-fix.md:156` 自述「后台刷新完成后，第 3 次读才看到新 generatedAt」 | 快速切会话/连续发送后，侧栏可长时间显示旧列表或旧 `sessionsError`（错误行滞留到下一次用户触发读）；「POST 后 invalidate」只保证下一次读，而这次读大概率命中刚填的缓存 | 渲染层在 `loadStaff` 返回后若 `staffState.at` 未前进且面板仍开，1500ms 后再同步一次（有界单次）；或 host 在后台刷新完成时主动 push 事件，渲染层收到后只重渲染不重读 |
| M5 | major | 启动失败/点击启动后 gesture 与 voiceActive 失同步，需多按一次且第二下静默 no-op | `shell.js:3269`（start 仅守卫 `!voiceActive && !voiceBusy`）；`shell.js:3149-3176`（失败三路径只 showHint，不 reset gesture；`voiceActive` 仍 false）；点击开始 `toggleVoice` 不通知 gesture | 失败后 gesture 记着 `recording='alt'`，下一次 Alt 按下返回 stop-insert 被守卫吞掉（用户感知「按了没反应」），第三次才重新开录；点击开录后第一次 Alt 同样空转 | `startVoice().finally(() => { if (!voiceActive) voiceGesture.reset() })`；点击启动/停止都同步 gesture（或在 toggleVoice 内复用 applyVoiceGestureAction） |
| M6 | major | 测试真实性与验收证据：三类真缺陷无断言，CDP D/E 证据不可复现 | `selfcheck/voice-gesture.test.mjs` 16 项全为纯状态机；`selfcheck/voice.test.mjs` 的 blur 用例 `:392` 测的是旧 keydown 兼容层（产品已禁用该分支）；`devtools/p3-cdp-accept.mjs:389/402/436` 调 `window.dshOrb.debugHotkey/debugStaff`，但 grep 全 `dist/helper` 0 命中（hook 已删，docs/14:81 自承）；D4 用 `#composer` submit spy（`:387`）抓不到产品 `api.send` 路径（`shell.js:4000`）；D5 用空文本只证明标志被消费（`:418-426`） | 无法自动抓住「Alt 停止后自动发送」「字号不跟随」「快照静默空列表」；docs/14:68 的 D 5/5、E 2/2 在当前 build 上不可重放，验收结论证据强度不足 | 把可测策略抽纯函数并补单测：stop-insert 路径 spy `api.send` 恒 0、Enter 窗口假时钟（吞一次→放行）、`computed mic height == composer height`、`font-scale` 全路径、host `listSessionRows` 抛错→sessionsError 单测；E2E 恢复 debug hook 或改为真实面板 IPC 驱动 |
| N1 | minor | docs/14 与代码 class 名不一致 | `docs/14-p3-implementation.md:47` 写 `.error-row`；代码 `floating.css:1991-1992` 定义 `.staff-empty, .staff-error`，`shell.js:2852-2858` 用 `staff-error` | 文档误导后续维护者 | 改文档为 `.staff-error` |
| N2 | minor | 死 CSS 变量 | `floating.css:4-8` 仍声明 `--prompt-line`、`--composer-max`，JS 自算行高/上限（`shell.js:1323-1324`），全文件无引用 | 配置双源，改 CSS 不生效 | 删除或改为 JS 读 CSS 单一来源 |
| N3 | minor | stop-insert 未把光标移到末尾；`insertPlainText` 兜底 append 不移动光标 | `shell.js:282-286`（execCommand 失败才 append，且不设 selection）；`shell.js:3274` 仅 `prompt.focus()`；设计建议见 `p3-voice-core.md` §7.3 的 placeCaretAtEnd | 输入框已有文本且光标在中间时，微信/剪贴板文本插到中间而非末尾，「可继续编辑」体验不确定 | stop-insert 在插入前/后把 selection collapse 到末尾 |
| N4 | minor | `voiceInsertOnlyUntil` 跨会话残留 | `shell.js:534`、`:3276`；`onSession` 不清（`:4216-4220`） | 切会话后 3s 内新会话第一次 Enter 被吞（一次，不致永久污染） | 随 M3 一并清理 |
| N5 | minor | 冷读失败不落负缓存，错误持续期间每次读都重跑约 4.5s 的串行收集 | `host/index.js:3221-3249`（无缓存失败直接返回，不写 staffCache）；`:3128-3151` 四类来源 1.5s 超时 | single-flight 只限并发，不限频率；错误态每次读都打满 4.5s，侧栏切换明显变慢 | 失败也落 1.5s 短 TTL 的 `{sessionsError}` 快照（at 前进），用 TTL 限频 |
| N6 | minor | devtools 死脚本留仓 | `devtools/p3-cdp-accept.mjs`（499 行）整体依赖已删 debug hook；`docs/14:81` 已注明 | 后人误跑得到 not a function，或误以为验收可重放 | 移入 `devtools/legacy/` 或删除，README 注明失效 |
| N7 | minor | 自检总数未复跑 | `docs/14-p3-implementation.md:73` 称 77/77；本次只复跑 `voice-gesture.test.mjs` 16/16 | 全量结论沿用旧运行，非本次证据 | 重跑全量（`voice.test.mjs` 会发 SendInput，须在专用机执行）后回填 |

计数：blocker 1（B1）、major 6（M1–M6）、minor 7（N1–N7）。

## 3. 三类真缺陷的断言覆盖判定（审计重点 4）

| 真缺陷 | 现有断言能否抓住 | 依据 |
|---|---|---|
| Alt 停止后自动发送 | **不能** | `voice-gesture.test.mjs` 只断言 `down('alt')` 第二次返回 `stop-insert`，不触达 `applyVoiceGestureAction`/`stopVoice`；`voice.test.mjs:392` 的 blur 用例测旧兼容层 `blur()`→onStop；无任何用例 spy 发送通道 |
| `#prompt` 字号不跟随 A−/A+ | **不能** | 无 DOM 测试；`applyFontScale`（`shell.js:346-358`）与 CSS calc 只有静态实现，无断言 |
| 快照静默空列表 | **不能** | host 无单测；CDP E1 用注入 override 只测渲染层（`p3-cdp-accept.mjs:434-445`），E2 只轮询恢复；`listSessionRows` 失败→`sessionsError` 的生成路径零覆盖 |

空转/假 fixture 点名：

- `p3-cdp-accept.mjs:387` 的 `window.__p3spy.submit` 监听的是 `#composer` 的 `submit` 事件；产品发送走 `api.send(payload)`（`shell.js:4000`），若 stop 路径直接发消息，spy 恒 0 也「通过」——D4 的断言对象错了。
- `p3-cdp-accept.mjs:418-426` D5 把输入框清空再按 Enter，`submitComposer` 对空文本本就 no-op，spy===1 只证明 `voiceInsertOnlyUntil` 被清，不证明「窗口过后正常 Enter 真能发送」。
- `p3-cdp-accept.mjs:389/402/436` 依赖的 `dshOrb.debugHotkey/debugStaff` 在发货代码中不存在（grep `debugStaff|debugHotkey` 于 `dist/helper` 0 命中），D/E 相必然抛错或走 skip。
- `docs/14:68` 把上述 D 5/5、E 2/2 记为通过证据，属于「证据不可重放」。

## 4. 已验证清单（以当前文件为准）

### R9 语义

- 按下/抬起映射正确：`shell.js:4144-4152` 把 hotkey down/up 映射为 `voiceGesture.down/up`，`source` 由 `control|alt` 传入；纯状态机 `voice-gesture.js:73-109` 的 alt 二次按下→`stop-insert`、alt 抬起→ignore、control 抬起→`stop-send` 与测试一致（16/16 pass）。
- source 锁有效：`voice-gesture.js:83/90` 交叉 source 一律 ignore，避免「Alt 开、Ctrl 停」错配。
- stop-insert 只插入不提交：`shell.js:3274-3276` 仅 `prompt.focus()` + `stopVoice({clipboard:true})` + 设窗口；全文件 `requestSubmit` 仅出现在 Enter 处理器（`:4018`）与 submit 路径（`:3992`），stop 路径无 `api.send`。
- 「只吞一次」实现正确：`shell.js:4012-4016` 命中窗口即 `voiceInsertOnlyUntil = 0; preventDefault()`，下一次 Enter 走正常 `requestSubmit`；Shift+Enter、输入法组合态在 `:4009` 豁免；3s 后自然过期，不会永久污染。
- Space/Esc 停止=发送（`shell.js:4156-4168`），符合 p3-c §7.4 的既有行为约定。
- `injector.js/ps1` 只注入 Ctrl/Win，不注入 Enter（`injector.ps1:6-7`、`:135/:150`），自动发送确由微信尾随 Enter 触发，机制判断正确。

### R7

- 字号表达式正确：`floating.css:939-940` 的 `font-size`/`line-height` 均为 `calc(var(--dsh-content-font-size,14px) * var(--prompt-font-scale,1) ...)`，缺省 fallback=1 与 `restoreFontScale()` 的默认 1 一致（`shell.js:360-364`）。
- 变量在所有路径设置：A+（`:4133`）、A−（`:4139`）都调 `applyFontScale(clamp(scale±0.1))`，后者 `setProperty('--prompt-font-scale', ...)`（`:354`）；启动 `main.js` 调 `restoreFontScale()`（`:434`）；transcript 缩放同步 `--transcript-zoom`（`:355-357`）。
- `syncComposerHeight` 用 computed line-height：`shell.js:1323` `parseFloat(getComputedStyle(prompt).lineHeight)`，并有 `COMPOSER_LINE_PX` 兜底；上限随缩放 `72+3*line`（`:1324`）。
- 麦克风圆角/尺寸取值本身与 docs/14:51 一致（72、radius 36、svg 24），但等高不达标（M1）。

### R6 host

- TTL=1500ms、SWR、epoch、single-flight 四点均正确：`host/index.js:3210`、`:3264-3270`（命中即回 + 过期后台刷）、`:3251-3263`（同 epoch 复用 promise、finally 自清）、`:3216-3219`（invalidate 清缓存 + epoch++）、`:3221-3249`（旧 epoch 响应不发布，无幻读）。
- 失败保留旧快照：`:3233-3243` 保留 `groups/projects` 与 `at`，只写 `sessionsError`，使下一次读重试；无缓存时返回一次性错误快照且不落缓存（不污染）。
- `sessionsError` 恒在：`assembleStaffState`（`:3059-3071`）固定含该键；`collectStaffState`（`:3184-3199`）注入 `sessionResult.error`；`listSessionRows`（`:3128-3151`）controller 缺失/异常均返回错误文本。
- POST 后 invalidate：`:3394`；GET 路由 `:3374-3376`。
- 渲染层真的显示：`shell.js:2852-2858` 读 `sessionsError` 并 append `.staff-error`，CSS `.staff-error` 有样式（`floating.css:1991-1992`）；空态仅在无错误时显示（`:2924-2929`）。
- 刷新触发：`onSession`（`:4216-4220`）→ 800ms 去抖 `scheduleStaffSync`（`:2799-2806`，仅侧栏打开）；`submitComposer` 成功后（`:4001`）与 `acceptVoicePrompt`（`:1305`）同路径；`createStaffSession` 乐观 unshift + 1500ms 后 `loadStaff` 对账（`:3001-3041`）；`loadStaff` single-flight（`:2788-2792`）。去抖/对账/单飞之间无重入冲突。

### 交付卫生（只读实测）

- 版本：root 与 `bundle-v2` 均 `0.7.0-p3.0`（`package.json`）。
- `dist/helper` 全树 **83 文件 SHA256 全等**（diff 0 / missing 0 / extra 0），与 docs/14:75 一致；关键六处摘要：voice-gesture `6344D1B3…`、host `D178D238…`、shell `D3707149…`、floating.css `C3E9A14B…`、floating.html `3AF59558…`、package.json `53F037A6…`。
- 无调试残留：`9223|debug-staff|debug-quota|debug-hotkey|debugStaffOverride|TEMP P3` 在 `dist/helper/assets/*.js`、`dist/helper/lib/*.js`、`dist/host/index.js` 0 命中。
- `lib/voice/injector.js|ps1` 与 bundle 一致；`selfcheck/` 不进 bundle（正确）。
- 文档与代码总体一致；不一致项见 N1 与 M1/M2/M6 的「设计说该做、代码没做」清单（M2 最明确：p3-c:90 要求点击停止走插入语义，代码仍是发送）。

## 5. 未验证项 / 审计边界

1. 真机微信尾随 Enter 的时序与文本落点（本机未运行微信；M2/B1 的危害程度按机制推断，建议修复后真机复测）。
2. 真实 OS 焦点切换下 `blur` 与注入器按住态的组合（静态审读；未做 Alt+Tab 实测）。
3. 宿主 `listSessionRows` 失败路径的 E2E 注入（会破坏当前会话面，未执行；仅代码审读）。
4. 全量自检 77/77 未复跑（`voice.test.mjs` 会发真实 SendInput；本次只复跑 voice-gesture 16/16）。
5. 多行输入 × 字号 1.4 × 高 DPI 的像素级视觉验收（需真机面板）。
6. `dist/host/index.js` 中 45s 超时与 4 路串行收集的极端叠加未做时延压测。

## 6. 修复优先级建议

1. B1：失焦/隐藏即停录（按 source 选择插入或发送），并清理 `voiceInsertOnlyUntil`；M3 同批处理（切会话/关面板）。
2. M2：点击停止统一走 stop-insert。
3. M1：麦克风改为随 `--composer-height` 等高（同步调整 `#prompt` 左内边距）。
4. M5/M4：失败复位与 SWR 回灌。
5. M6：补最小可复现的断言（stop 不发、Enter 窗口、等高、sessionsError 生成），恢复或下线 CDP 脚本。

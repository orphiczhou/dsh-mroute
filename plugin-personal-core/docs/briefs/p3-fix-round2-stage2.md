# P3 第 2 阶段修复（shell.js / floating.css / voice 内核 / 测试）

> 执行者：p3-fix-shell。**只改**：`dist/helper/assets/shell.js`、`dist/helper/assets/floating.css`、`dist/helper/assets/floating.html`（仅在必要时）、`lib/voice/voice-gesture.js`、`selfcheck/*.test.mjs`、`docs/14-p3-implementation.md`。**不许改** `dist/helper/lib/main.js`、`preload.cjs`、`dist/host/index.js`（第 1 阶段已修/归别人）。
> 上游：`docs/briefs/p3-fix-round2.md`（总契约）、`p3-audit-voice.md`、`p3-audit-ui.md`、`p3-qa-runtime.md`。

## 顺序（每步改完 `node --check`，全步完成后统一测试）

1. **B1 失焦必须停录**（blocker）
   现象链：`shell.js:1036-1045` blur → `voiceGesture.reset()`；`main.js:1979-1988` 合成 keyup 被 `voice-gesture.js:104` alt-up-ignore 吃掉 → injector 仍按住 Ctrl+Win。
   要求：blur / `document.visibilitychange=hidden` / 切会话（openSession）/ 面板收起时调用**真正的停止路径**（`stopVoice({clipboard:true, insertOnly:true})` 或等价），保证 injector `stop()` 执行且幂等；stop 后 `voiceInsertOnlyUntil` 生效。
   断言（新测试或 CDP）：伪造 blur 后 `api.voiceStop` 被调、状态回到 idle；再次开录正常。

2. **M2 点麦克风停止 = 插入不发送**
   `shell.js:3250-3258` 走 `stopVoice({clipboard:true})`；改为与 Alt 停止同一路径（insertOnly + 吞一次 Enter）。
   断言：点击停止后未触发 `requestSubmit`；3s 内 Enter 只被吞一次，之后 Enter 正常发送。

3. **M1 麦克风与 `#prompt` 严格等高**
   `floating.css:2484-2503` 固定 72×72；`syncComposerHeight`（shell.js:1312-1332）只知道行数。
   要求：`#voice-button` 高度 = `#prompt` border-box 高度（±1）、宽=高、`align-self:flex-end`；每次 `syncComposerHeight()`/resize 后同步（CSS 用 `height:auto` 无法取高，需 JS 在 layout 后量 `prompt.offsetHeight` 写 `--voice-size`）。
   断言（CDP 或 DOM 单测不可行时脚本）：1/2/3 行三态 mic 高 == prompt 高。

4. **F3 R5 peek 常速悬停可达**
   `shell.js:3477-3485/1086-1089` 用 pointerenter 入场坐标判定；常速入窗首个 pointerenter 落在 12px 透明环 → 先整板展开。
   要求：进入窗口且未命中球、且 `quotaRows.length>0` 时延迟 120–180ms 再 expand；期间若命中球则取消 expand、走 peek。或改 pointermove 连续判定（覆盖透明环→球芯轨迹）。
   断言（CDP，合成序列）：窗外 20px → 球心 8-10 步 × 20ms，600ms 后 `#quota-popover` 可见、窗口外扩 >96、球矩形不动。

5. **F9 R6 新建会话后侧栏 +1**
   现象：点 `#new-conversation` 3s 内 `.staff-row` 189→189；`requestStaff` 24ms。
   先定位根因（渲染层是否在 1.5s TTL 内读到旧快照、是否被 origin/group/blank 过滤、宿主 POST 是否真建会话），再修：创建成功后 `invalidateStaffCache`（宿主已有，确认渲染层调用）+ 强制刷新 + 乐观插入，1.5s 对账。若根因在宿主（不在你文件）→ 写清证据交回 lead，不要越权改宿主。
   断言：真机 3s 内行数 +1 且行高亮 running。

6. **F10 R1 菜单上开裁剪**
   436 宽下菜单向上展开被窗口上边界裁。修：测量可用空间，不足时向下开（或菜单内滚动，`max-height:calc(100vh - …)`），保证菜单矩形完整在视口内。
   断言：`elementFromPoint` 命中菜单首末项。

7. **F5 残影**：peek 收起动画结束后再允许 expand；或收起时清 transition。

8. **测试与文档**：新增 4 类断言（blur 停录、mic 点击不发送、mic 等高（可做 CSS/DOM 级）、菜单/peek 几何用 CDP 脚本存 `tmp/`）；`docs/14` 追加「round-2 修正」并作废失真声明。

## 交付
- `docs/briefs/p3-fix-shell.md`：逐项根因/改法/断言/真机数值/未修项。
- `npm run check` exit 0；`node --test selfcheck/*.test.mjs` 除锁定屏幕 SendInput 1 条外 0 fail。
- 同步 bundle-v2 中你改的文件并给 SHA256 对照（main.js 由第 1 阶段负责）。
- send_message 给 lead（≤10 行）：逐项 ✅/❌ + 新增断言数 + 真机关键数值 + 残留。

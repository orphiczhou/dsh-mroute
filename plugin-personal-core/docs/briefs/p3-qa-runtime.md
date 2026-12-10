# P3 运行时 QA 验收报告（真机 CDP）

- 插件：personal-core 0.7.0-p3.0（dist 构建实测）
- 会话：p3-qa（lead 派发）；时间 2026-12-09 13:5x–14:50；真机 Windows，dpr=2.25，工作区 1387×877 DIP
- 方法：CDP（临时调试钩子 main.js:2 `remote-debugging-port=9223`，验收后已删除并证明）；node WebSocket 断言脚本；原始数据存 `tmp/p3-qa-results.json`（第一轮全量）、`tmp/p3-qa-diag.mjs` 补充、`tmp/p3-qa-experiment.json`（球位实验）、`tmp/p3-qa-ball-traj2.txt`（Win32 轨迹）
- 截图：`tmp/p3-qa-sidebar-right.png`（436 展开态）、`tmp/p3-qa-diag-permmenu.png`（436 权限菜单）。560/最大化/peek 态截图缺失（对应项未验证）

## 总计

**PASS 16 · FAIL 5 · UNVERIFIED 7**（分项见下）。全程 `Runtime.exceptionThrown`=0、console error=0。

## 核心发现（影响多项判定）：helper 每次启动后球从右缘跳到 (0,0)

- 现象（2/2 次重启复现，零交互）：窗口创建于 DIP (1303,461) 96×96 = `collapsedWindowBounds(defaultFloatingBallOrigin(workArea 1387×877))`（球心 1315,473，右缘正确）→ 21 秒内同一 hwnd 跳到 (-12,-12) 96×96 = **`collapsedWindowBounds({x:0,y:0})` 精确匹配**。Win32 轨迹（30ms 采样）与 CDP `window.screenX/Y` 双向证实。
- 无位置持久化（userData 仅 `panel-size.json` 尺寸）⇒ **非 QA 伪迹，是产品启动期缺陷**。
- 连带后果：球在左上 ⇒ expand-right/expand-down、`body.sidebar-right`（R2 期望 sidebar-left 失败）、权限菜单向上开被视口顶裁剪（R1 内角点命中失败）。
- 根因线索（未改产品代码）：
  - `main.js` `currentBallOrigin()`（508–516）：`if (isPeekBounds(bounds)) return {...peekBallOrigin}`，而 `peekBallOrigin` 初始值就是 `{x:0,y:0}`（main.js:1954）。窗口一旦处于 peek 尺寸区间（101–278 × 101–252，`isPeekBounds` main.js:2111–2114），任何折叠路径都会把球钉到 (0,0)：`setExpanded(false)`（344–345）、`move()`（414/424）、`clamp()`（485）、`applyQuotaPeek(false)`（2150）。
  - 启动期让窗口短暂进入 peek 区间的候选：quota peek 开/关竞态、渲染层几何回同步（`orb:resize-move` main.js:2192–2228、`setStrip` 358–390）。与 lead 侧审计「syncExpand 入场坐标判定，整板先展开」发现同一族。
  - 建议下一步：spawn 后前 20s 内对 `BrowserWindow.setBounds` 打栈/记录 origin 变迁，确认跳变前窗口是否经过 101–278×101–252。

## 逐项判定（原始数值）

### R1 菜单互斥与布局 —— 部分 PASS
- 互斥 PASS：开模型菜单 → `#permission-menu` hidden=true；开权限菜单 → `#model-menu`（body 类）hidden=true。双向互斥成立。
- 436 档 pill 第二行 PASS：`#model-pill` top=62.9 vs `#permission-toggle` top=29.9 → topDiff=33（>20 ✓）；`body.model-inline` 不存在 ✓。
- 权限菜单内角点 **FAIL**：436 展开态 `#permission-menu` rect {x:203.78, y:-61.0, w:94, h:86.9}（computed top=-90.9px，向上开被裁剪）；`elementFromPoint`：tl/tr/center=null、bl/br=`panel`——未命中自身。根因：球在 (0,0) ⇒ 菜单向上开出视口（见核心发现）。
- 560 档 **UNVERIFIED**：脚本 `ReferenceError: round is not defined`（QA 脚本缺陷，未用 Math.round）在 tier560 阶段前中断；model-inline 与 topDiff<1 未取得。

### R2 侧栏与球侧 —— FAIL（归因球位缺陷）
- 球侧默认右 **FAIL**：实测 ballSide=left（窗口 (-12,-12)）；展开 body 类 `expand-right expand-down sidebar-right`（期望 sidebar-left）。
- 不重叠 **FAIL**：开侧栏时 `#sidebar` rect {x:250,y:101,w:157,h:532}、`#transcript` rect {x:29,y:101,w:226,h:516} → overlapX=4.90px、overlapArea=2527.3。transcript 右内边距 168.96px 与侧栏宽 157px 差 0.04（margin 跟随 PASS），但仍有 ~5px 几何残叠。
- 关侧栏恢复 PASS：sidebar 移除后 overlapX/Y/Area=0、margin 回 0px。
- 拖球翻转 **未验证**：主进程 `press()/dragTo()` 读真实 OS 光标（main.js:432-451），CDP 合成事件移不动光标；SetCursorPos+CDP 组合的读回步被同款脚本错误中断。

### R3 字号按钮 —— PASS（全项）
- `#font-dec`/`#font-inc` 均 28×28（top=28.89），`#new-conversation` 28×28 同行：topDiffIncNC=0；间距 gapFontToNew=6px（≤8 ✓）。
- A+：`#transcript` zoom 0.9→1、`#prompt` computed font 12.6px→14px（同向 ✓）；A− 恢复 12.6px/0.9。

### R4a 最大化 —— UNVERIFIED
- 脚本 `round is not defined` 在阶段首步即中断，无任何 maximize 数值（innerWidth/workArea-24/body.maximized/grips/点球回 96×96 均未测）。清理后 `#window-maximize` 在源内在（floating.html:61、shell.js:412）且窗口正常加载。

### R4b 失焦收起 —— PASS（全项）
- CDP 悬停展开 PASS：collapsed(96)→expanded，`api.isFocused()=false`。
- pointerleave+blur 后收起 PASS：时间线 547ms 仍 expanded → 658ms collapsed（收起延迟 658ms，走 queueFocusRecheck 路径）。
- pin 态不误收 PASS：pinned+pointerleave 1.4s 后仍 expanded（innerW=436）。

### R5 球悬停 quota peek —— UNVERIFIED
- 测量时 quota 行选择器取错（`#quota-card-rows` 空）；后续 diag 实测 `#quota-popover-rows` 行数=8（数据在）。
- lead 侧审计已定位：常速悬停不可达（syncExpand 入场坐标判定，整板先展开）；本机观察同向（快掠可触发）。记录 UNVERIFIED，不改产品语义。

### R6 侧栏会话行/SWR —— 部分 FAIL
- 点 `#new-conversation` 3s 内 +1 **FAIL**：rows 189→189（t=109/219/331/3165/3274ms 全程 189）。
- 发消息后行仍在 PASS（标题「CSV 带符号金额汇总」status=· time=10-22 保持；发送后侧栏自动关闭，与 shell.js setHistoryOpen(false) 行为一致）。
- `requestStaff()` 两次 <100ms PASS：24ms、19ms（第 3 次 139ms）。
- 第 3 次 generatedAt 更新 **FAIL（测量缺陷）**：`requestStaff()` 实际返回 `{ok:true, body:"<JSON字符串>"}`（body 需再 parse），脚本在错误层级读 generatedAt ⇒ g1/g2/g3 全 undefined，真实结论未知。

### R7 语音按钮 —— PASS（全项）
- `#voice-button` 12.96×12.96，`#prompt` h=12.96：heightDiff=0（±2 ✓）、widthMinusHeight=0（宽==高 ✓）。
- A+ 后 `#prompt` 字号 12.6px→14px ✓。

### R8 voice-meter 移除 —— PASS（全项）
- `document.querySelector('#voice-meter')===null` ✓；无 `voice-meter-dot` 规则生效 ✓。

## 错误/异常

- 全程 `Runtime.exceptionThrown`=0；console error=0（含两次重启周期）。

## 清理证明

1. 调试钩子已删：`dist/helper/lib/main.js` 原 line2 `app.commandLine.appendSwitch("remote-debugging-port","9223"); // P3-QA-TEMP-DEBUG-HOOK` 已移除（14:46:16 edit；此后两次 helper 重启均无该行）。
2. **CDP 拒连**：清理重启后 `http://127.0.0.1:9223/json/list` → REFUSED（两次独立验证：14:48:40 与 14:49:50）。
3. helper 进程：electron.exe（dsh-orb\electron-runtime，userData ce374be8b4b3a24a）恒 9 进程、1 主窗口 title「桌面 agent」（pid 28460，14:49:15 起）。
4. `#window-maximize` 仍在：floating.html:61 + shell.js:412；页面正常加载（窗口标题就位）。
5. `panel-size.json` 已还原原值 `{"width":399,"height":548}`（路径 C:\Users\sir_c\.dsh\dsh-orb\helper-data\ce374be8b4b3a24a\panel-size.json；QA 期间曾置 412×704）。
6. 无新增异常（异常计数 0）。

## 未验证项清单（共 7）

R1-560 档（model-inline/topDiff<1）；R1 权限菜单 560 态；R2 拖球翻转（OS 光标限制）；R4a 全部；R5 peek 正常路径；R6 generatedAt SWR；截图 560/最大化/peek 三态。

## 结论

交付物层面 R3/R4b/R7/R8 全绿、零异常、清理闭环。**阻断级问题 1 个：helper 启动后球钉 (0,0)**（根因线索见上，未改产品代码），连带 R1 菜单裁剪、R2 球侧/侧栏方向 FAIL；R6 新会话行 +1 FAIL 待查。建议修复球位缺陷后复测 R1/R2/R4a/R5。

# P3 第 1 阶段修复报告 — helper main.js（F8 / F4）

- 日期：2026-12-09（Asia/Shanghai）
- 范围：只改 `dist/helper/lib/main.js`；`dist/helper/preload.cjs` 未改动；shell.js/css/voice/test 未触碰。
- 同步产物：`bundle-v2/dist/helper/lib/main.js`（字节相同，见 §5）。
- 基线：`bundle-v2` 原 `main.js` = 105,628 B，SHA256 `383979B0D7AF4CD8B97BAA9E13FEB49486B5FE5207C2E96ABAB02FE4ABF53DE3`（与修复前 dist 一致）。
- 修复后：`main.js` = 109,170 B，SHA256 `BBE4E9039066F80F63E6FBC8FED80666A7EBCD8A88ADE8371002B861BB04B1EA`（dist 与 bundle-v2 相同）。
- **结论：F8 与 F4 的代码修复完成、静态检查通过；因宿主仍在运行（7 个 `plugin-personal-core` electron 进程持有旧代码），真机四序列需重启后复测。**
- 行号约定：**「基线:NNNN」= 105,628 B 原版行号**（根因证据）；**「main.js:NNNN」= 修复后现文件行号**（改法证据）。

---

## 1. 基线核对（修复前实测）

| 项 | 结果 |
|---|---|
| dist `main.js` 大小 / SHA256 | 105,628 B / `383979B0…F53DE3` |
| bundle-v2 `main.js` 大小 / SHA256 | 105,628 B / `383979B0…F53DE3` |
| `dist/host/index.js.bak-diag` | 不存在（False） |
| helper 全树 `remote-debugging-port\|P3-QA-TEMP\|9223` | 0 命中 |
| dist 是否受 git 跟踪 | 否，根 `.gitignore:20` 的 `**/dist/` 忽略 → 只能以 SHA256 判等 |

修复前 `dist/helper/lib/main.js` 的 mtime 为 2026-12-09 13:43:45，即上一位修复者还原的审计基线。

---

## 2. F8：球冷启动跳 (0,0)

### 2.1 根因（基线行号）

1. **哨兵值被当成真实坐标**：基线 `main.js:1953`
   ```js
   let peekBallOrigin = { x: 0, y: 0 };
   ```
   `0,0` 不是「未初始化」，而是一个合法屏幕点；任何提前读取都会被当成球原点。

2. **读回顺序把哨兵放在最前**：基线 `main.js:507-515`
   ```js
   currentBallOrigin() {
     const bounds = this.window.getBounds();
     if (this.docked && !drawsBall(bounds)) return ...;
     if (isPeekBounds(bounds)) return { ...peekBallOrigin };   // ← 无 quotaPeeking 守卫
     if (isCollapsed(bounds)) return this.collapsedBallOrigin();
     return ballOriginFromWindow(bounds, this.direction);
   }
   ```
   `isPeekBounds` 覆盖 101×101…270×248。冷启动/几何过渡中只要窗口短暂处于该尺寸（或残留 peek 尺寸），就返回 `(0,0)`。

3. **收敛到窗口就是 (-12,-12)**：`setExpanded(false)`（基线 `main.js:343-344`）把 `currentBallOrigin()` 交给 `collapsedWindowBounds()`（基线 `main.js:86-93`，`x-12, y-12, 96×96`）→ `collapsedWindowBounds({0,0}) = (-12,-12,96,96)`，与 QA 观测「球跳到 (-12,-12)」完全一致。`clampedBallOrigin({0,0})` 在工作区原点为 (0,0) 时也不会纠正。

4. **关闭 peek 的同一哨兵路径**：基线 `main.js:2144-2148` 在 `isPeekBounds` 为真时直接 `setBounds(collapsedWindowBounds(peekBallOrigin))`，同样可能写 `(-12,-12)`。

### 2.2 改法（现文件行号）

| # | 位置 | 改动 |
|---|---|---|
| 1 | `main.js:1990` | `let peekBallOrigin;`（初始 `undefined`，注释说明哨兵危害） |
| 2 | `main.js:521-538` | `currentBallOrigin()`：只有 `quotaPeeking && peekBallOrigin !== void 0 && isPeekBounds(bounds)` 才返回捕获值（:532）；collapsed 走真实窗口（:533）；peek 尺寸但无 peek 状态走 `fallbackBallOrigin`（:536）；面板走 `ballOriginFromWindow`（:537） |
| 3 | `main.js:544-548` | 新增 `fallbackBallOrigin()`：优先 `placedOrigin`（最近一次拖拽目标，经 `clampedBallOrigin` 夹回工作区），否则 `defaultFloatingBallOrigin()`（右缘居中，:212-219） |
| 4 | `main.js:2169-2176` | `applyQuotaPeek(true)` 遇到「peek 尺寸但无捕获」的冷启动残局：`win.setBounds(collapsedWindowBounds(placement.fallbackBallOrigin(bounds)))` 先治愈成真实球，不进入 peek |
| 5 | `main.js:2207-2214` | `applyQuotaPeek(false)`：先 `quotaPeeking=false`；若确为 peek 尺寸，origin 取 `peekBallOrigin`，缺失则 `fallbackBallOrigin`；收完置 `peekBallOrigin = undefined` |

不变量（修复后必须恒成立）：

- **INV-F8-a**：`peekBallOrigin` 只有 `applyQuotaPeek(true)` 成功捕获（:2180-2183）后才非 `undefined`。
- **INV-F8-b**：捕获值只在窗口确实处于 peek 尺寸时被信任（:532 的 `isPeekBounds` 联查，防止「拖球后 quotaPeeking 仍为真」读到旧捕获把下一次展开拉回旧位置）。
- **INV-F8-c**：`fallbackBallOrigin` 的返回值来自真实窗口 +12 或经 `clampedBallOrigin` 夹回工作区的默认右缘，不含未初始化哨兵；代码中不再存在 `{x:0,y:0}` 的球原点来源（哨兵只出现在解释性注释 :528 中）。
- **INV-F8-d**：任何路径的 `collapsedWindowBounds(origin)` 的 origin 都是有限真实点；用户把球拖到工作区左上角时窗口可为 `(-12,-12)`，但那是用户输入，不是本缺陷的哨兵路径。

### 2.3 四序列逻辑断言（纯函数推理）

记号：工作区 `W`（真实桌面 `W.x=0,y=0`），默认球原点 `B0 = defaultFloatingBallOrigin(W) = (W.w-72, round((W.h-72)/2 + W.h*0.08))`（:212-219）；QA 现场观测到的启动球原点为 `(1315,473)`，对应窗口 `(1303,461,96,96)`。`C(B) = (B.x-12, B.y-12, 96, 96)`（:100-107）。

#### A. 冷启动（无持久化、`placedOrigin=undefined`、`peekBallOrigin=undefined`）

| 步 | 代码 | 结果 |
|---|---|---|
| A1 | `initialWindowBounds(W)` :276-278 = `C(B0)` | `(1303,461,96,96)` |
| A2 | renderer `orb:expand(false)` → `setExpanded(false)` :319；先 `restoreFromMaximize()`（无操作，`maximized=false`） | bounds 不变 |
| A3 | `currentBallOrigin()` :521：`docked` 无；:532 要求 `quotaPeeking`（`false`，:1982）→ 跳过；`isCollapsed` 真（:139）→ `collapsedBallOrigin()` :311-317 = bounds+12 | `(1315,473)` |
| A4 | `clampedBallOrigin` :357 → `collapsedWindowBounds` :358 | `(1303,461,96,96)` |

**断言 A**：冷启动任何 collapse 都回到 `B0` 对应的真实窗口，`x,y = 1303,461`，**不是 `(-12,-12)`**。
**断言 A'**：假设冷启动时 bounds 已是 peek 尺寸而 `quotaPeeking=false`（原缺陷触发条件）：:532 不成立 → :533 不成立 → :536 `fallbackBallOrigin` → `placedOrigin` 未定义 → `B0` → `C(B0)`。仍然不是 `(0,0)`。

#### B. 配额 peek（从 collapsed 球展开再收回）

| 步 | 代码 | 结果 |
|---|---|---|
| B1 | ball 在 `C(B0)=(1303,461)`，`applyQuotaPeek(true)` :2165：非 peek；非 maximized/docked；`isCollapsed` 真 | 进入捕获 |
| B2 | :2180-2183 `peekBallOrigin = bounds+12` **先于** :2199 `setBounds(266×240)`；:2196 置 `quotaPeeking=true` | 捕获 `(1315,473)` 是球真实位置 |
| B3 | peek 期间任意 `currentBallOrigin()` :532 | 返回 `(1315,473)`，不读哨兵 |
| B4 | `applyQuotaPeek(false)` :2207：`quotaPeeking=false`；:2208 判定 peek 尺寸真 → :2211 取 `peekBallOrigin` → :2212 `C((1315,473))` = `(1303,461)`；:2214 清捕获 | 回到球原位 |

**断言 B**：peek 的开/收都不产生 `(0,0)`；且「捕获先于窗口变形」这一顺序由 :2180 早于 :2199 保证（原代码 2177→2196 顺序本就正确，本次只是补 `undefined` 初值与关闭兜底）。
**边界 B'**：若 peek 从「peek 尺寸残局」进入（:2169-2175），直接治愈为 `C(fallbackBallOrigin)`，不返回 `{peeking:true}` 假成功。

#### C. 拖球（collapsed / peek 两种起点）

| 步 | 代码 | 结果 |
|---|---|---|
| C1 | `press(cursor)` :447 → `currentBallOrigin()`；collapsed 时 `(1315,473)`，peek 期间为捕获 `(1315,473)`（:532） | `grab = cursor - origin`（:448-451）正确，与窗口是否被 peek 放大无关 |
| C2 | `dragTo` → `move(origin)` :408：:416 记录 `placedOrigin`；:419 对 peek 尺寸不走面板分支 → :437 `C(origin)` | 球跟手；peek 期间也走球路径 |
| C3 | `endDrag` → `clamp` :485：:492 `isCollapsed || isPeekBounds` → :493 `placedOrigin ?? collapsedBallOrigin()` | 用拖拽目标而不是哨兵 |
| C4 | 若拖到工作区左上 `(0,0)` | `C((0,0))=(-12,-12)`（用户输入、贴边行为；不是缺陷路径） |

**断言 C**：拖拽序列从不读取 `peekBallOrigin` 的哨兵；`placedOrigin` 永远来自指针计算（:412-416）。`currentBallOrigin` 的 `isPeekBounds` 联查（:532）额外保证「拖球后 quotaPeeking 尚未来得及清」时下一次展开不会跳回旧球位。

#### D. 最大化 / 还原

| 步 | 代码 | 结果 |
|---|---|---|
| D1 | `orb:window-maximize` :2217 → `applyWindowMaximizeToggle` :2115；若 `quotaPeeking` 先 `applyQuotaPeek(false)` :2123 | peek 被收起，后续快照基于真实窗口 |
| D2 | :2125 守卫（docked / collapsed / peek） | peek 收后是球 → 返回 `false`（球不存在可最大化状态） |
| D3 | :2127-2130 快照 `savedPanelBounds` 与 `savedPanelSize`；:2133 `setBounds(workArea)` | 全屏布局 |
| D4 | 最大化期间 `setExpanded` :323 先 `restoreFromMaximize()` 再读 bounds | 任何几何变化先还原面板，`currentBallOrigin` 看到的是面板 → `ballOriginFromWindow`（:537），不会走 peek 分支 |
| D5 | `restoreFromMaximize` :2138-2153 | 还原 bounds；`savedPanelSize` 写回并持久化（:2145-2148） |

**断言 D**：最大化态下 `maximized=true`，`:532` 不依赖它；但 D4 保证 collapse/expand 前必先还原，`isPeekBounds` 不会匹配全屏或面板。最大化期间若收到 peek 打开请求，:2177 以 `maximized` 拒绝。

---

## 3. F4：最大化期间污染 `panel-size.json`

### 3.1 根因（基线行号）

- 基线 resize 监听 `main.js:2679-2702`：
  ```js
  created.on("resize", () => {
    if (!created.isResizable() || created.isDestroyed()) return;
    if (maximized) return;                 // ← 基线:2685，只在事件时刻检查
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {       // ← 基线:2687 起，回调不再检查
      ...
      panelSize = { width: Math.min(1400, bounds.width-24-strip), ... };
      savePanelSize();                     // ← 基线:2700
    }, 300);
  });
  ```
  最大化 `setBounds(workArea)` 本身被 `if (maximized) return` 挡住；但**在最大化之前已挂起的 300ms 定时器**在最大化之后才执行，读到的是 `workArea` 尺寸 → `panelSize` 被写成 `1400×1000`（上限夹断）并落盘。审计 F4 指出的正是这个「去抖回调不复查 `maximized`」的时间窗。
- `orb:resize-start`（基线 `main.js:2175-2176`）只挡 `maximized`，不挡 `quotaPeeking`；peek 期间的边拖拽可让窗口从 266×240 继续变形，随后 resize 去抖也可能把非面板尺寸写盘。

### 3.2 改法（现文件行号）

| # | 位置 | 改动 |
|---|---|---|
| 1 | `main.js:85-94` | 新增纯函数 `panelSizeFromBounds(bounds, stripWidth)`：`isCollapsed`/`isPeekBounds` → `undefined`；扣 24px chrome 与 strip；小于 `PANEL_MIN_SIZE`（260×280，:67-70）→ `undefined`；否则 `{min(1400,w), min(1000,h)}` |
| 2 | `main.js:2754` | 去抖回调内**再次**检查 `if (maximized \|\| quotaPeeking) return;` |
| 3 | `main.js:2757-2760` | 改为 `panelSizeFromBounds(created.getBounds(), strip)`；`undefined` 不写；只有合法面板才 `panelSize=next; savePanelSize()` |
| 4 | `main.js:2240` | `orb:resize-start` 守卫追加 `\|\| quotaPeeking` |
| 5 | `main.js:2127-2130` | 最大化瞬间快照 `savedPanelSize = panelSizeFromBounds(savedPanelBounds, strip)` |
| 6 | `main.js:2145-2148` | `restoreFromMaximize()` 写回 `panelSize = savedPanelSize` 并 `savePanelSize()`，不依赖 resize 去抖 |

补充事实：`savePanelSize()` 全文件仅两处调用 —— `main.js:2147`（还原写回）与 `main.js:2760`（去抖，已守卫）；不存在第三条写 `panel-size.json` 的路径。

### 3.3 竞态断言

- **F4-a（最大化前挂起的定时器）**：`t0` 用户拖边 → 挂 300ms 定时器；`t1<300ms` 点最大化 → `maximized=true`、`setBounds(workArea)`；`t2=t0+300ms` 回调执行 → :2754 命中 `maximized` → return，**不写盘**。
- **F4-b（还原后 300ms 内又 collapse）**：`restoreFromMaximize` 先把 `panelSize` 写回快照并落盘（:2145-2148）；随后 collapse 触发的 resize 若去抖回调执行，`panelSizeFromBounds(96×96)` → `undefined`（:86）→ 不写；即便读到面板 bounds，值等于快照，重写幂等。
- **F4-c（peek 期间边拖拽）**：:2240 直接拒绝 `resize-start`；peek 的 `setBounds` 产生的 resize 事件在回调 :2754 因 `quotaPeeking` 被跳过；peek 收窄时的 resize 同样因 96×96 判 collapsed 被 `panelSizeFromBounds` 拒绝。
- **F4-d（最大化不落盘）**：`applyWindowMaximizeToggle` 自身不调用 `savePanelSize`；只有 :2147 在还原时写，且写的是最大化**前**的尺寸。
- **F4-e（非面板尺寸）**：任何路径只要 bounds 是 collapsed/peek 或扣完 chrome 后小于 260×280，`panelSizeFromBounds` 返回 `undefined`，调用方全部 return。

---

## 4. 保护项

1. **`orb:window-maximize` 时先收 peek**：`main.js:2123` `if (quotaPeeking) applyQuotaPeek(false);` 位于任何快照（:2127）之前。收完后 :2125 的既有守卫决定是否继续；若收成球（正常情况，因为 peek 只能从球打开），返回 `false` —— 球不存在可最大化状态。**语义说明**：这不是「收 peek 后强行最大化一个球」，而是「绝不以 peek 布局作为最大化快照」；要最大化面板应先展开面板（renderer 的 `setExpanded(true)` 会先 `closeQuotaPeekView()`，见 shell.js:1104）。
2. **`orb:quota-peek` 进入前保存 origin**：核对现行代码，顺序**已经正确**（基线 :2177 早于 :2196；现 :2180 早于 :2199），本次未改顺序，只把初值改为 `undefined` 并补关闭兜底。
3. **拖球/展开/停靠**：`setExpanded` 与 `move` 开头都先 `restoreFromMaximize()`（:323、:411），保证几何读取发生在真实面板/球上；`setStrip` 对 peek 尺寸不重排（:383-385）。

---

## 5. 收口证据（本机实测，2026-12-09）

| 检查 | 命令/方式 | 结果 |
|---|---|---|
| 语法 | `node --check dist/helper/lib/main.js` | PASS |
| 全项目 check | `npm.cmd run check`（node --check 全链） | `EXIT=0` |
| 调试钩子 | `Get-ChildItem -Recurse -File dist/helper \| Select-String "remote-debugging-port\|P3-QA-TEMP\|9223"` | **0 命中** |
| 调试钩子（host 顺带） | `Select-String dist/host/index.js` 同模式 | **0 命中** |
| 诊断备份 | `Test-Path dist/host/index.js.bak-diag` | **False** |
| dist 大小 / SHA256 | `Get-FileHash -Algorithm SHA256` | 109,170 B / `BBE4E9039066F80F63E6FBC8FED80666A7EBCD8A88ADE8371002B861BB04B1EA` |
| bundle-v2 大小 / SHA256 | 同上 | 109,170 B / **同一个 SHA256**（字节一致） |
| BOM | 读前三字节 | `69 6D 70`（`imp`，无 EF BB BF） |

F1/F2 状态：

- **F1 ✅**：helper 全树与 host dist 的 `remote-debugging-port|P3-QA-TEMP|9223` 均 0 命中；本轮未新增/未复活任何调试钩子。
- **F2 ✅**：dist 与 `bundle-v2/dist/helper/lib/main.js` SHA256 完全相等（已 `Copy-Item -Force` 同步）；`dist/host/index.js.bak-diag` 不存在。

---

## 6. 未验证项 / 风险（交给 lead 决策）

1. **未重启宿主**：当前有 **7 个** `electron.exe` 进程命令行含 `plugin-personal-core`，它们持有的是启动时加载的旧 `main.js`；磁盘修复要生效必须重启插件/宿主。我未擅自重启（会影响用户正在使用的 GUI）。**真机四序列（冷启动不跳角、peek 开合、拖球、最大化还原）尚未实测**，只有静态/纯函数推理。
2. **F3 未修（越界）**：慢速悬停仍可能先触发 12px 透明环 → `syncExpand` 整板展开，导致 peek 不可达（审计 F3，需改 shell.js，本轮禁改）。这不影响 F8 的几何安全，但会影响 peek 路径的可达性。
3. **「最大化时收 peek」语义**：按现行守卫，`quotaPeeking` 时收 peek 后窗口是球，`applyWindowMaximizeToggle` 返回 `false`，不会把球最大化。若产品期望的是「收 peek 后先展开面板再最大化」，需要在 renderer 侧先 `expand`，不属于本轮 main.js 可安全完成的语义；已在 §4 标注。
4. **DPI / 多显示器**：`fallbackBallOrigin` 用 `displayAt(center(peekBounds))` 选屏，非 100% 缩放与跨屏场景未复测；逻辑上所有值仍经 `clampedBallOrigin` 夹回该屏工作区。
5. **旧 `panel-size.json` 已被污染的值**未清理（用户目录运行态，不属源码）；修复后第一次合法 resize 会覆盖；若旧值已是 1400×1000，用户可手动删该文件恢复默认 320×420。
6. **拖拽与 peek 的 IPC 竞态**（renderer 先关 peek 再 `dragPress`）靠 `currentBallOrigin` 的 `isPeekBounds` 联查（:532）兜底，未做真机压测。

---

## 7. 复现/复核命令（PowerShell，工作目录 `plugin-personal-core`）

```powershell
node --check dist/helper/lib/main.js
npm.cmd run check
(Get-FileHash dist/helper/lib/main.js -Algorithm SHA256).Hash
(Get-FileHash bundle-v2/dist/helper/lib/main.js -Algorithm SHA256).Hash
Get-ChildItem -Recurse -File dist/helper | Select-String -Pattern "remote-debugging-port|P3-QA-TEMP|9223"
Test-Path dist/host/index.js.bak-diag
```

真机复测建议（重启后）：①冷启动等 30s，确认球停在默认右缘而非左上；②球上悬停开/收配额气泡，确认球不位移；③拖球到四角与跨屏；④展开→最大化→还原，检查 `%APPDATA%/<app>/panel-size.json` 不等于 1400×1000（除非用户确实拉满）。

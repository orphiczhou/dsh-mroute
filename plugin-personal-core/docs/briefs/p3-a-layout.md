# P3-A 布局与窗口控制分析报告（R1 / R3 / R4）

> 分析员：p3-a（只读分析，未改任何产品文件）。
> 依据：`p3-analysis.md` 任务书 §1 R1/R3/R4、§3 设计基线；全部结论带 `文件:行号` 锚点。
> 代码基线：`dist/` 0.6.2-p2.6（floating.html 175 行 / floating.css 2825 行 / shell.js 4198 行 / main.js 3208 行）。
> 验证环境事实：默认面板窗口 436×728（真机 panel-size.json 持久值），窗口含 24px 透明 chrome（`--chrome:12px` 每边，floating.css:9），panel 内边距 `--pad:16px`（floating.css:14），故 topbar 实际可用宽 ≈ 436−24−32 = **380px**；球停靠角落时再减 `--ball(72)+12=84px` → **296px**（floating.css:2337-2343）。

## 0. 概述（结论速览）

| 项 | 一句话结论 | 置信度 |
|---|---|---|
| R1 遮挡 | `#permission` 遗留 `z-index:2` 形成独立 stacking context，把 `#permission-menu`(z:21) 困住；`#model-channels-body`(z:20) 直接参与 `#topbar` context → 20>2，模型菜单整体盖住权限控件+菜单。叠加两下拉无互斥。纯 CSS 推导，可 CDP 复现。 | 高 |
| R1 并排 | 模型 pill 被 grid 固定在第二行（`grid-area: 2/1/3/7`），无同排路径。**436px 默认宽下主簇放不下 pill，仍需换行**；阈值应 JS 动态测量（静态数会模型名/权限文案/strip 宽度打脸）。 | 高 |
| R3 | 无 bug，纯布局迁移 + 按钮放大（23px→28px）。`applyFontScale` 只 zoom `#transcript` 的语义保留。 | 高 |
| R4a 最大化 | 窗口 `maximizable:false, resizable:false`，无 maximize IPC。建议**自定义 setBounds(workArea)**（不走 `win.maximize()`，transparent frameless 窗口有 DWM 坑），收缩前先还原 saved bounds 防球位跳变。 | 高 |
| R4b 失焦 | **复合根因**：① hover 展开从不 `focus()` → 窗口从未获焦 → Electron `blur` 不触发（盲区）；② turn 结束 `scheduleCollapse()` 被 `if (expanded) return` 一票拦截；③ 球点击只 pin/unpin 不收缩，拖球 force 收缩是唯一逃生口（用户「拖动球才消失」的路径）。 | 高 |

---

## 1. R1：模型下拉与顶栏并排、不得遮挡权限下拉

### 1.1 现状与锚点

- 顶栏 DOM 顺序（floating.html:16-61）：`#history(17) #staff(23) #pin(29) #permission(34-42) #new-conversation(43) #model-channels(44-56) #font-size(57-60)`。
- 顶栏布局（floating.css:2284-2296）：`#topbar` 为 **grid，6 列** `28px 28px 28px minmax(0,1fr) auto auto`，两行 `grid-auto-rows:28px`，`z-index:6`。
  - 行 1：history/staff/pin=col1-3（2320-2322），`#permission`=col4（2325-2329，justify-self:start），`#font-size`=col5（2331），`#new-conversation`=col6（2332）。
  - 行 2：`#model-channels` 整行 `grid-area: 2/1/3/7`（2372-2379），pill `width:fit-content; max-width:min(220px,100%)`。
- 模型菜单（floating.css:2429-2446）：`#model-channels-body` `position:absolute; top:calc(100%+6px)`，从 pill 下方展开，`z-index:20`，`max-height:min(320px,50vh)`，宽 `min(300px,100vw-48px)`。
- 权限菜单（floating.css:355-361, 428-440, 2448-2450）：`#permission` 遗留 `position:absolute + z-index:2`（旧浮球基因；2310-2318 的 `#topbar > *` 重置只覆盖 position/top/bottom/left/right/transform/margin，**没重置 z-index**）；`#permission-menu` absolute 于按钮下方 4px，z-index 3（432），`#topbar #permission-menu` 提到 21（2448）。
- 事件（shell.js）：`modelChannelsToggle` click 只 toggle 自身（3805-3810）；`permissionButton` click 只关 history（3813-3817）；`document pointerdown` 只外点关权限（3818-3821）。**两个下拉无互斥，可同时展开**。
- `#panel { overflow:hidden }`（floating.css:96）——下拉菜单 absolute 在 panel 内展开，受其裁剪边界约束。

### 1.2 根因

**遮挡（主根因，stacking context 断层）**：

1. `#topbar` 自身 `position:relative + z-index:6`（2284-2286）形成 stacking context，其直接子元素的 z-index 在此 context 内比较。
2. `#permission` 最终计算值 = `position:relative`（2310 重置）+ **`z-index:2`（floating.css:357-361 遗留，无任何后置规则覆盖）** → 形成独立子 context。`#permission-menu` 的 `z-index:21`（2448）只在该子 context 内有效，**对外等效于 `#permission` 的 z=2**。
3. `#model-channels` `position:relative + z-index:auto`（2372-2383 无 z-index）→ 不形成 context；其子 `#model-channels-body` 的 `z-index:20` **直接参与 `#topbar` context**。
4. 在 `#topbar` context 内比较：`#permission`(2) vs `#model-channels-body`(20) → **20 盖 2**。只要模型菜单展开，它就整体压住权限按钮、权限菜单及其中一切。

**放大因素**：两下拉无互斥（shell.js:3805-3810 与 3813-3817 互不关闭对方），「模型菜单开着→点权限」时遮挡必然出现，用户看到的就是「模型下拉框遮挡权限下拉菜单」。

**不并排（布局根因）**：`#model-channels` 被 `grid-area: 2/1/3/7`（2372-2373）固定死在第二行，没有任何宽度条件分支；`#topbar` 的 6 列模板也没有为 pill 预留第一行槽位。

### 1.3 改法

**第一步（主修）：互斥打开 + z-index 提级，任何情况下不互相遮挡。**

shell.js（两处，各一行）：

```js
// shell.js:3806 modelChannelsToggle click 内（event.stopPropagation() 之后）
modelChannelsOpen = !modelChannelsOpen
setPermissionOpen(false)          // 新增：互斥
renderModelChannels()

// shell.js:3813 permissionButton click 内（setHistoryOpen(false) 之后）
setPermissionOpen(!permissionOpen)
if (permissionOpen) { modelChannelsOpen = false; renderModelChannels() }  // 新增：互斥
```

floating.css（z-index 保险层，2448 附近新增）：

```css
/* 打开中的权限控件必须压过模型菜单的 z:20 —— #permission 自身 z:2 是旧浮球遗留，
   其子菜单 z:21 被困在其 context 内出不来，因此在这里整体提级。 */
#topbar > #permission { z-index: 23; }
```

> 互斥后任意时刻至多一个菜单开着，提级是双保险；若实现者更想让模型菜单优先，改为 `#topbar > #model-channels { z-index: 23 }` 亦可，二选一，不要两边都 23。

**第二步（布局）：模型 pill 宽度够时并入第一行，不够时留第二行。**

目标行 1 顺序（与 §3 基线一致，含 R3/R4 调整）：`[history][staff][pin][permission][model?][A−][A+][+][maximize]`；pill 放不下时独占行 2（`justify-self:start`），其余元素不动。

**推荐 JS 动态测量**（shell.js，`renderModelChannels` 末尾 + 新建 `ResizeObserver` 监听 `#topbar`，模型名/权限文案/strip 变化都覆盖）：

```js
function syncModelInline() {
  const bar = document.querySelector('#topbar')
  const pill = document.querySelector('#model-channels')
  if (!bar || !pill) return
  const others = ['#history', '#staff', '#pin', '#permission', '#font-size', '#new-conversation', '#window-controls']
  const used = others.reduce((sum, sel) => {
    const el = document.querySelector(sel)
    return sum + (el ? el.offsetWidth : 0)
  }, 0)
  const gaps = 6 * 6   // 7 个槽位 6 个 gap，按新布局 gap 6px 计
  const pillNatural = pill.scrollWidth  // fit-content 自然宽（含 padding）
  document.body.classList.toggle('model-inline', used + gaps + pillNatural <= bar.clientWidth)
}
```

floating.css（grid 重排）：

```css
#topbar {
  grid-template-columns: 28px 28px 28px auto auto auto auto auto;  /* 8 列 */
  column-gap: 6px;
}
/* 默认（窄）：模型 pill 第二行整行 */
#topbar > #model-channels { grid-area: 2 / 1 / 3 / 9; justify-self: start; }
/* 宽：并入行 1，插在 permission 与 A−/A+ 之间 */
body.model-inline #topbar > #model-channels { grid-area: 1 / 5 / 2 / 6; }
body.model-inline #topbar > #permission { grid-area: 1 / 4; }
/* 其余列位在 R3/R4 一并落定：font=col6, new=col7, window-controls=col8 */
```

**`--hdr-h` 必须同步**（否则 `#sidebar` 错位）：`#sidebar` 的 `top: calc(var(--pad) + var(--hdr-h) + 10px)`（floating.css:2653）锚定两行假设的 `--hdr-h:62px`（=28+6+28，注释 2515-2518）。pill 并入行 1 后顶栏只占一行 28px+margin10：

```css
body.model-inline { --hdr-h: 28px; }   /* body 级覆盖，#sidebar/#transcript 立即生效 */
```

**436px 默认宽的结论（重要）**：380px（无球停靠）下，主簇固定部分 ≈ 28×3 + 28×2(A−/A+) + 28(+) + 28(max) + 6×6gap ≈ 238px，加 permission 实际 ~90-110px（max-width:120，floating.css:403），剩 ~40-60px < pill 自然宽（`deepseek-flash · high` ≈ 110-130px）→ **436 默认宽下 pill 仍第二行（换行是常态）**，用户拉宽到 ~520+ 窗口宽（topbar ≥ ~464）才并排。这与任务书「允许按窗口宽度自适应是否同排」一致。若追求 436 就同排，只能砍 A−/A+（与 R3 冲突）或压 permission 到 ellipsis 极限，不建议。

备选（纯 CSS container query）：`#topbar { container-type: inline-size }` + `@container (min-width: …)` 切换 grid-area。缺点：改不了容器外的 body 级 `--hdr-h`（sidebar 在 topbar 外），仍需媒体查询辅助；且静态阈值不随内容宽自适应。故 JS 方案为主。

**裁剪面**：`#panel overflow:hidden`（96 行）。两菜单均向下展开、`max-height:50vh` 兜底，436×728 下不越界；唯一隐患是用户把窗口拖到极矮（PANEL_MIN 280+24=304 高）时菜单被裁——`50vh` 已随窗口收缩，实测风险低，报告保留为观察项，不改 `overflow`。

### 1.4 验收（CDP + 人眼）

CDP（连 `127.0.0.1:9223` floating.html page，`Emulation.setDeviceMetricsOverride(436,728)`，先 `Input.dispatchMouseEvent` 移入球展开面板）：

1. 遮挡断言（现状复现 → 修复对照）：
   ```js
   // 同时打开两个菜单（现状可做到，修后互斥做不到——改用「模型开 + 权限开」先后触发）
   document.querySelector('#model-channels-toggle').click()
   document.querySelector('#permission-button').click()
   const pm = document.querySelector('#permission-menu').getBoundingClientRect()
   const el = document.elementFromPoint(pm.left + 5, pm.top + 5)
   el && el.closest('#permission-menu') !== null   // 修后 true；现状复现时 false（命中 model body）
   ```
   兼互斥断言：权限打开后再点模型 toggle → `document.querySelector('#permission-menu').hidden === true`。
2. 并排断言（`Emulation.setDeviceMetricsOverride(560,728)` 重设后触发 `syncModelInline`）：
   ```js
   Math.abs(document.querySelector('#model-channels-toggle').getBoundingClientRect().top
          - document.querySelector('#permission-button').getBoundingClientRect().top) < 1
   // 436 下：modelToggle.top ≈ permissionButton.bottom + 6（第二行）
   ```
3. `--hdr-h` 联动：`getComputedStyle(document.body).getPropertyValue('--hdr-h')` 在 model-inline 时为 `28px`；`#sidebar`（打开 history）`top` 值 = `pad(16)+28+10 = 54px` 附近。

人眼确认项：
- 模型菜单开着时点权限按钮：权限菜单完整可见、可点选，无任何被盖区域。
- 436 宽默认：pill 第二行、无换行抖动；拖宽窗口至 ~520 过程中 pill 平滑并入第一行，不闪跳。
- 球停靠屏幕角（expand-down.expand-left/right）时 topbar 让位 margin（2337-2343）仍生效，pill 不与球重叠。
- 选中模型/切 effort 后菜单关闭（`modelChannelsOpen=false` 路径，shell.js:599-603）行为不回归。

### 1.5 风险

- `--hdr-h` 动态化影响 `#sidebar` top（2648-2654）与 `#transcript` 布局（两行↔一行切换瞬间 sidebar 跳 34px）；transition 可缓。
- grid 列重排需与既有 `@media (max-width:420px)`（2744-2753，font-size 掉行 2 的旧规则）**合并删除**，否则双重规则打架（新方案 row2 归 pill，font 不再掉行——436 下行 1 放得下 238px 固定簇）。
- `elementFromPoint` 断言受菜单内子元素 pointer-events 影响，取菜单空白边角点。
- 互斥改变「两菜单同开」旧行为（旧行为本身就是 bug 场景，可接受）。

---

## 2. R3：字号 A−/A+ 与新会话 + 同簇

### 2.1 现状与锚点

- `#font-size` DOM（floating.html:57-60）；grid 位置行 1 col5（floating.css:2331），`#new-conversation` col6（2332）。
- 按钮 23px 圆钮、字号 12px（floating.css:2530-2542），比 history/staff/pin/new 的 28px 小一圈。
- `applyFontScale`（shell.js:331-341）：**只 zoom `#transcript`**（`transcript.style.zoom`），0.8–1.4 钳制、localStorage 持久、按钮禁用态齐全；顶栏不缩放（注释 334-335 明确意图）。restore 于 343-347。
- 事件绑定 shell.js:3864-3868。
- 视觉「不挨着」的原因：permission 占 `minmax(0,1fr)` 弹性列（2288），宽窗口时 1fr 伸展把 [A−A+][+] 推到最右，与 permission 拉开大空隙；436 宽下 1fr 收缩为内容宽，间隙消失。

### 2.2 根因

无功能 bug，纯布局迁移：按钮偏小（23px vs 28px 系）+ 1fr 列在宽窗口下把簇拆散。`applyFontScale` 语义正确，保留。

### 2.3 改法

1. **按钮放大**（floating.css:2530-2542）：
   ```css
   #font-size button { width: 28px; height: 28px; font-size: 13px; }
   ```
2. **簇连续**（与 R1 grid 重排一并落定）：permission 列从 `minmax(0,1fr)` 改 `auto`（min-width:0 + max-width:120 + ellipsis 吸收，floating.css:2733-2742 已有），行 1 顺序 `[history][staff][pin][permission][model?][A−][A+][+][max]`，尾部不再插 1fr——簇整体左聚，与任务书「挨着（同一簇）」一致。若产品想要右对齐（贴 maximize），可整簇 `margin-left:auto`，报告默认左聚（同 DSH 顶栏习惯）。
3. HTML DOM 顺序不动（grid-area 显式指定，与 DOM 顺序无关；flex 备选才需重排 floating.html:43-60）。
4. 删除 `@media (max-width:420px)` 的 font-size 掉行旧规则（2749-2752），row2 统一归模型 pill（见 R1）。

### 2.4 验收（CDP + 人眼）

CDP：
```js
getComputedStyle(document.querySelector('#font-dec')).width === '28px'
// 同簇断言（436 宽）：
const f = document.querySelector('#font-size').getBoundingClientRect()
const n = document.querySelector('#new-conversation').getBoundingClientRect()
const p = document.querySelector('#permission').getBoundingClientRect()
n.left - f.right <= 8                          // A−A+ 与 + 挨着
Math.abs((f.top + f.bottom) / 2 - (n.top + n.bottom) / 2) < 1  // 同行
// 功能不回归：
document.querySelector('#font-inc').click()
document.querySelector('#transcript').style.zoom === '1.1'
document.querySelector('#font-inc').disabled === (/* zoom==1.4 时 */ true)
localStorage.getItem('personal-core:font-scale') === '1.1'
```

人眼：按钮与相邻图标视觉等大；hover 态（2544-2547）；A−/A+ 连点 6 次后 A+ 禁用变灰；宽窗口下 [permission][A−A+][+] 簇不散开。

### 2.5 风险

- 按钮放大后行 1 固定宽 +10px，permission 可用宽略减，长权限文案（如「工作区写入」）提前 ellipsis——已由 2733-2742 吸收。
- 删除 420px 规则后极窄窗口（<420）行为变化：行 1 簇 238px 固定 + permission 压缩，436 以下到 260 最小宽均放得下，理论安全，真机拖到 284（260+24）复核一次。
- `transcript.style.zoom` 不变 → R7（语音输入字体同步受控）按此锚点续做，无冲突。

---

## 3. R4a：最大化/还原按钮（放原字号位置）

### 3.1 现状与锚点

- 窗口创建（main.js:2505-2533）：`frame:false, transparent:true, alwaysOnTop:true('screen-saver',2535), resizable:false(2514), maximizable:false(2517), skipTaskbar:true, focusable:true, show:false`；`ready-to-show` 后 `showInactive()`（2582）。
- 展开/收缩几何全部走 `FloatingPlacement.setExpanded`（main.js:305-348）：`setResizable(expanded)` + `setBounds(expandedOverlayBounds(...))`；收缩从 `currentBallOrigin()`（497-502）推球位。
- 自绘 resize：renderer grips（shell.js:686-717）→ `orb:resize-start/move/end`（main.js:2052-2108），min = PANEL_MIN+24（2076-2077）。
- 尺寸持久化：`resize` 事件 debounce 300ms → `panelSize` → `panel-size.json`（main.js:2556-2576，guard `isResizable`+`isCollapsed`）。
- **无任何 maximize/restore 通道**：顶栏无窗口控制按钮，IPC 无相关 handler，preload 无方法。「原字号位置」= 行 1 col5（floating.css:2331），R3 后该位空出。

### 3.2 根因

设计使然：浮球基因（hover 小窗）从未需要窗口控制；`maximizable:false` + 自绘 resize 体系完整，但没有「铺满工作区」入口。P3 为新增能力，非缺陷。

### 3.3 改法

**方案：自定义 setBounds(workArea)，不走 `win.maximize()`**。理由：① `maximizable:false` 且 transparent+frameless+skipTaskbar 窗口走系统 maximize 在 Windows DWM 下有渲染/动画坑（透明窗口全屏化行为不稳）；② `setBounds` 与现有 `expandedOverlayBounds`/resize 体系同构，收缩联动可控。

1. **floating.html**（原 `#font-size` 位置，行 57 附近新增；`#font-size` 按 R3 移位）：
   ```html
   <div id="window-controls" role="group" aria-label="窗口控制">
     <button id="window-maximize" type="button" title="最大化" aria-label="最大化"></button>
   </div>
   ```
2. **preload.cjs**（onBlur 旁，161 附近）：
   ```js
   windowMaximizeToggle: () => ipcRenderer.invoke('orb:window-maximize'),
   onMaximize: (callback) => ipcRenderer.on('orb:maximized', (_e, v) => callback(v)),
   isFocused: () => ipcRenderer.invoke('orb:is-focused'),   // R4b 一并加
   ```
3. **main.js**（orb:resize-end 后，2108 附近新增；`maximized`/`savedPanelBounds` 为模块级状态）：
   ```js
   ipcMain.handle('orb:window-maximize', (event) => {
     if (!fromBall(event) || !win || win.isDestroyed()) return { maximized };
     const area = screen.getDisplayMatching(win.getBounds()).workArea;
     if (!maximized) {
       savedPanelBounds = { ...win.getBounds() };
       maximized = true;
       win.setResizable(true);
       win.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
     } else {
       restoreFromMaximize();
     }
     win.webContents.send('orb:maximized', maximized);
     return { maximized };
   });
   function restoreFromMaximize() {
     if (!maximized) return;
     maximized = false;
     if (savedPanelBounds) win.setBounds(savedPanelBounds);
   }
   ```
4. **收缩联动（关键，防球位跳变）**：`FloatingPlacement.setExpanded`（main.js:305）入口处加：
   ```js
   setExpanded(expanded) {
     this.anim += 1;
     if (!expanded) restoreFromMaximize();   // 收缩前先还原窗口，球位回到原停靠
     this.window.setResizable(expanded);
     ...
   ```
   不还原的话 `currentBallOrigin()`（497-502）会用全屏 bounds 推球，球跳屏幕角。
   拖球路径同样受益：renderer `startBallDrag` 先 `setExpanded(false,true)`（shell.js:1025-1031），IPC 到 main 时窗口已还原，随后的 `dragMove` 几何正确。**注意** `press`（421-429）在 pointerdown 时已用旧 bounds 记 grab——`dragTo` 是 `cursor − grab` 的无状态目标（435-441 注释明示），球位错了 clamp（461-478）会拉回工作区，理论自愈，真机复测确认。
5. **防 panelSize 污染**：`resize` 持久化 handler（2557-2576）加 `if (maximized) return;`（maximize 触发的 resize 事件会把全屏尺寸写进 panel-size.json）。
6. **shell.js**：`#window-maximize` click → `api.windowMaximizeToggle()`；`api.onMaximize?.((v) => { document.body.classList.toggle('maximized', v); /* 切换图标/aria-label/title */ })`。图标用两态内联 SVG（⤢ 放大 / ⤡ 还原）。
7. **floating.css**：
   ```css
   #topbar > #window-controls { grid-area: 1 / 8; }        /* 新 8 列布局最右 */
   #window-controls button { /* 与 #pin 同款 28px 圆钮（2599-2627 抄形状） */ }
   body.maximized #resize-grips { display: none; }          /* 禁 grips */
   body.maximized #panel { inset: 0; border-radius: 0; box-shadow: none; }
   ```
   `body.maximized #panel { inset:0 }` 去掉 12px 透明 chrome 内缩与 36px 圆角（全屏铺满不该露透明边/圆角）；`#panel::after` 渐变（329-338）无碍。
8. **grips IPC 双保险**：`orb:resize-start`（2053）guard 加 `|| maximized`。
9. **strip 并存**：maximize 的 setBounds 不含 strip 宽（savedBounds 已含）；全屏时 strip 视觉留在窗口内由 `#panel inset:0` 吸收，初版可接受，后续迭代再精修（报告明示为已知简化）。
10. **docked 互斥安全**：maximize 按钮仅在面板展开时可点，展开时 `docked` 必为 undefined（setExpanded(true) 已清，313 行）——无需额外处理。

### 3.4 验收（CDP + 人眼）

CDP（436×728 基线）：

```js
// 最大化
document.querySelector('#window-maximize').click()
// 稍后（setBounds 同步生效）：
window.innerWidth === screen.availWidth && window.innerHeight === screen.availHeight  // 近似 workArea（单屏）
document.body.classList.contains('maximized') === true
getComputedStyle(document.querySelector('#resize-grips')).display === 'none'
// 还原
document.querySelector('#window-maximize').click()
window.innerWidth === 412   // 436-24
// 最大化后点球收缩（Input.dispatchMouseEvent 于球坐标 down/up）：
window.outerWidth === 96    // collapsedWindowBounds（main.js:86-93）
// panel-size.json 未被污染（pwsh 读 userData/panel-size.json）：width ≈ 412/436 附近原值
```

人眼：最大化面板铺满工作区（不盖任务栏）、无透明边/圆角残留；还原回原位置原尺寸；最大化状态点球→窗口缩回球且**球回到原停靠位**（不是屏幕角）；最大化时拖球 → 收缩+球跟手（时序复测项）；agent 转圈（running）时最大化 → 回复正常尺寸后 turn 面板无错位。

### 3.5 风险

- transparent 窗口 `setBounds` 全屏：DWM 下理论可行（hasShadow:false、backgroundColor #00000000 已具备），但需真机验证无 1px 边/渲染异常；异常备选：maximize 时临时 `setBounds` 用 `workArea` 精确值 + `roundCorners:false`（已有）。
- 拖球与 restore 的时序竞态（press grab 记录于全屏 bounds）——clamp 自愈设计兜底，真机复测。
- `maximized`/`savedPanelBounds` 是内存态：宿主重启丢失（可接受，窗口本来也会重建）。
- 与 `orb:sync-strip`（2109-2118）联动：maximized 时 setStrip 会用全屏 bounds 重排——guard 加 `if (maximized) return`（低频，agent strip 变化时触发）。

---

## 4. R4b：窗口失焦收缩回球不可靠

### 4.1 现状与锚点（信号链）

- main：`created.on("blur")` → `webContents.send("orb:blur")`（main.js:2577-2580，guard destroyed/!isVisible）。
- preload：`onBlur` ← `orb:blur`（preload.cjs:161-162）。
- renderer：`api.onBlur?.(() => collapseOnBlur(true))`（shell.js:3958，main 通道 force）；另有 `window.addEventListener('blur')` → `collapseOnBlur()`（shell.js:994-1000，renderer 通道非 force）。
- `collapseOnBlur(force)`（shell.js:1114-1118）：`if (pinned || asking() || voiceHold || resizing) return; if (!force && document.hasFocus()) return; void setExpanded(false)`。
- `setExpanded(false)`（shell.js:1077）：`if (!force && (pinned || running || asking() || voiceHold)) return`。
- 窗口启动 `showInactive()`（main.js:2582）；`placement.setExpanded(true)`（main.js:305-329）**从不 `focus()`**；`prompt.focus()` 只在 onAttach（shell.js:4004）/lassoAttach（4012）/语音（3054）/新建会话（3906）等点击后路径出现——**hover 展开的面板从未获得焦点**。
- `scheduleCollapse`（shell.js:1100-1111）：**`if (expanded) return`（1104）——展开态一票否决**；守卫 `pinned/running/asking/dragging/voiceHold/resizing`（1105）。
- turn 结束：`setRunning(false)` → `if (!pinned && !pointerInside) scheduleCollapse()`（shell.js:918）——但 90% 场景 pinned=true（`showWorkPanel()` 于 turn 开始时 `pinBall()`，shell.js:887-891 → 1165-1172），此分支不触发。
- 球点击（shell.js:3375-3387）：`assignPinned(!pinned); if (pinned) await setExpanded(true)` —— **unpin 分支什么也不做**，面板保持展开。
- 拖球：`startBallDrag` → `setExpanded(false, true)` force（shell.js:1025-1031）——用户「拖动球才消失」的唯一逃生口。
- Escape：仅停语音（shell.js:3887-3890），**没有**「按 Escape 收面板」的实现（1101-1103 注释宣称有，名不副实）。
- 对照：`plugin-orb-quota`（上游 fork）连 blur 转发都没有（grep 无 `on("blur")`），无新借鉴。

### 4.2 根因（复合，两条独立链 + 一个行为断层）

**链 1：blur 盲区——从未获得焦点的窗口不触发 blur。**
Electron `BrowserWindow` 的 `blur` 事件（及 DOM `window.blur`）只在「有焦点→失去」的转移时派发。本插件：`showInactive` 启动（main.js:2582）+ hover 展开不 `focus()`（main.js:305-348 无 focus 调用）→ 用户 hover 展开、不点击面板内容、直接点击其他应用 → 本窗口**从未有焦点** → 无 blur 转移 → `orb:blur` 不发、`window.blur` 不触发 → 不收缩。纯代码级推导；证伪方法（真机，改前）：hover 展开后 CDP `Runtime.evaluate('document.hasFocus()')` 预期 `false`，人工点击其他应用后监听无 `orb:blur` 抵达（renderer 临时 `api.onBlur(()=>console.log('blur'))` 或看 main 日志）。

**链 2：running turn 结束后的挂死。**
发消息 → `setRunning(true)` → `showWorkPanel()` 把面板 pin 住（设计：进度可见）→ 用户切走窗口（此时若曾点击过面板，main blur 到达但被 `pinned` 拦截，shell.js:1115——设计正确）→ turn 结束 `setRunning(false)`（918 行分支因 pinned 不触发；即便触发也撞 1104 的 `if (expanded) return`）→ 用户点球 unpin（3385-3386 无后续收缩）→ 此后**没有任何事件能再收面板**（blur 已发生过、指针可能不在窗口）→ 只能拖球。

**行为断层：unpin 不收缩 + scheduleCollapse 否决 expanded。**
`scheduleCollapse` 的 1104 行把「hover 展开面板指针离开就收」的 hover 语义整个关掉了（注释 1101-1103 自述原因：指针从球到边缘的旅途会误收——但展开态窗口 bounds 已含球+面板，指针在窗口内不会触发 body pointerleave，该担忧针对的是旧版窗口尺寸时序）；unpin 路径（3385-3386）又没有补收缩。三个缺口叠加成「有时不收缩」。

### 4.3 改法

**修 1（unpin 即收，行为语义修正）**——shell.js:3375-3387 球 pointerup：

```js
assignPinned(!pinned)
if (pinned) await setExpanded(true)
else void setExpanded(false, true)   // 新增：unpin = 用户想收（点击球时指针必在球上，面板无操作焦点诉求）
```

> 保守替代（若担心误伤「unpin 转纯 hover 浏览」）：`else if (!document.hasFocus()) void setExpanded(false, true)`。推荐直接收：球点击是显式关闭手势，与 DSH 主 UI 关闭按钮对齐。

**修 2（scheduleCollapse 恢复 hover 语义 + 复核）**——shell.js:1100-1111：

```js
function scheduleCollapse() {
  if (pinned || running || asking() || dragging || voiceHold || resizing) return
  if (collapseTimer !== undefined) clearTimeout(collapseTimer)
  collapseTimer = setTimeout(() => {
    collapseTimer = undefined
    if (pointerInside || pinned || running || asking()) return   // 到点复核
    void setExpanded(false)
  }, COLLAPSE_MS)   // 180ms；真机若出现「划过头闪收」，升 300ms
}
```

即删掉 `if (expanded) return`，加到点复核。指针球→面板穿越在窗口 bounds 内不触发 pointerleave（见 4.2 论证），原担忧场景已不成立。

**修 3（blur 盲区兜底：pointerleave + 延时焦点复核）**——shell.js:3348-3354 pointerleave 处 + 新函数：

```js
document.body.addEventListener('pointerleave', () => {
  pointerInside = false
  dockPointerInside = false
  suppressExpand = false
  if (pointerHeld || dragging) return
  scheduleCollapse()
  queueFocusRecheck()                       // 新增
})

function queueFocusRecheck() {
  if (!expanded || pinned || running || asking() || voiceHold) return
  setTimeout(async () => {
    if (!expanded || pointerInside || pinned) return
    const focused = typeof api.isFocused === 'function' ? await api.isFocused() : document.hasFocus()
    if (!focused) void setExpanded(false)   // 窗口无焦点且指针不在 → 收（覆盖「hover 展开后点别的应用」）
  }, 600)
}
```

配套：preload `isFocused`（见 R4a 第 2 步已加）+ main `ipcMain.handle('orb:is-focused', () => (win && !win.isDestroyed()) ? win.isFocused() : false)`。

覆盖分析：用户点击其他应用前鼠标必先离开本窗口（pointerleave 先行）→ 600ms 后复核时焦点已在别处 → 收。鼠标仍悬停面板时即便键盘切走也不收（「还在看」语义，可接受）。备选方案（全覆盖但更重）：main 侧 `setInterval(800ms)` 当 expanded 时查 `win.isFocused()===false && cursor 不在 bounds` → 发 orb:blur——若 600ms 复核实测有漏网（如触摸屏无 hover），升级此方案。

**修 4（turn 结束补偿）**——shell.js:918（setRunning(false) 尾部）：

```js
if (!pinned && !pointerInside) { scheduleCollapse(); queueFocusRecheck() }
```

turn 结束且未 pin 且指针在外 → 直接收（scheduleCollapse 修 2 后不再被 expanded 否决）。turn 期间 pin 住不收的设计保留（进度可见），用户点球即收（修 1）。

**产品语义待确认（报告明示，不擅自定）**：「发消息后立刻切走，面板要不要跟着收？」现状=pin 住不收（turn 面板）。若用户期望「切走即收」，需在 `collapseOnBlur` 放开 running 拦截（并把球上 GIF 的 running 态显示做好，shell.js:860-874 syncGif 已支持 running 播放）——建议作为后续可选项，本报告按「pin 例外保留」出方案。

### 4.4 验收（CDP + 人眼）

CDP（半自动，焦点类场景需真机人手配合）：

```js
// 修 2 现状复现（修前基线）：hover 展开后派发 pointerleave，200ms 后面板仍开
document.body.dispatchEvent(new PointerEvent('pointerleave'))
await new Promise(r => setTimeout(r, 200))
document.body.classList.contains('expanded') === true    // 修前 true（bug）；修后 false（未 pin 时）
// 修 1：pin 状态点击球（Input.dispatchMouseEvent down+up 于球中心）→ unpin → 面板类 'expanded' 移除
// 修 3 半自动：pointerleave 派发 + （真机已把焦点点到别处）→ 700ms 后 expanded === false
// 语音 hold / asking / resizing 拦截不回归：
//   asking() 时重复上述 → expanded 保持 true
```

人眼确认项（核心）：
- hover 展开（不点任何控件）→ 点击别的应用 → 面板 ~1s 内缩回球（**这是用户主诉场景**）。
- 点击面板输入框打字（有焦点）→ 切走 → 收缩（现有 main blur 通道，确认不回归）。
- 发消息（turn 运行）→ 切走 → 面板保持（pin 语义）→ turn 结束 → 点球 → 立即缩回。
- pin 住的面板切走不收（钉住的语义不回归）；语音录入中（voiceHold）失焦不收。
- 指针从球滑入面板、在面板内来回移动、滑到窗口边缘 chrome 区：不闪收（修 2 回归项）。

### 4.5 风险

- 修 2 放开 expanded 否决后，hover 面板对「指针快速划出窗口」更敏感（180ms 内回来可救：到点复核 pointerInside）——原注释警告场景若真机复现，调 COLLAPSE_MS 至 300。
- 修 1 改变「unpin 后面板继续开着」的旧行为——用户主诉方向即此，但重度 hover 浏览用户需适应（点击球=收）。
- 修 3 的 600ms 复核在 IME/触屏环境（无 pointerleave 前置）覆盖不全 → 备选 main 轮询方案升级。
- `api.isFocused` 为新增 IPC：`fromBall` guard 照抄（防外部页面伪造 invoke）。
- 与 docked 状态交互：docked 时面板已收（dockTab 形态），queueFocusRecheck 的 `!expanded` 守卫天然跳过 ✔。

---

## 5. 综合回归风险与实施顺序

**实施顺序建议**（依赖关系）：
1. R1 第一步（互斥 + z-index）——独立小改，先落先验（遮挡是用户最痛点）。
2. R3 + R1 第二步（grid 重排、按钮放大、`--hdr-h` 联动、删 420 规则）——一次布局改版。
3. R4b（失焦收缩四修）——纯 JS 行为，与布局解耦。
4. R4a（最大化）——新增 IPC/CSS，依赖 R3 腾出的 grid col8 槽位，最后做。

**跨项回归面清单**（验收必跑）：
- `#sidebar`/`#transcript` 布局（`--hdr-h` 联动，floating.css:2653）：模型 pill 并排/换行两态下 sidebar top、transcript 起点、has-sidebar margin（2673-2693）。
- 球停靠角落（expand-down.expand-left/right）topbar 让位 margin（2337-2343）在 8 列新 grid 下仍生效。
- `panel-size.json` 持久值不被 maximize 污染；resize grips（shell.js:686-717 + main.js:2052-2108）正常。
- 字号缩放 0.8–1.4（applyFontScale 全链路）与 R7 语音字号后续需求衔接。
- 语音 hold / asking / running / resizing 各拦截态下失焦不误收（4.4 人眼项）。
- `npm.cmd run check` + `selfcheck`（基线 60/61，唯一失败为锁屏环境闸，任务书 §0）。
- 热重载流程与 `node --check` 纪律按任务书 §0 执行（UTF-8 node 脚本改中文文件）。

**最大单项风险**：R1 布局重排触碰 `--hdr-h`/grid 列/窄屏规则三处联动（sidebar 错位、420 规则打架），建议实现阶段逐项截图存证；R4b 修 2 的 hover 语义恢复需真机验证指针旅途不误收。

# P3-B 只读分析报告：R2 / R5 / R6 / R8（2026-12-09，analyst-b）

> scope：R2 边栏对侧 / R5 球上计费浮层 / R6 会话列表可靠性 / R8 残留圆点。
> 基线版本 0.6.2-p2.6。所有行号以当前 `dist/` 产物为准（`dist/` 是实施阶段的直接改动对象）。
> 本报告只做分析，未改任何产品文件。

## 0. 结论速览

| 需求 | 一句话结论 | 改动面 | 最大风险 |
|---|---|---|---|
| R2 | `#sidebar` 硬编码 `right`，加 `body.sidebar-left/right` 类镜像即可，球侧判定函数已现成 | floating.css + shell.js 三处调用 | 与 bookmark strip 同侧叠加；jump-pill 回位 |
| R5 | 真根因是「hover 入口在 26px 卫星球上且 96×96 球窗装不下 170px popover」——纯渲染层方案会被窗口矩形裁剪，**必须主进程扩窗配合** | shell.js + preload.cjs + main.js | 扩窗与失焦收缩/dock 状态联动 |
| R6 | 三层叠加：宿主侧 `staffCache` 10s TTL 只被本插件 POST 清、渲染层 `onSession` 不触发刷新、`list()` 异常静默降级为空列表 | host/index.js + shell.js | TTL 缩短后 host 侧 list() 调用频率上升 |
| R8 | `#voice-meter-dot` 是上游浮球继承的 ASR 指示灯，从**不按球坐标定位**（锚 composer 顶缘）；任务书裁定移除，删 HTML+CSS 即可，无测试依赖 | floating.html + floating.css | 无实质回归（speech 视觉可并到 bar） |

---

## 1. R2 边栏在球的对侧

### 1.1 现状与锚点

- `dist/helper/assets/floating.css:2648-2668` — `#sidebar { position:absolute; z-index:5; top:calc(var(--pad)+var(--hdr-h)+10px); bottom:calc(var(--composer-height)+10px); right:var(--pad); width:var(--sidebar-w) }`。**水平位置硬编码右侧**，全文件没有左侧变体（grep `#sidebar` 共 28 处，无 left 形态）。
- 尺寸变量（floating.css:1-49 `:root`）：`--pad:16px`（:14）、`--hdr-h:62px`（:18）、`--sidebar-w:clamp(150px,36vw,240px)`（:24）、`--chrome:12px`（:9）、`--composer-height:var(--ball)=72px`（:4-5）。
- 配套让位规则（全部假设 sidebar 在右）：
  - `floating.css:2673-2675` `body.has-sidebar #transcript { margin-right: calc(var(--sidebar-w)+12px) }`；
  - `floating.css:2679-2684` `body.has-sidebar #selection-chip, #lasso-chip { left:var(--pad); right:calc(var(--sidebar-w)+12px+var(--pad)) }`；
  - `floating.css:2689-2693` `body.has-sidebar #status, #agent-strip, #question { margin-right: calc(var(--sidebar-w)+12px) }`；
  - `floating.css:546-548` `body.has-sidebar.has-jump-pill #transcript-jump { right: calc(var(--sidebar-w)+24px) !important }`（基础位 `floating.css:537-540` `right:12px !important`）。
- 类的维护：`dist/helper/assets/shell.js:2651-2677` `setSidebarTab(tab)` 只 toggle `has-sidebar`（`document.body.classList.toggle('has-sidebar', tab !== null)`），无左右类。
- **球侧判定已现成**：`shell.js:3514-3518` `ballSideEdge()` — `expand-left||docked-right → 'right'；expand-right||docked-left → 'left'；否则 undefined`。方向类由 `applyDirection(state)`（shell.js:921-936，toggle `expand-left/right/up/down`）与 `applyDocked(side)`（shell.js:944-966）维护；状态源自主进程 `orb:expand-state` 推送（main.js:2791 等），展开方向计算在 main.js:176-181（球在屏幕右半 → `horizontal:'left'`，面板向左展开=球贴右缘）。
- 现有行为一句话：面板展开时球永远在窗口一角（floating.css:1036-1073，`expand-left`→球靠 `right:var(--chrome)`），sidebar 永远在右缘——球贴右缘时（expand-left，即球在**右**）sidebar 与球同侧、把球正在覆盖的 conversation 列进一步压窄；球在左时（expand-right）sidebar 在球对侧，反而合理。R2 要的就是把后者变成恒定行为。

### 1.2 根因

`#sidebar` 及全部让位规则写死 `right`；body 类只有 `has-sidebar` 一个开关，没有左右语义。方向信息（expand-left/right、docked-left/right）body 上已经有，只是没人把它接到 sidebar 几何上。

### 1.3 精确改法

**CSS（floating.css 末尾追加一段）**：

```css
/* ---- R2: the side pane mirrors the ball (ball right -> pane left). ---- */
body.sidebar-left #sidebar {
  right: auto;
  left: calc(var(--pad) + var(--strip-w));
}
body.has-sidebar.sidebar-left #transcript {
  margin-right: 0;
  margin-left: calc(var(--sidebar-w) + 12px);
}
body.has-sidebar.sidebar-left #selection-chip,
body.has-sidebar.sidebar-left #lasso-chip {
  left: calc(var(--sidebar-w) + 12px + var(--pad));
  right: var(--pad);
}
body.has-sidebar.sidebar-left #status,
body.has-sidebar.sidebar-left #agent-strip,
body.has-sidebar.sidebar-left #question {
  margin-right: 0;
  margin-left: calc(var(--sidebar-w) + 12px);
}
/* jump pill 锚的是 #panel（不是 #transcript）：左置边栏时它回到 panel 右缘基础位 */
body.has-sidebar.has-jump-pill.sidebar-left #transcript-jump {
  right: 12px !important;
}
```

**JS（shell.js）**：新增一个同步函数，插在 `ballSideEdge()`（3514-3518）之后：

```js
// R2: the side pane sits on the side away from the ball. Recomputed whenever the
// expansion direction or dock side changes, and when the pane opens.
function syncSidebarSide() {
  const side = ballSideEdge()
  document.body.classList.toggle('sidebar-left', side === 'left')
  document.body.classList.toggle('sidebar-right', side === 'right')
}
```

调用点三处：
1. `setSidebarTab()`（shell.js:2651-2677）内 toggle `has-sidebar` 之后加 `syncSidebarSide()`；
2. `applyDirection()`（shell.js:921-936）末尾（rAF 调 `syncLassoSatellitePosition` 前后均可）加 `syncSidebarSide()`；
3. `applyDocked()`（shell.js:944-966）加 `syncSidebarSide()`。

**注意点（transcript 内边距 / 菜单遮挡）**：
- `#transcript` 是 static flex 子项（floating.css:80-84 无 position，父级 `#panel` flex column，floating.css:91-98 `padding:var(--pad) var(--pad) calc(var(--composer-height)+10px)`），现状用 `margin-right` 让位——镜像成 `margin-left` 后 transcript 自身滚动条仍在列内，语义不变。
- `#transcript-jump` 是 absolute，包含块是 **#panel**（transcript 无 position）——所以 sidebar-right 版本的 `right:calc(--sidebar-w)+24px` 实际是相对 panel 右缘避让；sidebar-left 时按上面规则回到 `12px` 基础位（jump pill 归属 conversation 列尾部，正确）。
- **与 bookmark strip 的叠加**：`--strip-w`（floating.css:37，默认 0，有书签时 208）占据 panel 的**球对侧**边缘（floating.css:137-145 `body.has-strip.strip-left #panel { left:var(--panel-left) }`）。球在右（expand-left）时 strip 在左侧，sidebar-left 也锚左侧——所以上面 `#sidebar` 规则用了 `left:calc(var(--pad)+var(--strip-w))` 防御性避让；transcript 的 `margin-left` 同理建议在实现时复核是否需要 `+ var(--strip-w)`（现状右侧版 2673-2675 未加 strip 项，说明 strip 展开时 sidebar/strip 目前可能已经重叠——这是**现状遗留**，真机确认后在两对称规则里统一处理，不属本需求新增回归）。
- 菜单遮挡：sidebar 本体 z-index:5（floating.css:2650）；permission/model 下拉的遮挡问题归 R1（analyst-a，改 fixed 定位），与 sidebar 换边正交。sidebar 内部（tabs/history-list）是普通文档流（floating.css:2759+ / 2795-2814 `position:static`），镜像不产生新的裁剪点。
- 搜索框/组头按钮（`#session-search`、`.staff-group-title` 的 caret/`+`）都是 flex 行内元素，不依赖窗口左右缘，无需镜像。

### 1.4 验收（CDP + 人眼）

CDP（127.0.0.1:9223 的 floating.html page，先 `Emulation.setDeviceMetricsOverride` 436×728）：
1. 展开面板（`window.dshOrb.setExpanded(true)`）→ 模拟球在右：`document.body.classList.add('expand-left')` 后调 `document.querySelector('#topbar > #history').click()`，断言：
   - `document.querySelector('#sidebar').getBoundingClientRect().right < 220`（面板左半，窗口宽 436）；
   - `getComputedStyle(document.querySelector('#transcript')).marginLeft !== '0px'` 且 `marginRight === '0px'`；
   - `document.body.classList.contains('sidebar-left') === true`。
2. 对称：`expand-right` 下 `sidebar-right` 类存在、sidebar `left > 300`。
3. 侧栏开时拖球换边（或直接 toggle expand-left↔expand-right 再调 `syncSidebarSide()`）：sidebar 跟随换边，transcript 文字不被覆盖（`#transcript` rect 与 `#sidebar` rect 相交面积 === 0）。

人眼项：球左（expand-right）时侧栏在右、球右（expand-left）时侧栏在左；窄窗（~420px 宽）下 transcript 与 sidebar 不重叠、`process-label` 两行截断仍生效；有书签条时 sidebar 不压书签。

### 1.5 回归风险

- 现状「球右+sidebar 右」用户已习惯：换边后首周体感变化（产品预期内）。
- `has-jump-pill` 组合：left 版漏写 `right:12px` 回位的话，jump pill 会躲在 sidebar 后面（验收断言 3 可捕获）。
- strip 同侧叠加（见 1.3 注意点）：实现时需真机开一组书签复核。
- `renderAgentStrip()`（shell.js，`#agent-strip` 是 panel 对侧竖条，floating.css:147+）也用对侧几何——它已经天然在球对侧，sidebar-left 与 agent-strip 同缘但一个是 panel 内、一个是窗口级，需真机确认不视觉打架。

---

## 2. R5 球上直接 hover 出计费浮层

### 2.1 现状与锚点

- **hover 入口唯一挂在卫星球上**：`dist/helper/assets/shell.js:4118-4135` — `lassoBall.addEventListener('mouseenter', …)` → `quotaPopoverOpen=true; renderQuotaPopover()`；`mouseleave` 用 `relatedTarget` 判断是否进 popover，popover 自身对称处理。popover 点击头走 `api.openMain()`（shell.js:4136-4142）。
- 渲染与定位：`shell.js:3611-3619` `renderQuotaPopover()`（`show = quotaPopoverOpen && quotaRows.length>0 && !lassoPressing && !lassoActive`）；`shell.js:3622-3632` `positionQuotaPopover()` **锚 `lassoBall.getBoundingClientRect()`**，居中置于卫星球上方 6px、放不下翻下方，最后 clamp 在 `[2, innerWidth-width-2]`（offsetWidth/offsetHeight 兜底 170/80）。
- popover 样式：`floating.css:1523-1536` `#quota-popover { position:absolute; min-width:170px; max-width:250px; … }`；行样式 1548-1600。
- **主球（#ball）完全没有 hover 处理**：`shell.js:3375-3389` 只有 pointerdown/move/up（拖动、点击 pin、点击展开 `setExpanded(true)`），无 mouseenter 路径。
- 数据是现成的、常驻渲染层：`quotaRows`（shell.js:473 全局），由 `api.onQuotaRows`（shell.js:4038-4045，事件 `orb:lasso-quota`，preload.cjs:194-195）维护；主进程 `main.js:2757-2760` 收到 host 的 `lasso-quota` record 即 `sendQuotaRows()`（main.js:2905-2908），页面冷启动也随 readChrome 带一份（main.js:2931-2944）。
- **窗口几何约束（关键）**：球收起时窗口只有 96×96（72px 球 + 两侧 12px chrome，collapsedWindowBounds 按 `ball.x-12` 摆窗，main.js:86-89 附近）；展开大窗由 `setExpanded(true)`（shell.js:1052-1076，**先 `await api.setExpanded(true)` 等主进程 resize 完成再置 body 类**）触发。
- 卫星球本身：floating.css:1077-1097 `#lasso-ball`（26×26，绝对定位 `right:calc(var(--chrome)+2px); bottom:calc(var(--pad)+18px)`，是 `#panel` 的**兄弟**，HTML floating.html:163），收起态可见但只有 26px 命中区；`body.docked/lassoing` 时隐藏（floating.css:1182-1187）。
- 面板内卡片：`#quota-card`（floating.css:1604-1614，transcript 顶部让位 1624-1626）——用户现在「展开面板 → hover 计费区」看到的就是它和卫星球 popover。
- 上游参考：`plugin-orb-quota/packages/helper/assets/shell.js:3580-3600` 的 hover 实现与 fork 逐字同源（上游 3101-3130 render/position 同款）——上游同样只做卫星球 hover，没有主球 hover 先例。

### 2.2 根因

两层：
1. **交互入口**：quota hover 只绑在 26px 卫星球上，主球（用户鼠标真正的落点）没有入口；想看计费必须先把大窗展开（点球或写消息），再移到面板区域。
2. **几何硬约束（设计基线没覆盖的坑）**：任务书 §3 基线「ball mouseenter → 用现有配额数据渲染 → 定位在球旁」在收起态会被 **BrowserWindow 矩形裁剪**——96×96 的窗口装不下 min-width 170px 的 popover，超出窗口边界的内容 OS 直接不渲染。`positionQuotaPopover` 的 clamp（3622-3632）会把 popover 压在窗口内残缺显示。**纯渲染层改法在球态不成立，必须主进程配合改窗口尺寸。**

### 2.3 精确改法（两步，渲染层 + 主进程）

**Step 1（渲染层，shell.js）**：给主球加 hover 打开路径，复用现有渲染与数据。

```js
// 挂在现有 quota hover 块（shell.js:4118 附近）旁边：
ball.addEventListener('mouseenter', () => {
  if (docked !== undefined) return          // 贴边 tab 态不 peek
  quotaBallHover = true
  void api.quotaPeek(true)                  // Step 2：先让主进程扩窗
  quotaPopoverOpen = true
  renderQuotaPopover()
})
ball.addEventListener('mouseleave', (event) => {
  const into = event.relatedTarget
  if (into !== null && quotaPopover !== null && quotaPopover.contains(into)) return
  quotaBallHover = false
  void api.quotaPeek(false)
  quotaPopoverOpen = false
  renderQuotaPopover()
})
```

`positionQuotaPopover()`（3622-3632）加锚参数：`positionQuotaPopover(anchorRect)`，默认仍取 `lassoBall` rect；球路径传 `ball.getBoundingClientRect()`（球态窗口 96×96 时 rect 即整个可视区，扩窗后按新 innerWidth 重算——`api.quotaPeek(true)` 的返回值/resolved 后再 render 一次即可，可复用 `onQuotaRows` 已有的重渲染钩子模式）。

**Step 2（主进程，preload.cjs + main.js）**：peek 态窗口尺寸。

```js
// preload.cjs（exposeInMainWorld('dshOrb') 对象内追加）：
quotaPeek(open) {
  return ipcRenderer.invoke('orb:quota-peek', open === true)
}

// main.js（ipcMain 区，参考 2236 orb:staff-state 的写法）：
ipcMain.handle("orb:quota-peek", (event, open) => {
  if (!fromBall(event)) return null;
  return applyQuotaPeek(open === true);   // 新函数：
});
// applyQuotaPeek(true)：仅在 !expanded && !docked 时，把窗口从 96x96 扩为
//   球不动 + 向球上方/对侧加 ~(max(180, rows*18+40) x 100) 的 peek 区
//   （win.setBounds，保留球原点；记录 peeking=true，发 orb:expand-state 供渲染层定位）；
// applyQuotaPeek(false)：peeking && 仍 !expanded 时收回 96x96。
```

**备选方案 C（工程量更大、长期正确形态）**：独立 overlay 窗口。上游 `plugin-orb-quota/packages/helper/src/overlays.ts`（observation-frame / selection-toolbar / lasso-confirm 都是无边框独立小窗，fork 的 main.js:2780-2782 `overlays?.chromeWindows()` 已保留该框架）——新增 quota-popover overlay 跟随球显示，球窗不用 resize，无 enter/leave 抖动。P3 若工期紧，先落 Step 1+2；方案 C 立为 P4 候选。

### 2.4 验收（CDP + 人眼）

CDP（注意：球态 hover 依赖真窗口尺寸，CDP 的 DeviceMetricsOverride 只改视口不改 BrowserWindow bounds——**球态用例必须在真机扩窗生效后跑**）：
1. 收起球态：`Input.dispatchMouseEvent` mousemove 到球中心 → 600ms 后断言 `document.querySelector('#quota-popover').hidden === false` 且 `document.querySelectorAll('#quota-popover-rows .quota-row').length > 0`；
2. 移出（mousemove 到 (5,5)）→ 400ms 后 `hidden === true`，窗口回收（人眼/主进程日志确认 peeking=false）；
3. 展开态：popover 仍从卫星球 hover 打开（回归现有 4118-4135 路径不被破坏）；
4. `quotaRows` 为空（missing-key 全部）时球 hover 不弹（`show` 条件已有 `quotaRows.length>0`，3613）。

人眼项：popover 在球旁完整可见（不被窗口边缘切掉一角）；hover→移到 popover 上不闪灭（relatedTarget 链）；peek 扩窗无肉眼可见的球跳动。

### 2.5 回归风险

- **扩窗与失焦收缩联动**（R4 同期改动）：peek 态窗口变大但 `expanded=false`，失焦收缩逻辑（onBlur→collapse）若按窗口尺寸判断会误判——实现时 peek 态要在失焦处理里先回收 peek 再走原逻辑。
- enter/leave 抖动：`setBounds` 后鼠标相对窗口坐标变化会重放 mousemove/mouseleave，需要 150-300ms 去抖（现有 `quotaPopoverOpen` 布尔 + relatedTarget 判断提供了基础，建议 peek 收回延迟 300ms）。
- docked 态（贴边 tab）不 peek（改法里已 guard）；与拖球手势（pointerdown 在球上）互斥——按住球拖动时 `lassoPressing` 类似条件应纳入 `show` 判断（现有 3613 的 `!lassoPressing` 只覆盖卫星球手势，球拖动是另一组变量，实现时补 `dragging` guard）。
- 主进程新增 IPC 面：`orb:quota-peek` 需过 `fromBall(event)` 校验（写法已含）。

---

## 3. R6 会话列表可靠性

### 3.1 现状与锚点（全链路）

**渲染层（shell.js）**：
- 入口：`setSidebarTab(tab)`（shell.js:2651-2677）打开 history/staff tab 时 `renderStaffSessions()` + `loadStaff()`；关闭时 `staffState=undefined`。body 类 `has-sidebar`。
- `loadStaff()`（shell.js:2693-2720）：`await api.requestStaff()`（无 shell 层缓存），成功且 `sidebarTab!==null` 才赋值渲染；catch 时 `staffErrorText` 赋值并渲染错误行——**渲染层不吞异常**。
- `renderStaffSessions()`（shell.js:2738-2831）：对 `staffState/groups/sessions` 的 null/类型防御完整（2765-2766 空组跳过、错误文案优先、`undefined` 显示「…」）；未见会中断渲染的裸字段访问。
- `renderHistory()`（shell.js:2441-2445）：**死代码**——`if (sessionListBody !== null) return`，新 HTML（floating.html:96-100 有 `#session-list-body`）下永远提前返回；旧 Computer Use 历史通道 `api.onHistory`（shell.js:3945-3948）喂的 `historyItems` 也只喂这个死渲染器。
- 新建入口两条：
  - **顶栏 `+`（#new-conversation）**：shell.js:3897-3907 → `api.newSession()`（preload.cjs:65-67，单向 IPC `orb:new`）→ main.js:2426-2429 `write({type:'new'})` → host/index.js:39961-39964 `this.run('new', () => this.newSession())` —— **在宿主当前 workspace 直接建会话，完全绕过本插件的 staff 快照链**。
  - **侧栏组头 `+`（createStaffSession）**：shell.js:2889-2931 → `api.newSessionInWorkspace(workspaceId)`（preload.cjs:68-70，invoke `orb:new-in-workspace`）→ main.js:2244 起 → POST `/.dsh-orb/staff/session` → host/index.js:3309-3328 `sessionController.create({workspaceId, agentPreset:'chief'})`，成功后 **staffCache=null**（3324）并回 `{type:'open', sessionId}` 让球直接切进新会话（main.js:2372-2391）。渲染层成功后**乐观插入**（2899-2923）：往匹配 `group.workspaceId` 的组 unshift 一行 `{sessionId, title:'', status:'', updatedAt:Date.now()}`、`hiddenCount+=1`、重新渲染；**没有再触发 loadStaff**（注释自述「先显示、下次打开侧栏时对账」）；没 patch 到组时才 `void loadStaff()`。**兜底组（workspaceId=null，key=''）直接 showHint 拒绝新建**（2898）。
- **刷新触发点**：`api.onSession((id)=>{ sessionId = … })`（shell.js:3944）**只更新当前会话变量**；`api.onHistory`（3945-3948）喂死通道；`composeSend`（3752/1243）发送后无任何 staff 刷新；侧栏开着时新会话建立、发消息、标题更新，渲染层**无从得知**。

**主进程（main.js）**：
- `orb:staff-state`（2236-2244）→ `fetchStaffState()`（2342-2356）：GET `/.dsh-orb/staff/state`，45s 超时；启动预热 `prewarmStaffState`（2362-2371，失败静默重试 3 次）；响应上限 2MB（2269 `MAX_STAFF_RESPONSE_BYTES`）。

**宿主（host/index.js）**：
- 快照缓存：`STAFF_CACHE_MS = 1e4`（3189，**10 秒 TTL**）；`collectStaffStateCached`（3190-3200）——**唯一清缓存点是本插件 POST /staff/session 成功（3324 `staffCache=null`）**，注释 3184-3187 自述「instant without hiding sessions created elsewhere for long」。
- `collectStaffState`（3167-3182）：`listSessionRows` + `listWorkspaceRows` + 项目册并行；**`rows.filter(row => row.origin !== 'subagent')`**（3173-3176）过滤子代理会话；兜底组（workspaceId===null）**截断 30 条 + hiddenCount**（3177-3180），具名 workspace 组不截断。
- `listSessionRows`（3122-3134）：`ctx.sessionController.list({})` + `AbortSignal.timeout(15e3)`（`LIST_TIMEOUT_MS=15e3`，3078）；**catch 返回 `[]` 并 console.error——异常静默降级为空列表**。
- `listWorkspaceRows`（3089-3119）：`ctx.get('workspaceRegistry')`，15s 超时，失败 resolve `[]`。
- `summarizeSessionRow`（2901-2921）：无 `sessionId` 的行丢弃；`status = running ? 'running' : agentAvailable ? 'idle' : 'not-live'`；title 取 `projections.values.title`（无则空）。
- `groupSessionsByWorkspace`（2935-2964）：**会话必须被某 workspace row 的 `sessionIds` 列表 claim 才进具名组；未被 claim 的全部落 `workspaceId:null` 兜底组**（`rest.length>0 || groups.length===0` 才建兜底组）；同一会话只被第一个 workspace claim（2946）。
- 排序 `byActivity`（3021-3025）：STATUS_RANK 优先、`updatedAt` 降序（`?? 0` 兜底）。

### 3.2 根因（任务书点名的四问 + 实锤）

1. **`renderHistory` 是否吞异常**：不吞——它是死代码（2441-2445 提前 return）。真实渲染器 `renderStaffSessions` 防御完整。**这条不是根因**。
2. **10s TTL 缓存与乐观插入竞态**：实锤，且是「宿主侧新建会话不显示」的主根因——`staffCache` 只有 POST `/staff/session`（侧栏组头 +）才清；**顶栏 +（`orb:new` → host `newSession()`，39961-39964）和宿主主窗体里建的会话都不清缓存**，10 秒内侧栏 GET 到的是旧快照。
3. **新会话在快照里的可见条件**：三个过滤都可能让用户「看不见」：
   - `origin==='subagent'` 被滤掉（3173-3176）——用户若在宿主里 spawn 过子代理，这些会话**永远不显示**（设计如此，但用户不知道）；
   - workspace claim 依赖 `workspaceRegistry` 的 `sessionIds` 更新——宿主侧新建的会话若 registry 尚未把它挂进当前 workspace 的列表，就落进**兜底组「未命名工作区」**（workspaceId:null），用户在具名工作区组里找不到，体感「不显示」；
   - 兜底组只留 30 条、按 updatedAt 排序（3177-3180 + 3021-3025）：**新建但还没发消息的会话 updatedAt 可能取不到（?? 0）排在兜底组末尾被截断**——与「新建会话发消息后不显示」的字面描述吻合（发消息后才有 updatedAt，但 10s TTL 又让快照滞后）。
4. **发送消息后是否有刷新触发点**：**没有**。`onSession` 只更新变量（3944），`loadStaff` 只在 tab 切换时调（2651-2677）。侧栏开着时无论新建、发消息、标题生成，都不刷新。

**「其他情况也不显示」的第二根因**：`listSessionRows` 异常/15s 超时静默返回 `[]`（3122-3134）→ 快照是「合法的空 groups」→ 渲染层显示空白列表而非错误行。用户看到的就是「列表没有东西」，与「新建会话不显示」叠加后无法自愈（下次成功请求要等用户再切 tab）。

### 3.3 最可能失败路径（用户场景复现）

「在会话里新建会话并发消息后不显示」：
1. 用户打开侧栏（history tab）→ `loadStaff` 拿到快照 A（此刻起 host 侧 `staffCache` 10s 有效）；
2. 用户点**顶栏 `+`**（3897-3907）→ `orb:new` → host `newSession()` 在宿主当前 workspace 建会话 S1 —— **不经过 POST /staff/session，staffCache 不清**；
3. 用户立刻发消息 → 球侧 `onSession(S1)` 只更新变量（3944）→ **无刷新**；
4. 用户看侧栏：显示的还是快照 A（无 S1）→ 「不显示」；
5. 10 秒后用户切换 tab / 关开侧栏 → `loadStaff` 重取：此时 `sessionController.list()` 已含 S1，但若 `workspaceRegistry` 的 sessionIds 还没挂上 S1 → S1 落兜底组（且可能被 30 条截断）→ 用户在原工作区组里仍然看不到 → 偶发性（「有时能看到」来自 registry 更新完成后的下一次拉取）。

复现步骤（真机）：
1. 打开球面板 → 点 `#topbar > #history` 开侧栏（确认能看到当前组）；
2. 点顶栏 `+` 新建 → 3 秒内发一条消息；
3. 侧栏仍开着的 10 秒内观察：列表无新会话行；
4. CDP 断言（127.0.0.1:9223）：`await window.dshOrb.requestStaff()` 连续两次间隔 11 秒，比较 `generatedAt` 与组内容——第一次命中 10s 缓存（与页面所见一致、无新会话），第二次才带新会话；
5. 侧栏开状态下 `Runtime.evaluate` 直接再点一次 `#sidebar-tab-history`（触发 loadStaff）→ 新会话出现在兜底组或原组（取决于 registry 是否已 claim）。

### 3.4 精确改法（三层，按优先级）

**A. 渲染层补刷新触发（shell.js，最小改动）**：
```js
// shell.js:3944 现状：api.onSession((id) => { sessionId = typeof id === 'string' ? id : '' })
// 改为（onSession 是宿主切到新会话时必发的事件，顶栏 + 与侧栏 + 建成后都会到）：
api.onSession((id) => {
  sessionId = typeof id === 'string' ? id : ''
  if (sidebarTab !== null) debounceLoadStaff()      // 800ms 去抖（连发消息不连刷）
})
// debounceLoadStaff：clearTimeout(staffRefreshTimer) + setTimeout(() => void loadStaff(), 800)
```
另两处：
- `createStaffSession`（2889-2931）成功分支的乐观插入后补一次对账：`setTimeout(() => { void loadStaff() }, 1500)`（拿真 title/status 覆盖空标题假行）；
- （可选）`composeSend` 后若 `sidebarTab !== null` 也走 `debounceLoadStaff()`——覆盖「已有会话发首条消息后标题从空变有」的可见性。

**B. 宿主侧缩短陈旧窗口（host/index.js，一行 + 可选一处）**：
- `STAFF_CACHE_MS = 1e3`（3189）：`sessionController.list()` 是本机调用，正常毫秒级，15s 超时只是防挂死兜底；10s 的「保护」没有收益，只有陈旧害处。**降为 1-2s 后，「宿主侧新建」最迟 1-2 秒可见**（配合 A 的 onSession 触发，闭环）。
- （更正确但需探事件面）在 host 侧 `newSession()`（39961-39964 调用的 `this.newSession`）成功后加 `staffCache = null`——host 是 bundle 后单文件（任务书允许改 dist/host/index.js，改后 `node --check`）。若该方法内在 sessionController.create 成功点不好定位，就只做 TTL 缩短。

**C. 空列表 ≠ 错误（host/index.js 3122-3134 + shell.js 渲染）**：
- `listSessionRows` catch 时不要返回 `[]` 就完事：把错误消息透传（例如返回 `{ rows: [], error: messageOf(error) }`），`collectStaffState` 把它放进 `assembleStaffState` 的 `sessionsError` 字段（3059-3070 加一列）；
- `renderStaffSessions`（2738+）在 `staffState.sessionsError` 非空时显示错误行（复用现有 `staffErrorText` 的错误行渲染，2751 附近样式已存在）——「列表空白」从此变成可诊断的错误提示，杜绝第二根因的静默。

**不建议做**：把兜底组截断 30 改大/去掉（30 条是渲染预算）；把 subagent 会话放进列表（设计决策，超 scope）。

### 3.5 验收（CDP + 人眼）

CDP（127.0.0.1:9223，floating.html page）：
1. TTL：`const a = await window.dshOrb.requestStaff(); await new Promise(r=>setTimeout(r,1100)); const b = await window.dshOrb.requestStaff();` 断言 `b.generatedAt > a.generatedAt`（TTL ≤1s 生效；当前基线是 10s，10s 版此断言在间隔 11s 才通过）；
2. 新建可见性（A+B 生效后）：侧栏开 → 点 `document.querySelector('#new-conversation')` → 3s 内断言 `document.querySelectorAll('#session-list-body .staff-row').length` 较点前 +1（onSession 触发 + TTL 短，宿主 list 已含新会话）；
3. 错误可见性（C 生效后）：人为断 host（杀 electron 后 CDP 不可用，用 mock 不可行）——**人眼项**：停用插件再启用瞬间开侧栏，列表显示错误行而非空白；
4. 乐观插入：侧栏组头 `+` 新建 → 立刻有一行（title 空）→ 1.5-2s 后该行 title 变为真实标题（loadStaff 对账）。

人眼项：宿主主窗体里新建会话 → 2s 内球侧栏出现；发送消息后列表行状态从 not-live → idle/running 变化可见；侧栏打开状态下完成「新建→发消息→看到新行」全流程不切换 tab。

### 3.6 回归风险

- TTL 10s→1s：host 侧 `list()+workspaceRegistry+项目册` 每次侧栏打开/事件触发都会真算一次（现状 10s 内是缓存命中）。这些是进程内读，无网络面；唯一外呼是项目册文件读——频率从「每 10s 一次」到「每事件一次」，量级可忽略。
- `onSession` 触发 loadStaff：`sidebarTab!==null` guard 已限定仅在侧栏开着时刷；800ms 去抖防连发；45s 请求超时期间重复调用的并发（loadStaff 无 in-flight 锁）——现状 tab 快速切换已存在同样并发，建议顺手在 loadStaff 加 in-flight 复用（返回同一 promise）。
- 乐观插入 + 1.5s 对账：若用户在对账前点了那行（openSession 空标题行）——现状已允许（sessionId 是真的），无新风险。
- host/index.js 改动是 bundle 产物：改后必须 `node --check dist/host/index.js`（任务书纪律）；升版本打包流程需重新过（实现阶段注意）。

---

## 4. R8 残留圆点（语音录入圆点偶发在窗体左上部）

### 4.1 现状与锚点

- HTML：`floating.html:153` `<div id="voice-meter" aria-hidden="true"><span id="voice-meter-bar"></span><span id="voice-meter-dot"></span></div>`，位于 `#composer`（form，144-155）内 voice-button 与 prompt 之间。
- CSS（floating.css）：
  - `#voice-meter`（655-672）：`position:absolute; top:1px; left:20px; right:20px; height:7px; opacity:0`；`.active{opacity:1}`；`::before`（674-682）2px 轨道；
  - `#voice-meter-bar`（684-696）：宽高随 `--voice-level`；
  - **`#voice-meter-dot`（701-711）**：`position:absolute; top:50%; width:5px; height:5px; border-radius:999px; background:rgba(126,190,255,.35)`；**713-715** `body.expand-left #voice-meter-dot { left:-7px }`；**717-719** `body.expand-right { right:-7px }`（712 行注释「Away from the ball」——球贴哪侧，dot 放 meter 的**另一端**）；**721-723** `.speech` 时变 `#8ec5ff` 加光晕（ASR 灯语义，代码注释 shell.js:1180-1182）；
  - 738-740 `body.running #voice-meter { visibility:visible }`（穿透 running 态 composer 的隐藏）。
- 定位链（回答任务书 §3 的问题「是否仍按球坐标定位」）：**dot 从不直接按球坐标定位**。它是 `#voice-meter` 内 absolute（top:50% + left/right:-7px 两端择一）；meter 又相对 `#composer`（floating.css:631-640 `position:absolute; bottom:0; left:16px; right:16px; height:72px`）——即**dot 永远锚在窗口底部 composer 顶缘**，`expand-left/right` 类只是间接借用「球在面板哪侧」的语义选择 dot 放 meter 哪一端。
- 驱动：`renderVoiceMeter()`（shell.js:1184-1192）`active = (voiceMode==='command'||'interject') && expanded && !asking()`；`speech` 类 1189；数据来自 `api.onVoiceMode/onVoiceLevel/onVoiceSpeech`（3977-3993）；`applyVoiceHold`（1225-1234）右 Ctrl 按住时 `body.voice-hold` + `void setExpanded(true)`（fire-and-forget，但 setExpanded 内部 1062-1068 **先 await 主进程扩窗完成才加 body.expanded**，常态下无「小窗+已展开」竞态）。
- 上游证据：`plugin-orb-quota/packages/helper/tests/shell-render.test.ts:246-251` 断言同款 dot HTML/CSS——该元素是**上游浮球原样继承物**；fork 仓内**没有任何测试/代码引用它**（grep `voice-meter-dot` 全仓仅任务书 1 处命中）。

### 4.2 根因（诚实版：静态推演 + 最佳假设）

静态推演：展开大窗下 dot 的可见路径全部锚 composer 顶缘（窗口底部 y≈644/728），**代码里不存在「展开态左上」的稳定路径**。「偶发在窗体左上部」的最佳假设（按可信度排序）：
1. **「小窗 + expanded 类」瞬时竞态**：`setExpanded` 先 await 再加类的顺序（1062-1068）排除了常态，但页面重载/热重载（改 CSS、切语言）期间 `body` 类丢失后由 `onExpandState` 补发（shell.js:3955-3957），事件与 voiceMode 事件交错的瞬时窗口里，96×96 球窗 + `expanded` 类成立时，`#panel`（inset:12 → 72×72）以 `opacity:1 scale(1)` 画满小窗，meter 在 composer 顶 y≈13、dot 在 meter 左端外 7px（expand-left）x≈25——**视觉上就是球窗左上部一枚 5px 蓝点**，且大部分 panel 内容被 72px 球 GIF 压在下面只露出这个点。
2. 上游遗留视觉（用户在**原浮球插件**上的观察记忆），fork 继承了同一元素。
3. expand 类缺失时 dot 的 left/right 均为 auto → 静态位置落在 flex 行 bar（width:100%）之后溢出 meter 右端——一个退化形态，方向不符但同类。

**证伪/复现方法（给实现阶段）**：CDP `Emulation.setDeviceMetricsOverride 96×96` → `Runtime.evaluate`: `document.body.classList.add('expanded','expand-left'); document.querySelector('#voice-meter').classList.add('active')` → `Page.captureScreenshot`——若截图左上部出现蓝点即证实假设 1 的几何；再用 `window.dshOrb.setExpanded(true)`（真扩窗）对照。

### 4.3 精确改法（任务书 §1 R8 裁定：移除）

- **floating.html:153**：删 `<span id="voice-meter-dot"></span>`（meter 与 bar 保留——电平条本身是有效的录音反馈）。
- **floating.css**：删 701-724 段（`#voice-meter-dot` 基础规则 701-711、`body.expand-left` 713-715、`body.expand-right` 717-719、`.speech` 721-723 共四条规则；顺带删 712 行注释）。
- **shell.js**：无需改——`renderVoiceMeter`（1184-1192）只操作 meter 的 `active/speech` 类与 `--voice-level`，不触碰 dot。`.speech` 类删除规则后变成无视觉效果的无害类，可保留（未来若要 ASR 灯可并到 bar：`#voice-meter.speech #voice-meter-bar { box-shadow: 0 0 7px rgba(126,190,255,.55) }`——bar 684-696 本就常亮该色，等价无操作，故不强制）。
- 备选（若 lead 改裁「只藏不删」，任务书 §3 基线口径）：`body.expanded #voice-meter-dot { display:none }` 一条规则即可——但 §1 用户语义是「移除」，首选删除。

### 4.4 验收（CDP + 人眼）

CDP：
1. `document.querySelector('#voice-meter-dot') === null`（元素不存在）；
2. `document.styleSheets` 无 `#voice-meter-dot` 选择器（或 `getComputedStyle` 不可查——元素已删即够）；
3. 回归：录音态（`voiceMode='command'` + expanded）下 `document.querySelector('#voice-meter').classList.contains('active')` 且 bar 宽度随 `--voice-level` 变化（meter 功能未损）。

人眼项：右 Ctrl 按住说话——输入框顶部电平条照常显示，无圆点；小窗/大窗切换瞬间左上部无蓝点闪现。

### 4.5 回归风险

无实质回归：fork 仓无任何测试或代码引用 dot（grep 仅任务书 1 处）；上游 orb-quota 仓库不受影响（任务书 §0 明令不动）。唯一损失是「ASR 正在识别」的灯效（dim→lit），改法已说明可无损并入 bar。

---

## 5. 交叉影响与实施顺序建议

- **R2 与 R5 共用窗口几何**：R5 的 peek 扩窗发生在收起态（96×96），R2 只影响展开态布局——互不冲突；但两者都改 `main.js`/`preload.cjs` 的 IPC 面，实施时先 R2（纯渲染层）后 R5（主进程），分别真机验收。
- **R5 与 R4（analyst-a 的失焦收缩修复）强耦合**：peek 态必须纳入失焦收缩的分支（见 2.5），建议 R5 实施时与 R4 的改动同一批次联测。
- **R6 的 host/index.js 改动（TTL/错误透传）是 bundle 产物**：每次改后 `node --check dist/host/index.js`；且与「最终统一升 0.7.0-p3.0 + bundle-v2 同步」的交付纪律挂钩。
- **R8 独立可先行**：两文件小删，零依赖，可作为 P3 实施的首个热身项顺带回归语音链路。
- 建议顺序：R8 → R2 → R6（A→B→C）→ R5（最后，涉及主进程窗口状态机）。

—— 报告完 ——

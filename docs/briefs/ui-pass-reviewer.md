# 任务书：浮窗 UI 独立评审（界面设计专家 B · 只读）

> 派发者：lead。你是**独立界面评审专家**：不改代码，只出诊断与可执行的修改建议。
> 背景：lead 按用户 6 条要求改过一轮浮窗 UI，用户仍不满意，另派了实施专家 A 改代码。你的评审会在 A 完成后由 lead 转给 A 复核；**你的结论必须能被别人照着改**。

## 0. 评审对象

`D:\Codes\DSH小插件\plugin-personal-core\dist\helper\assets\` 下的 `floating.css`（约 2500 行）、`floating.html`、`shell.js`（约 3960 行）构成的 436×728 浮窗页面（Electron helper，无框架、原生 DOM + CSS）。

## 1. 用户 6 条要求（逐字）

1. 「语音输入和文字输入条，要放到下面」
2. 「模型选择下拉框宽度要有上限，够用就行」
3. 「窗口4个角要空出不要放置元素，用于给展开窗体后，浮动球位置用，不要挡住元素」
4. 「项目和会话展开后的右边栏，要和对话框在同一个层，展开后对话框自动缩窄」
5. 「模型下拉框，选择好模型后，下拉框自动缩回」
6. 「上面一条，有个通长的粘贴板复制框？挡住了上面的一行要素，去掉」（实测：是 `expand-down` 时翻到顶部的 composer 输入条 + `#panel::after` 底板）

## 2. 你能用的取证手段

- **CDP 直连活页面**：`http://127.0.0.1:9223/json/list` → 找 `floating.html` → WebSocket 执行 JS、量 rect、截图。示例脚本：`D:\Codes\DSH小插件\tmp\audit-ui2.mjs`。
- 截图存 `C:\Temp\`，用 read_image **亲眼看**。
- 强制窗口尺寸：`Emulation.setDeviceMetricsOverride {width:436,height:728,deviceScaleFactor:1}`。
- 切方向：给 `document.body.classList` 加/删 `expand-left|expand-right|expand-up|expand-down`（球位置随之变化）。
- 打开侧栏：`document.querySelector('#staff').click()` 或 `#history`；打开模型下拉：`#model-channels-toggle`.click()。
- 注意：页面会自动收起（鼠标离开），所以「改 class → 量尺寸 → 截图」要连着做完，或先 `document.querySelector('#panel').hidden=false; document.body.classList.add('expanded')` 再操作。

## 3. 评审清单（逐条给 PASS/FAIL + 证据）

1. 四方向 ×（侧栏关/开）：输入条是否恒在底部？球是否压住输入框/按钮/文字？
2. 顶栏是否被任何通长元素遮挡？顶栏各控件是否被球压住？`#topbar` 内容在 436 宽 + 球占角时是否溢出/挤压（例如模型 chip 只剩 113px）。
3. 球所在角的 72×72 区域是否真的空（文字、按钮、卡片边都不能进去）？
4. 侧栏：打开后对话正文是否**真的**变窄（截图看文字行尾），而不是 rect 变小但文字仍压到侧栏下；侧栏与对话是否同层（无浮起阴影、无覆盖）；侧栏宽度是否够用（190px 是否过窄）。
5. 模型下拉：chip 宽度、下拉菜单宽度/位置/可读性、选中后是否自动收起、思考等级 select 是否可操作。
6. 整体观感：留白、对齐、层次、暗色主题对比度；有没有明显的「控件挤在一起」「空白过多」「卡片套卡片」问题。
7. 响应式：窗口变宽（如 720）或变窄（如 360）时布局是否还成立（用 Emulation 改尺寸试）。

## 4. 产出

`plugin-personal-core/docs/ui-review-2026-12-08.md`：
- 每条：结论（PASS/FAIL）、证据（截图路径 + 关键 rect 数字）、**具体改法**（哪个选择器、改成什么值或什么结构）。
- 最后给「优先级 top 5」清单：先改什么、为什么。
- 不改任何代码文件。

## 5. 纪律

- 只读：不改 `plugin-personal-core` 下任何文件（除你自己的报告）。
- 不重启 DSH、不删截图。
- 完成前 send_message 报 lead：一句话结论 + top 3 问题。

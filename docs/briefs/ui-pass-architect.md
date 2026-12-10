# 任务书：浮窗 UI 重构（界面设计专家 A · 实施）

> 派发者：lead（指挥官）。你是**界面设计实施专家**，拥有 `plugin-personal-core` 浮窗前端的改动权。
> 背景：lead 已按用户 6 条要求做了一轮 CSS/JS 改动，但用户反馈「界面理解能力有问题」，要求找界面设计专家重做。
> 你可以在 lead 已完成的基础上**继续、修正或推翻重做**（推翻要说明理由）。

## 0. 一句话目标

让「参谋长」浮窗（Electron helper 页面）在 436×728 的窗口里，视觉与交互达到「专业桌面助理浮窗」水准：输入条恒在底部、四角为浮动球留空、右侧会话/项目栏与对话同层且对话自动缩窄、模型下拉宽度受控且选完自动收起、顶部无遮挡元素。

## 1. 用户原始要求（逐字，勿改语义）

1. 「语音输入和文字输入条，要放到下面」
2. 「模型选择下拉框宽度要有上限，够用就行」
3. 「窗口4个角要空出不要放置元素，用于给展开窗体后，浮动球位置用，不要挡住元素」
4. 「项目和会话展开后的右边栏，要和对话框在同一个层，展开后对话框自动缩窄」
5. 「模型下拉框，选择好模型后，下拉框自动缩回」
6. 「上面一条，有个通长的粘贴板复制框？挡住了上面的一行要素，去掉」——实测定位：那是 `body.expand-down` 时被翻到顶部的 composer 输入条 + `#panel::after` 底板，不是剪贴板。

## 2. 环境与可改动范围

- 代码根：`D:\Codes\DSH小插件\plugin-personal-core\`
- 可改：`dist/helper/assets/floating.css`、`shell.js`、`floating.html`、`chat.css`（如确有必要）。
- **不可改**：`dist/host/**`、`lib/**`、`index.js`、`package.json`、其他插件目录。
- 插件无 build 步骤，`dist` 即活代码。
- 页面结构（`floating.html`）：`#panel` 内顺序 = `#topbar`(history/staff/pin/permission/new-conversation/model-channels/font-size) → `#transcript` → `#question` → `aside#sidebar`(`#sidebar-tabs` + `#history-list` + `#staff-drawer`) → `#tcc-gate` → `#status` → chips → `form#composer`(`#voice-button`/`#voice-meter`/`#prompt`)；`#panel` 外有 `#ball`、`#lasso-ball`、`#dock-tab`、`#stop`。
- 关键 CSS 变量：`--ball:72px`、`--composer-height:var(--ball)`、`--chrome:12px`、`--panel-radius:36px`、`--selection-chip:28px`；`#panel{position:absolute;inset:var(--chrome);display:flex;flex-direction:column}`。
- 方向类（由 `shell.js:applyDirection` 设置）：`expand-left|expand-right` × `expand-up|expand-down`；球位置：left/right × up/down 四个角，`#ball{position:absolute;top/left:var(--chrome)}`。
- `#sidebar` 目前 `position:absolute; top:48px; bottom:calc(var(--composer-height)+8px); right:12px; width:var(--sidebar-w)`；`body.has-sidebar #transcript{padding-right:calc(var(--sidebar-w)+16px)}`（lead 已加，`setSidebarTab` 里 toggle `has-sidebar`）。

## 3. 真机验证通道（必须自证）

- helper 页面已开 CDP：`http://127.0.0.1:9223/json/list`（**TEMP 钩子在 `dist/helper/lib/main.js` 第 2 行 `app.commandLine.appendSwitch("remote-debugging-port","9223")`，验证完保留，不要删**）。
- 改完资源后重启 helper：结束命令行含 `dist\helper\lib\main.js` 的 `electron.exe` 主进程，宿主会自动重启（实测 ~1s）。
- 已有审计脚本可直接复用/改造：`D:\Codes\DSH小插件\tmp\audit-ui2.mjs`（CDP 连页面、强制 436×728、切四个方向、量 rect、截图到 `C:\Temp`）。
- 截图必须自己看（read_image），不要只信 rect 数字。已发现一个 rect 数字骗过 lead 的坑：侧栏打开时 `#transcript` 子元素 `section.turn` 宽度是 179，但截图里正文仍压到侧栏下方——**必须用截图核实文字是否真的被侧栏覆盖**。
- 参考现状截图：`C:\Temp\pc-ui2-sidebar.png`、`C:\Temp\pc-ui3-sidebar.png`、`C:\Temp\pc-ui2-picker.png`。

## 4. 验收口径（逐条自证，写进报告）

对四个方向（球在四角）× 两种状态（侧栏关/开）给出：输入条在底部且不被球遮挡；顶栏不被任何通长条遮挡；球与其所在角 72×72 区域内无文字/控件；侧栏打开时对话正文**确实**变窄且不与侧栏重叠（截图证明）；模型 chip 宽度 ≤200px 且文字可读，下拉菜单在窗口内、行可读，选中后自动收起。
另外必须检查：暗色主题（`body[data-ds-dark-theme]`）下对比度；`#selection-chip`/`#lasso-chip`（选中文本/截图附件）在恒底布局下是否仍正确位于输入条上方。

## 5. 产出

1. 改好的 `floating.css`/`shell.js`（必要时 `floating.html`）。
2. 报告：`plugin-personal-core/docs/ui-pass-2026-12-08.md`——改了什么、为什么、每条的截图证据路径、遗留问题。
3. 完成前把「一句话结论 + 关键证据」用 send_message 报给 lead。

## 6. 纪律

- 不碰其他插件；不重启 DSH 主进程；不删除 `C:\Temp` 下的证据截图。
- 改 CSS 用局部 edit，不要整文件重写。
- 上下文到 42% 自报，50% 前交接。

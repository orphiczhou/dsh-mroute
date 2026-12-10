# P3 需求分析与实现任务书（2026-12-09，user 9 项）

> 目标插件：`D:\Codes\DSH小插件\plugin-personal-core`（版本 0.6.2-p2.6）。
> 本文件是 P3 的唯一正源；子会话先通读本文件，再按分配给自己的 scope 作业。

## 0. 环境事实（必读，别踩）

- 代码位置：**直接改 `dist/` 下的产物**（宿主 helper 从 `dist/helper/` 加载；`dist/` 被 .gitignore 忽略，改动前已有 zip 备份 `tmp/p3-baseline-*.zip`）。
  - 渲染层：`dist/helper/assets/shell.js`（4194 行）、`floating.css`（2825 行）、`floating.html`（175 行）、`theme.css`、`chat.css`
  - 主进程：`dist/helper/lib/main.js`（3208 行）；preload：`dist/helper/lib/preload.cjs`
  - 语音：`lib/voice/injector.js`、`lib/voice/injector.ps1`、`lib/voice/voice-gesture.js`；自测 `selfcheck/voice.test.mjs`
  - 宿主：`dist/host/index.js`（bundle 后的 host，含 `/.dsh-orb/*` 路由与 staff 快照）；宿主源码同文件，改动后用 `node --check` 验证
- **改含中文的 JS/CSS 一律用 node 脚本读写 UTF-8**（PowerShell `Set-Content` 会写出 BOM / 把中文变 `\uFFFD`，已踩两次）；改完必须 `node --check <file>`。
- 热重载：杀 `electron.exe`（只杀 `Path` 含 `dsh-orb\electron-runtime` 的）→ `plugin_manager set_plugin {target:'include:personal-core', enabled:false}` → 等 2s → 杀残留 → `enabled:true` → 8–10s 后生效。临时排障可在 `dist/helper/lib/main.js` 首部加 `app.commandLine.appendSwitch('remote-debugging-port','9223')`，**交付前必须删除**。
- 真机验证：CDP 连接 `127.0.0.1:9223` 的 `floating.html` page，用 `Runtime.evaluate`/`Emulation.setDeviceMetricsOverride(436x728)`/`Input.dispatchMouseEvent` 实测；截图可用 `Page.captureScreenshot`。参考脚本：`tmp/probe-*.mjs`、`tmp/audit-*.mjs`。
- 自检：`npm.cmd run check`、`npm.cmd run selfcheck`（当前基线 60/61，唯一失败是**锁屏时**语音 `SendInput win32 5`，属环境闸）。
- 不要动 `plugin-orb-quota`（那是浮球来源仓库的另一份 fork），除非明确要求。

## 1. 用户 9 项需求（原文语义，逐条编号 R1–R9）

- **R1 模型选择下拉框**：要和顶部其他元素并排一行；现在它遮挡了「工作区权限」下拉框展开后的菜单。允许按窗口宽度自适应是否同排，但**任何情况下不得相互遮挡**。
- **R2 边栏（项目/会话）左右动态**：边栏应在浮动球的**对侧**——球在左则边栏在右，球在右则边栏在左。
- **R3 字号与新建按钮**：字体 `A−/A+` 按钮调大；和新会话 `+` 一起，与「权限、模型」等元素**挨着**（同一簇）。
- **R4 最大化/还原按钮**：原来放字号调整的位置，改放窗体最大化/还原等窗口控制按钮。**另**：窗口失焦收缩回浮动球不可靠，有时不收缩，需要拖动球才消失——要修。
- **R5 计费浮层**：浮动球上要能**直接鼠标悬停**弹出计费（额度）信息条；现在必须先弹出大窗体，再悬停计费区域才能看到。
- **R6 会话列表可靠性**：在会话里新建会话并发消息后，列表不显示（或不刷新）；其他情况也有不显示。要彻底修可靠。
- **R7 语音输入外观**：麦克风图标高度/大小与输入框一致；输入框字体与主窗体对话字体同大小，并同样受字号调节控制。
- **R8 残留圆点**：原始浮球插件的「语音录入圆点」偶发出现在窗体左上部，定位并移除。
- **R9 语音按键模式**：右 Alt **按一下开始录音、再按一下停止并填入输入框**（不要自动回车，留可编辑）；右 Ctrl **按住说话、松开识别完自动发送**（保持现状）。

## 2. 分工

| 角色 | scope | 产出 |
|---|---|---|
| analyst-a | R1 / R3 / R4（顶栏布局 + 窗口控制 + 失焦收缩） | `docs/briefs/p3-a-layout.md` |
| analyst-b | R2 / R5 / R6 / R8（边栏换边 + 球上计费浮层 + 会话列表可靠性 + 残留圆点） | `docs/briefs/p3-b-sidebar.md` |
| analyst-c | R7 / R9（语音外观 + 右 Alt/右 Ctrl 双模式） | `docs/briefs/p3-c-voice.md` |

分析报告要求（每份都按此结构）：

1. **现状与锚点**：相关 `文件:行号`，关键选择器/函数名，现有行为一句话。
2. **根因**：为什么会这样（能复现就给 CDP/代码证据；不能复现就写最可能假设 + 如何证伪）。
3. **改法**：精确到「改哪个函数/哪段 CSS 规则」，给出建议代码或伪代码；说明对相邻功能的影响。
4. **验收**：可自动化的 CDP 断言（选择器 + 期望值），以及需要人眼确认的项。
5. **风险**：回归面（列具体受影响的既有行为）。

只读分析，**不要改任何文件**（除了自己的报告）。做完用 `send_message` 给 lead 发 5 行以内摘要（结论 + 报告路径 + 最大风险）。

## 3. 设计基线（lead 已定的方向，分析时按此展开）

- 顶栏改 flex 布局：主簇 `[history][staff][pin][permission][A−][A+][+]`，模型 pill 在宽度够时同排、不够时自动换到第二行；下拉菜单用 `position:fixed`/更高 `z-index` + 不裁剪（父级不得 `overflow:hidden`），确保 R1 不遮挡。
- 字号控件旁边加「最大化/还原」；字号控件本身保留（R7 需要字号可调），位置按 R4 移到主簇（与 `+` 相邻），原位置放窗口控制。
- 边栏：`body.sidebar-left/right` 两个类，位置由球停靠侧决定；同时调整 `#transcript` 的可视内边距，避免文字被盖住。
- 计费浮层：复用 `#quota-popover`，加「球 hover 打开」路径（ball `mouseenter` → 用现有配额数据渲染 → 定位在球旁；`mouseleave` 关闭）。
- 会话列表：查 `renderHistory()` 的错误吞掉、`loadStaff` 10s TTL 与乐观插入的竞态、异常 session 字段导致渲染中断的可能。
- 残留圆点：定位 `#voice-meter-dot`（CSS 701/713/717/721 行）在面板展开时是否仍按球坐标定位，展开态应隐藏。
- 语音：`lib/voice/voice-gesture.js` 现在（右 Ctrl 与右 Alt 都是 hold 语义？）先读清；R9 需要「tap / double-tap / hold」三态，注入器 `injector.ps1` 只负责按键事件，模式判定在 JS。

## 4. 交付纪律

- 分析：只写报告，不动代码。
- 实现（后续阶段）：每次改完先 `node --check`，再在真机复测；每完成一组在 `docs/12-p2.4-session-pane.md` 或新文档记证据（选择器 + 数值 + 截图路径）。
- 版本：最终统一升到 `0.7.0-p3.0`，同步 `bundle-v2/`、README、AGENTS §8。

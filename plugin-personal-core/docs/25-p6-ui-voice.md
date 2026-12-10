# P6 交付记录：界面整改与语音修复（0.9.4-p6.1）

日期：2026-12-09。需求来源：用户 m11768（九项界面/语音问题）、m11795（上下文百分比样式改成与 DSH 会话界面一致：圆圈 + xx%）与 m12193（展开窗可用最上面横栏拖动位置）。

## 1. 需求清单与处置

| # | 用户问题 | 处置 | 证据 |
|---|---|---|---|
| 1 | 头像旁额度阴影小圆圈去掉 | 确认为 `#lasso-ball` 截图手柄（26px 灰圆）。host `readLasso()` 读 `<profile>/lasso-capture.json`，缺失即默认开启；已写入 `C:\Users\sir_c\.dsh\profiles\desktop\lasso-capture.json` = `{"enabled":false}`，重载后 `getComputedStyle` display:none。功能仍可通过 `enabled:true` 恢复 | 截图 `tmp/p6-shot2.png`；探针 `lasso:{display:"none"}` |
| 2 | 上下文百分比被模型下拉遮挡 | 从顶栏 chip 改为 composer 右下角 SVG 圆环 + 数字（DSH 会话头同款形态，自绘：DSH asar 无前端源码可抄）。`renderCtxUsage` 以 `strokeDashoffset = 2πr·(1-pct/100)` 画进度；定位 `right:16px; bottom:calc(composer+2px)`，不再与下拉重叠 | 探针 `ctx:[559,492,32,14]` 文本 `0%`、环 offset 50.2655；截图 `tmp/p6-shot*.png` |
| 3 | 停止按钮改为输入框右侧白色圆按钮 | `#stop` 从 body 尾部移入 `#composer`（`#prompt` 之后），尺寸/圆角/底色与语音按钮统一（72×72、radius 36），仅在 running 时显示 | 探针强制 running：stop `[520,510,72,72]` 与 voice `[29,510,72,72]` 对称 |
| 4 | 钉住时不要自动收缩 | 真机两轮复现失败（Event blur 与真实抢焦点后 `expanded pinned` 均保持）。另修一处隐性相反行为：球点击原先 `assignPinned(!pinned)` 会把钉住状态解掉再收缩；改为**钉住黏性**——球点击只展开/收起，取消钉住走钉住按钮 | 探针：点击球三连 → 状态序列 `pinned expanded` → `pinned` → `pinned expanded` |
| 5 | 模型下拉点外面自动收起 | document `pointerdown` 增加「点击不在模型 pill 内则关闭」；`closeTopbarMenus()` 同时挂 window blur 与 `api.onBlur` | 合成 PointerEvent 探针关闭成功；真机截图下拉未开 |
| 6 | 顶栏权限与模型粘在一起 | 模型 pill 改为 grid-area `2 / 4 / 3 / 9`，紧贴权限按钮下方同列，间隙 5px | 探针 permission `[131,30,72,26]` / model `[131,63,181,28]` |
| 7 | 字体 A−/A+ 放在一个圆角框、各按钮统一圆角框 | `#font-size` 用 999px 外框包裹两枚按钮；history/staff/pin/new/window-controls 统一 999px 圆角框 | 截图 |
| 8 | 点击切换略卡（低优先） | 早前已修根因（`drain()` watermark 未复位 + 历史列表 9s 阻塞），本轮未再观察到明显卡顿 | 前序探针记录 |
| 9 | 语音五项（右键不发、录音不可编辑、右 Alt 无效、停止按钮位置、失焦停录） | 由子会话 `p6-voice` 修复：tap-detector 重写（右 Alt 按下即启动、松开提交）、prewarm 注入器消除 2.5s 冷启、Ctrl 松开走 `submitComposer()` 不再被 insert-only 窗口吞、失焦停录与按钮位置并入上述 UI | `npm run check` exit 0、selfcheck 222/222；真机待重启 DSH 后测（微信仅托盘） |
| 10 | 展开后的窗体可用最上面横栏拖动位置（m12193） | 顶栏空白处按下拖动 = 移动整个 helper 窗口（复用现有 `orb:drag-*` 链路，主进程保持面板锚定同一角）。忽略按钮/链接/输入/模型与权限菜单/字体组/窗口按钮/ctx 圆环；docked 状态禁用；4px 阈值后开始拖动并先关闭顶栏菜单；`user-select:none` 防止拖选文字 | 真机（真实鼠标 SendInput）拖动：窗口矩形 `821,269 → 663,200`（Δ −158,−69，与拖拽位移一致）；`node --check`、parity、selfcheck 全绿 |

## 2. 文件改动

- `dist/helper/assets/floating.html`：移除顶栏 `#ctx-usage`；composer 前插入圆环 meter；`#stop` 移入 composer。
- `dist/helper/assets/floating.css`：P6 收尾块（圆环、stop tile、字体外框、各按钮外框、模型位于权限下方、`#topbar` 禁止选中）。
- `dist/helper/assets/shell.js`：圆环渲染、模型下拉外点关闭、`closeTopbarMenus`、钉住黏性、顶栏拖动块（`#topbar` pointerdown/move/up，忽略交互控件，docked 禁用）。
- 语音：见 `docs/briefs/p6-voice.md` 与子会话交付（`lib/voice/*`、`dist/host/index.js`、`dist/helper/lib/main.js`、`shell.js` 语音段）。
- `dist/helper/lib/main.js`：仅临时调试钩子（remote-debugging-port 9223）加入后删除，**发布树零残留**。

## 3. 验收证据

- `npm run check`：exit 0。
- `npm run selfcheck`：**222/222** pass（含语音新增 13 条）。
- `node devtools/verify-parity.mjs`：121/121 文件、`diff: []`、版本两端 0.9.4-p6.1 一致。
- 真机（CDP，展开态）：顶栏两行 62px；权限/模型同列；ctx 圆环右下、标题 `上下文 492 / 1000000 tokens`；stop 与 voice 对称；lasso 手柄 display:none。
- 顶栏拖动真机验证（真实鼠标：`SendInput`/`mouse_event` + `SetCursorPos`，非合成事件）：窗口 `821,269 → 663,200`，Δ = −158,−69，与拖拽位移一致；拖动中 `#topbar` 收到 press/move/up，主进程 `drag-move-after` 连续 setBounds。右移测试（+120,+50）在接近工作区右缘时被 `clamp()` 拉回，属既有边缘吸附语义，非缺陷。
- 收尾：临时钩子删除后二次重载，`9223` 无监听、`main.js` 无 `P6-VERIFY`/`remote-debugging-port` 匹配。

## 4. 遗留与注意

1. 语音真机验收需**重启 DSH 桌面端**（helper 常驻进程，仅插件重载不能刷新 Electron 主进程），重启后测右键/右 Alt 手势、微信发送与失焦停录。
2. lasso 手柄通过 profile 状态文件关闭而非删码；如需恢复圈选，改回 `enabled:true` 并重载。
3. 钉住自动收缩在测试中不可复现，已用「钉住黏性」消除最可能的误触路径；若仍复现需用户提供操作序列。
4. 顶栏拖动只在「展开且未 dock」时生效；贴边 dock 后拖拽由 dock 条（`#dock-tab`）负责，避免两种拖拽语义打架。

## 5. P6.2 追加：设置页「工具开关」+ 指挥官预设修复（0.9.5-p6.2）

日期：2026-12-10。需求来源：用户 m12458（设置页参谋长与描述不符、指挥官预设加载失败；追问后明确「有设置项，缺少工具的勾选」）。

### 5.1 工具开关

- Config 新增顶层 volatile `disabled_tools: string[]`（缺省空数组=全开），存「关闭项」而非「开启项」，新工具不会因旧配置被静默关掉（`lib/config-schema.js`）。
- 宿主 `index.js`：所有 `assistant_*` 注册的 `when` 改为 `chiefWhen(toolName)` —— 每次求值时现读 `config.disabled_tools`，保存后新 turn 即生效（无需重载/重启；仍需是 chief 会话）。
- 客户端 `client.js`：设置区新增「工具开关 · disabled_tools」卡片，13 行复选框（勾选=可见），保存 op 第 7 条 `set disabled_tools`；未勾选行降透明度。
- 覆盖工具：project / goal / dispatch / run / continue / remember / recall / brief / skill / skill_index / skill_run / watch / lan。

### 5.2 指挥官预设加载失败

- 根因：DSH 0.2.2-rc.5 的 `@deepseek-ai/dsh-tool-fs-search` Config 把 `sampleOverCapGlobResults` 设为 required 且无默认（`lib/index.js:1206-1216`），官方 `standard` 预设显式传 `false`；本插件 `cordis.patch.yml` 的 chief 预设行漏传 → preset mount 失败，Web 预设选择器显示「加载失败」。
- 修复：`plugin-personal-core/cordis.patch.yml` 的 `tool-fs-search` 行补 `config: { sampleOverCapGlobResults: false }`；bundle-v2 同步（两文件 SHA256 `A5444AA7…B4BBBB8`）。
- 验证：临时探针 bundle（`@local/dsh-preset-probe`，已删除）注入 `agentPresets` 轮询 `list()`，重载后 chief 行不再带 `broken`；用户回执「已正常（不再报错）」。

### 5.3 验收

- `npm run check` exit 0；`node --test selfcheck/*.test.mjs` **223/223**（新增 disabled_tools 默认/可写断言）。
- `index.js` / `client.js` / `lib/config-schema.js` 与 bundle-v2 逐文件 SHA256 一致；bundle 重载后宿主无报错。
- 设置页渲染需浏览器**刷新页面**加载新 client bundle 后目视（client 半不走插件热重载）。

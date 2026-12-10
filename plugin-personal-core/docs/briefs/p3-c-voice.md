# P3-C · R7/R9 语音入口分析报告（只读，不改产品代码）

> 分析员：P3-C（lead 派发）。Scope：**R7**（麦克风图标高度/大小与输入框一致；输入框字体与主窗体对话字体同大小且受字号调节控制）、**R9**（右 Alt 点按切换录音、停止后填入输入框不自动发送、可继续编辑；右 Ctrl 按住说话松开自动发送保持现状）。
> 所有行号基于 2026-12-08 版 `dist/`（`0.6.2-p2.6`）。本报告只给设计与验收方案，未改任何产品文件。

---

## 1. 结论速览

- **现状**：右 Ctrl = 按住说话（down 开录 / up 停录，松手后识别文字自动落 `#prompt` 并自动发送）；右 Alt = 点按切换**同一个**开/停周期（`alt down → toggleVoice()`，`alt up` 被丢弃），停止路径与右 Ctrl 完全相同——同样落框、同样自动发送。自动发送的机制是微信识别完把文字打进焦点控件后**尾随一个 Enter 键事件**，命中 `#prompt` 的 keydown Enter 处理器（`shell.js:3766-3772`）→ `composer.requestSubmit()`；微信注入路径的代码里没有任何主动 `api.send()`。
- **R9 改法**：右 Alt 改为「按下立即开录音，松手时长分类」的三态机——短按（<400ms）= 点按切换（再按一下停录并**插入不发送**）；长按（≥400ms）= 按住说话（松手停录并自动发送，等价右 Ctrl）。插入路径复用现成的 `insertPlainText()`（`shell.js:267-271`），防自动发送用一个「只吞一次 Enter」的短窗标志。状态分类器做成无 DOM 依赖的纯模块（`createVoiceTapHold`），可全部单测。
- **R7 改法**：麦克风按钮从 28×28 悬浮小圆改为**与输入底板同高**（`width: var(--ball)` = 72px、`height: 100%`、同 36px 圆角成左帽形，SVG 15→24px）；`#prompt` 字号从硬编码 13px 改为 `calc(var(--dsh-content-font-size, 14px) * var(--prompt-font-scale, 1))`，`applyFontScale()`（`shell.js:331`）加一行写 `--prompt-font-scale`，A−/A+/启动恢复三条路径一次全覆盖。
- **最大风险**：自动发送=微信尾随 Enter 的推断虽有代码级旁证（注入路径唯一发送出口就是 Enter keydown）但**未经真机验证**；且 `shell.js:3884-3885` 注释宣称「Space 停止不发送」与该推断矛盾（若尾随 Enter 为真，Space 停止后微信照样补 Enter → 照样发送）。实施前必须先真机录一次完整按键序列确认机制，Enter 吞键窗口按实测调整。

---

## 2. 现状与锚点（R9 部分）

### 2.1 键盘事件链路

| 环节 | 文件:行 | 事实 |
|---|---|---|
| 热键轮询 | `dist/helper/lib/main.js:1930-1979` | `startVoiceHotkeyPolling()`：35ms `setInterval`，koffi 调 `user32!GetAsyncKeyState`，只监视 **VK_RCONTROL=163 / VK_RMENU=165**；仅在 `win.isFocused()` 时读键（失焦强制补发 `down:false`）；边沿变化时 `win.webContents.send("orb:voice-hotkey", {key:"control"|"alt", down})`。注释（1932-1934）："Right Ctrl is hold-to-talk, right Alt toggles the same start/stop cycle." |
| 渲染端分发 | `dist/helper/assets/shell.js:3870-3882` | `api.onVoiceHotkey`：`control down` → `startVoice()`（`!voiceActive && !voiceBusy` 时）；`control up` → `stopVoice({clipboard:true})`；**`alt down` → `toggleVoice()`；`alt up` 被显式忽略**。 |
| 切换函数 | `shell.js:3142-3145` | `toggleVoice()`：录音中 → `stopVoice({clipboard:true})`；否则 `startVoice()`。 |
| 开录 | `shell.js:3041-3068` | `startVoice()`：guard → 快照 `voicePromptBefore`（框内旧文本）与剪贴板 → **`prompt.focus()`**（微信把识别文字打进焦点控件）→ `api.voiceStart()`。 |
| 注入链 | `preload.cjs:53-55` → `main.js:2255-2268`（`callVoiceRoute`，fromBall 鉴权）→ host `POST /.dsh-orb/voice/start` → `dist/host/index.js:3337-3350` → 41383-41398 `deps.voice.start()` → `lib/voice/injector.ps1` | 注入器按下 **左 Ctrl（扫描码 0x1D，非扩展）→ 左 Win（0x5B，扩展）**（真实物理键语义，`SendInput + KEYEVENTF_SCANCODE`），触发微信全局语音热键出语音条。 |
| 停录 | `shell.js:3070-3102` | `stopVoice(options)`：`api.voiceStop()`（注入器逆序释放 Win→Ctrl）→ 2.5s 内每 250ms 轮询 `prompt.textContent`，变化且非空 → 直接返回（**微信打字已落框**）；未变 → `recoverFromClipboard()`。 |
| 剪贴板回退 | `shell.js:3104-3124` | 读剪贴板，拒绝空/超长(>8000)/陈旧(==旧快照)；`insertPlainText(prompt, text)` 落框 + `syncComposerHeight()` + 提示。 |
| 插入函数 | `shell.js:267-271` | **`insertPlainText(prompt, text)`**：`document.execCommand('insertText', false, text)`，失败兜底 `prompt.append(text)`。R9「填入输入框」直接复用它。 |
| 发送出口 | `shell.js:3736-3761 / 3766-3772` | `composer` submit → `submitComposer()` → `composeSend` → `api.send()`；`#prompt` keydown **Enter**（非 Shift、非 composing）→ `composer.requestSubmit()`。 |
| 宿主 ASR 管线（另一条，勿混淆） | `shell.js:1236-1249` `acceptVoicePrompt` ← `main.js:2735-2736` `orb:voice-prompt` ← host `VoiceController.onUtterance`（`dist/host/index.js:34803-34826`） | 宿主自有语音（sensevoice 子进程，`voiceEnabled` 默认 false）的 command 模式，**会 `api.send()` 自动发送**，但与微信注入路径完全无关。微信路径里没有任何代码级发送调用。 |

### 2.2 两键语义与「自动发送」结论

- **右 Ctrl（现状，R9 要求保持）**：按住 → 开录；松开 → 停录；识别文字由微信打进 `#prompt`（或剪贴板回退），随后**自动发送**。自动发送机制：微信识别完成打字后**尾随一个 Enter 键**（落到被聚焦的 `#prompt`），命中 `shell.js:3766-3772` 的 keydown Enter 处理器 → `requestSubmit()` → 发送。这是注入路径里唯一的发送出口（代码级旁证成立）；但属**假说**，见 §6.1 风险——`shell.js:3884-3885` 注释称「Space 停止且不发送」，若尾随 Enter 为真则该注释失实（Space 停止后微信照样补 Enter → 照样发送）。两条互相矛盾的证据只能靠真机分辨。
- **右 Alt（现状 → R9 要改）**：点按切换**同一个**录音周期（`alt down → toggleVoice()`，`alt up` 无语义），停止路径与右 Ctrl 完全一致：落框 + 自动发送。即现状右 Alt 停止后**同样会自动发送**，R9 要把「点按停止」改成「填入输入框、不发送、可继续编辑」。
- 纯手势模块 `lib/ui/voice-gesture.js`（120ms 取消延迟的按住手势，20 项单测）**未接入产品**：`dist/helper/assets/shell.js` 没有任何 `createVoiceGesture` 引用，产品热键路径 = main.js 轮询 + IPC。`docs/06-p2.3-install-note.md:21` 的「按住右 Ctrl 或右 Alt 说话、松开停止」与代码不符（Alt 实为点按切换），文档已过时。
- 注入事件与热键事件**天然无串扰**：注入的是左 Ctrl(0x1D)+左 Win(0x5B)（物理左键），轮询监视的是右 Ctrl(163)/右 Alt(165)，键位不相交，不会形成反馈环。

---

## 3. 现状与锚点（R7 部分）

### 3.1 输入框与麦克风的结构

- 可见的「输入框」是 `#panel::after` 画的底板（`floating.css:331-340`）：`left/right: var(--pad)`、`bottom: 0`、**`height: var(--composer-height)`**、`border-radius: calc(var(--ball)/2)`（36px）、背景 `--input-bg`。空态高 72px（`--composer-height: var(--ball)`，`--ball: 72px`，`floating.css:1-49`），多行输入时由 `syncComposerHeight()`（`shell.js:1255-1271`）按 20px 步进增至 132px。
- 麦克风按钮 `#composer #voice-button`（`floating.css:2553-2594`，2026-12-08 追加段）：`top: 50%; left: 8px; translateY(-50%)`，**28×28px**、`border-radius: 999px`，SVG 15×15；录音中（`aria-pressed=true`）反色。`#prompt` 为其让位 `padding-left: 44px`（2588-2594）。**28×28 悬浮在 72px 底板里，视觉上明显偏小——这就是 R7 要修的不一致。**
- `#voice-meter` 音量条：`top:1px; left:20px; right:20px; height:7px`（`floating.css:655-724`，纯装饰、`pointer-events:none`）。

### 3.2 输入框字号的现状

- `#prompt`：`font-size: 13px`（**硬编码**，`floating.css:1003-1034`）、`line-height: var(--prompt-line)` = 20px；占位符 `.prompt-empty::after` 用 `line-height: calc(var(--ball) - 2*var(--prompt-pad))` = 48px 在 72px 空框里垂直居中，字号继承 `#prompt`。
- 对话正文字号：`.user-bubble { font-size: var(--dsh-content-font-size, 14px) }`（`chat.css:9-46`）。该变量在本 fork **运行时从未被赋值**（grep 全 dist 无写点；`theme.css:478-489` 注释称由主题层写入，实际没有）→ 恒取 fallback **14px**。
- 字号调节（A−/A+）：`applyFontScale()`（`shell.js:322-347`，0.8–1.4，步进 0.1，localStorage `personal-core:font-scale` 持久化）**只设 `#transcript.style.zoom`**——只有对话正文缩放，`#prompt` 完全不受控。所以对话视觉字号 = 14px × zoom(0.8–1.4) = 11.2–19.6px，而输入框恒 13px。
- 增高模型（`shell.js:20-22` 常量 + `syncComposerHeight`）：`COMPOSER_MIN_PX=72 / COMPOSER_LINE_PX=20 / COMPOSER_MAX_PX=132`，`draftOverflows()` = `prompt.scrollHeight > prompt.clientHeight + 1` 驱动。字号放大后 20px 步进/行高需联动（见 §4.2.3）。

---

## 4. 改法

### 4.1 R9：右 Alt 三态状态机

#### 4.1.1 设计总览

**核心决策：录音在 keydown 时立即开始（与右 Ctrl 同零延迟），400ms 阈值只在 keyup 时用于分类松手语义。** 不需要任何定时器——分类完全由 IPC 边沿时间戳驱动，天然可单测。

| 手势 | 序列 | 语义 |
|---|---|---|
| 点按（tap，按下时长 < 400ms） | idle 下 `down` → 立即开录音 → 400ms 内 `up` | **切换录音**：第一下=开始（进入 TapRecording，注入键保持按住、录音继续）；录音中再来一下（无论按多久）=停止并**插入输入框不发送** |
| 双击（两下点按，每下 < 400ms） | `down+up`（开）→ `down+up`（停） | 即上表第二行的完整周期，结果=**插入不发送**（识别为空时不落文本，等效取消） |
| 长按（按住 ≥ 400ms 再松） | idle 下 `down` → 立即开录音 → ≥400ms 后 `up` | **按住说话**：松手停录并**自动发送**（放行微信尾随 Enter），行为与右 Ctrl 等价 |

状态机（事件源 = `orb:voice-hotkey` 的 alt 边沿，`down`/`up` 都消费——现状 `alt up` 被丢弃，改后两沿都用）：

```
idle ──down(t0)──▶ armed（此刻 startVoice()，录音已开始）
armed ──up(t), t−t0 < 400ms──▶ tapRecording（录音继续，注入键不释放）
armed ──up(t), t−t0 ≥ 400ms──▶ idle（hold：stopVoice + 放行 Enter → 自动发送）
tapRecording ──down──▶ stopping（录音继续）
stopping ──up（任意时长）──▶ idle（tap：stopVoice + 吞一次 Enter → 插入不发送）
tapRecording ──blur/失焦（main.js 会补发 up）──▶ idle（按 stop+insert 兜底）
```

- **录音中再按的语义**：TapRecording 中无论短按长按，`up` 一律=停止并插入（不做二次分类——用户已经在录音，第二下的唯一意图就是停）。
- **防抖**：35ms 轮询的边沿检测只会在键位变化时发事件（`GetAsyncKeyState` 轮询无 auto-repeat 问题）；35ms 抖动相对 400ms 阈值可忽略。既有局限沿袭：极短点按（<35ms，down+up 落在同一轮询间隔内）可能整个被漏掉——现状同样存在，不新增风险。
- **与注入器事件的区分**：注入键（左 Ctrl 0x1D/左 Win 0x5B）与热键（右 Ctrl 163/右 Alt 165）不相交（§2.2），无串扰；renderer 的 DOM keydown（Escape/Space 处理器 `shell.js:3886-3896`）不受影响——Alt 键在无菜单栏的 frameless 窗口里无副作用。
- **右 Ctrl 路径一行不动**：`control down → startVoice`、`control up → stopVoice({clipboard:true})`、Enter 放行 → 自动发送（R9「保持现状」）。
- **交叉语义**（明确规则）：Alt 在右 Ctrl 开的录音期间按下 → 下一沿按 `up` 分类（<400ms 视为 tap-off → 停止并插入不发送；≥400ms 视为 hold-off → 停止并发送）。实现上即上述状态机的自然结果（armed 状态不分录音由谁开启）。
- **Space/Esc 停止**保持现状（`3886-3896`），但模块状态需 `reset()`（见 4.1.3 联动清单）；麦克风按钮点击若也走 `toggleVoice()`（实现时核对绑定），需同步改为「点一下=开/停，停=插入模式」——与 Alt tap 同语义。

#### 4.1.2 「插入输入框不发送」的实现

1. 停录（tap-off / blur 兜底）时：`stopVoice()` 照常调用（微信打字落框或 `recoverFromClipboard()` → `insertPlainText()`，两条文字路径都已存在），随后置 **`voiceSuppressEnter = { active: true, until: Date.now() + 3000 }`**。
2. `#prompt` keydown Enter 处理器（`shell.js:3766-3772`）入口处先查标志：active 且在窗口内 → `preventDefault()` + `stopPropagation()`，**只吞这一次**，吞后立即清标志；超时自动失效。
3. 结果：微信尾随的 Enter 被吞掉，文字留在 `#prompt`，`insertPlainText` 的 `execCommand('insertText')` 已把光标留在文本末尾，用户可继续编辑——满足「可继续编辑」。
4. 窗口取 3s（覆盖微信识别回传延迟；真机实测后收紧）。若微信的 Enter 晚于 3s 才到（机制变体），标志已失效会误发——真机验证后按实测时序调整（见 §6.1）。
5. 兜底联动：如果 3s 内用户**有意**按 Enter 发送，会先吞掉微信那次（正常）或先吞掉用户这次（微信 Enter 缺席的变体下）——用户再按一次即可发送，属可接受代价；单测覆盖「只吞一次」语义。

#### 4.1.3 可单测的纯函数接口（新模块 `lib/voice/voice-tap-hold.js`，或并入 `voice-gesture.js`）

```js
// 无 DOM、无定时器、无 Date.now 硬依赖——时间戳全部由调用方注入
export function createVoiceTapHold({
  thresholdMs = 400,
  onEvent,                       // (event, meta) => void
  now = () => Date.now(),        // 测试时传假时钟
}) {
  // event ∈ 'recording-start' | 'tap-on' | 'hold-off' | 'tap-off' | 'cancel'
  //   recording-start：idle 收 down —— renderer 调 startVoice()
  //   tap-on：armed 收短按 up —— 录音继续（不调 stopVoice）
  //   hold-off：armed 收长按 up（t-up ≥ thresholdMs）—— stopVoice + Enter 放行
  //   tap-off：stopping 收 up（任意时长）或 blur —— stopVoice + 吞一次 Enter
  //   cancel：armed/tapRecording 收外部复位（Space/Esc/麦克风路径停录后）
  // meta: { heldMs, from, to }
  return {
    down(ts = now()),   // IPC alt down 边沿
    up(ts = now()),     // IPC alt up 边沿（含 blur 补发的 up）
    reset(reason),      // 外部停止后复位到 idle（emit 'cancel'）
    state(),            // 'idle' | 'armed' | 'tapRecording' | 'stopping'
  };
}
```

接线（`shell.js`）：`onVoiceHotkey` 里 alt 边沿改喂 `tapHold.down()/up()`；`control` 边沿维持现状直调；`stopVoice` 的所有外部调用点（Space/Esc/失焦/麦克风）之后补 `tapHold.reset()`。`main.js` **零改动**（它本来就双向转发 alt 边沿）。

### 4.2 R7：麦克风尺寸与输入框字号

#### 4.2.1 麦克风按钮对齐输入框高度（CSS 具体值）

替换 `floating.css:2553-2573` 中 `#composer #voice-button` 的定位/尺寸（其余视觉规则沿用）：

```css
#composer #voice-button {
  position: absolute;
  top: 0;                        /* 替换 top:50% + translateY(-50%) */
  left: 0;                       /* 替换 left:8px */
  z-index: 4;
  width: var(--ball);            /* 72px = 输入底板空态高度 */
  height: 100%;                  /* 跟随 --composer-height（72→132px 多行增高） */
  transform: none;
  border-radius: calc(var(--ball) / 2);  /* 36px = 底板同半径，形成左帽形 */
  display: grid;
  place-items: center;
}
#composer #voice-button svg { width: 24px; height: 24px; }  /* 15→24px，约按钮高 1/3 */
#prompt { padding-left: calc(var(--ball) + 12px); }          /* 44→84px：72 按钮+12 间距 */
#voice-meter { left: calc(var(--ball) + 12px); }             /* 20px 起点会压到放大后的按钮，右移避让 */
```

- 同时**删除 `floating.css:2584-2586`**（`body.expand-right #composer #voice-button { left: 8px }` override）——left 已归 0，该规则失效且会冲突。
- 备选（人眼验收定夺）：若嫌多行时 72×132 的竖长按钮难看，改 `height: var(--ball)` 固定 72×72、`top: 0`（增长时按钮不再满高，但保持正圆）。首推 `height: 100%`，与「高度与输入框一致」的字面要求最贴合。
- 需同步检查：`body.has-selection-chip #panel` 的 padding-bottom 已用 `--composer-height`（`floating.css:324-326`），自动兼容；旧顶栏遗留规则（1721-1752、2347、2362）元素已不在顶栏，不受影响。
- 与 R8（analyst-b 的 `#voice-meter` 残留圆点）在同一文件同一区域，**合并实施时需协调**，避免互相覆盖。

#### 4.2.2 输入框字体继承对话字号并受 A−/A+ 控制

对话视觉字号 = `--dsh-content-font-size`（fallback 14px）× `#transcript` zoom。让 `#prompt` 精确等跟随：

```css
/* floating.css:1003-1034 #prompt 内 */
#prompt {
  font-size: calc(var(--dsh-content-font-size, 14px) * var(--prompt-font-scale, 1));
  line-height: calc(var(--dsh-content-font-size, 14px) * var(--prompt-font-scale, 1) * 1.4286);
}
```

```js
/* shell.js applyFontScale()（331-341），在设置 #transcript.style.zoom 的同一行后追加： */
document.body.style.setProperty('--prompt-font-scale', String(clamped));
```

- **A−/A+ 同步生效**：`applyFontScale()` 是唯一写点，按钮（3864-3868）与启动恢复 `restoreFontScale()`（343-347，内部走同一函数）全部经过它——加一行即三条路径全覆盖。缩放范围 0.8–1.4 → 输入框字号 11.2–19.6px，与对话正文逐像素一致。
- 占位符 `.prompt-empty::after` 继承 `#prompt` 字号，48px 的居中 line-height 不动即可。
- 若未来主题层真开始写 `--dsh-content-font-size`（theme.css:478-489 注释的意图），本方案自动跟随，无需再改。

#### 4.2.3 必须联动：syncComposerHeight 的行高步进

字号放大后 `#prompt` 实际行高 = 20px × scale（1.4 档 = 28px），而 `syncComposerHeight()`（`shell.js:1255-1271`）仍按常量 `COMPOSER_LINE_PX=20` 步进、`COMPOSER_MAX_PX=132` 封顶——大字号多行时会错判溢出、增高不足。改法：

```js
// 每次计算时读实际行高（替代常量 COMPOSER_LINE_PX）：
const linePx = parseFloat(getComputedStyle(prompt).lineHeight) || COMPOSER_LINE_PX; // fallback 20
// COMPOSER_MAX_PX 同步改为 COMPOSER_MIN_PX + 3 * linePx（与 CSS --composer-max 公式对齐）
```

多行增长、`composer-capped` 截断、`draftOverflows()` 判据（`scrollHeight > clientHeight + 1`，均在元素自身坐标系，不受 zoom 影响）在动态行高下语义保持不变。

---

## 5. 验收

### 5.1 可自动化单测（`selfcheck/voice.test.mjs`，沿用现有假注入器/假时钟模式）

现有 20 项手势/注入器用例保持全绿（回归基线 `npm.cmd run selfcheck`）。新增 `createVoiceTapHold` 用例组（纯函数 + 注入 `now` 假时钟 + 短 `thresholdMs`）：

1. idle `down` 立即发 `recording-start`（零延迟开录）。
2. 短按（t−t0 < 阈值）→ `tap-on`，状态 `tapRecording`。
3. 长按（≥ 阈值）→ `hold-off`，状态回 `idle`。
4. `tapRecording` 下再 `down` + 任意时长 `up` → `tap-off`（含按 2s 的长按停止）。
5. 双击完整周期（down/up/down/up 全短按）= `recording-start → tap-on → tap-off`。
6. 35ms 抖动容差：`down(t0)` / `up(t0+37ms)` 仍按短按分类。
7. `blur`（补发 `up`）在 `armed` 按住时长分类；在 `tapRecording` → `tap-off` 兜底。
8. `reset()` 从任意态回 `idle` 并发 `cancel`；`Space/Esc` 外部停止路径后 reset 不误触发手势。
9. 吞键标志（若做成独立纯函数 `createEnterSuppressor`）：窗口内第一个 Enter 被吞、第二个放行、超时失效、吞后清零——四个用例。

### 5.2 CDP 断言（浮球页，`http://127.0.0.1:9223`，Runtime.evaluate）

R7（纯渲染态，可全自动）：

- `getComputedStyle(document.querySelector('#composer #voice-button')).width === '72px'` 且 `height === getComputedStyle(document.querySelector('#composer')).height`（空态 72px；塞两行文本后再断言随 `--composer-height` 同步增高）。
- `getComputedStyle(document.querySelector('#prompt')).fontSize === (14 * scale) + 'px'`：启动默认 14px；模拟 A+（`document.querySelector('#font-inc').click()` 或实际按钮 id）后 15.4px、A− 后回 14px；同时断言 `getComputedStyle(document.querySelector('#transcript')).zoom === String(scale)` 两处同步。
- `#voice-meter` 的 `left` 计算值 = 84px（不再压按钮）。

R9（渲染态部分）：

- 吞键：注入模式下停录后（或直接手动置标志模拟），`prompt.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))` ×2 → 第一次不触发 `requestSubmit`（监听 `composer` 的 submit 事件计数为 0）、第二次触发计数 +1。热键部分 CDP 模拟不了 IPC（事件来自主进程），归人眼。

### 5.3 人眼确认（真机，lead 实测清单）

1. **右 Alt 点按**：按一下开始录音（立即出语音条）→ 说话 → 再按一下 → 文字出现在输入框、**未发送**、光标在文末可继续编辑/增删后手动 Enter 发送。
2. **右 Alt 长按**：按住 >400ms 说话 → 松手 → 识别完**自动发送**（与右 Ctrl 体感一致）。
3. **右 Ctrl 回归**：按住说话、松开自动发送——行为与改前逐字一致。
4. **Space/Escape**：录音中 Space / Esc 停止，文字落框（发送与否与改前行为一致，真机确认后更新 `shell.js:3884` 注释与文档）。
5. **失焦兜底**：Alt 点按录音中把浮球失焦 → 录音停止、文字落框不误发。
6. **R7**：麦克风按钮与输入框等高、成左帽形；A+/A− 时输入框与对话字号同步缩放；大字号下多行输入增高正常（行高联动生效）；436px 窄窗下 84px 让位后文字区仍可用。

---

## 6. 风险与回归

### 6.1 最大风险：微信「尾随 Enter」假说未证实

- 代码级旁证很强（注入路径唯一发送出口 = `#prompt` keydown Enter；无任何代码级 send），但 `shell.js:3884-3885` 注释「Space stops the recording **without sending**」与假说矛盾——两者必有一错。若实际机制不是尾随 Enter，吞键设计将失效（或吞错键）。
- **实施前置步骤 0（真机）**：录音周期内在 `window` 上临时挂 keydown 记录器（CDP `Runtime.evaluate` 注入即可，不改产品文件），跑一次右 Ctrl 完整录音，导出键序列确认「微信打字 → Enter keydown」时序与间隔，再定吞键窗口（默认 3s 是保守值）。
- 若真机发现 Space 停止确实不发送而松手发送（即 Enter 只在「注入键自然释放」后出现），吞键窗口可缩到 1s 并只覆盖 tap-off 路径；若发现两路径都补 Enter，则注释勘误 + 吞键对 Space/Esc 路径也生效（一视同仁）。

### 6.2 R9 回归风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| 交叉/双修饰键误触 | 右 Alt 在部分键盘布局（AltGr）或 IME 组合中会被按下 | 既有暴露（现状 alt down 就 toggle），非新增；400ms 阈值反而把「极短误触」仍归为 tap-on，与现状等价 |
| <35ms 极短点按漏检 | down+up 落在同一轮询间隔内整段丢失 | 既有局限，不新增；真机若可复现再评估 35→20ms 轮询 |
| 录音中模块状态与外部停止不同步 | Space/Esc/麦克风按钮停录后 tapHold 未复位，下一个 Alt 边沿会走错状态 | 联动清单：所有外部 `stopVoice` 调用点后补 `tapHold.reset()`（§4.1.3） |
| 吞错用户的 Enter | 微信 Enter 缺席变体下，用户 3s 内有意发送的第一枪被吞 | 只吞一次 + 用户再按即发；真机验证后收紧窗口 |
| `voice-gesture.js` 与新模块并存 | 旧纯手势模块未接线，语义已被新三态机取代 | 实施时决定：新模块独立成 `voice-tap-hold.js`（推荐，旧模块留库）或重构合并；`docs/06-p2.3-install-note.md:21` 的过时语义描述需勘误 |

### 6.3 R7 回归风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| 多行增高时按钮变竖长条 | `height:100%` 在 132px 增高态下按钮为 72×132 | 备选 `height: var(--ball)` 固定 72×72（§4.2.1），人眼验收定夺 |
| 文字区变窄 | `#prompt` 让位 44→84px，436px 窄窗剩余 ~337px | 人眼确认可用性；必要时缩到 `calc(var(--ball) + 8px)` = 80px |
| 行高联动破坏增高模型 | `syncComposerHeight` 若仍用 20px 常量，大字号多行判溢出错 | §4.2.3 改读 `getComputedStyle` 行高，单测覆盖 1.0/1.4 两档增长路径 |
| 与 R8（`#voice-meter`）、R3/R4（topbar 字号按钮组）同文件同区域改 | 三个分析员的 CSS/JS 修改会互相踩 | 合并实施前对 `floating.css:655-724/2553-2594`、`shell.js:322-347/3864-3868` 做三方 diff 协调，逐条重跑 selfcheck + CDP |
| `--dsh-content-font-size` 未来被主题层激活 | 本 fork 从未赋值，若某天 theme 写它则输入框自动跟随（是收益不是风险） | 文档记录该依赖方向即可 |

### 6.4 明确不做（划界）

- 不做全局键盘钩子（`SetWindowsHookEx`）——现状 35ms 轮询已够，且钩子拖全局稳定性。
- 不碰右 Ctrl 语义、不碰宿主 ASR 管线（`acceptVoicePrompt`）、不碰 `voice-gesture.js` 现有 20 项测试的断言（只增不改）。
- 不改 `main.js` 轮询逻辑（双向边沿已齐备，零改动）。

---

## 附：证据文件清单

- `dist/helper/lib/main.js:1930-1979`（热键轮询/IPC 转发）、`2255-2268`（voice 路由）、`2735-2736`（host ASR 事件）
- `dist/helper/assets/shell.js:20-22`（composer 常量）、`267-271`（insertPlainText）、`322-347`（fontScale/applyFontScale）、`1236-1249`（acceptVoicePrompt）、`1255-1271`（syncComposerHeight）、`3041-3145`（startVoice/stopVoice/recoverFromClipboard/toggleVoice）、`3736-3772`（submit/Enter）、`3864-3882`（A−/A+ 与热键分发）、`3886-3896`（Space/Esc）
- `dist/helper/assets/floating.css:1-49`（:root 变量）、`331-340`（输入底板）、`655-724`（voice-meter）、`1003-1034`（#prompt）、`2553-2594`（voice-button）
- `dist/helper/assets/chat.css:9-46`（.user-bubble 字号）、`dist/helper/assets/theme.css:478-489`（--dsh-content-font-size 注释）
- `dist/host/index.js:3337-3350`（voice 路由装配）、`34803-34826`（VoiceController onUtterance）
- `lib/voice/voice-gesture.js`（未接线的纯手势模块）、`lib/voice/injector.js`、`lib/voice/injector.ps1`（协议/扫描码/防卡键）
- `selfcheck/voice.test.mjs`（20 项既有用例与假注入器模式）
- `docs/10-voice-input-research.md`（微信 4.2.0.53 机制调研）、`docs/11-voice-injector-spike.md`（spike 划界：不做微信端到端实测）
- `docs/06-p2.3-install-note.md:21`（过时的手势描述，待勘误）

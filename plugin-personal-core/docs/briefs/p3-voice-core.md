# P3-B 语音内核（voice-core）交付报告

- 日期：2026-12-09
- 基线：`plugin-personal-core` 0.6.2-p2.6
- 范围：R9 的纯手势内核 + 单测；不做渲染层接线（由 ui-layout 负责）
- 结论：契约已逐字实现；`node --check` OK；新单测 **16/16**；全量自检 **77/77**（基线 61/61，无新增失败）；未改 `injector.ps1`、`dist/**`、`package.json`。

## 1. 文件与产物

| 文件 | 动作 | 说明 |
|---|---|---|
| `lib/voice/voice-gesture.js` | 重写 | P3 纯手势状态机 + 旧按键 API 兼容层（见 §6） |
| `selfcheck/voice-gesture.test.mjs` | 新增 | 16 项单测（假时钟，无 DOM/无定时器） |
| `bundle-v2/lib/voice/voice-gesture.js` | 同步 | 与源文件 SHA-256 逐字节一致 |
| `lib/voice/injector.ps1` | **未动** | 无真机证据表明需要改注入协议；注入键（左 Ctrl/左 Win）与热键（右 Ctrl/右 Alt）键位不相交，保持现状 |

产物校验：

- `lib/voice/voice-gesture.js` SHA-256 `6344D1B39BAA6CED4048DB77B1FE8A9EFE344CDF34B7DD174E86E66FF7DFDDB3`
- `bundle-v2/lib/voice/voice-gesture.js` 同哈希
- 三个文件均 UTF-8 无 BOM、LF

## 2. 固定契约（逐字实现）

```js
export const VOICE_TAP_MS = 400

export function createVoiceGesture({ now = () => Date.now() } = {})
// 返回 { down(source), up(source), reset() }
// source ∈ 'control' | 'alt'
// down/up 返回 { action: 'start' | 'stop-insert' | 'stop-send' | 'ignore' }
// reset() 清状态，返回 void
```

- `now` 由调用方注入；模块自身不启动定时器、不读 DOM、不做 I/O、无全局副作用。
- `VOICE_TAP_MS` 是渲染层共用的点按判读/提示常量；**本状态机不按时间分类**——Alt 的切换只发生在 `down` 边沿（与任务书契约一致）。
- 额外提供只读辅助 `state() → { recording, startedAt }`（非契约必需，供渲染层做失焦兜底/提示；`startedAt` 来自注入的 `now`）。

## 3. 语义与事件映射表

`recording`（内部 `activeSource`）= 本次录音锁定的来源；同一次录音只认一个 source。

| 当前状态 | 事件 | 返回 | 下一状态 |
|---|---|---|---|
| 空闲 | `down('alt')` | `start` | alt 录音中 |
| alt 录音中 | `down('alt')` | `stop-insert` | 空闲 |
| alt 录音中 | `up('alt')` | `ignore` | alt 录音中（**继续**） |
| 空闲 | `down('control')` | `start` | control 录音中 |
| control 录音中 | `down('control')` | `ignore` | control 录音中 |
| alt 录音中 | `down('control')` | `ignore` | alt 录音中 |
| control 录音中 | `down('alt')` | `ignore` | control 录音中 |
| control 录音中 | `up('control')` | `stop-send` | 空闲 |
| 其它任意组合 | `up(...)` | `ignore` | 不变 |
| 任意 | `reset()` | —（void） | 空闲 |

补充规则：

- Alt 是「点按切换」：`down` 开/关，`up` 永不动作（不是按住说话）。
- Control 是「按住说话」：`down` 开，`up` 停并发送；重复 `down`、交叉 source 的 `down/up` 全部 `ignore`。
- 未知 source（非 `'control' / 'alt'`）一律 `ignore`，不抛错、不改变状态。
- `reset()` 只清状态，不产生 action；用于 Space/Esc/失焦/麦克风按钮等**外部**停止路径。

## 4. 返回值与调用方义务（重要）

| action | 渲染层应做 |
|---|---|
| `start` | 调 `startVoice()` 开录音 |
| `stop-insert` | 停录 + 把识别文字填入输入框、**不发送**；置「吞一次 Enter」窗口 |
| `stop-send` | 停录 + 走原自动发送路径 |
| `ignore` | **什么都不做**（尤其 `up('alt')` 不要顺手 stopVoice，否则会把 Alt 点按变成「按住」语义） |

## 5. 单测清单（`selfcheck/voice-gesture.test.mjs`，16/16 通过）

1. `VOICE_TAP_MS` 固定 400。
2. alt 单按开始；再按 `stop-insert`。
3. alt 抬起不动作（连续两次 up 仍 ignore，录音继续到第二次 down）。
4. control 按住 `start` → 松开 `stop-send`。
5. control 抬起无 down 不动作（含连续两次抬起）。
6. 交叉 source：control 录音中 alt down/up 全忽略，control up 仍 `stop-send`。
7. 交叉 source：alt 录音中 control down/up 全忽略，alt 再按仍 `stop-insert`。
8. `reset()` 从 alt 录音复位：下一次 alt down 重新 `start`（不会误判 `stop-insert`）。
9. `reset()` 从 control 录音复位：随后 control up 变 `ignore`。
10. `reset()` 空闲态幂等。
11. 连续两轮 alt：`start/stop-insert` × 2。
12. 快速 alt 双按（down/up/down/up）只产生 `start` + `stop-insert`，其余 `ignore`。
13. control 重复 down 忽略；up 只产生一次 `stop-send`。
14. 未知 source 一律 `ignore` 且不打断既有录音。
15. `now` 注入用于记录 `startedAt`；两个实例状态互不影响。
16. 不传参数时返回新的 `down/up/reset` 状态机（非旧 keydown API）。

## 6. 兼容层决策（需 lead 知悉）

`selfcheck/voice.test.mjs`（P2.3a 既有用例，**不在 P3-B 独占文件清单内**）仍导入并断言旧的按键事件 API（`createVoiceGesture({onStart,onStop,...})` → `keydown/keyup/blur/dispose/isActive/isPending`）。为实现「全量自检不引入新失败」，`createVoiceGesture` 按 options 形状分流：

- 传入 `onStart / onStop / onError / cancelDelayMs` 任一 → 旧按键手势（原实现保留，仅兼容，**新 UI 禁止使用**）；
- 其它（含 `{}` 与 `{ now }`）→ P3 的 `down/up/reset` 状态机（唯一产品路径）。

这样基线 61 项零回归，新契约由 ui-layout 走新分支。将来若删除兼容层，需先迁移/移除 `voice.test.mjs` 的对应断言（当前由 lead 决定是否安排）。

## 7. 与 ui-layout 的接线说明

### 7.1 import 路径

`dist/helper/assets/shell.js` 由 `main.js:2026` 以 `loadFile(dist/helper/assets/floating.html)` 加载；从该文件到插件根 `lib/voice/voice-gesture.js` 的相对路径为：

```js
import { createVoiceGesture } from '../../../lib/voice/voice-gesture.js'
```

（`assets → helper → dist → 插件根`。若 ui-layout 实际把模块并入 helper 资产，则改为对应同名相对路径；模块本身无任何 Node/DOM 依赖，可被直接 import。）

### 7.2 IPC → 手势

`main.js:1936-1979` 的 `orb:voice-hotkey` 已双向转发 `{key:'control'|'alt', down:boolean}`（失焦时补发 `down:false`），渲染层只需映射：

```js
const gesture = createVoiceGesture()

api.onVoiceHotkey((payload) => {
  if (!payload || (payload.key !== 'control' && payload.key !== 'alt')) return
  const { action } = payload.down === true
    ? gesture.down(payload.key)
    : gesture.up(payload.key)
  applyVoiceAction(action)
})
```

### 7.3 action → 渲染层动作（建议实现）

```js
let voiceInsertOnlyUntil = 0

function applyVoiceAction(action) {
  if (action === 'start') {
    if (voiceActive || voiceBusy) { gesture.reset(); return } // 开录被 guard 拒绝 → 模块回空闲
    void startVoice().finally(() => { if (!voiceActive) gesture.reset() }) // 失败也复位
    return
  }
  if (action === 'stop-insert') {
    voiceInsertOnlyUntil = Date.now() + 3000 // 覆盖 stopVoice 的 2.5s 轮询 + 识别回传
    void stopVoice({ clipboard: true }).then(() => {
      prompt.focus()
      // 光标放到末尾：insertPlainText 走 execCommand 时本来就在末尾；
      // 微信直接打字落框的分支建议显式 collapse 到末尾。
      placeCaretAtEnd(prompt)
    })
    return
  }
  if (action === 'stop-send') {
    void stopVoice({ clipboard: true })
  }
}
```

### 7.4 外部停止必须 `gesture.reset()`

以下路径**绕过手势模块**直接停录，停完必须 `gesture.reset()`，否则下一次 Alt down 会被误判为 `stop-insert`：

- Space / Escape 停止（`shell.js:3886-3896`）；
- 麦克风按钮点击停止（当前 `shell.js:3854 → toggleVoice()`；R9 要求改为「停止并插入」，建议点击时 `gesture.reset()` + 走 `stop-insert` 同一路径）；
- 窗口失焦：`main.js` 会对两个键补发 `down:false`，但新契约里 `up('alt')` 是 `ignore`，**不会停掉 alt 录音**。渲染层需监听 `window.blur`：若 `gesture.state().recording !== null`，先记录是否为 alt，再 `gesture.reset()` 并停录（alt → 插入不发送，control → 发送，与现状一致）。随后到达的 IPC `control up` 已无录音，返回 `ignore`，无副作用。

### 7.5 `stop-insert` 防自动发送（渲染层责任，属 ui-layout）

依据 `p3-c-voice.md` §2.2/§4.1.2：微信识别完成后会把文字打进焦点控件并**尾随一个 Enter**，命中 `#prompt` keydown Enter 处理器（`shell.js:3766-3772`）→ `requestSubmit()` → 自动发送。建议：

```js
prompt.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || isComposing(event)) return

  // 只吞一次：吞掉后立即清标志；3s 内没有 Enter 则自然过期。
  if (voiceInsertOnlyUntil !== 0 && Date.now() <= voiceInsertOnlyUntil) {
    voiceInsertOnlyUntil = 0
    event.preventDefault()
    event.stopPropagation()
    return
  }
  event.preventDefault()
  composer.requestSubmit()
})
```

- 窗口从 `stop-insert` **发起时**开始计 3s（覆盖 `stopVoice` 最长 2.5s 的文字轮询 + 识别回传余量），不是从文字落框时开始。
- 只吞一次；用户 3s 内有意按 Enter 的第一枪可能被吞，再按一次即可发送（`p3-c` §4.1.2 已列为可接受代价）。
- 该机制依赖「尾随 Enter」假说（代码级旁证强、真机未证，见 `p3-c` §6.1）。若真机证明 Enter 只在「注入键自然释放」后出现，窗口可收紧到 1s；若完全不补 Enter，建议把吞键限制为「文字刚落框后的首个小窗口」，避免误吞用户主动 Enter。

## 8. 验证记录

| 命令 | 结果 |
|---|---|
| `node --check lib/voice/voice-gesture.js` | exit 0 |
| `node --check bundle-v2/lib/voice/voice-gesture.js` | exit 0 |
| `node --test selfcheck/voice-gesture.test.mjs` | **16/16 pass** |
| `node --test selfcheck/*.test.mjs` | **77/77 pass**（基线 61 + 新增 16；本机未锁屏，SendInput 用例正常通过） |

## 9. 风险 / 未做

1. **跨目录 ESM import 未在真机验证**：现有 `shell.js` 只 import 同目录模块；从 `dist/helper/assets` 指向插件根 `lib/` 的 `file://` 模块导入需 ui-layout 在浮球页加载时确认一次（Electron `loadFile` + ES module 的既有同目录导入工作正常）。若被 CSP/CORS 拒绝，备选是把该纯模块随资产一起放入 `dist/helper/assets/`（需 A 同步）。
2. **Enter 吞键假说未真机证实**（见 §7.5），3s 窗口与「只吞一次」需真机校准。
3. **兼容层**让模块同时承载两套 API（§6）；若 lead 决定清理旧测试断言，可再简化。
4. 未做真机/渲染层实测（不在本线范围）：本线只交纯模块、单测与接线说明；`injector.ps1` 未改，无真机证据表明需要改注入协议。
5. `state()` 是辅助只读接口，不属于固定契约；ui-layout 可忽略，但不建议删除（失焦兜底需要判断当前是否 alt 录音）。

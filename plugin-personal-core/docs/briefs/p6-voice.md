# P6 语音输入修复（任务书）

## 背景

浮窗（`plugin-personal-core` 的 orb 融合版 helper，Electron）里有两套语音输入：

- **右 Ctrl 按住说话**：按下右 Ctrl 开始（注入微信桌面版语音键），松开停止；
- **右 Alt 点按切换**：按一次开始、再按一次停止。

底层注入器 `lib/voice/injector.ps1` 只做一件事：向系统注入 **左 Ctrl + 左 Win 按下/松开**（微信桌面版「Ctrl+Win 语音输入」热键）。右 Ctrl / 右 Alt 只是我们自己的本地触发器，不注入给微信。

历史轮次（P2.3）曾实现「停止后文字回到浮窗输入框」，P3 又加了 stop-insert 语义与「尾随 Enter 只吞一次」等逻辑；本轮用户实测发现多处回归/失效。

## 用户实测反馈（原文要点，2026-12-09）

1. **右 Ctrl**：按住能激活录音（微信语音球出现），**松开停止后不自动发送**；而且文本**不能编辑、回车也发不出去**。
2. **右 Alt**：整个功能无效——按下时浮窗按钮状态切换「表面上看对」，但**微信的语音小圆球没有出现**（说明注入器没被真正触发/没有模拟按下）；松开后**稍有延迟**；再按一次切换回来后**输入框没有内容**（stop 没把文字插进来）。
3. 期望：按住说话松开后**自动发送**（恢复之前的行为）；至少文本必须落进输入框、可编辑、回车能发送。

## 相关文件（都在 `plugin-personal-core/`，同时改 `dist/` 与 `bundle-v2/`）

| 文件 | 职责 |
|---|---|
| `lib/voice/injector.ps1` | 注入左 Ctrl+左 Win 按下的常驻 PowerShell（行协议 PING/VOICE\|start/VOICE\|stop/QUIT） |
| `lib/voice/injector.js` | 注入器进程管理（单例、队列、`held` 状态机、8s 超时、崩溃恢复） |
| `lib/voice/voice-gesture.js` | 手势状态机（decision：start/stop/toggle；右 Ctrl 按住、右 Alt 点按） |
| `dist/helper/lib/main.js` | 轮询键盘状态（约 1930–2000 行：`VK_RCONTROL=163` / `VK_RMENU=165`，仅 `win.isFocused()` 时轮询），把 `orb:voice-*` 事件推给页面 |
| `dist/helper/assets/shell.js` | 页面侧语音交互：`startVoice` / `stopVoice` / `recoverFromClipboard` / `toggleVoice` / `applyVoiceBadge` / `applyVoiceHold` / `acceptVoicePrompt`（约 3000–3300 行），以及 `voiceInsertOnlyUntil` 与尾随 Enter 处理 |
| `dist/helper/preload.cjs` | `voiceStart` / `voiceStop` / `voiceState` IPC |
| `selfcheck/voice.test.mjs` | 现有语音单测（会发 SendInput 的用例在锁屏下会失败，属环境性） |

## 必须查清的根因（逐条回答，带文件:行号）

A. **右 Alt 为什么不触发注入**：
   - `main.js` 的键盘轮询是否真的把 VK_RMENU 映射成手势事件？是否只在 `win.isFocused()` 时轮询，而按 Alt 时焦点已经不在浮窗？
   - `voice-gesture.js` 的 Alt 分支是否被 `ignore`（例如 Alt 组合键被认为修饰键而跳过）？
   - 状态切换看起来对但注入器没动：是 shell 只改了 badge 没真正调 `startVoice`，还是 `startVoice` 里 `await` 失败被吞？

B. **右 Ctrl 松开后为什么不能编辑/回车/自动发送**：
   - 停止时是否释放了注入器（`held=false`）？
   - 文字是从剪贴板恢复还是等微信粘贴？如果走 `recoverFromClipboard`，轮询窗口是否够？
   - 停止后焦点是否仍在微信（浮窗未重新聚焦），导致键盘事件进不了 textarea？
   - `voiceInsertOnlyUntil` / 尾随 Enter 的状态是否会吞掉用户手动回车？
   - 是否 auto-send 逻辑存在但被 `send()` 前置条件挡掉（例如 `prompt.disabled`、`composer.sending`）？

C. **性能**：Alt 松开后延迟（用户感知 "稍微有点延迟"）——是轮询间隔（现在多少 ms）还是 IPC 串行队列造成？

## 修复要求

1. **右 Ctrl（按住说话）**：松开 → 停止注入 → 文字插入 composer → **自动发送**（恢复旧行为）。若 800ms 内没有拿到文字，不得卡住输入框（必须恢复可编辑状态）。
2. **右 Alt（点按切换）**：第一次按 → 真正调用 `voiceStart()`（微信语音球必须出现）；第二次按 → 停止 → 文字插入 composer，**不自动发送**（可编辑、回车发送）。
3. **麦克风按钮点击**：保持「插入不发送」（P3 已定）。
4. 任何路径都必须在停止后：释放注入器、恢复 textarea 可编辑、焦点回到浮窗、`voiceBadge` 状态归位。
5. 若拿不到文字（剪贴板为空/微信没响应），给出可见状态提示（不要静默），并保证输入框可用。
6. 轮询延迟可下调（例如 80→40ms），但不得让 CPU 明显升高；Alt 松开延迟目标 <250ms。

## 验证要求（必须做）

1. `node --check` 所有改动文件；`node --test selfcheck/*.test.mjs`（锁屏环境 SendInput 失败可跳过，但新增的纯逻辑用例必须全绿）。
2. 为「Alt 触发 start」「Ctrl 松开自动发送」「停止后 textarea 可编辑」「尾随 Enter 只吞一次」加**纯逻辑单测**（假 injector / 假 api，不发真实按键）。
3. 真机自测（你能做的）：写一个临时脚本（放 `tmp/`，不进发布包）直接调 `VoiceInjector.start()/stop()` 观察微信语音球是否出现、`status()` 是否正确；至少证明注入器本身工作。
4. **不要**改 `dist/helper/lib/main.js` 里的 CDP 调试端口（没有就没有，不要加）；不要在发布代码里留 TODO 日志。
5. 改完同步 `dist/` 与 `bundle-v2/` 同名文件（host/helper 两套），更新版本号到 `0.9.4-p6.1`（`package.json` + `bundle-v2/package.json`），并跑 `devtools/verify-parity.mjs`。

## 交付

- 改动清单（文件:行号 + 一句话）；
- 根因结论（A/B/C 逐条）；
- 测试输出原文（check/selfcheck/parity/真机注入器脚本输出）；
- 未验证项（需要我或用户真机确认的部分）写清楚。

**上报纪律**：完成后用 send_message 给 lead 一句话结论 + 关键文件路径；不要重启 DSH，不要动 desktop profile 安装（lead 负责 reload）。

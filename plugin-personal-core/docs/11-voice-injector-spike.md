# 11 · 语音注入器 spike（P2.3a）

> 目标：验证「用合成按键让微信内置语音输入进入/退出按住说话状态」这条链路在本机可行，
> 并交付可复用的底层注入器与右 Ctrl / 右 Alt 手势模块。
> 本轮**不做** UI 接线、不做全局键盘钩子、不做微信端到端实测（按任务书划界）。

## 1. 交付物

| # | 文件 | 说明 |
|---|---|---|
| 1 | `lib/voice/injector.ps1` | 常驻 Windows PowerShell 注入器，stdin/stdout 行协议，SendInput 扫描码注入 |
| 2 | `lib/voice/injector.js` | `VoiceInjector` 管理器：串行队列、超时、崩溃恢复、dispose |
| 3 | `lib/ui/voice-gesture.js` | `createVoiceGesture()`：右 Ctrl / 右 Alt 按住说话手势（纯模块，无 DOM 依赖） |
| 4 | `selfcheck/voice.test.mjs`、`devtools/voice-spike.mjs` | 自检（含真跑一次 ps1 协议）+ 真机 spike（GetAsyncKeyState 第三方采样） |
| 5 | `plugin-personal-core/docs/11-voice-injector-spike.md`、`plugin-personal-core/NOTICE.md` | 本文档 + 第三方借鉴登记（MIT） |

`package.json` 的 `check` 已追加：`lib/voice/injector.js`、`lib/ui/voice-gesture.js`、`devtools/voice-spike.mjs`。
`devtools/` 不在 `files` 名单内，不随插件发布。

## 2. 协议

`injector.ps1` 启动后**只打印一次** `READY|1`，之后逐行读 stdin：

| 输入 | 行为 | 输出 |
|---|---|---|
| `PING` | 心跳 | `OK|PONG` |
| `VOICE|start` | 按下左 Ctrl → 按下左 Win；已按住时幂等 | `OK|start` |
| `VOICE|stop` | 松开左 Win → 松开左 Ctrl；未按住时幂等 | `OK|stop` |
| `QUIT` | 释放按键后退出 | `BYE` |
| 其他任何内容 | 不执行任何按键操作 | `ERR|unknown command` |

命令大小写敏感；空行忽略。只接受上表四条命令——脚本里没有任何「执行任意命令/发送任意键」的入口。

## 3. 按键与扫描码

- 注入方式：`user32!SendInput` + `KEYEVENTF_SCANCODE`（`0x0008`），扫描码由 `MapVirtualKey` 等价的固定表给出，
  这样目标程序收到的是「物理键盘」语义的按键，与参考实现 `vendors/shimiei--dsh-wetype-voice-20261207/lib/injector.ps1`
  的 `KEYEVENTF_SCANCODE` 用法一致（见 NOTICE.md）。
- 左 Ctrl：扫描码 `0x1D`，**不带** `KEYEVENTF_EXTENDEDKEY`。
- 左 Win：扫描码 `0x5B`，**带** `KEYEVENTF_EXTENDEDKEY`（Win 键属于扩展键；不带会被部分程序识别成别的键）。
- 顺序：按下时 **Ctrl → Win**；释放时 **Win → Ctrl**（严格逆序，避免「Win 还按着就松 Ctrl」产生 Win 单键语义）。
- SendInput 必须返回注入的事件数；少于请求数时脚本报 `ERR|…` 并**不再认为已按住**（`Held=false`），
  避免「以为按下了其实没按下」的状态漂移。

## 4. 退出路径与卡键防护

任何路径退出都不能把用户键盘留在「Ctrl+Win 按住」：那会让系统把每次按键都当成 Ctrl+Win 组合。

| 路径 | 防护 |
|---|---|
| `QUIT` | 先显式释放，再 `BYE`，再退出 |
| stdin 关闭（父进程 dispose/崩溃） | `ReadLine` 返回 `$null` → 退出循环 → `finally` 无条件释放 |
| 未捕获异常 | 同上 `finally` |
| Ctrl+C / 关闭控制台 | `SetConsoleCtrlHandler` 注册的 C# 回调里先 `ReleaseAll`（Win up → Ctrl up），再返回 false 走默认终止 |
| 管理器侧命令超时（8s） | 不发 `kill` 先关 stdin，让脚本自己走 `finally` 释放并退出；1s 后仍未退出才 `kill`（`kill` 不执行 `finally`，只作最后手段） |
| 子进程在「按住」状态意外死亡 | 管理器记 `recoverNextSpawn`，下次拉起时设 `PC_VOICE_RECOVER=1`，脚本在 `READY` 之前先补发一次 key-up |
| 手势模块 `blur` / `dispose`（UI 层） | 按住中失焦或卸载时补 `onStop` → 管理器 `stop()` |

`PC_VOICE_RECOVER=1` 的语义是「上次可能没释放干净，先补放一次再工作」；`start` 会把它清掉。

## 5. 模块接口

```js
import { VoiceInjector } from './lib/voice/injector.js'

const injector = new VoiceInjector({ scriptPath: '/abs/path/lib/voice/injector.ps1', log: console.log })
await injector.start()   // 按下（重复调用幂等）
await injector.stop()    // 松开（重复调用幂等）
injector.status()        // { running: boolean, held: boolean, childPid: number | null }
await injector.dispose() // 先 stop 再 QUIT，之后拒绝复用
```

```js
import { createVoiceGesture } from './lib/ui/voice-gesture.js'

const gesture = createVoiceGesture({
  onStart: () => injector.start(),
  onStop: () => injector.stop(),
  onError: (error) => console.warn(error),
  cancelDelayMs: 120,
})
window.addEventListener('keydown', gesture.keydown)
window.addEventListener('keyup', gesture.keyup)
window.addEventListener('blur', gesture.blur)
// 卸载：removeEventListener ×3，然后 gesture.dispose()
```

手势语义（第一版，只在有焦点的窗口内监听）：

- 右 Ctrl 或右 Alt 按下（非 auto-repeat）后等 `cancelDelayMs`（默认 120ms）才 `onStart`；
- 等待期内松开右修饰键、按下任何其他键、或窗口失焦 → 取消，不触发；
- 已触发后松开右 Ctrl 或右 Alt、或失焦、或 `dispose()` → `onStop`；
- 不调用 `preventDefault`，是否拦截按键由 UI 层决定；Space/Esc 停止也归 UI 层。

## 6. 测试与真机证据

### 6.1 静态检查与自检

```
$ npm.cmd run check
> ... node --check lib/voice/injector.js && node --check lib/ui/voice-gesture.js && node --check devtools/voice-spike.mjs
check-exit=0

$ node --test selfcheck/voice.test.mjs
✔ 20 项全部通过（含真跑一次 injector.ps1：READY→PING→start→stop→unknown→QUIT，1.5s）
ℹ tests 20  ℹ pass 20  ℹ fail 0

$ npm.cmd run selfcheck
ℹ tests 99  ℹ pass 99  ℹ fail 0  ℹ duration_ms 4140
selfcheck-exit=0
```

`selfcheck/voice.test.mjs` 中真跑 ps1 的用例会**真实按下并立刻释放** Ctrl+Win（毫秒级），
不聚焦任何窗口；状态机用例全部用假 spawn，不碰真实键盘。

### 6.2 真机 spike（`node devtools/voice-spike.mjs`）

采样方式：spike 起**独立的 PowerShell 进程**调 `GetAsyncKeyState(0xA2)`（左 Ctrl）与
`GetAsyncKeyState(0x5B)`（左 Win），连续采样 3 次。这样「按键确实处于按下状态」由注入器之外的
第三方观察者证明，而不是注入器自报。两次独立运行结果一致（22/22）。

原始输出（第一次运行，pid 27080；第二次 pid 43184，仅 pid 不同）：

```
注意：spike 会真实按下/释放 Ctrl+Win（全局按键），请勿在此期间使用键盘。

[status] {"running":true,"held":true,"childPid":27080}
PASS VOICE|start 后 running=true 且 held=true — {"running":true,"held":true,"childPid":27080}
PASS 重复 start 幂等（进程未重建） — pid 27080 → 27080

[管理器 · 按住中] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=DOWN|win=DOWN
  SAMPLE|2|ctrl=DOWN|win=DOWN
  SAMPLE|3|ctrl=DOWN|win=DOWN
PASS 按住中 3 次采样均为 DOWN — DOWN/DOWN,DOWN/DOWN,DOWN/DOWN
PASS VOICE|stop 后 held=false — {"running":true,"held":false,"childPid":27080}

[管理器 · 释放后] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=UP|win=UP
  SAMPLE|2|ctrl=UP|win=UP
  SAMPLE|3|ctrl=UP|win=UP
PASS 释放后 3 次采样均为 UP — UP/UP,UP/UP,UP/UP
PASS 重复 stop 幂等、再次 start 仍 running — {"running":true,"held":true,"childPid":27080}

[管理器 · 第二次释放后] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=UP|win=UP
  SAMPLE|2|ctrl=UP|win=UP
  SAMPLE|3|ctrl=UP|win=UP
PASS 第二次 stop 后采样均为 UP — UP/UP,UP/UP,UP/UP
[injector] 语音注入器退出（code=0）
PASS dispose 后 running=false — {"running":false,"held":false,"childPid":null}
PASS dispose 后 childPid 已清空 — quit 前 pid=27080，之后 pid=null

[管理器 · QUIT 后] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=UP|win=UP
  SAMPLE|2|ctrl=UP|win=UP
  SAMPLE|3|ctrl=UP|win=UP
PASS QUIT 后采样均为 UP — UP/UP,UP/UP,UP/UP

=== B1 直连脚本：按住状态下 QUIT ===
PASS [B1 QUIT] start 响应 — OK|start

[B1 QUIT · 按住中] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=DOWN|win=DOWN
  SAMPLE|2|ctrl=DOWN|win=DOWN
  SAMPLE|3|ctrl=DOWN|win=DOWN
PASS [B1 QUIT] 按住中采样为 DOWN — DOWN/DOWN,DOWN/DOWN,DOWN/DOWN
PASS [B1 QUIT] QUIT 响应为 BYE — BYE
PASS [B1 QUIT] 观察到 BYE 行 — BYE
PASS [B1 QUIT] 退出（超时前） — {"code":0,"signal":null}
PASS [B1 QUIT] 退出码 0 — code=0 signal=null

[B1 QUIT · 退出后] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=UP|win=UP
  SAMPLE|2|ctrl=UP|win=UP
  SAMPLE|3|ctrl=UP|win=UP
PASS [B1 QUIT] 退出后采样为 UP — UP/UP,UP/UP,UP/UP

=== B2 直连脚本：按住状态下关闭 stdin（EOF）===
PASS [B2 EOF] start 响应 — OK|start

[B2 EOF · 按住中] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=DOWN|win=DOWN
  SAMPLE|2|ctrl=DOWN|win=DOWN
  SAMPLE|3|ctrl=DOWN|win=DOWN
PASS [B2 EOF] 按住中采样为 DOWN — DOWN/DOWN,DOWN/DOWN,DOWN/DOWN
PASS [B2 EOF] 退出（超时前） — {"code":0,"signal":null}
PASS [B2 EOF] 退出码 0 — code=0 signal=null

[B2 EOF · 退出后] 独立进程 GetAsyncKeyState 采样：
  SAMPLE|1|ctrl=UP|win=UP
  SAMPLE|2|ctrl=UP|win=UP
  SAMPLE|3|ctrl=UP|win=UP
PASS [B2 EOF] 退出后采样为 UP — UP/UP,UP/UP,UP/UP

断言汇总：通过 22/22
```

要点：B1/B2 **绕过管理器的 stop-first**，直接驱动脚本，证明「按住状态下 QUIT」与「按住状态下父进程关管道」
这两条脚本级退出路径本身就会释放按键。

## 7. 微信链路的前置条件（本轮未实测）

依据 `docs/10-voice-input-research.md`：微信 4.2.0.53 自带「按住 Ctrl+Win 说话」，需要

1. 微信聊天窗口在前台且输入框有光标；
2. 系统/微信侧没有关闭该快捷键；
3. 注入进程与微信处于同一权限层级（见 §8 UIPI 限制）。

本 spike 只验证「能真实按下并释放 Ctrl+Win」，**没有**对微信说话，原因有二：
注入的按键是全局的，spike 运行时的焦点在终端，贸然触发会让微信在不该录音的时候录音；
端到端验证需要 UI 层先保证焦点与恢复策略（P2.3b）。

## 8. 已知限制 / 未验证项

| 项 | 状态 | 说明 |
|---|---|---|
| 真实 Ctrl+C | **未自动验证** | 发 `CTRL_C_EVENT` 会波及同控制台的宿主进程（可能把测试自身的 shell 一起结束），风险大于收益。释放逻辑与 `finally` 共用同一函数，`SetConsoleCtrlHandler` 注册成功（脚本能打出 `READY` 即已过注册行）。人工验证方法：在独立控制台直接运行 `injector.ps1`，发 `VOICE|start` 后按 Ctrl+C，再用 `GetAsyncKeyState` 或任意热键工具确认 Ctrl/Win 已松开。 |
| 微信端到端 | 未做（按任务书） | 见 §7。 |
| 全局手势（微信窗口无焦点时） | 未做 | 本版只在有焦点的窗口内监听；全局需要键盘钩子，任务书划界之外。 |
| 管理员权限窗口（UIPI） | 未验证 | 若目标窗口以管理员身份运行，普通权限进程的 `SendInput` 会被 UIPI 拦掉。微信通常非管理员；若用户以管理员启动微信，需同权限运行 DSH。 |
| 多实例并发 | 未验证 | 管理器按「一个实例一个子进程」设计；同时开两个注入器会各自按键，释放两次通常无害，但没有专门测试。 |
| 按住时长 | 无上限（设计如此） | 管理器只在**命令**层面有 8s 超时；按住后不发命令不会超时。兜底依赖 UI 层 `stop`/`blur`/`dispose` 与脚本的退出释放。P2.3b 可考虑加「最长按住时长」保护。 |
| 输入法/远程桌面/游戏全屏 | 未验证 | 未测。 |
| 音频/转写 | 不涉及 | 注入器不碰音频、不写用户目录、不记录任何转写内容；`log` 只输出进程与按键状态。 |

## 9. 调试记录（本轮真实踩到的坑）

1. **PowerShell 5.1 按 ANSI 读取无 BOM 的 `.ps1`**：首版脚本中文注释被按 GBK 解码，导致整份脚本
   `ParserError`（`表达式中缺少右“)”` 等一串报错，`READY` 都没打印。写完后补 UTF-8 BOM
   （`EF BB BF`）即恢复；`selfcheck/voice.test.mjs` 已加 BOM 回归断言，后续任何编辑都必须复查 BOM 仍在。
2. **本机没有 `pwsh` 7**：`pwsh` 命令不存在（`CommandNotFoundException`），只有 Windows PowerShell 5.1
   （`5.1.26100.9818`）。管理器 shell 列表顺序改为 `['powershell', 'pwsh']`，逐个尝试、失败聚合上报。
3. **PS 5.1 没有 `[Console]::CancelKeyPress`**（属性不存在）：改用 C# P/Invoke `SetConsoleCtrlHandler`
   + 静态委托，退出路径才能覆盖 Ctrl+C/关控制台。
4. **spike 首跑 5 条 FAIL 是采样解析 bug**：`SAMPLE|1|ctrl=DOWN|win=DOWN` 被整段当成值（`ctrl=DOWN` ≠ `DOWN`），
   原始输出其实完全正确。修法：剥掉 `ctrl=` / `win=` 前缀再比较。
5. **`status().childPid` 曾返回 `undefined` 而不是 `null`**：`running` 用 `Boolean(this.child)` 判断，
   进程已退出但引用未清；改为 `child.exitCode === null` 判定并显式返回 `null`。
6. **管理器 `dispose()` 会先 stop 再 QUIT**，因此「QUIT 时是否释放按键」不能用管理器测：
   必须在 spike 里绕过管理器直连脚本（B1/B2 两个用例）。

## 10. 结论与下一步

- 结论：**底层注入可行性已验证**。真机 22/22 断言通过，两次独立运行一致；按键按下/释放由独立进程的
  `GetAsyncKeyState` 证明；协议、幂等、崩溃恢复、退出释放、手势状态机均有自动化覆盖。
- 下一步（P2.3b，不在本轮）：
  1. UI 接线：浮球/聊天窗的按住说话按钮与右 Ctrl/Alt 手势接到 `VoiceInjector`；
  2. 焦点策略：注入前确认微信窗口在前台（或用户明确选择「先切到微信再开始」），失败时给可读提示；
  3. 最长按住时长与异常看门狗；
  4. 全局手势（若确认需要）再评估键盘钩子，或改用可配置的窗口内手势。

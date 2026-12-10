# 任务书：P2.3a 语音注入器 spike（右 Ctrl/Alt → 微信 Ctrl+Win）

## 背景
用户要求（m04151，已批准）：在指挥官浮球上做圆形语音按钮；点按开始/再点或 Space 停止；用**右 Ctrl/Alt 按住说话**作为本地手势，映射成微信桌面版的 `Ctrl+Win` 语音输入快捷键。第一版只在浮球/聊天窗有焦点时监听，不做全局键盘钩子。

本任务只做**可复用的底层 spike**，不改 UI、不装插件：
1. 常驻 PowerShell 注入器：能按住/释放微信 `Ctrl+Win`；
2. Node 管理器：单例、串行、自动重启、dispose 释放；
3. 渲染层手势模块：右 Ctrl/Alt 按下延迟 120ms 启动，其他键取消，松开停止；
4. 单测 + 真机键状态探针。

## 环境事实
- 工作区：`D:\Codes\DSH小插件`；插件目录：`D:\Codes\DSH小插件\plugin-personal-core`。
- 已有可参考实现（MIT，必须改写并署名，不直接整文件复制）：
  - `D:\Codes\DSH小插件\vendors\shimiei--dsh-wetype-voice-20261207\lib\injector.ps1`
  - `...\lib\injector.js`
  - 关键：`SendInput` + `KEYEVENTF_SCANCODE`；左 Ctrl 扫描码 `0x1D`，左 Win 扫描码 `0x5B` + `KEYEVENTF_EXTENDEDKEY`。
- Node v24.20.0；`pwsh` 与 `powershell` 均可用；`npm.cmd`。
- 微信桌面版 4.2.0.53，`D:\Program Files\Tencent\Weixin\Weixin.exe`，当前运行中；语音输入快捷键 `Ctrl+Win`（按住说话）。
- 不要改 `C:\Users\sir_c\.dsh` 下已安装 profile，不要 `plugin_manager` 重载；本任务只写插件源码与测试。
- 不新增 npm 依赖；只用 Node 内置模块。

## 交付物（全部在 `plugin-personal-core/` 下）
### 1. `lib/voice/injector.ps1`
常驻进程，UTF-8 行协议：
- 启动输出 `READY|1`（只一次）。
- `PING` → `OK|PONG`
- `VOICE|start` → 若未按住：发送左 Ctrl down、左 Win down；→ `OK|start`；幂等。
- `VOICE|stop` → 若按住：发送 Win up、Ctrl up（逆序）；→ `OK|stop`；幂等。
- `QUIT` → 释放（若按住）→ `BYE`，退出。
- 未知命令 → `ERR|unknown command`，不崩。
- `finally`/Ctrl+C/管道关闭时**必须释放**，不能卡 Win/Ctrl。
- 只允许这四个命令；不要接受任意热键字符串（防注入）。
- 注释写清扫描码来源与 MIT 参考实现出处。

### 2. `lib/voice/injector.js`
导出 `VoiceInjector`：
- `constructor({ scriptPath, log })`
- `async start()`：确保子进程已 READY；发 `VOICE|start`；串行队列，重复 start 不重复按。
- `async stop()`：发 `VOICE|stop`；重复 stop 安全。
- `status()`：`{ running, held, childPid }`
- `async dispose()`：先 stop（尽力），再 QUIT，超时 kill；退出后不再拉起。
- 子进程退出：清状态；下次 start 自动重启；错误信息中文可读，不把 stderr 全量抛给用户。
- 仅 Windows；非 win32 抛中文错误。
- 超时 8s；命令失败要 reject，不能静默。
- 不记录转写/音频内容。

### 3. `lib/ui/voice-gesture.js`
纯函数模块（不依赖 DOM/Electron），供后续球 UI 使用：
`createVoiceGesture({ onStart, onStop, cancelDelayMs = 120 })` 返回：
- `keydown(event)`：`event.code === 'ControlRight' || 'AltRight'` 且非 repeat → 启动 120ms 计时；计时到 `onStart()`；若 120ms 内有其他键 → 取消。
- `keyup(event)`：右 Ctrl/Alt 松开且已 active → `onStop()`；计时中松开 → 取消。
- `blur()`：active → stop；pending → 取消。
- `dispose()`：清理计时与状态。
- `isActive()`；`isPending()`。
- 说明：Space/Esc 停止由 UI 层处理，不放进本模块。
- 不调用 `preventDefault`（由调用方决定）。

### 4. 测试
- `selfcheck/voice.test.mjs`：node:test，覆盖：
  - 120ms 后 start；提前 keyup 不 start；
  - 其他键取消 pending；active 时 keyup stop；blur stop；dispose 清理；
  - 左右 Ctrl 区分（`ControlLeft` 不触发）。
- 若 `VoiceInjector` 可注入 fake spawn 更好；至少测 `status()`/重复 start/stop 的状态机。
- `devtools/voice-spike.mjs`（不进发布包）：
  - 启动 `VoiceInjector`，`start()`，用 PowerShell `GetAsyncKeyState(0x11/0x5B)` 采样 3 次打印 ctrl/win 状态，`stop()`，再采样 3 次；
  - 断言按下时 ctrl/win 为按下、停止后为松开；
  - 结束后 `dispose()`，进程退出码 0；失败打印原因并退出 1。
- 真机跑一次 `node devtools/voice-spike.mjs`，把原始输出贴回报。**不要**尝试自动对微信说话（需要麦克风/人工），只验证键状态。
- `package.json` 的 `check` 脚本追加新 JS 文件；`selfcheck` 自动跑 `selfcheck/*.test.mjs`。

### 5. 文档
- `plugin-personal-core/docs/11-voice-injector-spike.md`：协议、扫描码、测试输出、微信前置条件、已知限制（第一版仅焦点内手势；微信未运行时无法转写；合成键被安全软件拦截的可能）。
- 在 `plugin-personal-core/NOTICE.md`（若无则创建）加一段：参考 `shimiei/dsh-wetype-voice`（MIT）的 SendInput 扫描码思路，本实现为改写。

## 验收
1. `node --check` 所有新增/修改 JS 通过；`npm run check` 通过。
2. `node --test selfcheck/voice.test.mjs` 全绿；全量 `npm run selfcheck` 不回归。
3. `node devtools/voice-spike.mjs` 真机输出证明 ctrl/win 按下→释放，退出码 0，无卡键。
4. 代码里没有 UI/Electron/插件安装改动；没有新依赖；没有把用户路径写死（脚本路径由 `import.meta.url` 解析）。
5. 回报：改动文件清单、测试原始输出、spike 原始输出、未验证项。

## 上报纪律
- 完成后用一段话回报；不要只写“已完成”。
- 失败时说清失败命令、报错原文、已尝试的替代方案。
- 不要修改本任务书之外的文件；不要提交 git。

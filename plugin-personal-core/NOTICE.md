# NOTICE

本文件记录 `@local/dsh-personal-core` 中借鉴/参考的第三方实现与其许可证。除下表列出的部分外，
本插件源码均为本仓库自行编写。

## 1. 语音注入器（P2.3a，`lib/voice/injector.ps1` / `lib/voice/injector.js`）

| 项 | 内容 |
|---|---|
| 参考实现 | dsh-wetype-voice（`lib/injector.ps1`、`lib/injector.js`） |
| 版本 | 0.2.0 |
| 出处 | https://github.com/shimiei/dsh-wetype-voice ；本工作区参考源码副本：`vendors/shimiei--dsh-wetype-voice-20261207/` |
| 许可证 | MIT，Copyright (c) 2026 dsh-wetype-voice contributors |
| 借鉴方式 | **改造借鉴**（非逐行移植）：沿用「SendInput + `KEYEVENTF_SCANCODE` 注入扫描码」「按下左 Ctrl(0x1D) 再按下左 Win(0x5B，带 `KEYEVENTF_EXTENDEDKEY`)」的按键思路，以及「常驻 PowerShell 子进程 + stdin/stdout 行协议」的形态。 |
| 本实现的差异 | 协议只有 `PING` / `VOICE|start` / `VOICE|stop` / `QUIT` 四条（参考实现是 `SEND|hotkey|guard|lead|mode`）；把整组热键拆成可独立控制的 down/up（参考实现只发整组）；未移植参考实现的 WeType 窗口探测、鼠标事件、`hotkey` 名称表。`injector.js` 的串行队列、崩溃恢复补发释放、超时兜底均重新实现。 |
| 冻结声明 | 只借鉴思路，不随上游升级；上游协议/API 变化时本插件无需同步。 |

MIT 许可证全文：

```
MIT License

Copyright (c) 2026 dsh-wetype-voice contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 2. 其他

本插件当前不包含其他第三方代码。若后续引入，按「直接复用 / 改造借鉴 / 仅参考」逐项登记到本文件。

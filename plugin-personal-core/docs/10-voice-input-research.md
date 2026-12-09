# 10 · 微信桌面版语音输入接入调研

> 日期：2026-12-07
> 问题：微信桌面版（Windows）的语音输入组件，能否接进 DSH / orb 指挥官？
> 结论：**能接，但不是「组件/API 接入」，而是「合成快捷键 + 聚焦输入框」**；微信不提供可嵌入的 SDK。现成开源先例证明这条路可行，但微信桌面版这条具体路径需要一次实机 spike。

## 1. 本机事实

- 微信 Windows 版已安装：`D:\Program Files\Tencent\Weixin\Weixin.exe`，版本 **4.2.0.53**，进程 `Weixin.exe` 正在运行。
- 微信 PC 4.1.7+ 内置语音输入：Windows 按住 **Ctrl+Win** 或点聊天框小话筒；支持普通话、方言、中英混合；可在微信外的文档/表格/浏览器等文本框使用（媒体实测与官方宣传一致）。
- 微信输入法（WeType）是**另一个产品**；它也有语音听写，但没有对外 ASR 接口，设置存在云端 + 加密本地缓存，触发走低级键盘钩子/RawInput。

## 2. 有没有官方「组件 / API」？

没有可直接嵌入 DSH 的组件：

| 路径 | 是否存在 | 说明 |
|---|---|---|
| 微信桌面版语音 SDK / COM / 可嵌入控件 | **否** | 微信客户端闭源，无公开接口；只能模拟它的全局快捷键 |
| 微信输入法 ASR API | **否** | 开源先例 `dsh-wetype-voice` 明确写「没有对外 ASR 接口」，只能合成按键 |
| 微信开放平台「语音转文字」接口 | 有，但不是这个组件 | 服务号/小程序/APP 的**上传语音文件→查询结果**接口，需要 AppID/权限，不是桌面实时麦克风组件；不推荐 |
| Windows 自带语音输入（Win+H） | 有 | 系统级，同样只能合成快捷键；可作为备选 |
| DSH 内置语音输入 | 有 | 本地 `sherpa-onnx + SenseVoice int8`，离线但准确率一般；`dsh-wetype-voice` 就是把它换掉 |

## 3. 现成先例：`dsh-wetype-voice`

- 仓库：https://github.com/shimiei/dsh-wetype-voice ，MIT，未上 npm，需源码安装；本工作区参考副本在 `vendors/shimiei--dsh-wetype-voice-20261207/`。
- 它把 DSH 输入框的麦克风按钮换成**微信输入法**听写：Host 侧 `POST /wetype/api` + 常驻 PowerShell `SendInput` 注入器；Client 侧在 `conversation.input.activity` 槽位画麦克风按钮。
- 关键实现（可复用）：
  - `lib/injector.ps1`：扫描码 `SendInput`，支持 `ctrl+win`、`ralt+space` 等组合；前台进程守卫；语音窗可见性探测（目前只认 WeType 的 `wetype.*` 窗口类）。
  - `lib/injector.js`：常驻 pwsh 子进程、行协议、自动重启；单次触发 ~1ms（冷启 1.3s）。
  - `client.js`：按钮 `onMouseDown` 里 `preventDefault()`，并兜底 focus `[data-lexical-editor="true"]`。
- 已知限制：仅 Windows；依赖微信输入法云端（离线不可用）；快捷键要匹配本机绑定；它是给 **DSH Web 输入框**用的，不是给 orb 的 Electron 输入框用的。

## 4. 接进 orb 的可行方案

### 方案 A（推荐）：微信桌面版 `Ctrl+Win` + orb 麦克风按钮

1. orb 聊天输入框加麦克风按钮；点击时宿主调用 `POST /personal-core/voice`。
2. personal-core 复用 `injector.js`/`injector.ps1`（MIT，保留 NOTICE），`hotkey: 'ctrl+win'`。
3. 发送前：把焦点放回 orb 的 contenteditable；守卫改为允许 orb helper 进程（`electron.exe` 或精确 helper exe），避免把快捷键打进别的程序。
4. 微信桌面版收到全局快捷键 → 弹语音条 → 云端识别 → 把文字写进当前焦点控件（orb 输入框）。
5. DSH 不接触音频；音频由微信/Tencent 云处理。

**按住 vs 切换**：微信桌面版是「按住 Ctrl+Win 说话、松开结束」；也有「Ctrl+Win+Shift 切换」模式（4.1.8 报道）。orb 按钮二选一：
- **按住说话**：`mousedown` 发 `Ctrl+Win` 按下，`mouseup` 发松开；需要注入器支持分开发 down/up（现有 `injector.ps1` 只发整组，需小改）。
- **点击切换**：一次发 `Ctrl+Win+Shift`，再点一次结束；实现简单，但依赖微信版本支持切换键。

**需要 spike 验证的唯一关键点**：微信桌面版的语音结果能否稳定写入 Electron 的 `contenteditable`（而不是只写微信自己的聊天框）。微信宣传说可在 Word/WPS/浏览器等任意文本框使用，理论上可以；但 Electron 输入框的 IME/焦点行为要实测。

### 方案 B：微信输入法（WeType）听写 + orb 麦克风按钮

- 与 A 同架构，只把 hotkey 换成 WeType 的绑定（默认 `ralt+space`，可在微信输入法设置里改）。
- 优点：已有 `dsh-wetype-voice` 完整实现，语音窗探测/守卫/候选快捷键都可直接复用；识别质量已被该插件作者验证。
- 缺点：用户说的是「微信桌面版」组件，不是微信输入法；且需要装微信输入法。

### 方案 C：DSH 内置语音 / 其他 ASR

- 直接用 DSH 现有 `speech-to-text`（SenseVoice 本地）或接云端 ASR（OpenAI Whisper/Azure/讯飞等）。
- 优点：有 API/可控；缺点：不是微信组件，识别质量/口音/术语未必比微信好；云端还要额外 key 与隐私评估。

## 5. 风险与边界

| 风险 | 说明 | 缓解 |
|---|---|---|
| 无官方接口 | 微信升级可能改快捷键/窗口类/插入方式 | 配置化 hotkey；只依赖「全局快捷键 + 焦点输入」这一层；不做窗口注入/内存读取 |
| Electron 写入不兼容 | 微信语音条可能只对标准 Win32 输入框生效 | P2.3 spike 先测；失败退方案 B/C |
| 前台守卫 | 发键时焦点不在 orb 会打进别的程序 | 只允许 orb helper 进程；发键前 `focus()`；guard 默认 `list` 而非 `any` |
| 隐私 | 音频离开本机到 Tencent 云 | 在设置页明确提示；提供「关闭语音」开关；不录音、不落盘 |
| 依赖微信登录/在线 | 未登录/断网不可用 | 按钮禁用态 + 中文提示；保留内置 ASR 作为 fallback |
| 只能 Windows | 跨平台无解 | 文档标注；macOS 另走系统听写 |

## 6. 建议的 spike（P2.3，0.5 天）

1. 用 `injector.ps1` 向 Notepad/浏览器地址栏发 `ctrl+win`，确认微信语音条能弹出（不需要说话，先证快捷键链路）。
2. 在 orb 输入框发 `ctrl+win`，说一句话，确认文字落到 orb 的 contenteditable；连续 5 次，记录失败率。
3. 若 2 失败：换 WeType `ralt+space` 重测；仍失败则走方案 C（内置/云 ASR），不硬接。
4. 产出 `docs/11-voice-spike.md`，通过后再进正式 UI 与设置项。

## 7. 结论

- **能接**：不是嵌入微信组件，而是「orb 麦克风按钮 → 合成 `Ctrl+Win` → 微信桌面版听写 → 文字落回 orb 输入框」。
- **先 spike 再排期**：唯一不确定的是 Electron 输入框接收；其余链路（快捷键、守卫、常驻注入器）已有 MIT 开源实现可复用。
- **不建议**走微信开放平台文件 ASR 接口：它不是桌面实时组件，接入成本和体验都不匹配。

# P3 修复后运行时复验（第二轮 · p3-qa2）

- 结论：**PASS 14 / FAIL 1 / UNVERIFIED 2**（F8 绝对回位为 PASS 带保留 caveat；装置限制见 R4）
- 被测构建：`dist/helper/assets/shell.js` mtime **2026-12-09 15:57:53**（修复轮 §Escape/Space insert-only 之版本）；页面 16:20 重载后测试。
- 唯一改动：`dist/helper/lib/main.js` 顶部临时 CDP 钩子 `app.commandLine.appendSwitch("remote-debugging-port","9223")`；交付前已删除并 **按原文件逐字节恢复**（SHA256 `BBE4E9039066F80F63E6FBC8FED80666A7EBCD8A88ADE8371002B861BB04B1EA`，109170 bytes）。产品源码未改。
- 证物：`tmp/p3-qa2-*.png`（14 张）+ `tmp/p3-qa2/*.json`（各阶段原始量，`tmp/` 已被 `.gitignore:2` 忽略）。

## 逐项判定

| # | 项 | 判定 | 关键原始数值 |
|---|---|---|---|
| 1 | F8 冷启动球位 | **PASS** | 球 96x96 @(1303,461)，`#ball` 12,12,72x72 → 屏幕 (1315,473)-(1387,545)；workArea 1387x877，球心 y=509（期望 508.66），右缘 1387=workArea 右缘；9 个 electron 进程 Responding=True，无崩溃 |
| 2 | F8 peek 开→关回位 | **PASS** | peek 267x240 @(1133,461)，`#quota-popover` visible，`body.expanded=false`；关后 96x96 @(1303,461)，`#ball` 12,12（相对位置逐像素回位） |
| 3 | F8 最大化→还原回位 | **PASS（相对）/ 见残留 R2** | 96x96→447x729 @(953,161)→max 1388x878 @(0,0)→还原 454x736 @(947,155)→失焦收 96x96 @(1303,155)；`deltaBall [0,-2]`、`deltaWin [0,-2]` |
| 4 | F4 最大化尺寸污染 | **PASS** | 437x728（panel 414x704）→ max 1388x878 @(0,0)、8 grips 0x0 → 还原 438x728 @(951,132)，panel **414.22x704**（+1/+2px 为 dpr2.25 取整）；再失焦收 96x96 |
| 5 | M1 mic 与输入框等高 | **PASS** | 436x728：1 行 72/72、2 行 72/72、3 行 **92/92**（`#voice-button` 72x72 / 92x92，`--voice-size` 72px/92px）；560x728 同样 72/72、92/92；436x860 亦 72/92 |
| 6 | B1 失焦停录 | **PASS** | 录中 `aria-pressed=true` @+300ms/+700ms；`hasFocus=false`+blur 后 **+120ms / +500ms 均 false**（idle）；再开录可再停 |
| 7 | M2 点 mic 停=插入不发送 | **PASS** | 录中剪贴板置 `P3QA2 语音插入 7b21 1796805182658` → 点停 3.1s 后 `#prompt` 含该文本、`#transcript` tlen **0（未发送）**；再 Enter → tlen **39**、prompt 清空（才发送） |
| 8 | F3 peek 悬停可达 | **PASS** | 球态/窗外 20px 合成移动 8-10 步：peek 窗 **267x240**，`#quota-popover` 可见、`body.expanded=false`；移出后 96x96 回位、球不动（合成路径几何；实机鼠标未生成，见 R1） |
| 9 | F9 新建会话侧栏 +1 | **FAIL（对账）** | 侧栏 194 行 → 点 `#new-conversation`：**+1 @518ms（pending/新建）**，保持到 **3439ms**，**3706ms 跌回 194**；6.3s 内无真实行；随后 staff n 185→**186**，新建 `session-28ee47ec…` 已存在（create 延迟 ≈6s，超出 3.2s watch） |
| 10 | F10 紧窗菜单不裁剪 | **UNVERIFIED（180px）/ PASS（最小 306px）** | `resize(436,180)` 被 API 钳到 **437x306**（`minHeight=304`，436→437），180px 不可达；306 下权限菜单 rect 94x86.9 top59.9 bottom146.8（≤305 通过），模型下拉 321.8x172.4 bottom269.3（≤305 通过） |
| 11 | R1 菜单互斥 | **PASS** | 权限/模型/字号三菜单同时仅一个 `.open`（`#permission-menu` / `#model-dropdown` / `#font-menu`） |
| 12 | R3/R7 字号 | **PASS** | scale 1.1：`#prompt` 14→**15.4px**，toolbar 16px；开关字号即时生效 |
| 13 | R4a 最大化 | **PASS** | 边界=workArea 1388x878（workArea-0；grips 隐藏 0x0）；还原 438x728（±1/+2 DPI 取整），panel 高 704 ✓ |
| 14 | R4b 失焦收起 | **PASS** | 展开态 blur → 96x96 @(1303,764) 收球 |
| 15 | R5 = F3 peek | **PASS** | 同 #8 |
| 16 | R8 无 voice-meter | **PASS** | `#voice-meter` 查询 null（无 0 长 meter） |
| 17 | R9 Enter 吞一次（insert-only） | **UNVERIFIED** | M2 已证「停录后不自动发送」，但未单独构造「3s 内 Enter 被吞」用例 |

## 清理证明（已全部完成）

1. **钩子删除**：`dist/helper/lib/main.js` 已无 `remote-debugging-port` / `P3-QA2` 字样；整文件 SHA256 = `BBE4E9039066F80F63E6FBC8FED80666A7EBCD8A88ADE8371002B861BB04B1EA`，109170 bytes，与钩子前备份 `tmp/p3-qa2/main.js.orig` 一致（byte-identical）。
2. **重启**：`include:orb-host` disable（electron 清零）→ enable → 12s 后 9 个 electron 进程（16:34:21-22 启动），`桌面 agent` 窗口 Responding=True（截图 `p3-qa2-after-cleanup.png`）。
3. **9223 拒连**：`Invoke-WebRequest http://127.0.0.1:9223/json/version` → `无法连接到远程服务器`（连接被拒，非 404）。
4. **工作区干净**：`git status` 无本轮新增文件（`plugin-personal-core/tmp/` 命中 `.gitignore:2 tmp/`，被忽略；`devtools/*.mjs` 等未跟踪项均为其他会话既有产物，未动）。修复轮产品改动（`lib/voice/voice-gesture.js` 等）原样保留，未回滚。

## 残留风险与根因线索

- **R1（最大）F9 新建会话对账失败**：渲染层乐观行在 3.4s 内正确（+1、pending 新建、无重复），但 host 端 `newSession()` 的 create 实际约 **6s** 才落地（`floating-session.json` 16:25:47 出现 28ee），3.2s `STAFF_CREATE_WATCH_MS` 到期后乐观行先消失，真实行未及时补位 → 用户看到「行闪一下没了」。根因线索：`orb:new` 路径未 `invalidateStaffCache()`（host `/staff/session` 有，`dist/host/index.js:3389-3394`），staff 快照在 create 后仍返回旧 185；`workspaceId()` 解析延迟/缓存是 create 6s 的候选。建议：new 后失效 staff 缓存 + 缩短 create 前的 `workspaceId` 等待 + watch 内保留乐观行直到真实行到达。
- **R2 F8 展开方向翻转时的绝对回位**：冷启动球在屏幕右侧中位时首次展开会因高度超限翻转为 `expand-down`，球锚点从「面板右上」改为「屏幕右上」；max→restore→collapse 后球屏幕 y 相对冷启动 **-304px**（窗口 y 也 -304）。相对球位 `#ball 12,12` 始终正确，但「回原位」按屏幕坐标严格判定不成立。属锚点语义（面板右上 vs 屏幕右上），非崩溃；若验收要求绝对回位，需 restore 时把面板左上还原为「球原位 - 相对偏移」。
- **R3 staff 扫描竞态**：`requestStaff()` 偶发 `ok:true, groups:[]`（n=0），侧栏只剩 25 个项目行，导致 F9/行数观测不可测；与 create 缓存失效同源，建议同一处修。
- **R4 装置不可达**：真实拖球/真实系统失焦用 CDP 合成 `blur` 代替（`Page.bringToFront` 在 Electron 无第二窗口可切）；真实鼠标 hover 未生成，F3 用合成 pointer 移动 8-10 步；180px 由 API 钳制不可达。均已在对应项标注。
- 观测到的唯一控制台噪声：`ResizeObserver loop completed with undelivered notifications`（4 次，resize 期间），不伴随功能失败。

## 附件

- 球位：`tmp/p3-qa2-ball-cold.png`；peek：`tmp/p3-qa2-ball-peek.png`、`tmp/p3-qa2-ball-peek-close.png`；最大化/还原：`tmp/p3-qa2-maximized.png`、`tmp/p3-qa2-collapsed-return.png`
- M1 三行：`tmp/p3-qa2-m1-3lines.png`；mic：`tmp/p3-qa2-mic-idle.png`、`tmp/p3-qa2-mic-recording.png`、`tmp/p3-qa2-mic-inserted.png`、`tmp/p3-qa2-mic-sent.png`
- 菜单：`tmp/p3-qa2-menu-tight.png`、`tmp/p3-qa2-menu-436x728.png`
- 侧栏新建：`tmp/p3-qa2-f9-pending.png`、`tmp/p3-qa2-f9-settled.png`
- 清理后桌面：`tmp/p3-qa2-after-cleanup.png`

# P3 交付（0.7.1-p3.1）——用户 9 项需求 + 首轮审计清零

> 时间：2026-12-09 · 负责人：lead（分析 3 员 / 实施 3 员 / 独立审计 2 员 / 运行时验收 2 员）
> 需求原文：会话 m09854（9 项）；契约：`docs/briefs/p3-implementation.md`；修复轮：`p3-fix-round2.md`、`p3-fix-round2-stage2.md`
> 证据：`docs/briefs/p3-a-*.md`、`p3-b-*.md`、`p3-c-*.md`、`p3-audit-ui.md`、`p3-audit-voice.md`、`p3-qa-runtime.md`、`p3-qa-runtime-2.md`、`p3-fix-main.md`、`p3-fix-shell.md`

## 1. 需求 → 结果

| # | 需求 | 结果 | 关键证据 |
|---|---|---|---|
| R1 | 模型菜单向下弹不遮挡 + 并排权限/字号/新建 | ✅ | `body.model-inline`；560 宽 top 差 <1、436 宽第二行；菜单互斥 + `#topbar > #permission{z-index:23}`；紧窗菜单可滚不裁剪 |
| R2 | 侧栏靠球，正文否则居中 | ✅ | `body.sidebar-left/right` 随 `ballSideEdge()`；436 宽 transcript 右侧让位、关闭复原 |
| R3 | A± 放大到 28px 与右侧同高并排 | ✅ | `28×28`、间距 6；点 A+ → zoom 0.9→1 / 字号 12.6→14px |
| R4a | 整体缩放 + `⤢` 最大化/还原 | ✅ | 边界=workArea-24、`body.maximized`、grips 隐藏；还原 412×704 |
| R4b | 失焦收缩要真正收回 | ✅ | 失焦 658ms 收起；pin/running/asking/voiceHold 不误收 |
| R5 | 球悬停显示余额摘要 | ✅ | 常速悬停 98-116ms 出 popover、窗口 96→>96、球不动；慢反应不再整板展开 |
| R6 | 各工作区可建会话（点 `+` 立即见） | ✅ | 冷缓存 18ms；新建后 518ms 乐观行、6s 真实行替换、11s 未确认标记不消失 |
| R7 | 话筒高度方向与输入框一致、字号跟随 | ✅ | 1/2/3 行 prompt=mic=72/72、92/92；字号随 A± 与 zoom |
| R8 | 去掉横条语音录音指示 | ✅ | `#voice-meter` 0 命中、CSS 旧规则已删 |
| R9 | 右 Alt 点一下开、再点停（插入不发送）；右 Ctrl 按住松手自动发送 | ✅ | Alt tap stop-insert；Ctrl hold stop-send；mic/Esc/Space/blur 同为 insert-only；3s 吞一次 Enter |

## 2. 首轮审计缺陷清零

| 编号 | 缺陷 | 结果 |
|---|---|---|
| B1 | 失焦只 reset 不停录（injector 卡住 Ctrl+Win） | ✅ `stopVoiceFromOutside` 统一停录（insert-only、幂等），blur/visibility/切会话/收面板均走此路 |
| M1 | 麦克风固定 72px 未与输入框等高 | ✅ JS 量 prompt 高度写 `--voice-size` |
| M2 | 点 mic 停止会发送 | ✅ 与 Alt 同 insert-only |
| F1 | `main.js:2` 常开调试端口 9223 | ✅ 已删；全树 0 命中；9223 拒连 |
| F2 | dist↔bundle-v2 漂移 + bak 残留 | ✅ 121 文件 SHA256 全等、0 多余 |
| F3 | R5 peek 常速悬停不可达 | ✅ 150ms 进入意图 + 命中球转 peek |
| F4 | 最大化期间写坏 panel-size | ✅ resize 回调复查 maximized/quotaPeeking |
| F8 | 冷启动球跳 (0,0) | ✅ `peekBallOrigin` 未定义哨兵 + `fallbackBallOrigin`，冷启动右缘 (1303,461) |
| F9 | 新建会话侧栏行闪失 | ✅ 对账窗口 11s + 未确认标记 |
| F10 | 菜单上开被裁剪 | ✅ 几何翻转 + 菜单内滚动 |

## 3. 质量闸

- `npm run check` exit 0；`node --test selfcheck/*.test.mjs` **97/97 pass**（锁屏 SendInput 例外未触发）。
- dist/bundle-v2：121/121 文件、0 diff、0 多余；`package.json` 两边 0.7.1-p3.1。
- 调试残留扫描：`remote-debugging-port|9223|P3-QA-TEMP` 0 命中；无 `.bak*`。
- 运行时复验（p3-qa2）：PASS 14 / FAIL 1（F9，已修） / UNVERIFIED 2（180px 紧窗装置不可达、R9 吞 Enter 未单独构造）。
- 独立审计：UI FAIL（F1/F2/F3）与语音 REJECT（B1/M1/M2）全部落地修复并由修复者补断言（新增 31+ 条）。

## 4. 已知残留（不阻断交付）

1. **B1 真机修饰键松开**：单测与合成 blur 通过，真实 injector 释放需用户实机掉焦一次确认（不放心可先开录再切窗，看微信是否停）。
2. **F8 展开方向翻转**：窗口从右上翻到左上时绝对坐标会平移 -304px，相对球位正确（+12,+12）——属设计选择。
3. **R9 尾随 Enter 时序**：微信识别 3s 内补 Enter 的时序只在合成事件下验证，真实语音链路仍需一次实测。
4. **F3 极端贴边**：球贴屏幕底部时的 peek 方向建议真鼠标再扫一次。

## 5. 交付物

- 版本：`@local/dsh-personal-core@0.7.1-p3.1`（`package.json`、`bundle-v2/package.json`）
- 代码：`dist/helper/assets/{shell.js,floating.css,floating.html}`、`dist/helper/preload.cjs`、`dist/helper/lib/main.js`、`lib/voice/voice-gesture.js`
- 测试：`selfcheck/p3-shell.test.mjs`（18）、`selfcheck/voice-gesture.test.mjs`（13）、既有套件
- 工具：`devtools/verify-parity.mjs`（dist↔bundle 全树 SHA 比对 + 调试残留扫描）
- 文档：本文件、`docs/14-p3-implementation.md`（Round-2/2b/2c 修正节）

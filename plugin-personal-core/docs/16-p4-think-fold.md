# 16 — P4：思考块折叠预览（3 行 + 内部滚动）

- 版本：`0.7.2-p3.2`；日期：2026-12-09；需求：用户 P4 第 3 条——浮球会话窗的思考块折叠时最多显示 3 行正文，可在块内滚动看第 4 行以后，点标题行展开/折叠。

## 实现点

- `dist/helper/assets/chat.css`（`bundle-v2/dist/helper/assets/chat.css` 同步）：
  - `.block[data-variant="think"]` 移除折叠态的硬高与 `contain: size layout`，新增 `--think-preview-lines: 3`、`--think-preview-line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px))`（与 `.md-compact` 行盒逐字对齐）。
  - 折叠态 `.block[data-kind="reasoning"][data-variant="think"]:not([data-expanded]) .think-body`：`box-sizing:border-box; display:block; max-height:calc(3 行 * 20px + 8px)=68px; overflow-y:auto; overscroll-behavior:contain`。`+8px` 即既有 4px 上下内边距；`border-box` 保证 `clientHeight` 恰为 68。
  - 滚动条：`::-webkit-scrollbar{width:6px}`、thumb `--dsw-alias-scrollbar-bg-l1`、hover `--dsw-alias-scrollbar-hover-l1`；`scrollbar-width:thin` 只在 `@supports not selector(::-webkit-scrollbar)` 内声明（与 `theme.css` 的 Chromium 互斥规则一致，避免 WebKit 规则被丢弃）。
  - 展开态：`max-height:none; overflow:visible; overscroll-behavior:auto`；`data-preview` 摘要逻辑未动。空正文 `:empty` 不占内边距。
  - 非目标块：复用 think 外壳的 notice（`data-kind="notice"`）保留原 `contain:size layout` + 24px 折叠高，tool block 未触碰。
- `shell.js` 未改：`toggle()` 只挂在 `.think-row`，正文点击不折叠（原有行为，已实测确认）。
- 版本：`package.json`、`bundle-v2/package.json` → `0.7.2-p3.2`；README 版本行同步。

## 测量证据（Electron 44 实机，436×860，deviceScaleFactor 2.25）

正文：`renderMarkdownBody` 渲染 1410 字符、`.md-compact` 行高 20px。

| 状态 | article clientHeight | body clientHeight | body scrollHeight | max-height | overflow-y |
|---|---|---|---|---|---|
| 折叠（长正文） | 92（=24 标题 + 68） | 68 | 488 | 68px | auto |
| 展开（点 `.think-row`） | 512 | 488 | 488 | none | visible |
| 再折叠 | 92 | 68 | 488 | 68px | auto |
| 短正文折叠（1 行） | 52（=24 + 28） | 28 | 28 | 68px | auto |

- 折叠态 `scrollTop 0 → 40` 成功（`canScroll:true`）；滚动条实测 6.22 CSS px（6px 经 2.25 缩放设备取整），`overscroll-behavior: contain`。
- 展开态点正文后仍 512 / `data-expanded=true`：不折叠。
- 短正文 `scrollHeight == clientHeight`、滚动条 0.22px（无）→ 无滚动条、无空白。
- 截图：`tmp/p4-think-collapsed.png`（3 行 + 细滚动条）、`tmp/p4-think-expanded.png`（全文）。
- 自检：`npm run check` exit 0；`node --test selfcheck/*.test.mjs` 97/97；`verify-parity.mjs` 121/121、0 diff、package 版本相等；`grep -r "remote-debugging-port\|9223" dist bundle-v2` 0 命中；9223 无监听。

## 回滚方法

1. 删除 `chat.css` 中带 `P4:` 注释的规则、`@supports not selector(::-webkit-scrollbar)` 块与 `--think-preview-lines/--think-preview-line-height` 两个 token。
2. 恢复 `dist` 与 `bundle-v2/dist` 中折叠态原规则：`.block[data-variant="think"]:not([data-expanded]) { contain: size layout; height: calc(24px + var(--dsh-content-font-delta, 0px)); }`。
3. 两棵树同步后跑 `node devtools/verify-parity.mjs` 确认 0 diff；无需改 shell.js 或数据。

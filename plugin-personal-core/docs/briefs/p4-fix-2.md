# P4 审计修复任务书 2（值守默认/回落 + LAN token 凭据化 + fs-guard 测试真身）

## 背景
独立审计（`docs/briefs/p4-audit-B-beh.md`、`docs/briefs/p4-audit-A-sec.md`）判定若干 major：值守默认开启且父会话会静默回落到任意会话、LAN token 明文进 Config、fs-guard 自检与生产行为相反（测试没传 extraRoots，线上已注入项目根）。本任务修这三类 major 并同步文档。

**只改源码 `D:\Codes\DSH小插件\plugin-personal-core\` 下文件；不要碰 `dist\`、`bundle-v2\`（lead 统一同步）、不要改 `package.json` 版本号。**

## 必读文件
- `lib/config-schema.js`（`watch` 默认值约 101 行、`lan.token` 约 73 行）
- `lib/watch/runner.js`（约 177 行 父会话回落逻辑）
- `lib/lan/client.js`（token 使用处）
- `lib/fs-guard.js`、`index.js:276-289`（extraRoots 注入）
- `selfcheck/*.test.mjs`（fs-guard 相关用例）
- 审计报告 `docs/briefs/p4-audit-B-beh.md`（major 1/2/3/4）、`docs/briefs/p4-audit-A-sec.md`（major 1/3）

## 任务
### 1) 值守默认关闭（opt-in）
- `lib/config-schema.js` 的 `watch.enabled` 默认改 `false`。
- 文档对齐：`docs/17-p4-plan.md:70`、`docs/21`（若有"默认开启"表述）改为「默认关闭，opt-in；开启后按 interval/quiet_hours/daily_budget 运行」。
- 启动日志：`apply()` 里若 watch 关闭，debug 日志明确 "watch 已关闭（opt-in）"。

### 2) 父会话不再静默回落
- `lib/watch/runner.js`：命中事件需要父会话时，只按显式配置 `watch.parent_session_id` → `watch.session_id` 顺序解析；**都为空或解析失败时不要取 `all[0]`**，改为：
  a. 若 `parent_session_id` 存在但取不到会话 → 记一条 `watch/skipped`（reason `parent_unavailable`），不派活、不消费指纹；
  b. 若两者都空 → 用自身会话（`ctx.agents` 当前会话）作为投递目标；若自身也取不到 → skip + 日志。
- 子会话 `agentPreset:'chief'` 保留，但 preset 名改为配置 `watch.target_preset`（默认 `'chief'`，空串 = 不指定）。
- 测试：`selfcheck/watch.test.mjs`（若存在）补 ① parent 配了但取不到 → skipped 且不消费指纹；② 两者空 → 投递到自身；③ `all[0]` 回落被移除（可用 spy 断言）。

### 3) LAN token 凭据化
- `lib/config-schema.js` 的 `lan.token` 标记为 `deprecated`（保留兼容，读时优先 credential ref）；
- 新增 `lan.token_ref`（字符串，默认空）；`lib/lan/client.js` 解析顺序：`token_ref` → `ctx.credentials.get(token_ref)`；取不到再回落明文 `token`（并在 `assistant_lan` 返回里标注 `token_source: "plaintext"` 一条 warning）；都没有则按现有 `lan_token_missing` 提示。
- 文档：`docs/17-p4-plan.md:42` 的 `lan_token_ref` 与实现对齐（写明 key 名 `lan.token_ref` + 凭据域用法）。
- 测试：`selfcheck/lan.test.mjs`（若存在）补 token_ref 解析优先级与 warning。

### 4) fs-guard 自检与生产同形
- 找到 `denies writing a project path` 那条断言，改为传 `extraRoots: [projectRoot]` 并断言：项目目录内允许、项目目录外仍拒绝；
- 若断言现任在 `selfcheck/memory.test.mjs` 或 `selfcheck/projects.test.mjs`，按实际位置改；同步 `docs/18:221` 的"确定性结论"表述（说明 extraRoots 由 index.js 注入项目册根）。
- 再补一条反向断言：无 extraRoots 时项目路径被拒（证明注入是唯一开口）。

### 5) 文档勘误
- `docs/18` 关于"子会话写项目目录会被拒/未改 fs-guard"：改为「fs-guard 写入白名单 = 助理工作区 + `allow_cwd_roots` + 项目册根（index.js 注入）；白名单外拒绝」；
- `docs/17-p4-plan.md` 相关行同步；
- 若 `docs/21` 有"默认开"或 token 明文描述，一并改。

## 测试
- `node --test selfcheck/*.test.mjs` 必须 0 fail（基线 190/190，新增后 190+N）。
- 不要动 `dist/`、`bundle-v2/`、`package.json` 版本。

## 回报
改动文件清单 + 测试原文（pass/fail）+ 未解决问题清单。不要自报真机验证。

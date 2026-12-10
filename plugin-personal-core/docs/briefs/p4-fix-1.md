# P4 审计修复任务书 1（技能执行门 + 记忆/人设接线 + 文档勘误）

## 背景
`plugin-personal-core`（参谋长 + orb 融合插件）P4 阶段已实现技能库/记忆 v2/人设 hash，但独立审计（`docs/briefs/p4-audit-B-beh.md`）判定 FAIL：两个 blocker 是「声称已交付但零调用点」与「文档列出 `assistant_skill_run` 但无此工具/无执行门」。本任务修 blocker，并补齐文档与测试。

**只改源码 `D:\Codes\DSH小插件\plugin-personal-core\` 下文件；不要碰 `dist\`、`bundle-v2\`（由 lead 统一同步）、不要改 `package.json` 版本号。**

## 必读文件
- `lib/skills/store.js`（技能库，注意 `UPDATE`/`CONFIRM` 路径与 `confirmed` 状态流转，约 636 行附近）
- `lib/skills/tools.js`（`OPS` 闭集，当前无 `run`）
- `lib/tools/`（工具注册模式：`register*({ ctx, config, ... })` 返回 tool 定义；参考 `memory.js`/`brief.js`）
- `lib/memory.js`（`dailyLog` 529 行、`promoteDaily` 561 行）
- `lib/persona.js`（`verifyPersona` 约 212、`personaDiff` 约 273）
- `index.js`（工具注册区 110-170 行、`apply` 初始化区）
- `cordis.patch.yml`（`preset-chief` 的 `rows` 在 32-39 行）
- `selfcheck/*.test.mjs`（现有测试风格）
- 审计报告 `docs/briefs/p4-audit-B-beh.md`（blocker 2 条 + 相关 major 7、8）

## 任务
### 1) 新增 `assistant_skill_run`（带执行门）
注册第 13 个工具（`assistant_skill_run`），语义：运行某个**已确认**技能目录里的脚本。
- 参数：`{ op:"run", id, script?, args?, confirm, timeout_ms? }`。`confirm` 必须显式 `true`，否则拒绝并返回中文错误「运行技能脚本需要确认：请带 confirm:true」。
- 守卫（全部 fail-closed，中文错误）：
  a. `skills_enabled` 为 true；
  b. 技能存在且 `status === "confirmed"`（pending/draft 拒绝）；
  c. `script` 缺省取技能 `entry`（若清单有），否则默认 `main.js`；解析后必须位于该技能目录内（`path.resolve` 前缀校验 + `fs.realpathSync` 规范化，防 `..` 穿越与符号链接逃逸）；
  d. 只运行 `node`：`spawn(process.execPath, [script, ...args])`，`cwd` = 技能目录，`windowsHide:true`，`timeout_ms` clamp 5000..120000（默认 60000），超时 `kill()` 并在结果里标注；
  e. 捕获 stdout/stderr 各截断 8000 字符；返回 `{ ok, exitCode, timed_out, stdout, stderr, duration_ms }`；
  f. 每次运行追加审计行到 `$DSH_HOME/personal-core/skills/runs.jsonl`（时间/id/script/args/exitCode/ok/耗时），写入失败不影响返回。
- 不改 `lib/skills/tools.js` 的 `OPS` 闭集（run 在你的新工具里分发）。
- `cordis.patch.yml` 的 `preset-chief` 加 `tool-skill` 已有，无需新增行；只确认新工具**不在** preset 限制里（它注册在 host，chief 会话可见）。

### 2) 技能内容变更回落 pending
`lib/skills/store.js`：对 `confirmed` 技能执行 `UPDATE`（改写描述/步骤/脚本内容）时，状态回落 `pending`，并记录 `reverted_from`/`reverted_at`；只改 `tags`/`description` 中的描述字段也要回落（审计口径：描述也进 prompt 注入面）。写测试断言「confirmed → 更新内容 → pending」。

### 3) 记忆/人设真正接线（消除"零调用点"）
- `assistant_remember` 成功后调用 `memory.dailyLog(new Date(), { kind, text })`（失败只写 debug 日志，不影响 remember 返回）。
- 插件 `apply()` 启动时（`void (async…)()` 内，try/catch）：`promoteDaily({ days:7, minCount:2 })`（幂等），完成后写一行 debug 日志；失败不抛。
- `apply()` 启动时调用 `persona.verifyPersona()`（若签名需要参数，读源码适配）；不一致时 `logger.warn` 一行（含 `personaDiff` 摘要前 3 项），**不覆盖文件**；把该状态放进 `assistant_brief` 输出的「人设」一节（只读一行：`人设文件：正常` / `人设文件：已改动（N 处）`）。
- 若 `verifyPersona`/`personaDiff` 需要 hash 存储位置，沿用现有实现，不新造格式。

### 4) 文档勘误（只改事实，不改结论）
- `docs/17-p4-plan.md:103`：把 P4-F 改成「已交付：记忆 v2 库 + 接线（dailyLog/promoteDaily/persona verify）；`assistant_skill_run` 见修复记录」。
- `docs/17-p4-plan.md:58,62`：`assistant_skill_run` 从"验收项"改为"本次补交付"，并在该节写明执行门（confirm + confirmed 技能 + 目录内 node + 超时 + 审计行）。
- `docs/22-hermes-research.md:200` 附近：删除"没有工具/系统提示消费"的自认，改为指向新接线。
- `README.md` 工具数与版本行如涉及（13 工具）同步。

### 5) 测试（必须全绿）
- 新增 `selfcheck/skill-run.test.mjs`：① confirmed 技能 + `confirm:true` → 运行成功（临时目录建脚本写 stdout）；② 缺 `confirm` → 拒绝；③ pending 技能 → 拒绝；④ `script` 为 `../x.js` → 拒绝；⑤ 超时脚本（`setTimeout` 挂起 + `timeout_ms:5000`）→ `timed_out:true` 且进程被杀；⑥ confirmed 更新内容回落 pending。
- 记忆接线测试：`selfcheck/memory.test.mjs` 补「remember 后当日 daily 文件出现该条」。
- 全套自检：`node --test selfcheck/*.test.mjs` 必须 0 fail（当前基线 190/190，新增后应为 190+N）。

## 纪律
- 只做上述范围；发现其它缺陷写进回报，别顺手改。
- 完成后回报：改动文件清单 + 每项测试原文（pass/fail 数）+ 已知风险。不要自报"已真机验证"。

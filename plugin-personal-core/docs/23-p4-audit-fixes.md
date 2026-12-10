# P4 独立审计与修复记录（2026-12-09）

> 版本：`0.9.2-p4.3`；自检 209/209；check exit 0。
> 审计输入：`docs/briefs/p4-audit-A-sec.md`（安全组）、`docs/briefs/p4-audit-B-beh.md`（行为组）。
> 修复任务书：`docs/briefs/p4-fix-1.md`、`docs/briefs/p4-fix-2.md`。

## 1. 审计结论（未修复前）

| 组 | 范围 | 裁决 | findings |
|---|---|---|---|
| A · 安全 | 派工权限 / LAN 写口与凭据 / 技能穿越 | PASS_WITH_FINDINGS | 0 blocker / 5 major / 6 minor |
| B · 行为 | 值守 / 记忆 / 文档一致性 / 测试真实性 | **FAIL** | 2 blocker / 9 major / 8 minor |

两组均确认的正面项：dispatch 白名单先于 `startActivation`、LAN 写门双条件（`allow_write` + token）、token 只进请求头、SSRF/URL 收敛、memory 路径不穿越 + 损坏备份、persona 不静默覆盖、归档过滤 121/121 哈希独立重算一致、watch 静默/去重/日上限/退避与第 5 次禁用、0.7/0.3 + 30 天半衰有精确断言。

## 2. 修复清单

### 2.1 blocker（2/2 已修）

| # | 问题 | 修法 | 证据 |
|---|---|---|---|
| B-1 | `docs/17` 声称记忆 v2 + persona hash「已交付」，但 `dailyLog/promoteDaily/verifyPersona/personaDiff` 零调用点 | `assistant_remember` 成功后写当日 daily；`apply()` 启动跑 `promoteDaily({days:7,minCount:2})`（异步、失败只 debug）；启动跑 `verifyPersona`，漂移只 warn + `assistant_brief` 新增只读「人设文件」行（正常/已改动 N 处/未建立基线/缺失/未核验） | `lib/tools/memory.js`、`index.js`、`lib/tools/brief.js`；测试 `memory.test.mjs`、`persona.test.mjs` |
| B-2 | `docs/17` 把 `assistant_skill_run` 列为验收项，但无此工具、无执行门 | 新增 `lib/skills/run.js`（新增第 12 个 assistant_* 工具；ssistant_watch 随值守开启再 +1）：`confirm:true` + 技能 `status=confirmed` + 确认时 hash 与当前内容一致 + `path.resolve`/`realpathSync` 双重大目录校验 + 仅 `spawn(process.execPath)`（`shell:false`，cwd=技能目录）+ 超时 5–120s（默认 60s，kill 并标 `timed_out`）+ stdout/stderr 截断 + `runs.jsonl` 审计行 | `lib/skills/run.js`；`selfcheck/skill-run.test.mjs` 7 例 |

### 2.2 major（已修 9/9，含两组合并同类项）

| 问题 | 修法 |
|---|---|
| watch 默认开启（与文档 opt-in 口径冲突） | `watch.enabled` 默认 `false`；关闭时不注册 `assistant_watch`、不起 loop，debug 记「值守已关闭（opt-in）」 |
| watch 父会话静默回落 `all[0]` | 新增 `resolveWatchTarget/resolveParent/selfAgent`：只按 `parent_session_id → session_id` 解析；失效 → `watch/skipped(parent_unavailable)` 且**不消费指纹**；两者空 → 投递自身；自身不可用 → skipped。`target_preset` 默认 `chief`，空串不下发 |
| fs-guard 自检未传 `extraRoots`（测试与线上相反） | `selfcheck/fs-guard.test.mjs` 重写为生产同形：工作区 + 记忆目录 + 项目册根 + `dispatch.allow_cwd_roots`；`canonical()` 逐级向上 realpath（父目录不存在不误拒）；去掉 `isChief` 特权，所有会话同规则 |
| LAN token 明文进 Config | 新增 `lan.token_ref`，优先经 `ctx.credentials` 解析；明文 `lan.token` 标 deprecated，取用时返回 `token_source:"plaintext"` 警告；双缺 `E_TOKEN_MISSING` |
| 技能确认无人工强制 + confirmed 改描述不回落 | `store.js` 的 `trustBroken` 纳入正文/脚本/描述/标签任一变更，confirmed → 回落 `pending` 并记 `reverted_from/reverted_at` |
| 宿主人设 hash 未校验 | 见 B-1 |
| bundle-v2 与 dist 版本漂移 | dist ↔ bundle-v2/dist 121/121 零哈希差异（实测复核）；bundle-v2 源码镜像 lib 44/44 零差异；两侧版本统一 `0.9.2-p4.3`。**审计报告"bundle-v2 缺 11 文件"的结论不成立**——修复前 19:27 实测即 121/121 一致，属审计时点早于本机同步的时序差，此处按实测记 |
| LAN 挂载静默失败 | `index.js` import 失败/缺导出/形状不符/注册抛错均留痕（不再 `catch(()=>null)` 吞掉） |
| 文档与实现漂移（docs/17、18、19、21） | 已改：默认口径、fs-guard 白名单真实形态、token_ref、watch 绑定顺序/形状、修复记录节 |

### 2.3 遗留 minor（记录不修）

- `lib/skills/store.js` 仍向 `createFsGuard` 传已失效的 `isChief` 选项（skills 根在允许范围内，功能无影响，冗余待清）。
- skill 运行继承进程环境变量；超时只 kill 直接子进程（Windows 孙进程需 Job Object）。
- `docs/00/01/20/22` 仍有过期计数/「未接线」表述（超出本轮范围）。

## 3. 验证（本机，2026-12-09 19:48–19:52）

```text
npm run check            → exit 0（30 个 node --check）
node --test selfcheck/*  → tests 209 / pass 209 / fail 0
dist vs bundle-v2/dist   → 121 vs 121，SHA256 差异 0
bundle-v2/lib vs lib     → 44 vs 44，差异 0
版本                      → 0.9.2-p4.3（root / bundle-v2 一致）
```

## 4. 未真机验证（如实登记）

1. watch 真机唤醒（需要真实事件进入观察窗口）。
2. `dispatch` 子会话 `startActivation` 后完成回执回流（需真实派活）。
3. 设置页「参谋长」分区新字段渲染（`dispatch/lan/watch/skills_enabled` 已确认 `volatile`，渲染需用户打开设置页目视）。
4. `assistant_skill_run` 在真实技能目录下的运行（单测已覆盖，宿主机工具面待重载后确认注册）。
5. A 侧 LAN 写口部署（本机无 Linux 访问，见 `docs/19`）。
6. `lan.token_ref` 在真实凭据域取值（单测用假 ctx 覆盖 get/resolve）。

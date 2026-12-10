# 任务书：P4 独立审计（异族模型，只读）

> 你是独立审计员，不属于实现团队。目标是**找出会伤到用户的真缺陷**，不是复述实现报告。
> 只读：**禁止修改任何文件、禁止 reload 插件、禁止调用 plugin_manager、禁止 pwsh 写操作**。可以用 read/grep/glob 和只读命令（`node --check <file>`、`node -e` 纯计算、`node --test` 只跑现有测试可以）。
> 输出：写到指定路径的 Markdown 报告，并在最后一条消息里给 3 行摘要（verdict / blocker 数 / top1）。

## 背景（一句话）

`plugin-personal-core`（参谋长个人助手，Electron 浮球 + host 内核）在 P4 一轮里加了六块能力：派工治理、局域网调度、专属技能、值守心跳、记忆 v2、设置页字段；今天又加了一处「会话列表过滤已归档会话」。现在需要独立审计确认：**宣称的能力真的成立，且没有把危险能力悄悄打开**。

版本 `0.9.1-p4.2`；工作区根 `D:\Codes\DSH小插件`；插件根 `D:\Codes\DSH小插件\plugin-personal-core`。

## 必读材料（先读再判断）

1. `plugin-personal-core/docs/17-p4-plan.md`（规划 + §9 交付状态表，含「未覆盖」清单）
2. `plugin-personal-core/docs/18-p4-dispatch.md`（派工；**§4 权限边界**是重点）
3. `plugin-personal-core/docs/19-p4-lan.md`（局域网调度；§5 A 侧改造、§6 安全边界、§7 未验证）
4. `plugin-personal-core/docs/20-p4-skills.md`（技能；§8 安全边界、§9 接线）
5. `plugin-personal-core/docs/21-p4-watch.md`（值守；§5 预算/退避、§6 投递、§7 数据文件）
6. `plugin-personal-core/docs/22-p4-memory.md`（记忆 v2 / 人格只读）
7. `plugin-personal-core/docs/fix-2026-12-09-archived-sessions.md`（今日归档过滤修复）
8. `plugin-personal-core/README.md`（版本与工具表）

## 审计范围（逐项都要给结论，含「已确认正确」项）

### A 组：派工治理（`lib/tools/dispatch.js`）
1. 文档称「宿主没有 per-call 权限/沙箱/工具集参数」——核对宿主 asar 源码佐证是否属实，还是编造。若属实，插件声明的约束（cwd 白名单 / chief preset 工具集 / fs-guard / allowed_models）是否真的能约束住子会话？
2. `cwd` 白名单是否可被 `..`、符号链接、Windows 盘符大小写/短名绕过？读 `lib/fs-guard.js` 与 dispatch 里的校验顺序。
3. `allowed_models` 白名单是否**先于任何 IO/启动**校验？空数组=不限是否符合文档？`provider/model` 成对校验是否严密（只给一个、空串、大小写）？
4. `reasoning_effort` 闭集校验、无路由时单给 effort 的 `E_PARAM` 是否与文档一致？
5. `timeout_sec` 到点 `dispose()` 的真实语义未验证——代码里失败会怎样？会不会留下僵尸子会话/重复完成通知？
6. 子会话完成通知回到父会话的路径：是否可能把「审计/派工」内容当成用户消息（source.kind 是否可区分）？

### B 组：局域网调度（`lib/tools/lan.js` + `plugin-lan-scheduler/` 的 A 侧改动）
1. 工具默认是否只读？`dispatch`/`cancel` 这类写操作是否需要显式配置开关（`lan.allow_write` 之类）？若默认就允许写，风险是什么？
2. token 从哪来（env / 凭据 / 配置文件）？会不会进日志、错误信息、工具返回、会话事件？把出现位置全列出来。
3. `http-write-api.js`（若在 `plugin-lan-scheduler/` 里）的鉴权、限流、body 上限、绑定地址是否真的 fail-closed？`GET /health` 免鉴权是否泄漏敏感信息？
4. 文档 §7 列了未验证项——逐条核对代码是否真的存在这些缺口，还是文档夸大/缩水。

### C 组：专属技能（`lib/skills/{store,tools,prompt}.js`）
1. `create/update` 写入路径是否可穿越（name 含 `_../`、绝对路径、Windows 保留名 `CON`/`NUL`、超长名）？
2. `pending` 技能是否**绝不会**被 prompt 注入/被 agent 自动执行？`confirm` 是否只有人类可行（模型能否自己 confirm）？
3. 技能脚本 `scripts[]` 会不会被自动执行？执行入口在哪、谁触发？
4. `assistant_skill` 是否仅指挥官会话可见（scope 判断在哪个文件、是否有旁路）？

### D 组：值守（`lib/watch/{state,checks,runner,tools}.js`）
1. 60s 心跳是否真的在 `index.js` 里起？失败会不会拖垮宿主？
2. `inject` 投递到会话时 `role:'user'` 但 `source.kind` 可区分——核对宿主是否接受该形状、渲染是否真的能区分（若无法验证就标「未验证」）。
3. 预算/退避/冷却：能否被恶意 watcher 绕过（例如 last_notified_at 不写）？失败第 5 次是否真的禁用？
4. `checks` 里是否有把外部内容（文件/网络）直接拼进 prompt 导致注入的面？列出全部 check 类型与数据来源。

### E 组：记忆/人格（`lib/memory.js`、`lib/persona.js`）
1. 记忆文件路径是否穿越可写？损坏文件备份是否真的不丢数据？
2. 人格文件 hash 校验失败时的行为（覆盖/拒绝/告警）？会不会静默改写用户手改的人格？
3. 检索权重 0.7/0.3、30 天半衰是否有真实可复现的计算（还是只有注释）？

### F 组：今日归档过滤（`dist/host/index.js` 约 3126 / 3197-3215 行）
1. `archivedSessionIdSet` 的防御式读取是否真的「读不到就退化为旧行为」，而不是把列表清空？
2. 过滤位置是否在 subagent 过滤之后、分组之前？会不会误伤 `origin` 缺失的行？
3. `dist` 与 `bundle-v2` 是否 121/121 一致（可用 `Get-FileHash` 或 node 脚本只读比对）？

### G 组：文档一致性
1. docs/17 §9「已交付」逐项对照代码：有没有把「写了但没接线」说成「已交付」？
2. 190/190 selfcheck 覆盖了什么、**没覆盖什么**（列出关键未覆盖断言，例如权限、lan 写口、watch 投递、技能执行）。
3. README / docs 的版本号、工具数（12 个 assistant_*）与 `index.js` 实际注册数是否一致？

## 产出格式（写到指定文件）

```md
# P4 独立审计 · <A|B> 组
verdict: PASS | PASS_WITH_FINDINGS | FAIL
## 结论摘要（≤10 行）
## findings
| # | 级别 | 位置(文件:行) | 问题 | 证据（代码片段/命令输出） | 建议 |
## 已确认正确（带证据）
## 未验证项（写明为什么无法在此环境验证）
```

级别定义：blocker=会伤用户/泄密/越权/数据丢失/宣称功能实际不可用；major=契约与实现不一致、边界未守但有条件；minor=文档/注释/健壮性。

## 纪律

- 结论必须带 `文件:行` 与代码片段；**不许只凭 doc 下判断**。
- 不要修改任何文件；不要跑会写盘/改插件/重启进程的命令。
- 不要评价实现者态度；只评价产物。
- 报告路径在派发消息里给出。

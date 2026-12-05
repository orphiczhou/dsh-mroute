# 02 · MVP 测试报告：orch-keeper

日期：2026-12-05 ｜ 结论：**MVP 通过**（5 条主链路真机跑通，2 个缺陷在测试中修复）
被测版本：`@local/dsh-orch-keeper@0.1.0-mvp` ｜ 宿主 DSH profile `desktop` ｜ GUI 31343
执行底座：`@local/dsh-flow-engine`（engine `flow-core@5d55feec`，journal 根 `D:/Codes/DSH动态流程引擎插件/.dsh-flow`）

## 1. 测试目标

用户诉求（分享对话）拆成三条可验收断言：

| 断言 | 含义 | 对应测试 |
|---|---|---|
| A1 固化 | 跑成功的动态编排能从 journal 反抽为可复用 playbook | T5、T6 |
| A2 复用 | 同一骨架可换目标重跑，且仍走确定性校验 | T6 |
| A3 硬约束 | 软提示之外的拦截在工具执行前生效，子会话不可绕过 | T7、T8 |

补充断言：A0 组装期校验（错误挡在子会话启动前）、A4 不误伤（普通调用照常通过）。

## 2. 环境与安装

- 源码：`D:\Codes\DSH小插件\plugin-orch-keeper`；安装副本：`C:\Users\sir_c\.dsh\local-bundles\orch-keeper`（ASCII 路径，规避中文路径安装坑）。
- 安装：`plugin_manager install_bundle` → `@local/dsh-orch-keeper@0.1.0-mvp`，`application:"applied"`。
- 热更新：改安装副本 `lib/*.js`（或 `cordis.patch.yml`）后 `set_bundle enabled:false → true` 即生效，无需重启 DSH。
- 配置来源：bundle 自带 `cordis.patch.yml`（安装时注入），profile `cordis.patch.yml` **不 materialize** 该插件块；因此改配置要改安装副本再重载。
- 数据目录：`C:\Users\sir_c\.dsh\profiles\desktop\orch-keeper-data\`（`playbooks/`、`composed/`、`guard.log.jsonl`）。

## 3. 结果总表

| # | 测试 | 证据 | 结果 |
|---|---|---|---|
| T1 | 单测 + 自检 | `node --test` **11/11 pass**；`node scripts/selfcheck.mjs` **9 checks OK** | PASS |
| T2 | 工具面 | `keeper_compose` / `keeper_learn` / `keeper_guard` 均注册且可调 | PASS |
| T3 | 组装校验 | `keeper_compose(three-step)` 返回 3 节点 flow，落审计 `composed/2026-12-05T03-21-02-969Z-…json` | PASS |
| T4 | 执行 | `flow_run R-20261205032133-bxxy` **succeeded**，3/3 节点，journal `R-20261205032133-bxxy.jsonl`，`integrity=verified` | PASS |
| T5 | 固化 | `keeper_learn save` → playbook `run-r-20261205032133-bxxy`（3 节点，来源 run 标记 succeeded） | PASS |
| T6 | 复用 | `keeper_compose(pattern:'playbook:run-r-20261205032133-bxxy')` 换目标 → `flow_run R-20261205032306-2pe0` **succeeded**，3/3，`integrity=verified` | PASS |
| T7 | dry-run | 切 `mode: dry-run` 后同一 `Remove-Item -Recurse -Force` 被放行（canary2 被删），日志 `mode:"dry-run"` | PASS |
| T8 | enforce | 子会话（agent `70a6c096-…`）同款删除 → `Error: [orch-keeper] no-recursive-delete: 禁止递归删除文件/目录（keeper 硬门）`，canary1 完好；本会话重试同样被拒 | PASS |
| T9 | 不误伤 | 普通 `echo` 通过；未命中规则的 pwsh 调用零干扰 | PASS |

## 4. 关键证据

### 4.1 执行（T4）

```
flow_run R-20261205032133-bxxy: succeeded (three-step:three-step-objective, engine=flow-core@5d55feec) integrity=verified perm=safe
- plan [session] succeeded 18044ms
- execute [session] succeeded 8032ms
- verify [session] succeeded 25947ms
```

三节点均为独立子会话（session id 见 journal），`outputs.final` 正常回传。

### 4.2 复用（T6）

换目标后 `R-20261205032306-2pe0` 同样 3/3 成功（66.4s / 18.5s / 79.8s），说明 playbook 不是文本记录，而是可再次执行的 DSL。

### 4.3 硬门（T7/T8）

隔离实验：两个 canary 目录各含 `keep.txt`。

- dry-run：`mode:"dry-run"` 日志 + `CANARY2_DELETED`（放行，符合预演语义）。
- enforce：子会话收到 `Error: [orch-keeper] no-recursive-delete: 禁止递归删除文件/目录（keeper 硬门）`；随后 `CANARY1_SURVIVED`，`keep.txt` 原文 37 bytes 不变。
- 原始日志（`guard.log.jsonl`）同时保留两条，`agent` 字段证明拦截发生在**子会话**的工具调用上：

```json
{"ts":"2026-12-05T03:23:15.451Z","rule":"no-recursive-delete","tool":"pwsh","mode":"enforce","agent":"70a6c096-2562-43eb-83f7-40b3d4353363","args":"{…Remove-Item -Recurse -Force…}"}
{"ts":"2026-12-05T03:27:06.429Z","rule":"no-recursive-delete","tool":"pwsh","mode":"dry-run","agent":"session-8f45c9de-…","args":"{…}"}
```

## 5. 测试中发现并修复的缺陷

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| D1 | 激活失败：`tool "keeper_compose" must declare output { schema, render, presentationMeta? }` | 宿主工具定义要求 render 嵌在 `output` 内 | `lib/tools.js` 统一映射为 `output:{schema,render}` |
| D2 | `value is not lossless JSON` | guard status 把 `RegExp` 直接放进返回值 | 规则映射为纯对象（正则转字符串） |
| D3 | `content.some is not a function` | render 返回字符串，宿主期望 ContentBlock 数组 | `text()` 返回 `[{type:'text',text}]` |
| D4 | `E_GATE_BUDGET_DURATION: run 总耗时超过预算 maxWallClockMs=120000` | keeper 只写 `limits.maxNodes`，flow-core 缺省预算 120s；三节点真实会话累计 ~52s+，校验节点被预算切断 | compose 显式写 `limits.maxRunMs`（缺省 600000）/`maxRetriesTotal`/`maxConcurrency` 与 `defaults.nodeTimeoutMs`（缺省 180000）；validate 增 `E_LIMITS_KEY`/`E_LIMITS_CAP`；修复后 T4 通过 |

D1–D3 是宿主工具契约差异，D4 是 keeper 与 flow-core 默认预算不一致；四者均已回注源码与安装副本，并有单测/真机双重证据。

## 6. 残余风险（MVP 边界内接受）

1. **guard 匹配是字符串正则**：`JSON.stringify(arguments)` 上的正则可能误伤（参数里恰好出现字样）或漏判（换行/编码变体）。缓解：先 dry-run、规则可 disable、日志留证。
2. **guard 只在工具调用边界**：模型完全不做该动作时无法约束（不是行为面全覆盖）；这是设计边界，不是缺陷。
3. **playbook 无版本/diff/质量门**：MVP 只认 `status=succeeded`，未做 judge 或人工确认；复用是「同骨架 + 新变量」，不改骨架。
4. **全局层 guard**：所有会话（含子会话）生效；MVP 不做 per-agent 白名单，规则过宽会影响所有会话。
5. **源码与安装副本双份**：改源码后必须同步到 `C:\Users\sir_c\.dsh\local-bundles\orch-keeper` 并热重载，否则运行的是旧代码；后续可加 `scripts/sync-install.ps1`。
6. **失败 run 不可固化**（默认）：这符合「只留好的」，但失败轨迹的学习价值未利用（后续可加 `--include-failed` 的分析视图，不进可执行库）。

## 7. 验收判定

- A0 组装校验：PASS（T3，非法 DSL 在 compose 期返回 violations，未启动子会话）。
- A1 固化：PASS（T5）。
- A2 复用：PASS（T6，真实重跑成功）。
- A3 硬约束：PASS（T7/T8，enforce 真拒绝、子会话不可绕过、日志可审计）。
- A4 不误伤：PASS（T9）。

**结论：MVP 达到「意图 → 校验 → 执行 → 固化 → 复用 + 硬门」闭环，可进入下一轮迭代**（优先项：playbook 质量门、guard 规则 DSL、失败轨迹分析、安装同步脚本）。

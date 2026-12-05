# @local/dsh-orch-keeper

> 会话编排的「守夜人」：把编排意图组装成**确定性校验过的 flow**，把跑成功的 flow **固化为可复用 playbook**，并在工具调用层布**硬约束**（模型无法用提示词绕过）。

## 为什么做

多 Agent 动态编排的三个痛点（来源：用户分享对话 2026-12-05）：

1. 动态编排时好时坏，好的轨迹没有被固化；
2. 只靠系统提示词约束，模型会突破；
3. 全动态 Agent 编排不可复现，死 DAG 又太僵硬。

DSH 已有的底座各占一半：`@local/dsh-flow-engine` 提供 journal + resume + 确定性调度，但「组装什么流程」「哪些轨迹值得留」仍靠模型自由发挥；`ctx.tools.guard` 提供工具层拦截，但原生没有策略来源。keeper 补的就是这两层之间的桥：

```
意图 ──keeper_compose(确定性校验)──► flow DSL ──flow_run──► 真实子会话
                                          │
                                     journal（真源）
                                          │
                          keeper_learn ──► playbook ──keeper_compose(playbook:<id>) 复用
                                                                     │
                                          ctx.tools.guard ◄── config.guard 规则（硬门）
```

## 三个工具

| 工具 | 作用 | 关键点 |
|---|---|---|
| `keeper_compose` | 按 pattern 或 playbook 生成 flow，**先校验再返回** | 不执行流程；返回 `flow` 对象与 `flow_run` 执行提示 |
| `keeper_learn` | `save/list/get` playbook | 从 run journal 的 `run/created.payload.dsl` 取真身；默认只收 `succeeded`，`force:true` 才破 |
| `keeper_guard` | `status/log` 查看硬门 | 规则来自配置；`dry-run` 只记日志，`enforce` 命中即拒绝 |

内置 pattern：

- `three-step`：plan → execute → verify（最常用）
- `critic`：draft → critic → revise
- `fanout`：plan → lane1..N（2..4）→ merge
- `custom`：自带 nodes/edges
- `playbook:<id>`：复用 `keeper_learn save` 固化的流程

所有节点输出契约统一为 `{ result: string, notes?: string }`，`retry` 只对 `E_OUTPUT_INVALID` / `E_TIMEOUT` 生效，缺省节点超时 180s。compose 会显式写 `limits.maxRunMs`（缺省 600s）、`maxRetriesTotal:16`、`maxConcurrency:3`，避免落到 flow-core 的 120s 缺省总预算。

## 硬约束（guard）

```yaml
guard:
  enabled: true
  mode: enforce          # dry-run | enforce
  rules:
    - id: no-recursive-delete
      tool: pwsh                              # 或 [pwsh, bash] 或 '*'
      argsRegex: 'Remove-Item[^\n]*-(Recurse|r)\b'
      reason: '禁止递归删除'
```

匹配对象是 `JSON.stringify(execution.arguments)`；命中时 `enforce` 返回拒绝（带 `rule/tool/mode`），`dry-run` 只写 `guard.log.jsonl`。日志里 `token/secret/password/api_key/authorization/cookie` 一类键会被掩码，参数预览截断 600 字符。

> guard 通过 `ctx.tools.guard` 安装，作用于**所有会话**（含子会话），且在工具主体执行之前触发；这是提示词约束无法比的。

## 安装

```powershell
# 先复制到纯 ASCII 稳定路径（规避中文路径安装坑），再装
Copy-Item -Recurse -Force 'D:\Codes\DSH小插件\plugin-orch-keeper' 'C:\Users\sir_c\.dsh\local-bundles\orch-keeper'
```

然后：

```
plugin_manager { action: "install_bundle", target: "C:\Users\sir_c\.dsh\local-bundles\orch-keeper" }
```

更新已装插件：`plugin_manager { action: "remove_bundle", target: "@local/dsh-orch-keeper" }` 再 install，或直接改源码后 `set_bundle` 关→开热重载。

## 配置（cordis.patch.yml 的 config 段）

| 键 | 缺省 | 说明 |
|---|---|---|
| `storageDir` | `<DSH_PROFILE_DIR>/orch-keeper-data` | playbooks/、composed/、guard.log.jsonl |
| `flowDataDir` | 无 | 流程引擎 journal 根（按 runId 定位 `<flowDataDir>/runs/<runId>.jsonl`） |
| `maxNodes` | `12` | compose/校验的节点上限（1..32） |
| `maxRunMs` | `600000` | 整条 flow 的墙钟预算（≤1_800_000，flow-core 硬帽） |
| `nodeTimeoutMs` | `180000` | 单节点缺省超时（≤600_000，flow-core 硬帽） |
| `guard.enabled/mode/rules` | 关 | 见上 |

配置非法（mode 拼错、regex 编译失败、maxNodes 越界）在加载期直接抛 `E_CONFIG_INVALID`——硬门配置写错不能静默降级。

## 测试

```powershell
node --test test/keeper.test.mjs   # 11 组单测
node scripts/selfcheck.mjs         # 9 项主机无关自检
```

## 边界

- keeper **不执行** flow；执行始终是 flow engine 的 `flow_run`。
- keeper **不写** flow journal；只读。
- playbook 复用是「同一骨架 + 新变量」，不做参数化改写；要改骨架就重新 compose 后另存。
- MVP 验证记录见 `docs/02-MVP测试报告.md`。

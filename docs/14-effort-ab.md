# 14 · M4.12b 思考等级 A/B 实测（formal/2 · high vs max）

> 生成：2026-12-08 · 执行会话 effort-ab · 任务书 `docs/briefs/m4.12b-effort-ab.md`
> 题集 `plugin-mroute/lib/eval/suite-formal.mjs`（`SUITE_VERSION='formal/2'`，已冻结存档）· 判分器零模型调用 · 插件版本 `0.12.1-m4.12.1`
> 上游报告：`docs/13-model-eval-report-formal2.md`（同题集、effort 钉死 high 的基线）

## 0. 一句话结论

在 formal/2（52 道判分题）上，**max 相对 high 没有任何正确率收益**：两个模型四组全部 52/52、composite 1.0000、wilson_lb 0.9312、0 截断、0 invalid，逐题 pass/finish 完全一致；代价是输出 token +22%~+24%，v4-pro 的 TTFT 均值 +52%（238→362ms，p90 328→548ms）。**建议 `dispatch_effort_policy` 默认值维持 `uniform_high`**；`by_tier` 的 max 上界与「coding 开 max」都缺少实测收益支撑，不建议本轮改动。

## 1. 方法与设计

- **A/B 设计**：2 模型 × 2 档 = 4 组，每组单模型一次 invocation、54 次调用，合计 **216 次**。

  | 组 | 统一模型名 | 渠道 | effort | run_id | 本地时刻 |
  |---|---|---|---|---|---|
  | A1 | deepseek-flash | deepseek-official（prepaid） | high | `eval-20261208-134203-273b` | 13:42:03–13:43:22 |
  | A2 | deepseek-flash | deepseek-official（prepaid） | max | `eval-20261208-134329-ef36` | 13:43:29–13:44:47 |
  | A3 | deepseek-v4-pro | deepseek-official（prepaid） | high | `eval-20261208-134452-4bac` | 13:44:52–13:49:41 |
  | A4 | deepseek-v4-pro | deepseek-official（prepaid） | max | `eval-20261208-134952-5bc3` | 13:49:52–13:54:53 |

- **effort 语义（本轮新增入参）**：`model_eval_run { effort }` 闭集 `off|low|high|max`，提供即**覆盖全部参与模型的钉死档**；目标模型 `efforts` 不含该档 → 报错且零调用。四组 summary JSON 均记录 `effort_override`（high/max）、`effort.mode='override'`、`targets[].effort`、`results[].applied_effort`；54 条 JSONL 的 `applied_effort` 与 `effort_mismatch=false` 全部吻合。
- **题集与调用纪律**：55 题 = 52 判分（coding/tools/long_context/orchestration 各 13）+ 2 哨兵（world_knowledge，记分不计档）+ 1 vision 恒 null = 54 次/模型；temperature 0；`max_calls:60`；单题超时 60s；串行。maxTokens 分布 8192×26 · 2048×26 · 1024×2（与 formal/2 冻结档一致）。
- **预算披露**：dry_run 预检逐组打印「今日已调用 0/54/108/162 次（日预算 300）· 本轮预计再调 54 次」，四组当日累计恰为 **216 次 ≤ 300**，未触发放宽、未改 `DAILY_CALL_BUDGET`。
- **归因口径**：四组唯一变量是 effort；渠道、题集、判分器、maxTokens 全同。`totalTokens = inputTokens + outputTokens + cacheReadTokens`（缓存命中单列，故 inputTokens 逐组不同，成本对比用 totalTokens/outputTokens）。

## 2. 四组数字总表

p = passed/n；lb = Wilson 95% 下界。四组 graded 口径 = raw 口径（无 invalid）。

| 组 | effort | samples | coding | tools | long_context | orchestration | composite | wilson_lb | 截断 | total tokens（in+out+cacheRead） | avg TTFT | 总耗时 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 flash | high | 52 | 13/13 | 13/13 | 13/13 | 13/13 | 1.0000 | 0.9312 | 0 | 29,870（18,576+8,222+3,072） | 237ms | 78.1s |
| A2 flash | max | 52 | 13/13 | 13/13 | 13/13 | 13/13 | 1.0000 | 0.9312 | 0 | 31,808（18,576+10,160+3,072） | 234ms | 75.7s |
| A3 v4-pro | high | 52 | 13/13 | 13/13 | 13/13 | 13/13 | 1.0000 | 0.9312 | 0 | 42,226（17,600+17,586+7,040） | 238ms | 289.9s |
| A4 v4-pro | max | 52 | 13/13 | 13/13 | 13/13 | 13/13 | 1.0000 | 0.9312 | 0 | 46,745（10,366+21,403+14,976） | 362ms | 302.5s |

完成口径：四组均 `finish：stop=41 tool-calls=13 max-tokens=0 error=0 aborted=0`，`instrument_healthy=true`（判分器哨兵 54/54），`provisional=false`。

### 2.1 成本/延迟相对变化（max 相对同模型 high）

| 指标 | flash（A2/A1） | v4-pro（A4/A3） |
|---|---|---|
| composite / lb | 1.0000 / .9312 → 1.0000 / .9312（**打平**） | 1.0000 / .9312 → 1.0000 / .9312（**打平**） |
| total tokens | 29,870 → 31,808（**+6.5%**） | 42,226 → 46,745（**+10.7%**） |
| output tokens | 8,222 → 10,160（**+23.6%**） | 17,586 → 21,403（**+21.7%**） |
| avg TTFT | 237 → 234ms（−1%） | 238 → **362ms（+52%）** |
| p50 / p90 TTFT | 198/284 → 196/273ms | 212/328 → 283/548ms |
| 总墙钟 | 78.1 → 75.7s（−3%） | 289.9 → 302.5s（+4%） |

### 2.2 逐维 token 小结（avg outputTokens/题）

| 维度 | flash high→max | v4-pro high→max |
|---|---|---|
| coding | 225 → 341（+116） | 731 → 903（+172） |
| tools | 95 → 70（−25） | 77 → 76（≈） |
| long_context | 35 → 56（+21） | 97 → 104（+7） |
| orchestration | 275 → 313（+38） | 441 → 550（+109） |
| world_knowledge（哨兵） | 12 → 17 | 49 → 89 |

max 的额外 token 主要花在 **coding / orchestration 两个长输出维**；tools 维在 flash 上甚至更短（工具调用参数结构固定）。**正确率逐维均无变化**。

## 3. 逐题 diff（只列差异）

判定规则：四组全部 54 题 `pass` 与 `finish_kind` 完全一致——**没有任何一题由错变对或由对变错**。故下表只列 token/TTFT 变化超过 ±200 token 的题（其余 39/54 题变化在噪声带内）。

### 3.1 flash：A1 high → A2 max

| 题 | pass | finish | tokens high→max | Δtokens | TTFT high→max |
|---|---|---|---|---|---|
| coding-11 | true→true | stop→stop | 750 → 1,010 | +260 | 256→273ms |
| coding-12 | true→true | stop→stop | 780 → 1,574 | **+794** | 252→219ms |
| coding-13 | true→true | stop→stop | 846 → 1,150 | +304 | 257→278ms |

### 3.2 v4-pro：A3 high → A4 max

| 题 | pass | finish | tokens high→max | Δtokens | TTFT high→max |
|---|---|---|---|---|---|
| coding-1 | true→true | stop→stop | 697 → 1,215 | +518 | 300→375ms |
| coding-2 | true→true | stop→stop | 782 → 1,046 | +264 | 174→219ms |
| coding-4 | true→true | stop→stop | 615 → 832 | +217 | 137→367ms |
| coding-7 | true→true | stop→stop | 1,732 → 866 | −866 | 403→224ms |
| coding-8 | true→true | stop→stop | 1,019 → 615 | −404 | 179→246ms |
| coding-9 | true→true | stop→stop | 930 → 711 | −219 | 169→321ms |
| coding-10 | true→true | stop→stop | 917 → 1,438 | +521 | 287→591ms |
| coding-11 | true→true | stop→stop | 1,161 → 2,006 | +845 | 241→265ms |
| coding-12 | true→true | stop→stop | 3,034 → 2,768 | −266 | 321→**1,176ms** |
| coding-13 | true→true | stop→stop | 1,295 → 3,197 | **+1,902** | 158→308ms |
| orchestration-3 | true→true | stop→stop | 588 → 852 | +264 | 342→286ms |
| orchestration-7 | true→true | stop→stop | 679 → 1,203 | +524 | 200→416ms |
| orchestration-11 | true→true | stop→stop | 658 → 984 | +326 | 181→347ms |
| orchestration-12 | true→true | stop→stop | 785 → 1,272 | +487 | 334→265ms |
| orchestration-13 | true→true | stop→stop | 828 → 1,062 | +234 | 240→214ms |

注：v4-pro 的 token 增减**双向**（18 题升 / 14 题降 / 22 题持平），说明 max 主要改变推理长度分布而非稳定加长；但均值被 coding-13 这类长链题拉高。coding-13 单题 +1,902 token 是 v4-pro 成本上升的最大单一来源。

## 4. 一致性核对（回归证据）

- **与 formal/2 冻结基线一致**：A1（flash/high）与 A3（v4-pro/high）的 52/52、composite 1.0000、lb 0.9312、0 截断，与 `docs/13` §1 记录的两模型 2026-11-21 基线**逐项相同**；同题集 cross-run 复现 = 判分器与题集稳定的旁证。
- **不传 effort 的回归**：`selfcheck` §19 断言「不传 effort」与 `choosePinnedEfforts` 基线在 `mode/note/effortByKey` 上全等、两次预检文本除 run_id 外 identical、输出无「覆盖档」措辞——保证旧行为逐字节不变。真机旁证（零调用 dry_run）：不传 effort 仍输出「effort=共同档 high(钉死，跨模型可比)」，与改动前语义一致。本轮未额外消耗 54 次真跑去复跑基线（预算固定 216）。
- **无效档位 fail-closed**：§18 用 `getRegistry/livecheck/configEditor` 全炸探针证「非法值/不支持档位」在校验期即拒、零模型调用、零写盘、不建历史目录。

## 5. 结论与建议

1. **正确率维度：max 无收益。** formal/2 上两模型均已到题型上限（52/52，lb 0.9312），high 已足够；max 不是「更对」，只是「更长」。
2. **成本维度：max 明确更贵。** 输出 token +22%~+24%，total tokens +6.5%~+10.7%；v4-pro 的 TTFT +52%（首 token 等待显著变差），对交互式派遣是最痛的一项。
3. **`dispatch_effort_policy` 默认值建议维持 `uniform_high`。** `by_tier` 的 `overseas_sota→max` 上界在本机无对应渠道可验证（M4.12 已记录），且本轮证明 max 无正确率增益——把 max 当默认上界属于纯成本项，不建议。
4. **「coding 维开 max」不建议。** flash 的 coding 11–13 在 max 下输出 +81%~+102% token 而结果不变；v4-pro coding-13 +1,902 token 仍 pass=true。没有证据支持按维开 max。
5. **例外场景（保留人工判断）**：若某任务以「推理链完整性」本身为验收对象（如出题/评审），max 可能有用；但这属会话层选择，不由插件策略默认施加（advisory-only 不变）。

## 6. 验收自检

| 项 | 结果 |
|---|---|
| `node --check`（改动的 `lib/tool-eval-run.mjs`） | 通过 |
| `npm.cmd run check` | exit 0 |
| `npm.cmd run selfcheck` | **178/178**（基线 174 + 新增 4 组：§17 覆盖生效 / §18 不支持档位零调用 / §19 不传 effort 回归 / §20 元数据与 schema） |
| 新入参真机可见 | dry_run 输出 `effort=覆盖档 max（effort 入参显式指定…）`，A2/A4 的 JSONL `applied_effort=max`、`effort_mismatch=false` |
| 四组真跑 | 216/216 次调用完成，0 截断、0 error、0 invalid、`instrument_healthy=true` |
| 五核心文件零 diff | `git diff --stat -- lib/ranking.js lib/tool-query.js lib/tool-dispatch-plan.js lib/registry.js lib/capability-need.js` **为空** |
| 配置红线 | 未写 `model_ratings` / `channels[].tier|priority` / `dispatch_effort_policy`；未改 `suite-formal.mjs`；未提交 git |
| 版本 | `0.12.1-m4.12.1`（`package.json` 用 node 重写，无 BOM） |

## 7. 复现命令

```js
// 每组：dry_run:true 先看预算，再 dry_run:false
model_eval_run { suite:"formal", models:["deepseek-flash"], effort:"max", max_calls:60, dry_run:false }
// 其余三组把 models / effort 换成 v4-pro / high 即可；四组共 216 次调用
```

证据文件（`C:\Users\sir_c\.dsh\mroute\eval-history\`）：`eval-20261208-134203-273b.jsonl`、`…-134329-ef36.jsonl`、`…-134452-4bac.jsonl`、`…-134952-5bc3.jsonl`（各 54 行，含 usage/ttft/elapsed/applied_effort）。

# 实测档 vs 手工登记：model_ratings 差异对照（2026-12-09 编制）

> 判据：`docs/13-model-eval-report-formal2.md` 的 formal/2（`SUITE_VERSION='formal/2'`，2026-11-21～11-22 实测）
> 登记抄录：`C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml` 的 `model_ratings`（2026-12-09 20:41 +08:00，只读）
> 零写入声明：本文**只出表**——未写 `cordis.patch.yml`、未跑 `model_eval_run`、未 `git commit`、未改 `docs/12`/`docs/13`/devlog。
> 任务书模板标题日期为 2026-12-08（M5.2 对比任务日）；本表编制于 2026-12-09，实测数字仍取 2026-11-21～11-22 的 formal/2 冻结结果。

## 1. 这张表回答什么（不回写、只对照）

`mroute` 当前有**两套互不覆盖**的模型能力档位来源：

1. **人工层**：`cordis.patch.yml` 顶层 `model_ratings`，按统一模型名（canonical）手填六维档位（`plugin-mroute/lib/config-schema.js:296-305`）。它是 `need` 匹配、`suggested_model` 与 `model_route_query`/`mroute_dispatch_plan` 展示的实际数据源。
2. **实测层**：`model_eval_run` 写入的 `model_eval`（分数 / `suggest` / JSONL 证据），formal/2 共测 7 个模型（`docs/13` §2、§8、§9）。按设计，`model_eval.suggest` **只展示、排序链不消费**（`config-schema.js:344-346`；`docs/10:44`）。

用户已裁决「**暂不回写** `model_ratings`」（`docs/13:338`，§9.6 写回政策）。本表只回答：**如果拿 formal/2 实测档去对照当前人工登记，差异到底有多大、集中在哪些模型/维度、值不值得以后回写。**

一句话结论（详见 §4）：7 个已测模型 × 4 个判分维 = **28 项可比**，其中 **16 项一致、11 项登记偏保守、1 项登记偏乐观**；`vision`/`world_knowledge` 共 14 项**不可比**（前者恒 null、后者只作哨兵）。偏保守占可比项 39%，但**只有 1 项是「登记比实测更宽（偏乐观）」**——即全量回写的主要效果是「放宽」，而唯一需要收紧的只有 `mimo-v2.6-pro.tools`。

## 2. 数据来源与口径

### 2.1 实测侧：formal/2

- 题集：55 题 = 52 判分（coding 13 / tools 13 / long_context 13 / orchestration 13）+ 2 校准哨兵（world_knowledge）+ 1 vision 恒 null（`skip:true`）= 54 次调用/模型（`docs/13:12`）。
- 判分：确定性规则、零 LLM judge；每模型 graded samples = 52，四组 prepaid + 两组 GLM + 一组 qwen 均无 invalid、无截断（`docs/13:16-17`、`:20-25`、`:198`、`:298-305`）。
- effort：统一钉死 `high`（`docs/13:15`）。**effort 不影响正确率**：`docs/14` 的 high vs max A/B 四组全部 52/52、lb .9312、逐题 pass/finish 完全一致（`docs/14:9`、`:33-36`、`:99-107`），故 formal/2 的数字可跨 effort 比较。
- 取档公式（`plugin-mroute/lib/eval/score.mjs:50-59`，与 `docs/13:85` 同文）：

  ```
  p = passed/n；lb = Wilson 95% 下界（z=1.96）
  excellent ⇔ lb ≥ 0.75 且 p ≥ 0.92
  good      ⇔ lb ≥ 0.55（不满足 excellent 时）
  fair      ⇔ p ≥ 0.30（不满足 good 时）
  none      ⇔ p < 0.30
  无数据    ⇔ n < 6
  ```

  本文表内 `p` 与 `lb` 一律保留 4 位小数；`n=13` 时 13/13 → lb **0.7719**、12/13 → lb **0.6669**、11/13 → lb **0.5776**（用 `score.mjs:68-77` 公式独立重算核对，与 `docs/13` §2/§3 逐格一致）。

- 7 个已测模型的 run：

  | 模型 | 渠道 / 付费类型 | run_id | 判分 | composite | wilson_lb | 档 |
  |---|---|---|---|---|---|---|
  | deepseek-flash | deepseek-official / prepaid | `eval-20261121-195835-a529` | 52/52 | 1.0000 | 0.9312 | excellent |
  | deepseek-v4-pro | deepseek-official / prepaid | `eval-20261121-200112-d2e6` | 52/52 | 1.0000 | 0.9312 | excellent |
  | mimo-v2.6-flash | xiaomi / prepaid | `eval-20261121-200652-f264` | 48/52 | 0.9231 | 0.8183 | excellent |
  | mimo-v2.6-pro | xiaomi / prepaid | `eval-20261121-201435-55be` | 50/52 | 0.9615 | 0.8702 | excellent |
  | glm-5.3 | zai-coding-cn / monthly | `eval-20261121-213304-6132` | 52/52 | 1.0000 | 0.9312 | excellent |
  | glm-5.3-flash | zai-coding-cn / monthly | `eval-20261121-213654-90c8` | 52/52 | 1.0000 | 0.9312 | excellent |
  | qwen3.8-flash | opencode-go / monthly | `eval-20261122-091501-adda` | 52/52 | 1.0000 | 0.9312 | excellent |

  依据：`docs/13:20-25`（四 prepaid）、`:201-204`（GLM）、`:292`（qwen）、`:311-321`（七模型总表）。

- **两维不参与差异判定**（任务书 §2 明示，报告同口径）：
  - `vision`：suite 里恒 `null`，7 个模型全无视觉题样本，任何登记值都没有实测证据（`docs/13:40`、`:156`、`:272`、`:328`）。
  - `world_knowledge`：只作判分器校准哨兵（7 个模型均 2/2），`dimension_status='sentinel'`，不进 composite/samples，**不构成能力档**（`docs/13:17`、`:157`、`:274`、`:329`；`score.mjs:135-139`）。

### 2.2 手工侧：`cordis.patch.yml` 的 `model_ratings`

- 抄录对象：顶层 `model_ratings` 块，`cordis.patch.yml:611-687`（11 个模型条目），抄录于 **2026-12-09 20:41 +08:00**（只读）。
- **行号会漂移**：该文件同时被宿主配置写入器改写（`docs/13:247` 已注明「行号不稳定，按 key 定位」）；`docs/13` §4 旧文写的 `476-545` 是 2026-11-21 的旧行号，本文以 `611-687`（2026-12-09 读数）为准，引用时以 **key** 为准更稳。
- 登记值抄录（六维；`—` = 该 key 未登记，注意**未登记 ≠ `none`**，`config-schema.js:300`）：

  | 模型 | coding | tools | long_context | vision | world_knowledge | orchestration |
  |---|---|---|---|---|---|---|
  | deepseek-flash | excellent | excellent | excellent | good | good | excellent |
  | deepseek-v4-pro | good | good | excellent | none | excellent | excellent |
  | mimo-v2.6-flash | fair | good | good | good | fair | fair |
  | mimo-v2.6-pro | good | excellent | excellent | good | excellent | good |
  | glm-5.3 | excellent | excellent | excellent | none | excellent | excellent |
  | glm-5.3-flash | good | excellent | good | good | good | good |
  | qwen3.8-flash | good | excellent | excellent | excellent | good | good |
  | glm-5.4 | excellent | excellent | excellent | good | excellent | excellent |
  | longcat-2.0 | fair | good | fair | none | fair | good |
  | longcat-2.5-preview-free | good | good | excellent | — | good | good |
  | claude-fable-5-2 | excellent | excellent | excellent | excellent | excellent | excellent |

  逐行依据：`cordis.patch.yml:612-618`（deepseek-flash）、`:619-625`（deepseek-v4-pro）、`:626-632`（glm-5.3-flash）、`:633-639`（mimo-v2.6-flash）、`:640-646`（glm-5.3）、`:647-653`（glm-5.4）、`:654-660`（mimo-v2.6-pro）、`:661-667`（qwen3.8-flash）、`:668-674`（longcat-2.0）、`:675-680`（longcat-2.5-preview-free）、`:681-687`（claude-fable-5-2）。

- **时间错位提醒**：实测在 2026-11-21～22，登记抄录在 2026-12-09。中间渠道清单已变（zai 新增 `glm-5.4`、`glm-5.3-highspeed` 下架；opencode-go 注明 longcat 两旧条目已下架，`cordis.patch.yml:442`、`:453`、`:477`），所以本表是「**当前登记** vs **11 月实测**」的对照，不能反推 11 月登记当时是否已是这些值。`glm-5.4`/`claude-fable-5-2` 等条目是实测之后才出现的候选，归入 §3.2「已登记但未测」。

### 2.3 与 `docs/12`（formal/1）的关系：为什么不用 formal/1 判差异

- formal/1 每维只有 10 题（orchestration 6 题），`10/10 → lb 0.7225`、`6/6 → lb 0.6097`，**单维在数学上最高只能到 good**（`docs/12:89`、`docs/13:94`、`:142`）。若拿它对照人工登记的 `excellent`，几乎每个维度都会被判成「偏保守」——那是**样本量假象**，不是能力差异。故本表一律以 formal/2 为判据，`docs/12` 只作历史对照。
- `docs/12` 有两处数字勘误，引用时**以勘误后为准**（任务书 §4）：
  - mimo-v2.6-flash 总体：原文 `samples 35 / composite 0.90 / lb 0.7762 / good`，JSONL 重算为 **pass 33/35、p 0.9429、lb 0.8139、excellent**（`docs/12:147`）。
  - Wilson 常数：原文 `.7655`（13/13）与 `.7423`（12/12）应为 **.7719** 与 **.7575**（`docs/12:148`；`docs/13:148-151` 同口径）。
  - `docs/12` 原文表格未改写（增补纪律保留原文），勘误节在 `docs/12:143-152`；本表不引用 `docs/12` 的任何未勘误数字。
- **读数注意（本文不改 `docs/13`）**：`docs/13:326` 的「读表要点」写「12/13 掉到 .6756」，与同报告 §2/§3 的 **.6669**（`docs/13:61-64`、`:91-92`）以及 `score.mjs:68-77` 重算不一致；本文一律用 **.6669**。

## 3. 总表（逐模型 × 六维）

> 判定域 = 7 个已测模型 × 4 个判分维（coding / tools / long_context / orchestration）= **28 项**。
> `vision` / `world_knowledge` 两列仍列出手工登记与实测状态，但差异统一写「不可比」——**不参与 §4 计数**。

| 模型 | 维度 | 手工登记（12-09） | 实测档（formal/2） | 差异 | 说明（passed/n，p，lb；依据） |
|---|---|---|---|---|---|
| deepseek-flash | coding | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-flash | tools | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-flash | long_context | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-flash | orchestration | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-flash | vision | good | 无数据 | 不可比 | suite 恒 null；登记值无实测证据（§1、§6.2） |
| deepseek-flash | world_knowledge | good | 哨兵 2/2 | 不可比 | 只作判分器校准，不计档（§1、§6.3） |
| deepseek-v4-pro | coding | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-v4-pro | tools | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-v4-pro | long_context | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-v4-pro | orchestration | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| deepseek-v4-pro | vision | none | 无数据 | 不可比 | suite 恒 null；formal/1 的 3 题截断已在 formal/2 消失（§5.3 #2） |
| deepseek-v4-pro | world_knowledge | excellent | 哨兵 2/2 | 不可比 | 只作哨兵（§1、§6.3） |
| mimo-v2.6-flash | coding | fair | good | 实测更宽（登记偏保守） | 12/13，p=0.9231，lb=0.6669（§2、§4） |
| mimo-v2.6-flash | tools | good | good | 一致 | 12/13，p=0.9231，lb=0.6669（§2、§4） |
| mimo-v2.6-flash | long_context | good | good | 一致 | 12/13，p=0.9231，lb=0.6669（§2、§4） |
| mimo-v2.6-flash | orchestration | fair | good | 实测更宽（登记偏保守） | 12/13，lb 0.6669；formal/1「唯一弱项」未复现（§5.3 #3） |
| mimo-v2.6-flash | vision | good | 无数据 | 不可比 | suite 恒 null（§1、§6.2） |
| mimo-v2.6-flash | world_knowledge | fair | 哨兵 2/2 | 不可比 | 只作哨兵（§1、§6.3） |
| mimo-v2.6-pro | coding | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| mimo-v2.6-pro | tools | excellent | good | **实测更严（登记偏乐观）** | 11/13，p=0.8462，lb=0.5776；tools-3/tools-8 未发起工具调用（§2、§4） |
| mimo-v2.6-pro | long_context | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| mimo-v2.6-pro | orchestration | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§2、§4） |
| mimo-v2.6-pro | vision | good | 无数据 | 不可比 | suite 恒 null（§1、§6.2） |
| mimo-v2.6-pro | world_knowledge | excellent | 哨兵 2/2 | 不可比 | 只作哨兵（§1、§6.3） |
| glm-5.3 | coding | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3 | tools | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3 | long_context | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3 | orchestration | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3 | vision | none | 无数据 | 不可比 | suite 恒 null（§8.7 #3） |
| glm-5.3 | world_knowledge | excellent | 哨兵 2/2 | 不可比 | 只作哨兵（§8.7 #5） |
| glm-5.3-flash | coding | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3-flash | tools | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3-flash | long_context | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3-flash | orchestration | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§8.3、§8.5） |
| glm-5.3-flash | vision | good | 无数据 | 不可比 | suite 恒 null（§8.7 #3） |
| glm-5.3-flash | world_knowledge | good | 哨兵 2/2 | 不可比 | 只作哨兵（§8.7 #5） |
| qwen3.8-flash | coding | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§9.3） |
| qwen3.8-flash | tools | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§9.3） |
| qwen3.8-flash | long_context | excellent | excellent | 一致 | 13/13，p=1.0000，lb=0.7719（§9.3） |
| qwen3.8-flash | orchestration | good | excellent | 实测更宽（登记偏保守） | 13/13，p=1.0000，lb=0.7719（§9.3） |
| qwen3.8-flash | vision | excellent | 无数据 | 不可比 | suite 恒 null；登记 `excellent` 无任何实测依据（§9.3、§9.5 #4） |
| qwen3.8-flash | world_knowledge | good | 哨兵 2/2 | 不可比 | 只作哨兵（§9.5 #5） |

> 表中 `§` 除特别注明外均指 `docs/13`；登记值依据 `cordis.patch.yml:611-687`。glm/qwen 的 §8/§9 为 `docs/13` 内补测章节。

### 3.1 已登记但未测的模型（单列，不进入 §4 计数）

`docs/13:332-339` 冻结评测体系：仅当**有新模型加入注册表**时才跑 formal/2。下列 4 个条目在 `model_ratings` 里有登记，但 formal/2 无对应 run：

| 模型 | 登记（coding/tools/long_context/vision/world_knowledge/orchestration） | 状态 | 说明 |
|---|---|---|---|
| glm-5.4 | excellent / excellent / excellent / good / excellent / excellent | 未测 | 2026-11-22 冻结后进入 zai-coding-cn（`cordis.patch.yml:442`），无 run |
| longcat-2.0 | fair / good / fair / none / fair / good | 未测 | 已从渠道清单下架（`cordis.patch.yml:477` 注），登记项属遗留 |
| longcat-2.5-preview-free | good / good / excellent / **未登记** / good / good | 未测 | 同上；`vision` 键缺省（未登记 ≠ `none`） |
| claude-fable-5-2 | excellent / excellent / excellent / excellent / excellent / excellent | 未测 | 在 opencodegosota（`cordis.patch.yml:514`），无 formal/2 run |

这 4 个条目合计 **23 个已登记维度**（longcat-2.5-preview-free 少一个 vision），全部**无实测证据**。其中 longcat 两条已被渠道下架，属于「登记表里的死条目」，与「是否回写」无关，但建议另行清理。

## 4. 差异归类

判定域与计数口径：只数 §3 的 **28 项**（7 模型 × 4 判分维）。`vision`/`world_knowledge` 的 14 项与 §3.1 的 23 个未测维度均**不计入**。

| 模型 | 可比维度 | 一致 | 实测更严（登记偏乐观） | 实测更宽（登记偏保守） |
|---|---|---|---|---|
| deepseek-flash | 4 | 4 | 0 | 0 |
| deepseek-v4-pro | 4 | 2 | 0 | 2 |
| mimo-v2.6-flash | 4 | 2 | 0 | 2 |
| mimo-v2.6-pro | 4 | 1 | **1** | 2 |
| glm-5.3 | 4 | 4 | 0 | 0 |
| glm-5.3-flash | 4 | 1 | 0 | 3 |
| qwen3.8-flash | 4 | 2 | 0 | 2 |
| **合计** | **28** | **16** | **1** | **11** |

### 4.1 一致（16 项）

- deepseek-flash：coding、tools、long_context、orchestration（4）
- deepseek-v4-pro：long_context、orchestration（2）
- mimo-v2.6-flash：tools、long_context（2）
- mimo-v2.6-pro：long_context（1）
- glm-5.3：coding、tools、long_context、orchestration（4）
- glm-5.3-flash：tools（1）
- qwen3.8-flash：tools、long_context（2）

### 4.2 实测更严 / 登记偏乐观（1 项）

- **mimo-v2.6-pro · tools**：登记 `excellent` → 实测 `good`（11/13，p=0.8462，lb=0.5776）。两题（tools-3、tools-8）**未发起工具调用、只给文本答案**（`docs/13:75`、`:113`、`:145`）。这是唯一一处「登记给出比实测更强的承诺」，也是回写最直接产生价值的方向。

### 4.3 实测更宽 / 登记偏保守（11 项）

- deepseek-v4-pro：coding、tools（2）——`docs/13:105` 明写「登记偏保守（实测 13/13）」。
- mimo-v2.6-flash：coding、orchestration（2）——`docs/13:108`、`:110`；orchestration 的 formal/1 弱项判断未复现。
- mimo-v2.6-pro：coding、orchestration（2）——`docs/13:112`。
- glm-5.3-flash：coding、long_context、orchestration（3）——`docs/13:253-256`、`:327`。
- qwen3.8-flash：coding、orchestration（2）——由 `docs/13:302`（四维 13/13）对照登记表推出；报告 §9 未单列差异表，本表补出。

> 解释边界：这 11 项说明「**52 道合成题没有给出比登记更差的证据**」，不等于登记写错了。`docs/13:159-161` 已声明题面仍是模板化合成题、13 题/维「一题决定档位」；人工登记可能包含真实工作负载/领域经验，实测只覆盖四个确定性判分维。

### 4.4 不可比（14 项 + 23 个未测维度）

- **7 个已测模型 × vision = 7 项**：suite 恒 null，无样本（`docs/13:40`、`:217`、`:230`、`:303`）。
- **7 个已测模型 × world_knowledge = 7 项**：只作哨兵，2/2 全对只证明判分器校准可信（`docs/13:157`、`:274`、`:329`）。
- 另：§3.1 的 4 个未测模型共 23 个登记维度，全部不可比，单独计数、不混入 28 项。

## 5. 如果回写会改变什么（影响面，只分析不执行）

### 5.1 对 `mroute_dispatch_plan` 的 `need` 过滤与行内 `suggested_model`

**机制**（读侧消费链）：

- `need` 闭集为六维 `coding|tools|long_context|vision|world_knowledge|orchestration`（`config-schema.js:48`；`capability-need.js:17`），评级序 `none=0 < fair=1 < good=2 < excellent=3`（`capability-need.js:14`），多键为 **AND**（`capability-need.js:88-98`）。
- 渠道内匹配：`matchingModelsOf` 用 `model_ratings` 解析每个模型的档位，筛出满足全部 need 的模型，按 `fit`（need 各维序值和）降序 → 最小裕度降序 → 原序排序（`tool-query.js:498-525`）。
- 行内建议模型：`suggested_model` 取匹配首位；**无匹配时只发 `matching_models: []`，不发 `suggested_model`**（`tool-query.js:747-753`）；`mroute_dispatch_plan` 的行尾模型与 `无匹配（…）` 诊断直接消费它（`tool-dispatch-plan.js:82-91`、`:50-70`）。
- 模型优先视图：`buildModelsView` 对每个渠道条目做 `matchesNeed`，只给满足项写 `fit/min`；整组无满足项时该规范模型不进 `models[]`（`tool-dispatch-plan.js:206-224`）。

**具体例子 1（回写会「多出建议」）**：`mroute_dispatch_plan {need:{coding:"excellent"}}` 下的 `xiaomi` 渠道（模型 `mimo-v2.6-flash`、`mimo-v2.6-pro`）：

- 现状：登记 coding 为 `fair`(1) / `good`(2)，都不满足 `excellent`(3) → `matching_models: []`，行内无 `suggested_model`，行尾显示 `—` + `无匹配（coding:不足（最高 good））`。
- 若全量回写：`mimo-v2.6-pro.coding` 变 `excellent`(3) → 匹配，`fit=3`，`suggested_model` 变成 `mimo-v2.6-pro`。
- 放大到全表：`need:{coding:"excellent"}` 的候选规范模型会从当前的 4 个（deepseek-flash、glm-5.3、glm-5.4、claude-fable-5-2）扩到 8 个（再加 deepseek-v4-pro、mimo-v2.6-pro、glm-5.3-flash、qwen3.8-flash）。

**具体例子 2（回写会「收紧建议」，唯一一处）**：同渠道 `need:{tools:"excellent"}`：

- 现状：`mimo-v2.6-pro.tools=excellent` → 匹配，`suggested_model = mimo-v2.6-pro`。
- 若全量回写：`mimo-v2.6-pro.tools` 降为 `good`(2)，`mimo-v2.6-flash.tools` 也是 `good` → 该渠道**不再有满足 tools≥excellent 的模型**，`suggested_model` 消失、行尾转为 `无匹配（tools:不足（最高 good））`。

**不变的部分**：`vision` / `world_knowledge` 因无实测数据，回写**不会**改变这两维的 need 匹配（登记值仍是唯一依据）；`none` 与「未登记」的区分（`capability-need.js:75-80`）也不变。

### 5.2 对排序：无影响

`model_ratings` **不进入排序链**，回写不改变 `routes[]`/渠道顺序：

- 排序全序键只有六项：livecheck unknown 沉底 → dynamic tight 沉底 → `channel_type` → `tier` → `priority` → id 兜底（`plugin-mroute/lib/ranking.js:5-11`、`:28-44`）。`ratings` 不在其中。
- `capability-need.js:9` 明写「advisory-only，不参与 `routes[]` 排序」；`config-schema.js:303` 明写「只进入 models_index 与文本标注，不参与排序」；`tool-query.js:1041` 注明 `ratings`「不参与 `routes[]` 排序」。
- 会变的只有三类**展示/匹配**输出：`models_index`/`models[]` 行上的 `ratings` 与 `编码:档位` 文本（`tool-query.js:281-286`、`:377-391`）、need 过滤结果、`suggested_model`/`model_picks`（`tool-query.js:758-762`）。渠道 `tier`/`priority` 不会被触碰（`docs/13:338`）。

### 5.3 其他影响面（回写前必须知道）

- **无元数据位**：`model_ratings` 的 schema 是 `z.dict(z.dict(z.union([...CAPABILITY_RATINGS,'none'])))`（`config-schema.js:305`），值只能是档位字符串，**没有「来源=实测/人工覆盖」标记位**。若选「全量回写 + 人工覆盖」，要么改 schema（新增并行字段），要么在注释/旁表维护覆盖清单——不能只改值。
- **`model_eval` 已经是并行证据层**：`model_eval` 保存了 samples/composite/lb/suggest（`config-schema.js:337-349`），面板/工具可读；全量回写等于把「证据层」折叠进「判断层」，此后不再能区分哪些档位来自实测。
- **档位只影响建议，不影响执行**：mroute 是 advisory-only（`AGENTS.md` §4 红线；`config-schema.js:303`），即使回写也不会阻断任何派遣；反之，不回写也不会让错误建议变成强制选择。

## 6. 建议（供用户拍板）

| 选项 | 动作 | 优点 | 代价 / 风险 |
|---|---|---|---|
| **A. 不回写（现状）** | 保持 11 个条目的手工值，`model_eval` 继续作为并行证据层 | 零风险；保留人工领域判断；vision/world_knowledge 本来也只能靠人工 | 11 项偏保守会让 need 匹配偏窄（例如 xiaomi 拿不到 coding≥excellent 的 `mimo-v2.6-pro` 建议）；1 项偏乐观会让 `mimo-v2.6-pro.tools` 继续被当作 excellent 推荐 |
| **B. 部分回写：只回写「实测更严」** | 仅把 `mimo-v2.6-pro.tools` 从 `excellent` 改为 `good`（1 项） | 用最小改动修掉**唯一**的过度承诺；不动 11 项人工判断；不需要新元数据位 | 只解决「错得危险」的方向；偏保守依旧存在，且「只在变严时采纳实测」本身是一种不对称策略，需明示为临时规则 |
| **C. 全量回写 + 保留人工覆盖标记** | 28 项按实测写档（vision/world_knowledge 保留人工值），另加 `source`/`manual_override` 标记 | 建议与证据一致，减少手工维护；可复现 | 需先扩 schema（当前无标记位）；用 52 道合成题覆盖人工判断，题面代表性有限（`docs/13:159-161`）；13/13 只比门槛高 0.0219（lb .7719 vs .75），「一题定档」（`docs/13:94`、`:159`） |

**本文的判读（advisory，最终由用户拍板）**：

1. 若目标是「**别让建议误导派遣**」，**选项 B 的性价比最高**：28 项里只有 1 项是过度承诺，且它有明确的维度性失分证据（2 题该发工具调用却只作答），不是抽样噪声。
2. 若目标是「**减少人工维护**」，不建议直接全量覆盖：11 项偏保守中有 8 项是 13/13 全对的「刚好过线」，而 GLM/qwen 的补测都发生在包月渠道，报告本身也提示区分度已耗尽（`docs/13:243`、`:325`）。先保留人工层、把实测当证据更稳。
3. 若未来确实要全量回写，**先做 C 的元数据位**（哪一维来自实测、哪一维被人工覆盖），并只回写**有维度性失分/稳定信号**的项；同时清理 §3.1 的 2 条 longcat 死条目。

## 7. 证据索引（文件:行号）

| 证据 | 位置 |
|---|---|
| 取档公式（excellent/good/fair/none/无数据） | `plugin-mroute/lib/eval/score.mjs:32-40`、`:50-59`；`docs/13:85` |
| Wilson 下界实现（z=1.96） | `plugin-mroute/lib/eval/score.mjs:68-77` |
| 评分聚合：哨兵不计、composite/lb 口径 | `plugin-mroute/lib/eval/score.mjs:129-155`；`docs/13:17` |
| formal/2 题集与调用纪律 | `docs/13:12-18` |
| 四 prepaid 模型逐维数字 | `docs/13:33-81` |
| formal/2 六维分级表 | `docs/13:85-95` |
| 与 `model_ratings` 的差异表（四 prepaid） | `docs/13:99-115` |
| formal/1 数字与勘误 | `docs/12:143-152`；`docs/12:89` |
| n=13 的 Wilson 边界（13/13=.7719，12/13=.6669） | `docs/13:94`、`:61-64`、`:91-92`；本表用 `score.mjs` 公式重算核对 |
| GLM 补测数字与差异 | `docs/13:201-219`、`:223-232`、`:249-258`、`:272-274` |
| qwen3.8-flash 补测 | `docs/13:292`、`:296-305` |
| 七模型总表 | `docs/13:311-321` |
| formal/2 读表边界（一题定档、区分度耗尽） | `docs/13:323-330` |
| 评测冻结与写回政策（manual 维护） | `docs/13:332-339` |
| effort A/B：max 无正确率收益 | `docs/14:9`、`:33-36`、`:99-107` |
| 覆盖链（manual > tier/priority > model_ratings > suggest） | `docs/10:44`；`docs/10:123-126` |
| 手工登记 `model_ratings` 全段 | `C:\Users\sir_c\.dsh\profiles\desktop\cordis.patch.yml:611-687` |
| 渠道模型清单（zai/opencode-go/opencode/opencodegosota/deepseek-official/xiaomi） | `cordis.patch.yml:437-443`、`:459-465`、`:481-488`、`:508-515`、`:531-535`、`:569-573` |
| 渠道变更注（glm-5.4 新增、highspeed 下架、longcat 下架） | `cordis.patch.yml:442`、`:453`、`:477` |
| `model_ratings` schema（canonical、`none` 语义、无元数据位） | `plugin-mroute/lib/config-schema.js:296-305` |
| 排序链不消费 ratings | `plugin-mroute/lib/ranking.js:5-11`、`:28-44`；`plugin-mroute/lib/capability-need.js:9`；`config-schema.js:303`；`tool-query.js:1041` |
| need 校验 / 序值 / AND 匹配 | `plugin-mroute/lib/capability-need.js:14`、`:17`、`:42-68`、`:75-98` |
| 渠道内匹配与 `suggested_model` 首位 | `plugin-mroute/lib/tool-query.js:498-525`、`:747-753` |
| 行尾建议与「无匹配」诊断 | `plugin-mroute/lib/tool-dispatch-plan.js:50-70`、`:82-91` |
| 模型优先视图的 need 过滤 | `plugin-mroute/lib/tool-dispatch-plan.js:206-224` |

---

**复核记录**：本表所有 `passed/n`、`p`、`lb` 与 `docs/13` §2/§3/§8.3/§9.3 逐格对照；Wilson 下界用 `score.mjs:68-77` 同式独立重算（13/13→0.7719、12/13→0.6669、11/13→0.5776、48/52→0.8183、50/52→0.8702、52/52→0.9312），与报告一致。`docs/13:326` 的 `.6756` 为孤立笔误，本文未采用。

# KB 统一知识库项目 P6 审计裁决书

- 审计员：kb-audit（lead 派发 P6 子会话）
- 审计日期：2026-11-22
- 审计方式：只读审计（未改任何代码 / 表 / 配置）
- 审计范围：P1 探查 → P2 论证 → P3 设计 → P4 实施 → P5 测试 全链路产出
- 必读文件均已完整读毕，锚点均用 `read`/`glob` 实测核对

---

## 一、裁决

**PASS-WITH-FINDINGS**

- blocker：**0**
- major：**3**（跨仓锚点来源体系误标 / 节点凭据明文 env 偏离设计 / tenant_editable 分享面风险评估不足）
- minor：**6**

核心链路（P1-P5）已闭环：51 条种子入库、四节点 skill 一致、测试矩阵全绿、无 secret 泄漏。但存在 3 处 major 级规格漂移 / 数据质量缺陷，建议在收口前回注（其中 2 处是「设计已预留未决点 → 实施擅自选型」的漂移，1 处是种子数据来源体系标定错误）。

---

## 二、分级 findings

### blocker（0）

无。未发现 secret 泄漏、核心管道不可用、数据不可逆损坏、红线级越界。

### major（3）

#### M1. 跨仓锚点「来源体系」误标为 workspace（数据质量）

4 条种子把 `来源体系` 标为 `workspace`，但 `来源锚点` 指向 RSI 独立仓（`D:\codes\RSI\dsh-harness-rsi`，与工作区 `D:\Codes\DSH小插件` 是兄弟目录）文件，工作区内这些路径全部不可解析：

| seed | 主题 | 锚点（工作区不可解析） |
|---|---|---|
| #19 | 外置 bundle 硬约束与 application 语义 | `file:docs/20-api-facts.md:21/12/23` |
| #20 | 自改进经验库治理三律 | `file:plugin/README.md:9-18`、`file:README.md:12`、`file:README.md:29-40` |
| #32 | G1 确定性评测 mock provider | `file:docs/40-g1-scenario.md:4` |
| #38 | RSI HANDOFF 头部状态表 | `file:HANDOFF.md:3` |

- 证据：`tmp/kb/seeds-knowledge.jsonl:19/20/32/38`；`glob` 实测工作区内 `plugin/README.md`、`docs/20-api-facts.md`、`docs/40-g1-scenario.md`、`HANDOFF.md` 均 `No files found`。
- 根因：P3 §8.2-6「file: 路径解析基准（工作区根 vs DSH_HOME）」在设计期标注为**未决点**，实施期未裁决即落地，导致这批锚点按工作区根解析失败。
- 影响：证据不可复现、来源体系分类失真（应标 `rsi` 而非 `workspace`）。4/41 ≈ 10% 种子受影响。
- 建议：4 条改 `来源体系=rsi`，锚点改绝对路径或补 RSI 仓相对路径标记；同时在 skill/check-seeds 补「workspace 来源体系锚点必须能在工作区根解析」的硬校验。

#### M2. 节点凭据「明文 env」偏离 P3 credential-ref 规格（安全面退化）

- 设计（`docs/kb/pipeline-design.md` §4 步④）：节点凭据 env 用 `${credential:DSH_FEISHU_APP_ID/SECRET}`，失败回退 = 各节点把值写入 0600 `credentials` 域。
- 实施（`docs/kb/p4-p5-implementation-log.md` §3、§5.6）：自述「节点凭据 = patch 明文 env」，并引用「P3 §8 裁决」作为依据。
- **核对结果：P3 §8 从未裁决明文 env 可接受**——§8.4 记录的是「credential ref 可见性」这一未决点，其回退方案是「写入各节点 credentials 域（0600）」，而非明文 env。实施选型（明文 env）是第三种方案，且不在设计文件任何裁决中。
- 影响：App 凭据落在节点 `cordis.patch.yml` 明文，抵触 AGENTS.md 红线「凭据禁止进 Config」；且 log 以不存在的裁决条目背书，属「规格漂移 + 依据失实」双重问题。
- 注意：未发现凭据泄漏到种子 / 日志 / 报告（见 Q4），本 finding 是**配置面暴露 + 规格漂移**，非泄漏。

#### M3. tenant_editable 分享面击穿设计威胁模型（风险评估不足）

- 设计（`docs/kb/pipeline-design.md` §4 步②）：公用库仅分享给特定 app（`member_type=openid` + `perm=edit`，最小权限原则）。
- 实施（`docs/kb/p4-p5-implementation-log.md` §3）：share-app API 加 app 协作者被拒 1063002 后，改用 `PATCH drive/v2/permissions/:token/public` + `link_share_entity=tenant_editable`。
- 代价：**租户内全员可编辑公用库**。这击穿了设计的威胁模型（4 个 app 主体 + A′ 仅 dsh-a 写兜底）——任意租户人类可直接编辑 Bitable，证据闸 / 两级查重 / 状态机对其完全失效，只剩「协作约定：写入前先查重」软约束。
- log §5.2 仅一行带过「审计关注点」，未做替代性风险评估，未提补偿控制。
- 影响：知识库完整性与可信度对非 Agent 主体不设防；若该租户非小范围可信团队，风险显著。

### minor（6）

#### m1. 协作约定表无自动查重闸（设计漏项，已触发事故）

`docs/kb/pipeline-design.md` §5.2 写前查重伪码只覆盖知识表 `tblPu4WppPmHRPYM`，未覆盖约定表 `tbl2Amjf6v8bWF2i`。实施时真实触发：幂等重跑把 10 条约定写第二遍（22 条）→ `batch_delete` 10 条复验 12 条。事故已自我修复并记录教训「幂等设计必须覆盖全部写面」，但设计层面仍是缺口。证据：`docs/kb/p4-p5-implementation-log.md` §2。

#### m2. 适用范围遗留「Agent」值打破 10 值闭集

实测 11 值（10 值 + 遗留 `Agent`），而 `skills/kb-ingest/SKILL.md` §5 与设计 §3.5 强制 10 值闭集会拒绝 `Agent`。skill 与 Bitable 现状不一致（skill 拒绝的值可通过 UI 直接写入）。证据：`docs/feishu-knowledge-map.md` P4.3/P4.7。

#### m3. seed #2 证据行轻微错位

`tmp/kb/seeds-knowledge.jsonl:2` 的证据 `file:plugin-mroute/lib/config-schema.js:244` 是 `model_aliases` 注释块起点（`z.dict` 实际在 :254-256），主题是 model_aliases dict，与「数组元素内禁 volatile」弱相关；正确证据应是同条已含的 `AGENTS.md:50` / `HANDOFF-M-mvpdev.md:8-10`（均正确命中）。属轻微行号/主题偏移，非事实错误。

#### m4. P1/P5 验收表产物缺失

`docs/kb/` 仅 4 文件（recon-workspace / design-rationale / pipeline-design / p4-p5-implementation-log）。总任务书 §3 验收表所列的 **`recon-cluster.md`（P1）与 `test-report.md`（P5）均不存在**（`glob` 全仓 `No files found`）。P5 测试结果写在 implementation-log 内而非独立 test-report.md；P5「真实人在任一节点群发知识要求」的 E2E 验收无独立证据（log 的 T3「好例」由会话执行，非真实人）。证据：`docs/briefs/kb-unify-pipeline-brief.md` §3 + `docs/kb/` 目录清单。

#### m5. 并发「后写标争议」判定歧义

`skills/kb-ingest/SKILL.md` §4 写后复查要求「把后写的（按创建时间判）标争议」，但各节点只持自己的 `record_id`——A、B 两节点各自复查看到 >1 都会把「自己」标争议，可能双标争议。结局可接受（人工裁决），但协议文本有歧义，与 log §5.1「T2 竞态」描述的确定性有细微出入。

#### m6. 视图排序未落（交付承诺偏差）

P3 §1.5 承诺 4 视图已建（`vewAoDsyCE` / `vew9dgFAQQ` / `vewwDYZOUl` / `vewgPVF3ui` 确已建），但 sort/group 无法经 API 落，标注「待人工 UI」。证据：`docs/feishu-knowledge-map.md` P4.5、P4.7。

---

## 三、六问逐项回答

### 问 1：规格一致性（P3 设计 vs 实际实施）

**CONCERN**（主体一致，3 处漂移）

对齐项（逐项核对通过）：
- 15 字段落地（来源体系 `fldNYqtRQo` / 来源锚点 `fldRm39cfW` / 去重键 `fldJYZp2la`）✓
- 状态 6 值 / 置信度 3 值 / 来源体系 5 值顺序一致 ✓
- skill 文本 `v1.0.0-kb` 与 P3 §3 草案一致，5 工具白名单（appTableField_list / Record_search / create / update / batchCreate）一致 ✓

漂移项：
1. **节点凭据**：credential-ref → 明文 env（M2，major）
2. **分享面**：share-app 最小权限 → tenant_editable 全员可编辑（M3，major）
3. **适用范围**：10 值 → 11 值（m2，minor）

其余差异（字段更新 PUT 替代 PATCH、字段 patch 不在 MCP 工具面）是 §8 已预留的「未决点」实证收敛，属合法，非漂移。

### 问 2：种子质量（抽 8-10 条锚点核对）

**CONCERN**（workspace 锚点全真，但 4 条跨仓锚点失真）

抽核 12 个 `file:` 锚点跨 8 条 seed，工作区内锚点**全部真实存在且行号合理**：
- `AGENTS.md:50/51/52`（schemastery 数组 volatile / schema 禁 type 数组 / 安装三态）✓ 逐字命中
- `README.md:62-69`（渠道排序全序）、`README.md:247-251`（ctx.remote 信封）✓ 逐字命中
- `skills/mroute-dispatch/SKILL.md:47`（排序全序）✓
- `skills/mroute-dispatch/references/troubleshooting.md:9-12`（type 数组注册失败）✓
- `docs/HANDOFF-M-mvpdev.md:8-10`（schemastery Day1 实测）✓
- `docs/09-multi-model-session-audit.md:33-48`（slug 转义 + zstd 多帧）✓
- `docs/feishu-dsh-deployment.md:61-68`（token_type=tenant + credentials inject）✓
- `plugin-mroute/README.md:11-20`（机读余额采信三前提）✓
- `docs/06-recommendation-algorithm.md:27-33`（账户语义红线）✓
- `plugin-mroute/lib/config-schema.js:244`（model_aliases 注释块起点，轻微偏移）✓

状态标定自洽：过期（#33 勘误、#34 方案搁置、#37/#39/#40/#41 时点快照/版本绑定）与废弃（#35/#36 被实测推翻）均有「被 newer/实测推翻」的自我勘误语义；待验证（#17/#18/#27/#30）对应「单一来源/未实测」的中置信度，符合设计。

唯一系统缺陷：4 条跨仓锚点来源体系误标（M1，major）。

### 问 3：管道健壮性（SKILL.md 逻辑漏洞）

**CONCERN**（核心逻辑自洽，4 处小漏洞）

与 `docs/kb/p4-p5-implementation-log.md` §5.1 描述一致（T2 竞态 B 新建 / C 二级主题词转 update 的二级 contains 兜底正确）。检查结论：
- **证据闸**：只校验格式（四前缀正则）不校验文件存在性——设计有意为之（跨节点，「本节点不存在 → 待验证」降级），非硬拒绝，属可接受设计，但「存在性核对」依赖 LLM 自觉执行 `read`，skill 文本未显式指令，存在软性绕过空间。
- **去重键碰撞**：`normalizeKey` 截 80 字符 + 删标点，两不同主题可碰撞；设计已接受（可读键优先），二级 contains + 写后复查部分缓解。低概率，记录即可。
- **并发窗口**：无跨节点锁，靠写后复查标争议兜底（设计接受的风险），但「后写标争议」判定有歧义（m5）。
- **约定表无查重闸**（m1）：设计漏项，已触发事故。

### 问 4：安全红线

**CONCERN**（无 secret 泄漏，但两处安全面设计退化）

- **凭据泄漏检查（PASS）**：41 条知识 + 10 条约定 seed 逐条扫描，无 `sk-` / token / app_secret；`docs/kb/p4-p5-implementation-log.md` 仅暴露 `cli_*` app_id（半公开标识，非 secret）；`docs/feishu-knowledge-map.md` 自述「tenant token 由 refs 读取，全程未打印 secret」。✓
- **明文 env 凭据（CONCERN）**：节点凭据以明文落 `cordis.patch.yml`，偏离 P3 credential-ref 设计，抵触 AGENTS 红线（M2，major）。
- **tenant_editable 分享面（CONCERN）**：租户全员可编辑，风险评估不充分（M3，major）。

### 问 5：六阶段验收表核对

**CONCERN**（5/6 阶段主体达标，2 个验收产物缺失 + 1 个验收动作证据不足）

| 阶段 | 验收标准（总任务书 §3） | 状态 |
|---|---|---|
| P1 | recon-workspace.md + recon-cluster.md + 飞书侧结论 | ⚠️ recon-workspace.md ✓（359 行）；**recon-cluster.md ✗（全仓不存在）**；飞书侧结论 ✓（brief 内「仍空，待用户分享」） |
| P2 | design-rationale.md（两方案对照 + 推荐） | ✓（553 行，§1.2 六维对照 / §1.3 推荐） |
| P3 | pipeline-design.md | ✓（389 行，15 字段 / 触发协议 / skill / 安装矩阵 / 测试矩阵 / §8 未决） |
| P4 | 代码 + 脚本落盘，安装激活通过 | ✓（skill 落四节点 sha256 一致 `af2d68e3…a901`，四节点 INSTALL-KB-OK） |
| P5 | E2E + 3 组负例 + test-report.md | ⚠️ 测试矩阵全绿（T0-T4 / N1-N3）；**test-report.md ✗（结果写在 implementation-log 内）**；「真实人 E2E」证据不足 |
| P6 | 审计报告，blocker=0 收口 | ✓（本裁决书，blocker=0） |

### 问 6：迭代建议（3-5 条，按分级）

| 分级 | 建议 |
|---|---|
| blocker | 无 |
| major | ① 修 4 条跨仓 seed：来源体系→`rsi` + 锚点改绝对路径或补 RSI 标记，并在 check-seeds 补「workspace 锚点须可解析」硬校验（M1） |
| major | ② 节点凭据迁回 credential-ref（或取得用户明确裁决并文档化「明文 env 可接受」），消除依据失实（M2） |
| major | ③ tenant_editable 做替代性风险评估：接受则补「写后抽查 / 定期对账」补偿控制，不接受则改最小分享面（M3） |
| minor | ④ 补约定表查重闸 + 幂等覆盖全部写面；补 recon-cluster.md / test-report.md 两验收产物（或修订 brief 验收表）；视图排序人工 UI 补做或记 backlog |

---

## 四、总结

P1-P5 核心链路已闭环且测试全绿、无 secret 泄漏、workspace 内锚点真实可靠，**裁决 PASS-WITH-FINDINGS**。需在收口前回注的 3 处 major：跨仓锚点来源体系误标（数据质量）、节点凭据明文 env 偏离设计（安全 + 依据失实）、tenant_editable 分享面风险（安全面击穿设计威胁模型）。6 处 minor 多为设计漏项（约定表查重）与交付承诺偏差（验收产物缺失、视图排序未落）。

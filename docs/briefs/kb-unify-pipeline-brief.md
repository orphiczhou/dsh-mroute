# KB 统一知识体系与飞书入库管道（总任务书 v1）

> 指挥官：lead（笔记本根会话）。2026-11-22 立项。
> 用户指令（m03623）："布置任务给子会话，旧知识体系重扫整理成Agent和人都可以通用的知识体系，并可以通过飞书会话人来提要求，走管道入库。先探查，论证，设计，然后实施，测试，审计迭代。你作为指挥官，调度局域网DSH集群进行协作处理，也作为本次项目成果的检验。"

## 1. 目标拆解

1. **旧知识体系重扫**：盘点两类旧知识——①飞书侧用户旧库（**仍未分享**：2026-11-22 重扫 spaces=0、drive 根 4 文件，与 `docs/feishu-knowledge-map.md` 基线一致）；②工作区自有文档（mroute/gemini-eyes/quota-multi/orb-quota/feishu 部署/RSI 等全套论证与实录）。
2. **通用知识体系**：以 `Agent 公用知识库（DSH）` Bitable（`I0udbwofNa8D7ws7UNAcxYvFnue`）为主干，人和 Agent 都能用（人看飞书表格，Agent 走 MCP/API 读写）。
3. **入库管道**：人在飞书会话（任一节点镜像群）提要求 → 会话解析 → 查重 → 合规化（证据/置信度/来源）→ 写入公用库 → 回执。
4. **集群协作即检验**：全程用 lan-scheduler（dsh-a 协调者 + w-1/w-2/w-3/w-13）分派集群侧任务，管道跑通本身就是镜像/集群成果的验收。

## 2. 基础设施事实（已验证，勿重查）

- **集群**：dsh-a=192.168.3.23:3081、dsh-b=.23:3082、dsh-c=192.168.3.21:3081、dsh-d=192.168.3.24:3081；launch token 每次重启进程都变（正源 journalctl）；协调者会话 `session-270163a9-aad1-420b-805d-79b34f5b8eb1`（dsh-a，deepseek-flash）；worker 台账 w-1=dsh-b / w-2=dsh-a / w-3=dsh-c / w-13=dsh-d。
- **RPC**：`tmp/deploy-feishu-mirror/rpc.mjs <origin> <token> list|tail|raw|say|steer|create|cancel`；任务书必须 <350 字符、无裸花括号、禁 ask_user（挂死则 `cancel`+短 prompt 解除）。
- **飞书镜像**：四节点各有独立 app + `DSH-<标题>` 私密群（免@收消息、回复卡回群）；笔记本 `DSH-Laptop` app 管理私聊 `/resume`/审批卡可用。
- **知识库**：公用库 3 表（知识条目 tblPu4WppPmHRPYM 12 字段 / 协作约定 tbl2Amjf6v8bWF2i / Agent 登记 tbl56Bke6na6VNsM）；个人库（TBwwbtadwa8Ttesoq1bcpneonfh）；笔记本 15 个 `mcp__lark-kb__*` 工具可用；`docs/feishu-knowledge-map.md` §3 升级方案与 §4 风险有效。
- **权限授权（用户 2026-11-22 批准自主操作）**：飞书开放平台权限变更走 Edge 已登录态 + UIA 脚本（`tmp/deploy-feishu-mirror/{grant2,togg3,click-confirm2}.ps1`）+ API 验证闭环；API 直改权限不可行（鸡生蛋）。

## 3. 阶段计划与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| P1 探查 | 工作区文档盘点（子会话）+ 集群节点知识盘点（scheduler 四单）+ 飞书侧重扫（lead 已做，仍空） | `docs/kb/recon-workspace.md`、`docs/kb/recon-cluster.md`、飞书侧结论落档 |
| P2 论证 | 管道拓扑论证：节点直写（需给 4 个 app 补 KB 权限+分享公用库）vs 笔记本网关代写；通用 schema 修订（状态/类型选项集、证据格式） | `docs/kb/design-rationale.md`，含两方案对照表与推荐 |
| P3 设计 | 管道各环节规格：触发（镜像群消息）、解析（意图+实体）、查重（Record_search）、合规化模板、写库、回执卡片；入库 skill 规格与人用指南 | `docs/kb/pipeline-design.md` |
| P4 实施 | 入库 skill（会话侧）+ 必要的权限/分享操作 + 集群侧批量整理任务下发 | 代码+脚本落盘，install/激活通过 |
| P5 测试 | E2E：真实人在任一节点群发一条知识要求 → 公用库出现合规条目 → 回执卡；查重/坏输入/权限缺失三组负例 | 测试记录 `docs/kb/test-report.md` |
| P6 审计迭代 | 安全审计（凭据/越权/注入）、产品审计（FR 覆盖）、回归与迭代 backlog | 审计报告，blocker=0 收口 |

## 4. 红线（全程有效）

- 凭据只在脚本内按 ref/文件读取，禁止打印 secret、禁止进日志/工具返回/文档。
- 写公用库前必须查重；每条必须有证据（路径+行号或 URL）+置信度+最后验证。
- mroute advisory-only 红线、llm/stream 不碰、agent/request 不改道（沿用 AGENTS.md）。
- 飞书写操作仅限：公用/个人库 Bitable 记录、群消息卡片；删库/删群/删文档禁止。
- 子会话不共享上下文：派发 prompt 必须自包含（背景一句 + 事实 + 必读文件路径 + 问题清单 + 产物绝对路径 + 上报纪律）。

## 5. 分工

- **lead（本会话）**：建框架、写任务书、派发、验收、对用户汇报；轻量侦察亲做。
- **笔记本子会话**（原生 subagent）：文档盘点、论证稿、设计稿、实施、测试报告。
- **集群**（scheduler 经 dsh-a 协调者）：节点侧盘点、批量整理/校验类任务、管道多节点实测。
- **用户**：①把飞书旧库/文件夹分享给 `DSH-Laptop`（飞书侧重扫的前置，待办提醒）；②P5 真实使用验收。

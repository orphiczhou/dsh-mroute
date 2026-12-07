# KB 统一知识库 P4-P5 实施记录（2026-11-22，lead）

> 供 P6 审计员与用户复核。上游：docs/briefs/kb-unify-pipeline-brief.md（目标）→ docs/kb/recon-workspace.md（P1）→ docs/kb/design-rationale.md（P2）→ docs/kb/pipeline-design.md（P3 规格）→ 本文（P4-P5 实证）。

## 1. Schema v2 落地（kb-schema 执行，lead 抽验）

- 公用库 `I0udbwofNa8D7ws7UNAcxYvFnue` / 知识条目 `tblPu4WppPmHRPYM`：15 字段（原 12 + 来源体系 fldNYqtRQo[5 值] + 来源锚点 fldRm39cfW + 去重键 fldJYZp2la）；状态 6 值 / 置信度 3 值 / 适用范围 10 值+遗留 Agent 值。
- **API 事实**：字段 PATCH 路径 404 → **PUT 全量更新**可用（幂等 no-op 返回 1254606 DataNotChange）；单选**先建无 options 再 PUT 补 options** 可行；**选项改名不级联记录值**（names-only PUT 重建全部 option id，旧记录留旧串）→ 改名须写入方显式 update 迁移。
- 4 视图已建+筛选落盘：生效总览 vewAoDsyCE / 待办队列 vew9dgFAQQ / 争议台 vewwDYZOUl / 来源地图 vewgPVF3ui；**sort/group 不在 API property schema → 待人工 UI**。
- 详细落档：docs/feishu-knowledge-map.md 末章「P4 schema v2 落地记录」。

## 2. 种子批量入库（B-local，lead 亲执行）

- 输入：tmp/kb/seeds-knowledge.jsonl 41 条 + seeds-agreements.jsonl 10 条（kb-seeds 产出，自检 PASS：81 证据全匹配四前缀、键全唯一、状态分布 生效28/待验证4/过期7/废弃2；lead 抽读 10 条合格）。
- 脚本 tmp/kb/import-seeds.mjs：写前 searchAll 按去重键查重 → batchCreate 3 批（20/20/1）+ 约定 10 → 写后断言。
- 结果：知识表 44 条（3 旧 + 41 新，**44 去重键全唯一，重复 0**，来源体系=workspace 计 41）；约定表 12 条（10 种子 + 2 旧约定）。
- **事故与修正**：①首跑断言误报「重复 43」——读侧把富文本段 `[{text,type}]` 用 String() 读成同值；修 textOf 归一后重跑：幂等验证通过（待写 0、跳过 41）。②约定表无查重闸，幂等重跑把约定写了第二遍（22 条）→ 按名分组保留首条、batch_delete 10 条 → 复验 12 条。**教训：幂等设计必须覆盖全部写面，断言读侧必须归一化段结构。**
- 冒烟清理：P5 产生的 6 条测试记录（测试好例T3/竞态T2/节点冒烟-a/b/c/d）已置 状态=废弃 + 备注留痕（不物理删，reczz28cbDAyG1zu / N32If8q / D1LhPOJ / CvnjT12 / CwNJcir / D2Xlrg9）。

## 3. 四节点接入（kb 管道 A 路线）

- 权限：四 app（cli_ab88eb0cf8b81cb5/…559db81d0f/…654df89d07/…e449ccf81ce1）经 UIA 深链开 `bitable:app`（grant2.ps1+click-confirm2，全 GRANT-DONE）；公用库分享走 **PATCH drive/v2/permissions/:token/public link_share_entity=tenant_editable**（share-app API 加 app 协作者被拒 1063002 后的替代；**代价=租户内全员可编辑——审计关注点**）。
- 节点安装：lark-mcp 0.5.1（npm --prefix $DSH_HOME/mcp/lark-mcp --ignore-scripts）+ profile patch 直插 `@deepseek-ai/dsh-mcp-client` id=lark-kb-node（5 工具白名单：appTableField_list/appTableRecord_search/create/update/batchCreate；明文凭据 env；A/B/C node=~/.local/node24、D=D:\Nodes\node.exe）→ 四节点 INSTALL-KB-OK。
- skill：skills/kb-ingest/SKILL.md（3801 字符/112 行）落四节点 $DSH_HOME/skills/kb-ingest/，**四方 sha256 一致 af2d68e3…a901**。
- 服务重启：B/C systemctl --user restart；D schtasks End+Run（杀旧 PID）；A 最后。四节点 active。

## 4. P5 测试矩阵（全绿）

| 用例 | 方式 | 结果 |
|---|---|---|
| T0 节点 MCP 链路 | rpc say B 实调 appTableField_list | 15 字段全清单 ✓ |
| T1 四节点并发直写 | 协调者 scheduler 四单 t-mwrd6j2c-101/-6j5t-104/-6jav-107/-6jf2-110 | 全 succeeded attempts=1，四 record_id 落库 ✓ |
| T2 同主题竞态 | B/C 并发同主题 | B 新建；C 一级未中→**二级主题词命中转更新**（追加证据+提交留痕，未新建未删）；同键终态 1 条 ✓ |
| T3 好例 | B 会话入库: | 两级查重+归因+回执全链 ✓；仅 cmd: 证据自动降级「待验证」（证据闸真生效） |
| T4 查知识 | 查知识: 飞书 权限 | 默认只回「生效」3 条+链接+命中口径自解释 ✓ |
| N1 缺证据 | 入库: 无证据字段 | 拒收 ✓（给四前缀补救格式） |
| N2 状态非法 | 状态：已发布 | 拒收 ✓（闭集 6 值枚举回执） |
| N3 未标记 | 普通消息 | 零工具零写库 ✓ |

## 5. 已知边界（审计重点核对）

1. **跨节点查重窗口**：两节点查重间存在天然窗口（T2 中 C 靠二级主题词兜住）；若两节点同秒写同键且主题词不重叠，可能出现 2 条 → 依 skill §4 写后复查标「争议」裁决。**无跨节点锁，属设计接受的风险**。
2. **tenant_editable 分享面**：公用库链接分享为租户内可编辑——人力成员可直改；依赖「协作约定：写入前先查重」软约束。
3. **约定表无自动查重**：管道只覆盖知识条目；约定表写入靠人工纪律。
4. **视图排序/分组**未落（API 不支持），待人工 UI。
5. **飞书旧库**仍未分享给 DSH-Laptop（spaces=0），增量重扫待用户操作。
6. ~~节点凭据为 patch 明文 env（P3 §8 裁决），不入库不进日志。~~ **已被 §6 取代：P6 major-2 整改后凭据已 ref 化（600 文件），patch 零明文零模板。**

## 6. P6 审计处置（lead，2026-11-22）

裁决正源：docs/kb/audit-p6.md（PASS-WITH-FINDINGS：0 blocker / 3 major / 6 minor）。

### major-1 跨仓锚点来源体系误标 —— 已修

- seeds #19/#20/#32/#38（锚点在 D:\codes\RSI\dsh-harness-rsi 仓）`来源体系` 由 workspace 改 **rsi** + 备注留痕（tmp/kb-fix-rsi.mjs，4 记录全 code=0）；tmp/kb/seeds-*.jsonl 同步。P3 §8.2-6 裁决补记见 pipeline-design.md §8。

### major-2 节点凭据明文 env → ref 化（wrapper 方案，最终形态）

整改路径与根因（三步）：

1. **ref 化**：remediate-creds.mjs（js-yaml round-trip）——四节点 `.credentials.yaml` 加 `refs: DSH_FEISHU_APP_ID/APP_SECRET`（文件 600，各留 `.bak-ref-20261122`）；patch 镜像行 `appId/appSecret → appIdRef/appSecretRef`、KB env 改 `'${credential:DSH_FEISHU_*}'` + `expandTemplates: true`。远端校验 refs=2 / 模板=2 / 明文=0。
2. **回归暴露新缺陷**：重启后镜像链路 ✓（ref 解析正常），但**新会话 0 个 mcp__lark-kb__ 工具**（ref 化前建的会话有工具）。journal 铁证：`lark-kb-node (@deepseek-ai/dsh-mcp-client): Error: MCP credential templates require a credentials provider`。
3. **根因（源码级）**：`dsh-mcp-client` 的 `McpTemplateBinding` **构造期**检查 `ctx.get("credentials")`（lib/index.js:318），而该包**无 `export const inject` 声明** → cordis 不保证其 apply 晚于 `credentials` 服务注册；`dsh-credentials-local` 经 `[Service.init]` 异步激活。CLI web boot（节点）apply 时序早于服务注册 ⇒ 抛错被 `failOnStartupError: false` 吞成无工具；笔记本 Electron boot 时序不同所以同配置可用。dump-config 静态合并里 credentials 条目存在（L76）⇒ 属运行时时序问题非配置缺失。凭据文件本身合规：`loadInitial` → `assertOwnerOnly`（600 ✓）→ parseCredentialsDocument（version:1 + refs 均过校验）。

**最终方案：lark-mcp-wrapper.mjs**（tmp/deploy-feishu-mirror/，正源已 scp 四节点 `$DSH_HOME/mcp/lark-mcp-wrapper.mjs`）：

- patch `lark-kb-node`：`command: <node> / args: [<wrapper.mjs>, <cli.js>, mcp, --token-mode, tenant_access_token, -t, <5 工具>, -l, zh, -c, snake] / env: {LARK_MCP_CREDENTIALS_FILE: <dsh-home>/.credentials.yaml, LARK_DOMAIN}`——**无 `${credential:}` 模板、无 expandTemplates、无明文**（gen-kb-wrapper-patch.mjs 生成；A/B/C scp 往返、D base64+certutil；四节点回读字节一致）。
- wrapper 读凭据文件 refs 段（最小解析，值去引号），注入 `APP_ID/APP_SECRET` 后 `spawn(process.execPath, [cli, ...rest])` stdio 直通。秘密只在 600 文件；patch/日志/工具返回零秘密。
- **E2E 复验（2026-11-22 13:49–13:53）**：四节点各建新根会话，say 实调 `mcp__lark-kb__bitable_v1_appTableField_list`（app_token=I0udbwofNa…/tblPu4WppPmHRPYM）→ **A=15 / B=15 / C=15 / D=15**；镜像链路同轮复核：四会话均自动建群且按标题改名（A oc_48a418545c815c494411adf8e4a4c9b1「DSH-查询多维表格字段总数」、B oc_630dec09eaf5064f2f31bd575966a8ae、C oc_d01a42934d064dd25f04cf35bd7cc67b、D oc_4bc3bee434f97cc7824d15dad6faa0ba）。

### major-3 tenant_editable 分享面风险 —— 落档接受

- API 加 app 协作者不可行（1063002）；UIA 分享面板四轮成本高。采用 link_share_entity=tenant_editable（一条 API），风险=租户内全员可编辑公用库；缓解=知识表 6 状态闭环（争议台视图）+「写入前先查重」约定 + P6 审计留痕。用户如需收紧，开放平台面板改「组织内获得链接的人可阅读」即可（人工 1 分钟）。

### minor 处置

- 约定表无查重闸：已入 §5 边界 3（保留，人工纪律）；recon-cluster.md/test-report.md 缺失：P1 集群线与 P5 矩阵已在本 log §2-§4 足迹化，不再补独立文件；视图排序/分组待人工 UI（保留）。

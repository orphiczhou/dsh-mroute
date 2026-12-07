# 飞书知识体系地图与合并方案（DSH×飞书）

> 侦察员：feishu-kb-mapper（只读扫描，2026-11-21 19:33 CST）
> 脚本：`tmp/feishu-knowledge-scan.mjs`；原始结果：`tmp/feishu-knowledge-scan.json`（191 次 API 调用，全部 GET，零写操作）
> 应用：DSH-Laptop `cli_ab8ab34341789d07`（tenant_access_token，权限 bitable:app / docx:document / docx:document:create / drive:drive / wiki:wiki / im:chat / im:message.group_msg）

## §1 现有体系地图（应用可见范围内）

**一句话结论：tenant token 视角下，用户飞书里可见的"知识体系"只有 4 个云文档根目录文件——两个 DSH 新库 + 两个连接测试文件；知识空间 0 个、无任何旧 wiki/文档/表格。这不是"旧体系为空"，而是应用无权看到未分享的资源。**

### 1.1 知识空间（wiki）
- `GET /open-apis/wiki/v2/spaces?page_size=50` → HTTP 200 / code 0 / `items: []`（两次独立验证：脚本 + 人工复核）
- 结论：应用可见知识空间 = **0**。用户的旧知识库（若存在）未被分享给应用 DSH-Laptop，或知识库未开通应用可见性。

### 1.2 云空间根目录（drive）
`GET /open-apis/drive/v1/files` → 4 个文件，全部属同一父节点 `nodcn3AwM1XBV6hesCM2SCbfgQM`，owner `ou_1e75a2bd06743b8b1bda165d39cf643d`（即用户本人把应用加为协作者的文件）：

| 名称 | 类型 | token | URL |
|---|---|---|---|
| 个人知识库（DSH） | bitable | `TBwwbtadwa8Ttesoq1bcpneonfh` | https://dcnvmq0tna0s.feishu.cn/base/TBwwbtadwa8Ttesoq1bcpneonfh |
| Agent 公用知识库（DSH） | bitable | `I0udbwofNa8D7ws7UNAcxYvFnue` | https://dcnvmq0tna0s.feishu.cn/base/I0udbwofNa8D7ws7UNAcxYvFnue |
| DSH 飞书连接测试 | docx | `MKx9d06O2oGLcDxyXHXcbIF3nhd` | https://dcnvmq0tna0s.feishu.cn/docx/MKx9d06O2oGLcDxyXHXcbIF3nhd |
| DSH 飞书连接测试 20261121-1930 | bitable | `WwaKbQlnyacyoYsze5YcsIVunnh` | https://dcnvmq0tna0s.feishu.cn/base/WwaKbQlnyacyoYsze5YcsIVunnh |

docx 正文（raw_content 可读）：仅连接测试文档，内容为 MCP/租户令牌/文档导入三项自检 OK 表格。

### 1.3 多维表格 → 表 → 字段（全部 200/code 0）

**个人知识库（DSH）** `TBwwbtadwa8Ttesoq1bcpneonfh`
- `知识条目` `tblZMrjXfYHV4fW2`：标题/内容/摘要(Text)、标签(MultiSelect)、类型(SingleSelect)、来源(Text)、状态(SingleSelect)、关联项目(Text)、创建时间(CreatedTime)、更新时间(ModifiedTime) — 10 字段

**Agent 公用知识库（DSH）** `I0udbwofNa8D7ws7UNAcxYvFnue`
- `知识条目` `tblPu4WppPmHRPYM`：主题/结论/证据(Text)、适用范围(MultiSelect)、置信度(SingleSelect)、维护者(Text)、最后验证(DateTime)、状态(SingleSelect)、相关条目(Text)、备注(Text)、创建/更新时间 — 12 字段
- `协作约定` `tbl2Amjf6v8bWF2i`：约定/内容(Text)、适用角色(MultiSelect)、生效日期(DateTime)、状态(SingleSelect)
- `Agent 登记` `tbl56Bke6na6VNsM`：Agent/主机/当前任务/备注(Text)、能力(MultiSelect)、最后心跳(DateTime)、状态(SingleSelect)

**连接测试表** `WwaKbQlnyacyoYsze5YcsIVunnh`：`数据表` `tblXEK7kKPnlwlEz`（文本/单选/日期/附件）——测试残留。

## §2 新旧关系

- **无重叠可对照**：旧体系在应用视角为空集，两个新库不存在字段/数据冲突。新库即当前唯一实体。
- **结构评估**（作为升级基线）：
  - 个人库「知识条目」缺**证据/来源类型**字段区分（来源是自由文本）；「相关条目」是公用库才有，个人库只有「关联项目」。
  - 公用库设计较完整（结论+证据+置信度+适用范围+最后验证），可直接作为合并目标架构。
  - 两库「状态」均为 SingleSelect 但未登记选项集（创建时未传 options，当前由写入方自定义，长期会碎片化）。
- **入口冲突**：无——旧入口不存在（应用不可见）。

## §3 升级方案（分阶段）

**阶段 0｜补可见性（前置，需用户操作）**：用户把旧知识库/旧文档文件夹分享给应用 DSH-Laptop（云文档右上「…」→ 添加协作者 → 搜索应用，或把应用加入知识库成员）。之后重跑 `tmp/feishu-knowledge-scan.mjs` 即可拿到真实旧体系地图。**在拿到旧体系清单之前，不执行任何迁移。**

**阶段 1｜映射**：重扫后产出「旧资源 → 目标库」对照表：个人笔记/碎片 → 个人库；可复用结论/经验/约定 → 公用库（补证据+置信度）；过期内容标记状态=废弃（不删原文）。

**阶段 2｜合并**：
- 保留：两个新库为唯一活体入口；旧文档只读封存（迁移条目「来源」字段填原 URL，保留可追溯链接）。
- 迁移：旧文档结论性内容 → 公用库「知识条目」；个人化内容 → 个人库。迁移用 `bitable_v1_appTableRecord_batchCreate`（单次 ≤1000 条）。
- 新建：无需新建库；可考虑给「状态」字段补登记选项集（草稿/有效/待验证/废弃）。
- 废弃：连接测试 docx/bitable 两个测试件（建议用户手动删除或改名归档，本侦察未动）。

**阶段 3｜治理（写入约定）**：
- 边界：个人库 = 用户私有笔记（Agent 代写时标注维护者）；公用库 = 跨 Agent 共享的结构化结论，每条必须有证据+置信度+最后验证日期。
- Agent 写入前先查重（主题/标题匹配）；「Agent 登记」表每次会话开工登记心跳，收尾更新状态。
- 协作约定表先落 3 条：查重规则、证据格式（路径+行号或 URL）、状态机（草稿→有效→待验证→废弃）。

## §4 风险与待确认

1. **最大权限缺口**：应用看不到任何知识空间与根目录之外的云文档——tenant token 只能访问被分享给应用的资源。待确认：用户旧知识库是否存在？若存在，需分享给应用（或把应用加为知识库成员并确保 wiki:wiki 已生效）。
2. `wiki/v2/spaces` 分页循环中出现过一次 400/99991400（page_token 空传参），人工直查确认 items 确为空数组，非权限假象。
3. 迁移是否保留原链接：建议保留（来源字段填原 URL），待用户确认。
4. 两库「状态」「类型」等 SingleSelect 未登记选项集，写入前建议先补，否则选项碎片化。
5. 本任务全程只读，未创建/修改/删除任何飞书资源；`docs/feishu-dsh-deployment.md` 与插件源码未动。

## §5 证据

- 脚本 `tmp/feishu-knowledge-scan.mjs`（191 次调用，evidence codes：`wiki.spaces:200/0`、`wiki.spaces:400/99991400`、`drive.files:200/0`、`bitable.tables:200/0`、`bitable.fields:200/0`、`docx.raw_content:200/0`；errors=[]）
- 原始 JSON `tmp/feishu-knowledge-scan.json`（scanned_at 2026-11-21T11:33:41Z，无 secret）
- wiki 空集人工复核：直调 `GET /open-apis/wiki/v2/spaces?page_size=50` → `code:0, items: []`

## P4 schema v2 落地记录（2026-11-22）

> 执行者：kb-schema（子会话）；规格正源：`docs/kb/pipeline-design.md` §1；脚本：`tmp/kb-field-patch.mjs`（直调 OpenAPI，tenant token 由 `C:\Users\sir_c\.dsh\.credentials.yaml` 的 refs（DSH_FEISHU_APP_ID / DSH_FEISHU_APP_SECRET）按 ref 名读取，全程未打印 secret）。
> 目标：公用库 `I0udbwofNa8D7ws7UNAcxYvFnue` / 知识条目 `tblPu4WppPmHRPYM`；测试表 `WwaKbQlnyacyoYsze5YcsIVunnh` / `tblXEK7kKPnlwlEz`（破坏性验证）；协作约定 `tbl2Amjf6v8bWF2i` 未触碰。

### P4.1 测试表两项实测结论（先破坏后落地）

| 实验 | 结论 |
|---|---|
| a) 新建 SingleSelect 字段时**不带 options**，之后补 options | **成功**。`PUT /fields/:field_id` 携带 `property.options` 后三个选项（有效/草稿/待删）均生成 id（optVGiLIB6/optC1wW8Lx/opt6B4d81W），字段可用 |
| b) 对已有记录值做选项**改名**（有效→生效） | **记录值不保值**。带 option id 改名后 option.name 变为「生效」，但旧记录值仍为字符串「有效」；names-only PUT 会重建全部 option id（`ids_stable=false`），记录值同样保留旧串。删除在用选项亦成功后，记录值保留孤儿「草稿」而非清空 |

结论：**选项改名/删除必须由写入方显式 update 记录迁移旧值**，API 不做级联改写；旧值迁移是写入契约的一部分。

### P4.2 关键 API 事实（与设计 §1.6 的差异与补充）

1. 字段更新是 **PUT 而非 PATCH**：SDK（lark-mcp `bitable_v1.js`）`bitableV1AppTableFieldUpdate.httpMethod='PUT'`；对同路径发 PATCH 返回 **HTTP 404 非 JSON**。
2. 字段 PUT 是**全量更新**：`property` / `description` 被完整覆盖；body 必填 `field_name` + `type`。空 `description:{}` 会报 `1254001 WrongRequestBody`（适用范围首测即此因），description 必须给非空 `text`。
3. 重复 PUT 相同内容返回 `200 code 1254606 DataNotChange`——**幂等 no-op，不是失败**。
4. 视图筛选 `filter_info.conditions[].value` 的 JSON 类型是 **string**（选项类字段填 `"[\"optId\"]"` 字符串化数组）；传原生数组报 `400 code 9499 Invalid parameter type in json: value`。实测单选项字段的「多值 is」只保留首个 id → 「草案 或 待验证」用 `conjunction:"or"` + 两个条件表达（两条件持久化成功）。
5. 视图 PATCH 的 `property` 仅支持 `filter_info` / `hidden_fields` / `hierarchy_config`，**无 `sort_info` / `group_info`**；PATCH 后 GET 视图 `sort_info/group_info` 恒为 null。视图排序与分组只能 UI 人工设置。
6. `GET /views` 列表接口**不返回 `property.filter_info`**，须 `GET /views/:view_id` 才能复核筛选是否落盘。

### P4.3 字段对照（15/15，`bitable_v1_appTableField_list` 实测）

| # | 字段 | UI 类型 | field_id | 选项 / 说明 |
|---|---|---|---|---|
| 1 | 主题 | Text（主） | fldkijqBDV | — |
| 2 | 结论 | Text | fldKW0qmYw | — |
| 3 | 证据 | Text | fldtm23hHa | description 已登记（file:/url:/session:/cmd: 前缀契约） |
| 4 | 适用范围 | MultiSelect | fldpsRQbBj | 全局/DSH插件/飞书集成/模型路由/部署运维/安全/会话协作/LAN集群/知识库治理/其他 **+ 历史遗留 Agent** |
| 5 | 置信度 | SingleSelect | fldC2LlmB9 | 高/中/低（旧「待验证」已从本字段移除并并入状态） |
| 6 | 维护者 | Text | fldAGVCpO5 | — |
| 7 | 最后验证 | DateTime | fldK1xMONz | — |
| 8 | 状态 | SingleSelect | fldGNthUeX | 草案/待验证/生效/过期/废弃/争议（顺序与 §1.2 一致） |
| 9 | 相关条目 | Text | fldr287fKk | — |
| 10 | 备注 | Text | fldMaLkRep | — |
| 11 | 创建时间 | CreatedTime | fldWmO5Vwj | — |
| 12 | 更新时间 | ModifiedTime | fldLtr8RCg | — |
| 13 | 来源体系 | SingleSelect（**新建**） | fldNYqtRQo | workspace/feishu/session/rsi/external |
| 14 | 来源锚点 | Text（**新建**） | fldRm39cfW | — |
| 15 | 去重键 | Text（**新建**） | fldJYZp2la | — |

description 登记（§1.1 人读机读契约）：状态 / 置信度 / 证据 / 来源体系 / 来源锚点 / 去重键 **6/6 均已写入且与规格文本逐字一致**（另加 适用范围 说明 10 值固定表）。

### P4.4 旧记录迁移（3 条，非任务书所述 2 条）

| record_id | 主题 | 状态 | 置信度 | 来源体系 | 来源锚点 | 去重键 |
|---|---|---|---|---|---|---|
| reczz28btQdwPLsh | DSH 飞书聊天桥选型结论 | 生效 | 高 | feishu | docs/feishu-dsh-deployment.md | dsh飞书聊天桥选型结论 |
| reczz28btQio5jYg | 飞书应用权限开通记录 | 生效 | 高 | feishu | docs/feishu-dsh-deployment.md | 飞书应用权限开通记录 |
| reczz28btQnAd0V6 | 多 Agent 协作约定 v0.1 | 草案 | 中 | feishu | docs/feishu-dsh-deployment.md | 多agent协作约定v01 |

3 条均来源体系=`feishu`（首建飞书种子）、锚点=`docs/feishu-dsh-deployment.md`；去重键按 §1.3 `normalizeKey` 计算。实测全库**无任何 置信度=待验证** 记录，故「待验证→低 + 状态=待验证」迁移规则本次零命中。

### P4.5 视图（4 个已建，筛选已落盘；排序/分组待人工）

| 视图 | view_id | 筛选 | 排序/分组 |
|---|---|---|---|
| 生效总览 | vewAoDsyCE | 状态 is 生效（and） | 按适用范围分组 / 最后验证降序 → **待 UI** |
| 待办队列 | vew9dgFAQQ | 状态 is 草案 **or** 待验证 | 按状态分组 / 更新时间降序 → **待 UI** |
| 争议台 | vewwDYZOUl | 状态 is 争议 | 更新时间降序 → **待 UI** |
| 来源地图 | vewgPVF3ui | 无筛选（全部） | 按来源体系分组 / 创建时间降序 → **待 UI** |

（表内原「全部记录」视图 vewmFhTn2j 保留未动。）

### P4.6 复核断言（`node tmp/kb-field-patch.mjs verify`）

字段数=15 ✅；状态 6 值精确 ✅；置信度 3 值精确 ✅；来源体系 5 值精确 ✅；适用范围 10 目标值全在 ✅（`scope_exact_10=false` 属预期，见遗留 2）；3 新字段存在 ✅；3 条记录 去重键/来源体系/来源锚点 全非空 ✅；无 置信度=待验证 ✅。

### P4.7 遗留与偏差

1. **偏差·任务书 vs 实测**：任务书写「2 条种子、置信度=待验证、适用范围 7 值未登记」；实测为 **3 条记录、无待验证、适用范围已 8 值（含 Agent）**。已按实测处理，未删除任何值/记录。
2. **适用范围保留遗留值 `Agent`**（10 目标值 + 1 历史值）：删值会使旧记录 rec3 的「Agent」变孤儿（测试表已证删选项不清记录值），故保留并在字段 description 标注「旧值 Agent 为历史遗留」。若要求严格 10 值，需先迁移 rec3 的 Agent→会话协作，再删该选项。
3. **视图排序/分组无法经 API 设置**（P4.2-5），4 个视图的 sort_info/group_info 需在飞书 UI 人工补齐。
4. **测试表残留**（遵守「不删字段/记录」红线）：临时字段「临时单选测试」fldmu1BFnr；测试记录 reczz28cas054FoP / reczz28casIm9E4b；原「单选」字段因测试写入自动新增 有效/草稿 两选项。均无害，可后续人工清理。
5. **飞书 UI 选项颜色**：适用范围新增三项与 Agent 出现重复 color 编号（6/7 重复），仅展示色，不影响取值与断言。

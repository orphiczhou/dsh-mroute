# KB 入库管道 · P3 设计规格

> 设计人：kb-design（lead 派遣子会话）｜日期：2026-11-22｜阶段：P3
> 上游：`docs/briefs/kb-unify-pipeline-brief.md`（总任务书）、`docs/kb/design-rationale.md`（P2 定稿论证，本文一切裁决与其一致，不翻案）
> 种子来源：`docs/kb/recon-workspace.md`；库结构基线：`docs/feishu-knowledge-map.md`；部署事实：`docs/feishu-dsh-deployment.md` §8/§9
> 纪律：本文件是本次任务唯一写产物；未打印任何密钥；「现状」断言均带文件路径。
> 拓扑基线：**A 全量（四节点 app 直写公用库）+ B-local（笔记本批量种子）**；A′ 为审计触发的降级预案（§7）。

---

## 1. schema 变更单（公用库 Bitable `I0udbwofNa8D7ws7UNAcxYvFnue` / 知识条目 `tblPu4WppPmHRPYM`）

### 1.1 15 字段定稿表

现有 12 字段清单来自 `docs/feishu-knowledge-map.md:33` 与 `docs/feishu-dsh-deployment.md:151-166`。飞书字段类型代码：1=Text，3=SingleSelect，4=MultiSelect，5=DateTime，1001/1002=自动时间。

| # | 字段名 | 类型 | 变更 | 规范与示例 |
|---|---|---|---|---|
| 1 | 主题 | Text（主字段） | 保留+规范 | ≤40 字、不含句末标点；示例「宿主工具注册 JSON schema 禁 type 数组」 |
| 2 | 结论 | Text | 保留+规范 | 首行=一句可独立引用的话 |
| 3 | 证据 | Text | 保留+格式强约束 | 每行一条，前缀 `file:/url:/session:/cmd:`（§1.4） |
| 4 | 适用范围 | MultiSelect | **补 options：10 值**（现 7 值未登记） | §1.2 |
| 5 | 置信度 | SingleSelect | **补 options：3 值**（现 4 值未登记） | §1.2 |
| 6 | 维护者 | Text | 保留+格式规范 | `agent:<name>@<host>#<session8>` 或 `user:<open_id>` |
| 7 | 最后验证 | DateTime | 保留 | 生效前置非空；毫秒时间戳写入 |
| 8 | 状态 | SingleSelect | **补 options：6 值**（现两套词表碎片化） | §1.2 |
| 9 | 相关条目 | Text | 保留（v1 不升级关联字段） | 每行一个「主题」精确值 |
| 10 | 备注 | Text | 保留 | 冲突说明/跨机未复核/重复提交痕迹 |
| 11 | 创建时间 | CreatedTime | 保留 | 自动 |
| 12 | 更新时间 | ModifiedTime | 保留 | 自动 |
| 13 | **来源体系** | **SingleSelect，新建** | 新增，5 值 options | `workspace/feishu/session/rsi/external`；示例 `workspace` |
| 14 | **来源锚点** | **Text，新建** | 新增 | 单一主出处：`mroute/07-assembly-plan.md` / 飞书 URL / `session-270163a9#128` |
| 15 | **去重键** | **Text，新建** | 新增（机器维护） | 规范化主题，§1.3；示例 `宿主工具注册jsonschema禁type数组` |

字段描述（description.text）：三个新字段与三个补 options 的字段，创建/更新时同步登记描述——状态（状态机进出条件）、置信度（三档判据）、证据（四前缀格式）、来源体系（5 值语义）、来源锚点（单一主出处）、去重键（规范化规则一句）。这是飞书侧的「人读机读契约」。

### 1.2 选项集精确值表

**状态（SingleSelect，6 值，按此顺序）**

| 值 | 语义 | 进入条件 |
|---|---|---|
| 草案 | 人刚写，结构未完整 | 缺任意必填/证据待补 |
| 待验证 | 有证据但未复核/跨机无法复核 | 证据合规但未机检/未人审 |
| 生效 | Agent 可默认引用 | 证据可机检或人工复核 + 最后验证非空 |
| 过期 | 曾生效，被推翻或超期 | 复核失败/超时效 |
| 废弃 | 明确不再适用（终态，可追溯） | 人工裁决 |
| 争议 | 同主题冲突，待裁决 | 查重命中另一条生效条目 |

**置信度（SingleSelect，3 值）**：高（≥1 条可机检证据+复核）/ 中（证据存在未复核或可靠二手）/ 低（单次观察/推断/未复现）。旧「待验证」迁移到状态字段。

**适用范围（MultiSelect，10 值）**：`全局`、`DSH插件`、`飞书集成`、`模型路由`、`部署运维`、`安全`、`会话协作`、`LAN集群`、`知识库治理`、`其他`（P2 §2.3 定稿）。

**来源体系（SingleSelect，5 值）**：`workspace`、`feishu`、`session`、`rsi`、`external`。

### 1.3 去重键归一化规则（skill 内固化函数 `normalizeKey(主题)`）

1. Unicode NFKC（全角→半角）；
2. 转小写；
3. 去首尾空白，内部连续空白压成一个空格后再删除全部空格；
4. 删除标点集 `，。：；！？、,.::;!?()（）[]【】“”"'“”‘’-—…/／`；
5. 仅保留 CJK、`a-z0-9`、`_`；
6. 截断到 **80 字符**（NFKC 后按 code unit 计）。

人工改写主题时：由下一次 update 该条目的写入方（skill）重算并回写去重键；纯人手改主题不改键时，写后复查会把新旧键都视为候选，交人裁决。

### 1.4 证据四前缀校验规则

| 前缀 | 正则 | 示例 |
|---|---|---|
| `file:` | `^file:[\w\-./\\]+:\d+(-\d+)?$`（路径+行号，行号正整数） | `file:docs/feishu-dsh-deployment.md:268` |
| `url:` | `^url:https?://\S+$` | `url:https://open.feishu.cn/...` |
| `session:` | `^session:session-[0-9a-f-]{36}(#\d+)?$` | `session:session-270163a9-aad1-420b-805d-79b34f5b8eb1#128` |
| `cmd:` | `^cmd:.{1,200}$`（单行 ≤200 字） | `cmd:node check.mjs → OK` |

至少 1 行；置信度=高 需 ≥1 条 `file:` 或 `url:`。跨机不可达的 `file:` → 状态强制 `待验证` + 备注 `跨机未复核:<host>`。

### 1.5 飞书视图（4 个）

| 视图名 | 筛选 | 分组 | 排序 |
|---|---|---|---|
| 生效总览 | 状态=生效 | 适用范围 | 最后验证降序 |
| 待办队列 | 状态=草案 或 待验证 | 状态 | 更新时间降序 |
| 争议台 | 状态=争议 | —（不分组建） | 更新时间降序 |
| 来源地图 | —（全部） | 来源体系 | 创建时间降序 |

> P2 §2.6 列了 5 个视图（含「最近验证」）；本设计按任务书收敛为 4 个：「最近验证」的过期复核职责并入「生效总览」的最后验证降序排序 + 定期复核任务（§8.5-22），不单设视图。

### 1.6 字段级落地操作清单（用 `bitable_v1_appTableField_create` / patch）

现状问题：三表 SingleSelect/MultiSelect 创建时**未传 options**（`docs/feishu-knowledge-map.md:45/70`），写入方各写各的已出现两套状态词表。飞书 API 事实：`bitable_v1_appTableField_create` 只能新建字段（本会话工具面无 field patch 端点——笔记本 15 工具清单 `docs/feishu-dsh-deployment.md:94` 含 `bitable.v1.appTableField.create`/`list`，**无 patch**）。因此：

| 步骤 | 操作 | 工具 | 要点 |
|---|---|---|---|
| 1 | 新建「来源体系」SingleSelect | `bitable_v1_appTableField_create` | `property.options` 传 5 值（含 id 留空、name、color 可省）；`description.text` 同步登记 |
| 2 | 新建「来源锚点」Text | 同上 | ui_type Text |
| 3 | 新建「去重键」Text | 同上 | ui_type Text；描述写明规范化规则 |
| 4 | 登记既有三个选择字段的 options | 直调 OpenAPI `PATCH /open-apis/bitable/v1/apps/<app_token>/tables/<table_id>/fields/<field_id>`（笔记本脚本 `tmp/kb-field-patch.mjs`，tenant token 直调，同 `tmp/feishu-create-kb.mjs` 先例） | 状态 6 值 / 置信度 3 值 / 适用范围 10 值；**改名兼容**：`有效→生效`、`草稿→草案` 保留记录值（P2 §2.8：先在测试表 `WwaKbQlnyacyoYsze5YcsIVunnh` 验证改名不丢值再动公用库） |
| 5 | 旧记录值迁移 | `bitable_v1_appTableRecord_update` 逐条 | 旧 `置信度=待验证` → `置信度=低`+`状态=待验证`；来源体系/锚点/去重键按 P2 §2.8 回填 |
| 6 | 建 4 视图 | 飞书 UI 人工（API 建视图不在工具面）或直调 view API（可选） | §1.5 条件 |

> 若步骤 4 的直调 PATCH 被字段类型限制拒绝（选项集不可后补的边界情况，实测确认），回退方案：不删旧字段（红线禁删），在 skill 与视图过滤里按「值集白名单」容错，同时把合规值集合写进字段 description。**此为 P4 首个实测点。**

---

## 2. 触发协议

### 2.1 `入库:` 文法（v1）

```
入库: [子命令] <自然语言 或 键值行>
子命令（可选，小写中文）: 新建 | 合并 <主题> | 确认 | 取消 | 查 <关键词>
```

**键值行格式**（人手写友好，每行一个 `键:值`，键序任意，冒号用半角或全角均可）：

```
入库:
主题: <≤40 字，无句末标点>
结论: <首行一句可引用；可多行>
证据: <一行一条，前缀 file:/url:/session:/cmd:>
适用范围: <逗号分隔，必须在 10 值内>
置信度: 高|中|低          (可选，缺省由 skill 推导)
来源体系: workspace|feishu|session|rsi|external  (可选，缺省 session)
来源锚点: <单一主出处>     (可选)
相关条目: <主题精确值>     (可选)
```

**必填**：主题、结论、证据、适用范围（维护者由 skill 按会话自动生成，不需人填）。**可选**：置信度、来源体系、来源锚点、相关条目。自由文本与键值行可混用：`入库: 记一下，宿主 schema 禁 type 数组，证据 file:AGENTS.md:51` 也合法，skill 负责结构化+追问缺失字段。

**示例 3 条**：

好例（完整键值行）：
```
入库:
主题: schemastery 数组元素内禁 volatile
结论: z.object 数组元素内 .volatile() 构造期不抛、parse 期抛 fixed object path 错误；数组整体 volatile 合法
证据: file:AGENTS.md:50
适用范围: DSH插件,全局
```

缺证据例（→ 拒绝 + 引导）：
```
入库: 主题: 某某坑 结论: 某某会失败 适用范围: 全局
```
回执引导话术：`❌ 未入库：缺证据。证据格式（任选其一）：file:<路径>:<行号> / url:<链接> / session:<会话id> / cmd:<命令摘要>。补一条证据再发「入库: 确认」即可。`

歧义例（主题泛词 → 追问）：
```
入库: 主题: 坑 结论: 安装有坑 适用范围: 其他
```
回执：`❌ 主题太泛（≥6 字且非「坑/问题/记录」类泛词）；「其他」需在备注写明具体领域。请改写主题，例如「插件安装中文路径 tgz URL 编码损坏」。`

**追问超时**：解析后缺必填时追问一轮；用户 30 分钟未回或换话题，该入库请求作废（不落草案占位，P2 §3.5）。

### 2.2 查询前缀 `查知识:`

```
查知识: <关键词或主题>
```
v1 行为：转发到 `bitable_v1_appTableRecord_search`（`主题 contains <关键词>`，filter `状态=生效` 优先；无命中再放开状态），文本回执最多 5 条（主题/状态/置信度/最后验证/记录链接）。不做摘要、不做推理——纯检索回执。`/kb` 别名待 P5 验证镜像插件是否转发未知斜杠命令后再开（P2 §3.2）。

**作用面**：四节点各自的镜像群 + 笔记本管理私聊。群内免@（镜像群既有能力，`docs/feishu-dsh-deployment.md:241`）。「删除某条」类消息一律回「请到飞书表格人工处理」（无 record.delete 工具，红线禁删）。

---

## 3. kb-ingest skill 规格（SKILL.md 全文草案，P4 直接落盘）

落盘路径：`skills/kb-ingest/SKILL.md`（工作区正源）→ scp 到四节点 `$DSH_HOME/skills/kb-ingest/SKILL.md`。以下为全文草案（版本 v1.0.0-kb）：

```markdown
---
name: kb-ingest
description: 飞书知识库入库管道。触发词：消息以「入库:」或「查知识:」开头。负责解析→两级查重→证据校验→写入公用库 Bitable→文本回执。公用库 app_token I0udbwofNa8D7ws7UNAcxYvFnue，知识条目表 tblPu4WppPmHRPYM。
version: 1.0.0-kb
---

# kb-ingest · 知识入库 skill（v1.0.0-kb）

收到以 `入库:` 开头的消息时执行本 skill；以 `查知识:` 开头走 §6；其他消息不触发。
本 skill 绝不：删除记录/表/库；打印任何 app secret；把无证据条目写入。

## 1. 常量

- APP_TOKEN: I0udbwofNa8D7ws7UNAcxYvFnue
- TABLE: tblPu4WppPmHRPYM
- 工具（全部经 mcp__lark-kb__ 前缀）:
  mcp__lark-kb__bitable_v1_appTableRecord_search
  mcp__lark-kb__bitable_v1_appTableRecord_create
  mcp__lark-kb__bitable_v1_appTableRecord_update
  mcp__lark-kb__bitable_v1_appTableRecord_batchCreate   (仅批量种子用)
  mcp__lark-kb__bitable_v1_appTableField_list

## 2. 解析（S1）

1. 提取子命令：新建 / 合并 <主题> / 确认 / 取消 / 查 <关键词>；缺省=新条目。
2. 从键值行或自然语言提取：主题/结论/证据[]/适用范围[]/置信度/来源体系/来源锚点/相关条目[]。
3. 维护者自动生成：`agent:<本会话agent名>@<host>#<sessionId 前 8 位>`（人手在飞书表格直接改的不经本 skill）。
4. 去重键 = normalizeKey(主题)（§3 规则）。
5. 回显确认模板（一次回合内完成，用户回复「入库: 确认」或「入库: 取消」）：
   将写入：主题=<…>｜状态=<…>｜置信度=<…>
   证据=<逐行>｜适用范围=<…>｜来源体系=<…>
   回复「入库: 确认」写入，「入库: 取消」放弃。

## 3. 去重键规范化 normalizeKey(s)

NFKC 归一 → toLowerCase → 删首尾空白、内部空白压一 → 删除空白与标点
`，。：；！？、,.::;!?()（）[]【】“”"'“”‘’-—…/／` → 仅保留 CJK/a-z0-9/_ → 截断 80 字符。

## 4. 两级查重（S2，写前必做；search 失败重试 1 次后仍失败则中止写入）

第 1 级——去重键精确：
  mcp__lark-kb__bitable_v1_appTableRecord_search({
    path: {app_token, table_id: TABLE},
    data: {filter: {conjunction:"and", conditions:[
      {field_name:"去重键", operator:"is", value:["<key>"]},
      {field_name:"状态", operator:"isNot", value:["废弃"]}]}},
    params: {page_size: 50}
  })
  命中(≥1) → 不新建：update 命中记录——最后验证=今日；证据有新增则追加（原行保留）；
  相关条目有新增则追加；备注追加「重复提交 by <维护者> at <ISO时间>」；回执 ♻️。
  命中 >1 → 全部列入候选，交人裁决，不写。

第 2 级——主题核心词 contains（第 1 级无命中时；核心词=主题去停用词后取 2-3 个最长词）：
  同 search，conditions 换 {field_name:"主题", operator:"contains", value:["<核心词>"]}，page_size 5。
  命中 → 回执列候选（主题/状态/最后验证/记录链接），等用户「入库: 新建」或「入库: 合并 <主题>」；不自动合并。
  无命中 → 走 create。

写后复查（create 成功后立即）：重跑第 1 级查询；若返回 >1 条（并发竞态），把本条
（后写的，按创建时间判）update 状态=争议，相关条目互链对方主题，回执 ⚠️ 提示人工裁决。绝不删。

## 5. 合规校验（S3，任一不过即拒绝并回引导话术）

- 必填：主题/结论/证据/适用范围/维护者（缺→拒绝，给模板）。
- 主题 ≥6 字且非泛词（坑/问题/记录/某事）。
- 证据每行匹配：^file:[\w\-./\\]+:\d+(-\d+)?$ | ^url:https?://\S+$ |
  ^session:session-[0-9a-f-]{36}(#\d+)?$ | ^cmd:.{1,200}$
- 适用范围逐值 ∈ 10 值固定表；置信度 ∈ {高,中,低}；来源体系 ∈ 5 值。
- 结论 ≤8000 字（超→拒绝，建议拆条）。
- 输入中出现疑似 secret（sk-/cli_ab…/长 base64）→ 拒绝并提示凭据禁入库。
- 状态推导：file:/url: 证据且本机可复核 + 用户确认 → 生效；否则 → 待验证。
  file: 路径在本节点不存在 → 待验证 + 备注「跨机未复核:<host>」。
- 置信度推导（用户未指定时）：有 file/url 且已复核=高；有证据未复核=中；仅 session/cmd=低。

## 6. 写库（S4）与回执（S5）

create（新条目）:
  mcp__lark-kb__bitable_v1_appTableRecord_create({
    path: {app_token, table_id: TABLE},
    data: {fields: {
      "主题":…, "结论":…, "证据": 证据行 join("\n"), "适用范围": [数组],
      "置信度":…, "状态":…, "维护者":…, "最后验证": Date.now(),
      "来源体系":…, "来源锚点":…, "相关条目": join("\n"), "去重键": key}}
  })   // 空值字段不发键；日期用毫秒时间戳；选项传名称不传 id。

update（去重键命中）: 同上 create 的 fields 子集 + record_id（path.record_id）。

失败处理：5xx/网络 → 退避 2s/5s/15s 重试 3 次，每次重试前先重查去重键（已存在转 update）；
4xx（权限 403/91402、字段非法）不重试。MCP 超时（60s）→ 回执「已提交结果未知，请发
『查知识: <主题>』确认」。

回执模板（最终回复文本，镜像插件自动回群）：
  ✅ 已入库｜主题：<t>｜状态：<s>｜置信度：<c>
  记录：https://dcnvmq0tna0s.feishu.cn/base/I0udbwofNa8D7ws7UNAcxYvFnue?table=tblPu4WppPmHRPYM&record=<record_id>
  说明：<新建/更新了什么>
  ♻️ 已更新原条目（去重键命中 <原主题>）｜…
  ⚠️ 待人工裁决（候选：<…>；并发重复已标争议）｜…
  ❌ 未入库（原因：<…>）｜下一步：<补证据/改主题/换关键词/联系管理员>
  记录 URL 的 record 参数形态以 P4 实测为准；不可得时降级给库链接（不带 record）。

## 7. 查知识: <关键词>

mcp__lark-kb__bitable_v1_appTableRecord_search（主题 contains，先 filter 状态=生效，
无命中放开状态），回执 ≤5 条：主题｜状态｜置信度｜最后验证｜记录链接。纯检索，不推理。

## 8. 权限失败路径

403/91402 → ❌「本节点未开通入库权限（<节点名>）。请联系管理员补 bitable:app 并分享公用库；或经 dsh-a 转写入库（A′ 预案）」。凭据失效（401/99991663）→ ❌「凭据失效，请管理员轮换 DSH_FEISHU_APP_SECRET」（不回显任何 secret）。

## 9. 错误一览

缺证据→❌+证据模板｜重复→♻️｜近似→⚠️候选｜并发重复→⚠️争议｜主题泛→❌追问｜
超长→❌拆条｜字段值非法→❌+可选项列表｜search 失败→重试1次→中止不盲写｜用户取消→不写。
```

---

## 4. 节点安装矩阵（P4，A 全量：四节点同构 5 步）

通用事实：四节点 DSH_HOME 与 app 凭据见 `docs/feishu-dsh-deployment.md:270-277`；UIA 授权脚本 `tmp/deploy-feishu-mirror/{grant2,togg3,click-confirm2}.ps1`（用户 2026-11-22 已授权自主操作，`:289`）。

| 步骤 | 操作 | 命令/机制 | 验证 |
|---|---|---|---|
| ① UIA 补权限 | 给该节点 app 开 `bitable:app`（应用身份） | Edge 登录态打开 `https://open.feishu.cn/app/<APP_ID>/auth?q=bitable:app&op_from=openapi&token_type=tenant` → `grant2.ps1` 勾选+`click-confirm2.ps1` 确认（**必须 token_type=tenant**，`:232` 坑） | API 复核：以该 app tenant token `GET /open-apis/bitable/v1/apps/I0udbwofNa8D7ws7UNAcxYvFnue` 返回 200/code 0（复用 `check-group-msgs.mjs` 改造的 `check-bitable.mjs <node>`） |
| ② 公用库分享给该 app | **路径 a（优先）**：笔记本用 `mcp__lark-kb__drive_v1_permissionMember_create`，member_type 尝试 openid（该 app 的 open_id 按 app 隔离，取 node-creds 的 operatorOpenId 不通用——**先实测 app 类型成员**：member_type=openid + type=user，perm=edit，params.type=bitable）；**路径 b（a 被拒时）**：用户飞书 UI「…→添加协作者→搜索 DSH-A/B/C/D 应用→可编辑」（UIA 分享面板脚本辅助） | 分享后该节点 `bitable_v1_appTableRecord_search` 对公用库返回 200（空表也 200）＝硬验证 | 同左（200 即通过；91402=未分享或未开权限，回到①/②排查） |
| ③ lark-mcp 本地安装 | 参照笔记本 `C:\Users\sir_c\.dsh\mcp\lark-mcp` 的 `npm.cmd install --prefix` 模式（`docs/feishu-dsh-deployment.md:91`）。**Linux（a/b/c）**：`mkdir -p $DSH_HOME/mcp && cd $DSH_HOME/mcp && npm install @larksuiteoapi/lark-mcp --prefix $DSH_HOME/mcp/lark-mcp`（npm 走 PATH 全局 node24；`.21/.23` 需 `export PATH="$HOME/.local/node24/bin:$PATH"`）。**Windows（d）**：`npm.cmd install --prefix C:\Users\User\.dsh-lan-d\mcp\lark-mcp`（经 `powershell -NoProfile -EncodedCommand`，显式 `DSH_HOME`，防误装默认 `.dsh`——`plugin-lan-scheduler/skills/lan-scheduler/SKILL.md:207` 教训） | `node $DSH_HOME/mcp/lark-mcp/node_modules/@larksuiteoapi/lark-mcp/dist/cli.js --help` 有输出 | |
| ④ profile patch 增 insert | 各节点 profile 的 cordis.patch.yml 追加 `- id: lark-kb-node`（与笔记本 `lark-kb-wrapper` 同构，`docs/feishu-dsh-deployment.md:83-113`）：包装插件 `@local/lark-kb-mcp`（**先 `dsh plugin --profile lan add` 装到各节点**，源码 `D:\Codes\DSH小插件\plugin-lark-kb-mcp`，scp/rsync 过去）；`serverName: lark-kb`；stdio；command=该节点 node 路径；args `-t` **5 工具白名单（点号名）**：`bitable.v1.appTableRecord.create,bitable.v1.appTableRecord.update,bitable.v1.appTableRecord.search,bitable.v1.appTableRecord.batchCreate,bitable.v1.appTableField.list`；`-l zh -c snake --token-mode tenant_access_token`；env `APP_ID/APP_SECRET` 用 `${credential:DSH_FEISHU_APP_ID/SECRET}`（**各节点自己的凭据域值**，镜像插件已登记同 ref——P2 §1.6 待实测项：包装插件在该节点能否解析，失败则把凭据值按节点 0600 文件写入 credentials 域）；`expandTemplates: true`；`toolCallTimeoutMs: 60000`；`failOnStartupError: false`；`reconnect` 对象 | 重启节点服务（Linux `systemctl --user restart dsh-lan-<x>`；D `schtasks /End+/Run`+`taskkill /F` 旧进程）后，会话工具面出现 **5 个** `mcp__lark-kb__*`（`bitable_v1_appTableField_list` 公用库 15 字段可读） | |
| ⑤ skill 落盘 + 重启 + 核验 | `skills/kb-ingest/SKILL.md`（§3 草案）scp 到 `$DSH_HOME/skills/kb-ingest/`；重启/等 skill 目录重扫；四节点 `sha256sum` 一致 | 各节点会话可见 skill；`sha256` 四方一致 | |

**不装清单**（白名单外全禁，P2 §1.3 硬约束）：`bitable.v1.app.create`、`bitable.v1.appTable.create/delete`、`bitable.v1.appTableField.create`（节点不改 schema）、`docx.*`、`drive.v1.permissionMember.create`、`wiki.*`。

**dsh-d 特殊项**（更正：P2 §5.3「dsh-d skill 132 行落后」系 P1 worker 测量误差，lead 定向复核三处（本地仓/dsh-a/dsh-d）skill 均 15593 字节、sha256 一致 `3B6C4950…F956D`——**无需 skill 回填步骤**，P2 该结论作废）：①远程多行命令一律 `powershell -NoProfile -EncodedCommand <base64 UTF-16LE>` + 显式 `DSH_HOME=C:\Users\User\.dsh-lan-d`；②`TEMP/TMP=C:\Windows\Temp` 已由 start-dsh.ps1 设置，勿动（`docs/feishu-dsh-deployment.md:287`；`plugin-lan-scheduler/skills/lan-scheduler/SKILL.md:215-217`）；③`.ps1` 先 `Set-ExecutionPolicy -Scope Process Bypass -Force`；④中文路径坑：本节点路径全 ASCII（`C:\Users\User\...`），tgz 类介质放 `%TEMP%`（=C:\Windows\Temp）之外时注意 ACL。

---

## 5. 种子批处理规格（B-local，笔记本单写者）

### 5.1 51 条清单的数据来源映射（recon-workspace.md → 字段值模板）

执行者：笔记本会话（用现有 15 工具的 `bitable_v1_appTableRecord_batchCreate`）。逐条字段模板：

| 批 | 来源（recon-workspace.md） | 条数 | 目标表 | 字段值模板 |
|---|---|---|---|---|
| 1 | §3 Top20（`recon-workspace.md:260-281`） | 20 | 知识条目 | 来源体系=workspace；来源锚点=证据列首个文件路径；状态=生效（置信=高的）/待验证（中、行号易漂的 AGENTS.md 锚点）；置信度=表中值；最后验证=2026-11-22（毫秒）；适用范围=按条目主题映射（DSH插件/安全/模型路由/LAN集群/飞书集成/全局） |
| 2 | §3 次级候选 6 条（`:283`） | 6 | 知识条目 | 同上；状态=生效，置信度=中/高 |
| 3 | §4.1 补充摘录 6 类（`:292-298`） | 6 | 知识条目 | 同上；验证日期=2026-11-13~22 按各源标注 |
| 4 | §4.2 协作约定 10 条（`:302-311`） | 10 | **协作约定 tbl2Amjf6v8bWF2i** | 约定/内容/适用角色（映射适用范围值）/生效日期=2026-11-22/状态=生效（该表 5 字段不动 schema） |
| 5 | §4.3 过时 9 项（`:316-325`） | 9 | 知识条目 | 状态=过期或废弃；相关条目=替代条目主题（如「mimo-flash 数字勘误」→ 相关=「formal/2 评测报告结论」）；证据=依据列 |

去重键=normalizeKey(主题)；主题=把每条知识压缩成 ≤40 字名词短语（Top20 表第一列黑体句的缩写）。逐条明细清单（51 行 JSONL：主题/结论/证据/范围/状态/置信度/来源锚点/去重键）由 P4 执行会话从本表+recon 原文产出，lead 抽读 10 条复核后落库。

### 5.2 分批与幂等

- batchCreate 每批 **20–25 条**：批 1+2 合 26 拆 20+6 → 实际建议 **4 批：20（Top20）/12（次级+摘录）/10（协作约定）/9（过时）**。
- **写前全表查重伪码**：
  ```
  seen = {}
  for page in searchAll(tbl, page_size=500):   # 分页拉全表，含废弃
      for r in page.records: seen[r.fields["去重键"]] = r.record_id   # 旧记录无去重键→跳过并记入迁移清单
  pending = [e for e in seeds if key(e) not in seen]
  # 同键旧记录 → 转入「回填清单」（update 补来源体系/锚点/去重键），不重复 create
  ```
- **写后复查伪码**：再拉全表 → 断言 ①每个新键恰好出现 1 次；②总数=写前+实写；③`来源体系=workspace` 计数=实写数。重复>0 → 保留先写、后写标争议（update），输出清单交人工。
- **失败重试**：单批失败 → 先按「去重键 is in 本批键集」search 区分已写/未写（batchCreate 无幂等键，**禁止盲重放**）→ 只补未写子集，退避 2s/5s/15s ×3 → 仍失败二分定位单条 → 单条跳过记错误。结束产出「应写 N/实写 M/失败 K」清单。
- 超时：单批远低于 60s toolCallTimeoutMs；batchCreate params 带 `client_token`（uuidv4）争取接口级幂等（P4 实测是否生效，不生效退回查询法）。

---

## 6. P5 测试矩阵

### 6.1 正例

| # | 场景 | 操作 | 断言 |
|---|---|---|---|
| T1 | 四节点并发各 1 条不同主题 | 四镜像群同时发 `入库:`（scheduler 四单：w-1/w-2/w-3/w-13，一次一个动作，prompt 含「先查去重键再写、写后复查、不删」） | 各节点回执 ✅；公用库 +4 条；每条 `created_by` 归因=对应节点 app（record 的 created_by/修改者，API 级验证）；去重键各自唯一 |
| T2 | 同主题并发 2 节点测查重竞态 | dsh-a 与 dsh-b 群同时发同主题（同证据） | 恰 1 条 ✅/♻️；另一节点要么查重命中转 update（♻️）要么写后复查标争议（⚠️）；**绝不出现两条同键非争议记录** |
| T3 | 键值行好例（§2.1 示例 1） | 任一节点群 | ✅ 回执含状态/置信度/记录链接；库内字段逐值核对 |
| T4 | `查知识:` 检索 | 群发 `查知识: schemastery` | ≤5 条文本回执，命中 T1/种子条目 |

### 6.2 负例

| # | 场景 | 操作 | 断言 |
|---|---|---|---|
| N1 | 缺证据 | §2.1 示例 2 | ❌ + 证据模板引导；库内无新记录 |
| N2 | 坏格式（字段值非法/超长/主题泛词） | 适用范围=不存在值；结论 9000 字；主题「坑」 | ❌ + 可选项/拆分建议/追问；零写入 |
| N3 | 权限缺失模拟 | 临时移除一个 app 的公用库分享（或用未分享的第五 app 模拟）→ 该节点入库 | 403/91402 → ❌「本节点未开通入库权限」；不重试；不盲写 |
| N4 | 近似重复 | 发与种子主题 contains 命中的条目 | ⚠️ 列候选 ≤5，不自动合并 |
| N5 | 取消 | 解析回显后发「入库: 取消」 | 零写入，回执确认取消 |

### 6.3 验收断言（汇总）

1. 回执文案与 §3 SKILL.md 模板逐字一致（✅/♻️/⚠️/❌ 四型）。2. 库内字段值=解析回显值（抽 100%）。3. `created_by`=对应节点 app（T1 四节点各验）。4. 去重键全表唯一（争议除外）。5. 四节点 skill `sha256` 一致 + `/kb version`（skill 头 version 字段）一致。6. 测试记录落 `docs/kb/test-report.md`。

---

## 7. A′ 切换清单（降级预案：只给 dsh-a 写权）

**触发条件**（任一）：①安全评审否决 4 app 分享；②某节点权限授予反复失败；③P5 并发重复率不可接受（T2 出现两条同键非争议）。

最少回退步骤（从 A 全量状态收缩）：

1. **撤写权**：飞书 UI 移除 DSH-B/C/D 三个 app 的公用库协作者身份（保留 dsh-a）；撤不掉的部分用「B/C/D 节点 patch 的 `-t` 白名单清空或 disable insert `lark-kb-node`」兜底（软下线，服务重启生效）。
2. **dsh-b/c/d 转发规则**：三节点的 kb-ingest skill 不再本地写——检测到 `入库:` 时，经 lan-scheduler（dsh-a 协调者）提交单任务「KB-WRITE：<结构化条目 JSON，≤350 字符内拆两条：先 create 骨架后 update 补结论>」给 w-2（dsh-a）执行写入；或直接回执「请到 DSH-A 群提交」。
3. **dsh-a 保持**：步骤①②④⑤不动（已是单写者）；查重天然串行，写后复查可降频。
4. **skill 版本**：四节点仍同步同一份 SKILL.md，但 dsh-a 版走全流程、b/c/d 版带 `MODE=forward` 标记（skill 头部环境段区分）。
5. **文档落档**：AGENTS.md/本文件记一行「A′ 已启用 + 日期 + 触发原因」。

---

## 8. 设计冲突与未决点（上报 lead）

1. **视图数量冲突**：任务书要 4 视图，P2 §2.6 列 5 个——本设计裁掉「最近验证」并入「生效总览」排序（§1.5 已注明理由），需 lead 认可。
2. **field patch 不在 MCP 工具面**：15 工具无 `appTableField.patch`（`docs/feishu-dsh-deployment.md:94`），既有字段补 options 须笔记本直调 OpenAPI PATCH（§1.6 步 4）；若飞书拒绝后补选项集，回退方案=值集白名单容错（§1.6 末）。P4 首测。
3. **选项改名保值未验证**：`有效→生效` 改名是否保留记录值，须先在测试表 `WwaKbQlnyacyoYsze5YcsIVunnh` 验证（P2 §2.8 已要求，本设计沿用）。
4. **节点凭据 ref 可见性**：`${credential:DSH_FEISHU_APP_ID}` 在各节点包装插件下能否解析（P2 §1.6 遗留），P4 步④实测；失败回退=把各节点自己的值写入其 credentials 域。
5. **分享成员类型**：`drive_v1_permissionMember_create` 能否加「应用」为协作者（openid/user 类型）未验证——不行则走 UIA 分享面板（§4 步②双路径已写）。
6. **记录 URL 的 record 参数形态**：P4 实测（P2 §8.3-14 遗留）。
7. **batchCreate client_token 幂等性**：接口契约未证实，§5.2 已按「不生效则查询法」设计。
8. **镜像群内 `入库:` 是否需先有会话在跑**：镜像插件按「一个根会话一个群」路由，入库请求落到最近根会话；空闲期消息是否唤醒/排队属 mirror 行为，P5 T1 顺带观察。

### §8.1 lead 裁决与 P4 实测回填（2026-11-22，lead）

1. **视图 4 个认可**（裁掉「最近验证」并入生效总览）——4 视图已建（见 implementation-log §1）。
2. **field options 后补**：PATCH 路径 404 实锤 → **PUT 全量更新**可行（幂等 no-op 1254606 DataNotChange）；回退方案未触发。
3. **选项改名不保值**：测试表实测 `有效→生效` 记录值不保留（names-only PUT 重建全部 option id）→ 写入方显式 update 迁移，已写入约定与 skill 注意项。
4. **节点凭据 ref 可见性**：模板+expandTemplates 在节点 CLI boot **不可用**（dsh-mcp-client 无 inject 声明，构造期 `ctx.get('credentials')` 早于 dsh-credentials-local 异步激活 ⇒ MissingTemplateError 被 failOnStartupError 吞掉）；**最终方案=wrapper**（lark-mcp-wrapper.mjs 读 600 凭据文件注入，patch 零模板零明文）——本条 §4 步④的「凭据明文 env」原设计**作废**，见 implementation-log §6。P3 正文 §4/§5 相关段落以本裁决为准（增补不改原文）。
5. **分享成员类型**：`permissionMember_create` 加 app 协作者被拒（1063002 Permission denied）→ 双路径中 UIA 分享面板亦被跳过，改用 **PATCH drive/v2/permissions/:token/public link_share_entity=tenant_editable**（major-3 风险已评估落档）。
6. **记录 URL record 形态**：B/节点 worker 实测回执链接可用（P5 T3/T4 回执带 URL）。
7. **batchCreate client_token 幂等**：import-seeds 幂等重跑「待写 0/跳过 41」实证幂等生效（配合写前查重）。
8. **镜像群空闲期入库**：P5 T1 四节点并发均即时建群+写库成功（会话由 scheduler dispatch 唤醒后入库），空闲期人工消息路径由 T3「入库: 测试好例T3」实证——消息唤醒绑定的根会话并完成入库 ✓。

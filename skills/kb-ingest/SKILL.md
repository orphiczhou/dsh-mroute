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

# 19 · P4-C 局域网 DSH 调度（`assistant_lan`）

> 版本：`0.8.0-p4.0`（P4-C）；规划 §C 见 [`17-p4-plan.md`](17-p4-plan.md#3-p4-c1-天局域网调度)。
> 裁决 **D1 = 一次做到派活**（写口要做，不只读）。本文只覆盖 `lib/tools/lan.js` 与 A 侧写口；
> **A 侧未部署、写口未实测**（见 §7）。

## 1. 一句话与边界

`assistant_lan` 是通往 **A 节点（dsh-a，`192.168.3.23`）** 的集群遥控器：看四节点状态、看任务台账、把活派给
A 的协调者、等结果、取消。**调度逻辑一行都不复制**——A 仍是唯一写者，`sched_*` 九工具照旧，HTTP 只是第二个入口。

```
assistant_lan（本机桌面 DSH）
 ├─ 只读： GET :3091/health, GET :3091/status?refresh=1   （plugin-lan-status，既有，无鉴权）
 └─ 写口： POST :3093/tasks, GET :3093/tasks/<id>, POST :3093/tasks/<id>/cancel
                                        （plugin-lan-scheduler 新增，x-lan-token）
                                              ↓ scheduler.submit()/dispatch()/cancel()
                                    A 台账 ~/.dsh-lan-scheduler + interconnect → B/C/D
```

- 台账真源仍是 A 的 `.journal.jsonl`；本工具不写任何本地状态、不缓存任务结果（`watch` 每次现读）。
- 工具返回是**渲染后的中文文本**（`output.schema.type='string'`），不做结构化 JSON 透传，避免把 A 的台账字段面
  直接暴露给会话。

## 2. 工具接口

注册名 `assistant_lan`，`createLanTool(ctx, config, [deps])`（兼容 `createLanTool(deps)`；`index.js:204-217` 已有预留挂载块
（`createLanTool(ctx, config)` + `ctx.tools.register` + `ctx.effect('personal-core: lan tool')`），签名一致，lead 无需再改）。参数：

| 参数 | 类型 | 说明 |
|---|---|---|
| `op` | `status\|tasks\|submit\|watch\|cancel\|nodes` | 必填 |
| `node` | `a\|b\|c\|d` | 缺省 `a`；`submit` 时 b/c/d 映射成 `worker=dsh-x`，`a`=让协调者任选 |
| `task` | object \| string | `submit` 必填：`{id?,title?,prompt,worker?,timeout_sec?}`；纯字符串等价 `{prompt}` |
| `task_id` | string | `watch`/`cancel` 必填 |
| `wait_sec` | number | `watch` 最长等待，0..600，缺省 60；轮询间隔 3s |
| `limit` | number | `tasks` 每段最多条数，1..20，缺省 20 |

### 2.1 各 op 的行为与返回

| op | 请求 | 返回（文本） | 备注 |
|---|---|---|---|
| `status` | `GET /status?refresh=1` | 一行汇总 `局域网 N/M 在线（协调者 …）` + 每节点 `- dsh-x ✅/❌ up 任务 n（运行 m）最后心跳 …` + 会话/任务汇总 | 只读；`allow_write=false` 时末尾追加只读提示 |
| `tasks` | 同上（取 `tasks` 段） | 三段：`队列 / 派发中`、`运行中`、`已完成`；每行 `id 标题 · status · worker · 更新时间` | 完成段 = `recent` 里终态任务；超过 `limit` 显示「…还有 N 条」 |
| `nodes` | 并行 `GET <node>/health` ×4 | 每节点 `✅ up · instanceId/role/pid/uptime` 或 `❌ down + 错误码` | 单节点失败不拖垮整体（4 路并行、各自超时 5s） |
| `submit` | `POST /tasks` | `已提交到协调者 …：taskId=… status=… duplicate=…` + 标题/worker + 派发结果 + watch 建议 | 写门：`allow_write` + token；`prompt` ≤20000；`timeout_sec` 1..86400 |
| `watch` | 轮询 `GET /tasks/<id>` | 终态时渲染任务卡（标题/worker/尝试次数/时间/摘要/错误） | 每 3s 一次；超时抛 `E_TIMEOUT`（任务仍在 A 台账，可再 watch） |
| `cancel` | `POST /tasks/<id>/cancel` | `已取消：taskId=… status=cancelled` + 核对建议 | 终态任务 → `E_CONFLICT`（409） |

`submit` 的 `node` 映射：`node=b` → `worker=dsh-b`（`node=a` 不指定 worker，由 A 挑空闲）。显式 `task.worker` 优先于 `node`。

## 3. 配置（`lan.*`，每次 execute 现读，改设置页即时生效）

| 键 | 缺省 | 说明 |
|---|---|---|
| `lan.enabled` | `true` | `false` → 所有 op 抛 `E_DISABLED`（工具仍在，但明确告知已关） |
| `lan.base_url` | `http://192.168.3.23:3091` | 只读面基址（`plugin-lan-status`）；写口基址默认取同 host + 3093 |
| `lan.write_base_url` | `http://<base_url 的 host>:3093` | 写口基址覆盖（A 的 `httpApi.port` 改了就填这里） |
| `lan.allow_write` | `false` | **默认只读**；`true` 才允许 submit/watch/cancel |
| `lan.token_ref` | `''` | **凭据引用名（推荐）**：每次 execute 经宿主 `ctx.credentials.get(ref)` 取密钥，配置里不落明文 |
| `lan.token` | `''` | 明文 token（**deprecated 过渡回落**）：仅当 `token_ref` 取不到时使用；用后工具返回会带 `token_source:"plaintext"` 警告 |
| `lan.nodes` | 四节点快照 | `[{id,label,baseUrl,coordinator?}]`，可改地址；`nodes`/`status` 用它 |
| `lan.timeout_ms` | `5000` | 只读超时（500..60000） |
| `lan.write_timeout_ms` | `15000` | 写口超时（1000..120000） |

扁平兜底：`lan_enabled` / `lan_allow_write` / `lan_token` / `lan_token_ref` / `lan_coordinator_url` / `lan_nodes` / `lan_timeout_ms` /
`lan_write_timeout_ms`。嵌套优先。

鉴权解析顺序（`resolveLanToken`，每次 execute 现读）：`lan.token_ref`（或扁平 `lan_token_ref`）→ 宿主 credentials 取值；
取不到才回落 `lan.token`；两者皆空 ⇒ `E_TOKEN_MISSING`。token 只进请求头，不进日志/返回/错误信息。

> **已接线（2026-12-10 修正）**：`lib/config-schema.js` 的 `lan` 分组与设置页「局域网调度」分组已存在（P6.9 补面板字段：enabled/allow_write/token_ref/base_url/write_base_url/两个超时；token 明文不回显）。真机 UI 回显与热更已由 lead 抽验；剩余端到端缺口是 A 侧未部署 3093 与 token 未配置。

## 4. 错误码（全部中文 hint，指向设置页 `lan` 字段）

| 码 | 触发 | hint 要点 |
|---|---|---|
| `E_DISABLED` | `lan.enabled=false` | 去设置页打开 |
| `E_ARGS` | op/task/task_id 缺失或非法；节点 id 未知；A 侧 400 | 指出缺哪个字段/合法值 |
| `E_URL` | base_url 非 http、非私网、带路径/query/userinfo | 只填 `http://私网IP:端口` |
| `E_WRITE_DISABLED` | 写 op 但 `allow_write=false` | 打开开关并填 token |
| `E_TOKEN_MISSING` | 写 op 但 `lan.token_ref` 与 `lan.token` 都为空（或引用取不到且无明文） | 推荐填 `lan.token_ref`（凭据名）；过渡期可填 `lan.token` |
| `E_AUTH` | A 返回 401 | token 与 A 不一致/未设；不要在对话里贴 token |
| `E_NOT_FOUND` | 404 | `task_id` 拼错，或该任务已清理 |
| `E_CONFLICT` | 409 | 任务已终态，或同 id 内容不同 |
| `E_RATE_LIMIT` | 429 | 10 次/分上限，稍后重试（带 `retry-after` 语义提示） |
| `E_PROMPT_TOO_LONG` | 413（prompt>20000 或 body>64KB） | 拆成多个任务，一次一个动作 |
| `E_UNSUPPORTED` | A 侧 501/缺 `tasks` 段 | 写口/面板版本过旧，按文档升级 A |
| `E_TIMEOUT` | fetch 超时（5s/15s）或 watch 超时 | 节点离线/地址不通/写口未部署；watch 可再试 |
| `E_OFFLINE` | 连接失败、非 JSON、响应 >256KB | A 的 DSH 未启动或 3093 未监听（写口未部署时就是这个） |

错误对象被 `index.js` 的通用包装渲染成 `assistant_lan 失败：<code>: <message>`；`E_OFFLINE` 一定带 URL 与「写口可能未部署」
的提示，便于区分「没部署」与「网络断」。

## 5. A 侧改造清单（已写入 `plugin-lan-scheduler/`，**未部署**）

| 文件 | 内容 |
|---|---|
| `lib/scheduler.js` | `submit()` 支持显式 `id`（同 id 同内容 `duplicate`）与 per-task `leaseMs`；`dispatch()` 用它算租约。其余不动 |
| `lib/http-write-api.js` | **新增**：`GET /health`（免鉴权）、`POST /tasks`、`GET /tasks/<id>`、`POST /tasks/<id>/cancel`；`x-lan-token` 常量时间比较；10/min 限流；body 64KB；审计一行一请求（不含 prompt/token）；只绑私网；token 缺失/非私网绑定 → 拒绝启动 |
| `lib/index.js` | 默认关闭，`config.httpApi.enabled` 或 `LAN_SCHED_HTTP=1` 才起；`LAN_SCHED_TOKEN`（独立于 `DSH_INTERCONNECT_TOKEN`） |
| `tests/http-write-api.test.mjs` | 15 例（真实 socket） |

端口 **3093**（A 上 3081=DSH、3091/3092=只读面板、3095=lan-trust 网关，避开）。部署步骤、curl 验证、回滚、
**部署通道调研**全部在 [`plugin-lan-scheduler/docs/03-http-write-api.md`](../../plugin-lan-scheduler/docs/03-http-write-api.md)。

**部署通道结论（摘要）**：本工作区机器只有到 A 的 HTTP 只读可达；`dsh-interconnect` 是消息面不是命令面
（`skills/lan-scheduler/SKILL.md:19,26,107,219`）；DSH 的 Web HTTP 是浏览器登录口（`plugin-lan-status/docs/02:497,531-534`），
无命令执行端点。**结论：人工在 A 上部署**；两条待办（受控自部署 skill、只读 deploy-check 端点）登记在 03 §6，未实施。

## 6. 安全边界

1. **只读优先**：`allow_write` 默认 false；`status/tasks/nodes` 不需要 token，也不带 token。
2. **写门双条件**：`allow_write=true` **且** token 非空，缺一即拒，且错误信息不区分「token 错」与「没配 token」之外的细节。
3. **token 卫生**：只从配置读、只进 `x-lan-token`；不写日志、不进返回文本、不进错误 message、不落任何本地文件
   （对应 `plugin-lan-status/docs/02:567-576` 的同类红线）。
4. **出站面收敛**：只允许 http + 私网 IPv4 字面量（10./172.16-31./192.168./127.0.0.1），拒绝 DNS 名、userinfo、
   路径、query/hash 与重定向（`redirect:'error'`）——防 SSRF 借本机去打内网其它服务。
5. **体积上限**：prompt ≤20000 字符、响应 ≤256KB；防止一条 tool 调用把会话上下文打爆。
6. **不越权**：不做远程 shell、不写 A 的文件、不改 A 的配置；能力上限 = A 的 `scheduler` 公开方法。
7. **单写者**：本工具不持有台账、不重放 journal；与 `sched_*` 并发提交由 A 的调度器串行化。
8. **「免 token」的边界（2026-12-10 复核）**：本工作区已有免 token 能力的是 `dsh-lan-trust`：各节点 3095/3096 网关对 `allowedCidrs` 内浏览器 302 进 DSH Web，token 不进浏览器。它**不覆盖**调度写口 3093——`http-write-api` 仍要求 `x-lan-token`，空 token 直接 `E_TOKEN_MISSING` 拒绝监听（见 `plugin-lan-scheduler/docs/03-http-write-api.md` §2）。若要把「提交任务」也做成可信网段免 token，需要显式新增 opt-in 模式（CIDR allowlist + Origin/JSON 预检约束），属于安全策略变更，需用户单独批准。

## 7. 未验证项与已知缺口

1. **A 未部署**：A 仍是旧 `plugin-lan-scheduler`，3093 未监听 → 写 op 现在会得到 `E_OFFLINE`（这是**预期**，不是 bug）。
2. **写口未实测**：`interconnect` 派发→B/C/D 执行→回执→台账 `succeeded` 全链路只做过单测级验证（假 interconnect）。
3. **只读面已实测（2026-12-09 18:12Z 直连 A）**：`createLanTool({}, { lan: { base_url: 'http://192.168.3.23:3091' } })`
   执行 `op=status` → `局域网 4/4 在线`（a:37 任务/运行 0；b/c/d:0；汇总会话 10、总任务 37），`op=nodes` → 4/4 up
   （a/b/c/d 的 instanceId/role/pid/uptime 均取回）；`allow_write=false` 时末尾自动追加只读提示。
   **写口未部署已被实测确认**：`http://192.168.3.23:3093/tasks` → `ECONNREFUSED`，工具映射为 `E_OFFLINE`
   （submit/cancel/watch 三者一致）。以上均在桌面 profile 之外直接调用工厂函数完成，未经设置页。
4. **设置页已接线（P6.9）**：`config-schema.js` 的 `lan` 分组与面板「局域网调度」分组均已补齐；真机 UI 字段回显与热更已抽验。端到端仍缺 A 侧 3093 部署与 token 配置。
5. **token 存法（P4 审计已修复）**：`lan.token_ref` 走宿主 `ctx.credentials.get(ref)`（兼容 `resolve`），明文 `lan.token` 仅作 deprecated 回落；
   回落时工具返回附 `token_source:"plaintext"` 警告。配置里不再需要明文密钥。
6. **写口端口耦合**：写口基址由 `lan.base_url` 的 host + 缺省 3093 推导（`deriveWriteBase()`），A 侧改
   `httpApi.port` 时必须同步 `lan.write_base_url`，否则写 op 会 404/`E_OFFLINE`。这个推导**未在真实 A 上验证**。
7. **worker 前置条件**：`submit` 成功只代表任务入队；真正执行要求 B/C/D 有活 agent 且带 standing rule
   （`skills/lan-scheduler/SKILL.md` 的 `[LAN-SCHED TASK v1]` 约定）。没有 worker 时任务会停在 `queued`，`watch` 会超时。

## 8. 测试

```
cd plugin-personal-core
node --check lib/tools/lan.js
node --test selfcheck/lan.test.mjs       # 28/28
node --test selfcheck/*.test.mjs         # 209/209 全绿
npm.cmd run check                        # exit 0
```

`selfcheck/lan.test.mjs` 覆盖：私网校验（10./172.16-31./192.168./127.0.0.1 通过；8.8.8.8/172.32/坏 URL 拒绝）、
`allow_write` 门（默认 false → `E_WRITE_DISABLED` 且**不发请求**）、token 缺失（`E_TOKEN_MISSING`，请求未发出）、
`E_OFFLINE`/`E_AUTH`/`E_NOT_FOUND`/`E_CONFLICT` 映射、写口基址推导（同一 host + 3093）与 `write_base_url` 覆盖、
submit body 形状（`id/title/prompt/targetInstanceId/leaseMs`）、
`node=b`→`worker=dsh-b`、watch 轮询（3s 间隔、终态即返、超时抛 `E_TIMEOUT`）、非私网 URL 拒绝、token 不出现在返回文本、
`lan.token_ref` 经 credentials 取值（对象含 `.value` 亦支持）、凭据缺失回落明文并带 `token_source:"plaintext"` 警告、双缺 `E_TOKEN_MISSING`。
全部用假 `fetch`/`sleep`/`now`（`createLanTool` 第三参注入），**不碰真实网络**。

## 9. 与规划 §C 的差异（一致性核对）

| 规划 | 实现 | 原因 |
|---|---|---|
| C1 用 `ctx.credentials.get(lan_token_ref)` | `lan.token_ref` 优先经 `ctx.credentials.get`；明文 `lan.token` 为 deprecated 回落 | P4 审计 M-4：与规划对齐，明文仅过渡 |
| op 名 `health/status/workers/tasks` | `status/tasks/nodes/submit/watch/cancel` | `nodes` 合并 health/workers 的用途（逐节点 + 汇总），少一个 op 少一层参数面 |
| 写口 `POST /task`、`POST /task/:id/cancel` | `POST /tasks`、`POST /tasks/<id>/cancel` | 与 A 侧只读 `/status` 的复数风格一致，且避开 `/task` 与既有路由歧义 |

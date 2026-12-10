# 03 · HTTP 写口（P4-C，LAN 调度「派活」入口）

> 状态：**代码完成、本机测试通过（15 例）；A 侧未部署、未实测**。本文只描述接口与部署，不代替部署动作。
> 编号说明：`docs/03-independent-audit.md` 是 P6 独立审计原文（不改），本文是另一份 03，两者并存、内容不重叠。

## 0. 定位

`plugin-lan-status` 在 A（`192.168.3.23:3091`）暴露只读 `/health`、`/self`、`/status`，`plugin-lan-scheduler`
的 `sched_*` 九工具只在 **协调者自己的 DSH 会话里**可用。本写口把「派活」开成 HTTP，让**别的机器上的 DSH**
（如本工作区桌面 profile 的 `assistant_lan` 工具）也能提交任务、查结果、取消：

```
远端 DSH (personal-core assistant_lan)
   │  POST /tasks            x-lan-token
   ▼
A:3093  node:http（与 sched_* 同进程、同一个 LanScheduler 实例）
   │  scheduler.submit() + scheduler.dispatch()
   ▼
A 的台账 ~/.dsh-lan-scheduler/{state.json, .journal.jsonl}  ← 仍由 A 单写
   │  interconnect → worker DSH（B/C/D）的 agent 会话
```

台账单写者不变：写口只是**另一个调用 `scheduler` 的入口**，与 `sched_submit` 共用状态机、租约、重试与 journal。
不复刻业务逻辑。

## 1. 接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/health` | 无 | 进程/台账摘要（写作 `role=lan-scheduler-write`），供探活与部署验证 |
| POST | `/tasks` | `x-lan-token` | 提交任务；body ≤64KB；`prompt` ≤20000 字符 |
| GET | `/tasks/<id>` | `x-lan-token` | 查任务；**不返回 `prompt` 正文、不返回 `leaseToken`** |
| POST | `/tasks/<id>/cancel` | `x-lan-token` | 取消未终态任务（复用 `scheduler.cancel`） |
| * | 其它 | — | 404（不列路由）；已知路径错方法 405 + `Allow` 头 |

### 1.1 POST /tasks

```json
{ "id": "t-job-1", "title": "清理日志", "prompt": "在 dsh-c 上把 /tmp/*.log 超过 7 天的删掉，回 JSON",
  "worker": "dsh-c", "timeout_sec": 600 }
```

- `id?`：1–64 字符，`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`；缺省自动生成 `t-<base36>-<seq+1>`。
- `title?`：缺省取 prompt 首行，截 120 字符。
- `prompt`：必填，≤20000 **字符**（code point 计）。
- `worker?`：目标 instanceId（如 `dsh-c`）；缺省由协调者挑空闲 worker。
- `timeout_sec?`：1..86400，转成台账里的 `leaseMs = timeout_sec*1000`（只影响**本次任务**的租约，不改全局）。

响应：

| 码 | body | 说明 |
|---|---|---|
| 201 | `{ok:true, taskId, status, duplicate:false, worker, dispatch:"delivered"\|<原因>}` | 新任务；`status` 取派发后重读的台账值（`queued`/`dispatching`/`running`） |
| 200 | `{ok:true, taskId, status, duplicate:true, …}` | 同 id、同 prompt/title → 幂等返回，**不重复 submit** |
| 409 | `{ok:false, error:"task-id-conflict"}` | 同 id、不同 prompt/title |
| 413 | `{ok:false, error:"body-too-large", limitBytes:65536}` / `{error:"prompt-too-long", maxChars:20000}` | 超限；连接 `connection: close` |
| 400 | `{ok:false, error:"bad-id"\|"bad-worker"\|"bad-timeout"\|"bad-json"\|"prompt-required"}` | 校验失败 |
| 401 | `{ok:false, error:"unauthorized"}` | 缺/错 token |
| 429 | `{ok:false, error:"rate-limited"}` + `retry-after` | 超过 10 次/分/IP |
| 500 | `{ok:false, error:"internal"}` | 台账 IO 异常；`scheduler.submit` 的内部错误码原样透出（如 `missing-prompt`） |

派发最多等 10s（`Promise.race`），超时也返回 201 + `dispatch:"dispatch-timeout"`：任务**已入队**，稍后用 GET 看状态。

### 1.2 GET /tasks/<id>

```
200 {ok:true, task:{ id,title,status,workerId,targetInstanceId,attempts,maxAttempts,createdAt,updatedAt,finishedAt,lastError?,summary?,hasPrompt,promptChars,leaseUntil? }}
404 {ok:false, error:"task-not-found"}
```

`hasPrompt`/`promptChars` 代替正文：确认「有指令、多长」，但不把 `[LAN-SCHED TASK v1]` 正文经 HTTP 再扩散一次。
`scheduler` 内部字段（`dedupeKey`/`leaseToken`/`prompt`）一律不出网。

### 1.3 POST /tasks/<id>/cancel

```
200 {ok:true, taskId, status:"cancelled"}
404 {ok:false, error:"task-not-found"}
409 {ok:false, error:"task-terminal", status:"succeeded"|"failed"|"cancelled"}
```

## 2. 配置

A 的 profile patch（`cordis.patch.yml` 里 `lan-scheduler` 的 `config:`）：

```yaml
httpApi:
  enabled: true                 # 或环境变量 LAN_SCHED_HTTP=1
  host: 192.168.3.23            # 只允许私网字面量；缺省 192.168.3.23
  port: 3093                    # 缺省 3093（避开 3081/3091/3092/3095）
  token: ''                     # 不推荐写这里；用 LAN_SCHED_TOKEN
  rateLimitPerMin: 10
  bodyLimitBytes: 65536
  # auditFile: /home/orphic/.dsh-lan-scheduler/http-write.audit.jsonl  # 缺省=台账同目录
```

- `LAN_SCHED_TOKEN`（env）优先于 `httpApi.token`；**与 `DSH_INTERCONNECT_TOKEN` 完全独立**——写口 token 泄漏不等于
  interconnect 消息面被接管。
- 失败即关闭：token 为空 → `start()` 抛 `E_TOKEN_MISSING` 并拒绝监听；`host` 不是私网字面量 → `E_BIND_HOST`。
  不会静默退化成「无鉴权监听」。
- 默认 `enabled` 未设置 = 关闭：升级插件不会意外开一个新端口。

## 3. 安全设计（逐条对应代码）

| 项 | 实现 | 位置 |
|---|---|---|
| 只绑私网 | `isPrivateBindHost()`（10/172.16-31/192.168/127.0.0.1/::1，不做 DNS） | `lib/http-write-api.js:39-48` |
| token 常量时间 | 双方先 sha256 定长再 `timingSafeEqual`，且比较原长 | `lib/http-write-api.js:51-57` |
| 限流先于鉴权 | 每 IP 滑窗 10/min；429 + `retry-after`，防未鉴权刷配额 | `lib/http-write-api.js`（`hitRateLimit`） |
| body 上限 | 64KB；超限回 413（`connection: close`）后再断开 | `lib/http-write-api.js`（`readBody`） |
| 不泄正文 | GET/审计/错误体都不含 prompt、`leaseToken`、query | `publicTask()` + `audit()` |
| 审计 | 一行一请求：`at,ip,method,path,status,ms,taskId?,reason?`；`appendFileSync` 失败只 warn | `audit()` |
| 响应卫生 | `cache-control: no-store`、`nosniff`；`requestTimeout 20s`/`headersTimeout 5s` | `createWriteApi()` |
| 不越权 | 只调用 `scheduler` 的四个方法；不读 DSH 凭据、不启子进程、不碰 `state.json` 之外的写 | 全文 |

**已知残余风险**（写口上线后要盯）：

1. token 是**共享静态密钥**（无过期、无轮换），泄漏后只能改 env + 重启 A；
2. LAN 明文（本版不接 TLS）——同网段嗅探者可拿到 token 与 prompt 正文，见 `plugin-lan-status/docs/02-observability-security.md:567-576` 的同类红线；
3. 审计文件随请求线性增长，无轮转（当前靠人工清理；不引 DB 是刻意的）。

## 4. 代码改动清单（本次）

| 文件 | 改动 |
|---|---|
| `lib/scheduler.js` | `submit()` 增加可选 `id`（显式 id 已存在 → `{duplicate:true}`）与 `leaseMs`（per-task，缺省 null）；`dispatch()` 用 `Math.max(1000, leaseMs ?? this.leaseMs)` 算 `leaseUntil`。其余状态机、journal、ingest 未动 |
| `lib/http-write-api.js` | **新增**：上述四路由、鉴权、限流、审计、`publicTask`、`start/close` |
| `lib/index.js` | 读 `config.httpApi` / `LAN_SCHED_HTTP` / `LAN_SCHED_TOKEN`，`ctx.effect` 里 `start()`+`close()`；返回 `{scheduler, writeApi, dispose}`。**默认关闭时 effect 数不变**（`tests/plugin.test.mjs` 仍全绿） |
| `tests/http-write-api.test.mjs` | **新增** 15 例（见 §7） |

`sched_*` 九工具的参数与返回未变；`sched_submit` 不传 `id`/`leaseMs` 时行为与升级前一致。

## 5. 部署步骤（A = `dsh-a`，Linux，`192.168.3.23`）

> 本机（Windows 工作区）**没有到 A 的文件通道**，以下在 A 上人工执行。见 §6 的通道调研。
>
> **2026-12-10 P7-LAN**：可执行套件已落在 `deploy/`（`install-on-a.sh` / `verify-write.mjs` / `README.md`）；
> A 侧仍未部署（3093 连接被拒），本轮通道探测、本地 E2E 与本文件 §5 的逐步核对见 `deploy/REPORT.md`。

0. 前置确认（在 A 上）：

```bash
ls -la /home/orphic/dsh-lan-scheduler/lib/            # 现有安装目录（README §四节点发布表）
systemctl --user list-units 'dsh-lan*' --no-pager    # 确认 unit 名（B 为 dsh-lan-b，A 以实际输出为准）
sudo ss -ltnp | grep -E ':(3091|3093)\b'             # 3093 未被占用
```

1. 备份：

```bash
cd /home/orphic
tar czf dsh-lan-scheduler.bak-$(date +%F-%H%M).tgz dsh-lan-scheduler
```

2. 同步新代码（`lib/scheduler.js`、`lib/http-write-api.js`、`lib/index.js`、`package.json` 若版本号也变）：
   把本工作区 `plugin-lan-scheduler/` 下对应文件拷到 `/home/orphic/dsh-lan-scheduler/`（U 盘 / `scp` / 在 A 上 `git pull`，按现场通道）。

3. 注入 token（只进 env/600 文件，不进仓库、不进 `cordis.patch.yml` 明文）：

```bash
printf 'LAN_SCHED_TOKEN=%s\n' "$(openssl rand -base64 32 | tr -d '\n=+/')" | sudo tee /etc/dsh-lan-scheduler.env >/dev/null
sudo chmod 600 /etc/dsh-lan-scheduler.env
# 让 dsh-lan-a unit 加载该文件：ExecStart 前加 EnvironmentFile=/etc/dsh-lan-scheduler.env，或 systemctl --user set-environment
systemctl --user show-environment | grep LAN_SCHED   # 确认进程可见（EnvironmentFile 只有 system 级生效，user unit 用 drop-in）
```

4. 打开开关并重启（只重启 A 的 DSH，不动 B/C/D）：

```bash
# profile patch 里给 lan-scheduler 加 httpApi.enabled: true（或 set-environment LAN_SCHED_HTTP=1）
systemctl --user daemon-reload
systemctl --user restart dsh-lan-a
sleep 2; systemctl --user is-active dsh-lan-a
journalctl --user -u dsh-lan-a -n 50 --no-pager | grep -iE 'http-write|listen|E_TOKEN|E_BIND' 
```

5. 验证（A 本机，§5.1）；6. 回滚（§5.2）。

### 5.1 验证 curl（A 本机执行；token 用变量，避免进 history）

```bash
export LAN_T="$(grep '^LAN_SCHED_TOKEN=' /etc/dsh-lan-scheduler.env | cut -d= -f2-)"
B=http://192.168.3.23:3093

curl -s $B/health | jq .                                   # 200，role=lan-scheduler-write
curl -s -o /dev/null -w '%{http_code}\n' $B/tasks          # 401（无 token）
curl -s -o /dev/null -w '%{http_code}\n' -H "x-lan-token: wrong" $B/tasks   # 401
curl -s -H "x-lan-token: $LAN_T" $B/tasks/nope | jq .      # 404 task-not-found

curl -s -H "x-lan-token: $LAN_T" -H 'content-type: application/json' \
  -d '{"title":"deploy-smoke","prompt":"只回一句 pong，不要做别的事","worker":"dsh-c","timeout_sec":60}' \
  $B/tasks | tee /tmp/lan-submit.json | jq .               # 201 + taskId
TID=$(jq -r .taskId /tmp/lan-submit.json)
curl -s -H "x-lan-token: $LAN_T" $B/tasks/$TID | jq '.task|{id,status,workerId,hasPrompt}'   # 无 prompt 正文
curl -s -H "x-lan-token: $LAN_T" $B/tasks/$TID | grep -c '只回一句'   # 期望 0
curl -s -X POST -H "x-lan-token: $LAN_T" $B/tasks/$TID/cancel | jq .   # 200 cancelled（已终态则 409）

head -n 3 ~/.dsh-lan-scheduler/http-write.audit.jsonl     # 一行一请求；不含 prompt/token
```

Windows 侧（工作区机器，只读探测已实测可达；写口未部署前应报 `E_OFFLINE`）：

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" http://192.168.3.23:3093/health
curl.exe -s -o NUL -w "%{http_code}`n" http://192.168.3.23:3091/status?refresh=1   # 200（既有只读面）
```

防火墙：A 的 3093 需放行到 LAN 网段（同 3091/3092 的做法，`plugin-lan-status/docs/02:652`）。

### 5.2 回滚

```bash
systemctl --user stop dsh-lan-a
cd /home/orphic && rm -rf dsh-lan-scheduler && tar xzf dsh-lan-scheduler.bak-<时间>.tgz
# 恢复 profile patch（去掉 httpApi.enabled）；如需彻底关口：systemctl --user set-environment LAN_SCHED_HTTP=0
systemctl --user daemon-reload && systemctl --user start dsh-lan-a
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.3.23:3091/status   # 既有只读面不受影响
```

写口关闭后 `assistant_lan` 的写 op 会拿到 `E_OFFLINE`（connection refused），只读 op 不受影响——降级是「不能派活」，不是「整插件坏掉」。

## 6. 部署通道调研（本机 → A，结论 + 证据）

**结论：当前没有可用的自动化文件/命令通道，写口部署必须人工在 A 上执行。** 三条候选路径逐条看：

| 路径 | 能做什么 | 为什么不能用来部署 | 证据 |
|---|---|---|---|
| 工作区本机直接操作 A | 无 | 本机是 Windows 桌面，只有 HTTP 只读可达（`/health`、`/status` 200）；无 ssh/smb/共享盘，也没有 A 的 shell | 本次实测：`curl :3091/health` 200、`:3091/status?refresh=1` 200；本机 `ssh` 无已知 A 凭据 |
| `dsh-interconnect` 消息面 | 向 A 的**活 agent 会话**投递 prompt 并收 reply（`session/prompt` + `interconnect_reply`） | 它不是命令执行面：需要 A 上有活 agent、agent 用工具执行、且一次只能一个动作（长清单会被截断）；还需 `DSH_INTERCONNECT_TOKEN` | `plugin-lan-scheduler/skills/lan-scheduler/SKILL.md:19,26,107,219`（worker 必须回落 `interconnect_reply`；长 prompt 截断坑） |
| DSH Web HTTP API（`:3081`） | 浏览器登录口（launch token → `GET /connect` 换 cookie → UI），API-only 的 `/connect` 302 到 `./api/remote.mux` | 不含「执行 shell / 写文件」端点；`authenticatedUrl()` 只能在**目标节点进程内**生成，A 不能替自己以外节点生成 | `plugin-lan-status/docs/02-observability-security.md:497,531-534`（`/connect` 语义、token 交换、cookie 边界） |

**「A 的 DSH HTTP API + interconnect token 能否开远程会话执行命令」——半能，但我们不采用：**
技术上可以用 interconnect 给 A 的一个 **已授权 agent 会话**发一条「执行部署」的 prompt，让那个会话自己跑
`pwsh/bash`。但这条路径要求：A 上有常驻活会话 + 该会话有 shell 工具与 standing rule + interconnect token，
而且执行过程是**agent 自由裁量**（`skill:219` 记录了长 prompt 被截断、agent 反复确认的实测坑），
对「重启协调者 DSH」这种自伤操作风险不可控。本次**不执行**，只登记为待办：

- TODO-1：给 A 加一个**受控自部署 skill**（固定脚本、幂等、带 dry-run 与回滚），经 interconnect 触发；
  仍不绕过「一次一个动作」与人工确认。
- TODO-2：若用户接受，在 A 上开一个只读的 `deploy-check` HTTP 端点（返回插件文件 hash 与版本），
  让本工作区能验证「A 上跑的是不是这份代码」——纯读、无 token 写面。

## 7. 测试证据（本机）

```
cd plugin-lan-scheduler
node --test tests/http-write-api.test.mjs   # 15/15 pass
node --test tests/*.test.mjs                # 38/38 pass（原 23 + 新 15）
```

覆盖：health 免 token 不泄 token；缺/错 token 401；submit 201 + body 契约（`targetInstanceId/leaseMs=120000`）；
自动 id 与 title 首行；同 id 幂等同内容 / 异内容 409；校验矩阵（prompt 必填、64KB→413、20001 字→413、坏 id/
bad-timeout/bad-json→400）；GET 不泄 prompt+leaseToken；cancel 200→409→404；限流 429+retry-after；
404/405 不暴露路由；审计 3 行且不含 prompt/token；空 token/非私网拒启；常量时间比较与私网判定；
`publicTask` 剥离；真实 `LanScheduler` 显式 id 幂等 + per-task `leaseMs` 生效、缺省仍为 null。

## 8. 未验证项（明确）

1. **A 侧未部署**：`/home/orphic/dsh-lan-scheduler` 仍是旧代码；2026-12-09T18:12Z 从工作区机器实测
   `POST http://192.168.3.23:3093/tasks` → `ECONNREFUSED`（读取面 `:3091` 同时刻 200/4 节点在线），
   即 3093 确实未监听。本文 §5 的每一步都未经真机执行。
2. **写口未实测**：真实 `interconnect` 派发 → B/C/D worker 收 `[LAN-SCHED TASK v1]` → 回执 → 台账落 `succeeded`
   的全链路未跑；只有 `scheduler.submit/dispatch` 的单元级验证（假 interconnect）。
3. **防火墙**：A 的 3093 是否已放行未验证（现只确认 3091/3092）。
4. **systemd env 注入方式**：`dsh-lan-a` 的 unit 是否用 `EnvironmentFile`/`set-environment` 未现场确认。
5. **A 的安装形态**：`/home/orphic/dsh-lan-scheduler` 是直接 mount 还是被 profile bundle 引用，需现场看 patch。
6. **限流精度**：按 `req.socket.remoteAddress` 计；A 前面若有 NAT/反代，全员共享一个 IP 配额——未实测。

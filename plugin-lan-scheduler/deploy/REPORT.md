# P7-LAN 部署与通道探测报告

> 生成时间：2026-12-10 16:48 (+08:00)；探测目标：A = 192.168.3.23（`dsh-a`，协调者，Linux，DSH 0.2.2-rc.3）
> 约束执行：未修改 A 的任何文件、未安装/重启任何节点、未爆破密码、未驱动写操作 RPC；所有探测为只读 GET/一次无帧 WebSocket 握手。**未在任何文件/日志/回报中写入 cookie 或 token 明文**（探测用 curl cookie jar 已删除）。

## 1. 一句话结论

**3093 写口仍未部署（连接被拒），A 侧无文件/命令通道，部署必须人工在 A 上跑 `install-on-a.sh`；但 3095 网关无需任何 token 即可给同网段设备发 30 天 owner cookie，凭该 cookie 可完成 DSH Web 登录与 `/api/remote.mux` WebSocket RPC 握手（101），即「可信网段内任意设备 = owner 会话」——这是用户已选择的取舍，本轮仅测绘、未借此改动 A。** 部署套件与本地 E2E 已全部就绪并通过。

## 2. 通道结论（全部为 2026-12-10 本轮实测）

| 通道 | 结果 | 证据（状态码/响应） |
|---|---|---|
| `3091` lan-status 面板 | **通，匿名只读** | `GET /health` → `200 {"ok":true,"instanceId":"dsh-a",...}`；`GET /status?refresh=1` → 200，`summary {"nodes":4,"online":4,"sessions":9,"runningTasks":0,"totalTasks":37}` |
| `3093` HTTP 写口 | **不通（未部署）** | `GET /health` → curl exit 7 `Failed to connect to 192.168.3.23:3093 ... Could not connect to server`；`:3091` 同时刻 200 |
| `3095` lan-trust 网关 | **通，免 token 发 owner cookie** | `GET /` → `302`，`Location: http://192.168.3.23:3081/`，`Set-Cookie: dsh-auth-<random>=v1.<payload>.<sig>; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict`（30 天）；`GET /health` → `200 {"ok":true,"tokenCaptured":true}` |
| `3081` DSH Web（无凭据） | **401** | `GET /` → `401 text/plain` `dsh web authentication required; reopen the URL printed by dsh web.`；`GET /api/remote.mux` → `401` 12 bytes |
| `3081` DSH Web（带 cookie） | **200，进入 owner 会话** | `GET /` → `200 text/html` 41,410 bytes（DSH Web 外壳）；`GET /api/remote.mux` 普通 HTTP → `404` 9 bytes（鉴权通过后按 WS 路由）；`GET /connect` → `401`（`/connect` 要 launch token，不是浏览器入口） |
| `3081` `/api/remote.mux` WS 升级 | **101 Switching Protocols（cookie 有效）** | 带 cookie + `Upgrade: websocket` → `HTTP/1.1 101 Switching Protocols`、`Sec-WebSocket-Accept: ...`；同一握手**不带 cookie** → `401 Unauthorized`。未发送任何 WS 帧，连接超时关闭 |
| `3082/3092`（B，同机） | 401（面板 3092 通） | 与 A 同型，未深入 |
| C `192.168.3.21:3091` / D `192.168.3.24:3091` | 200 | `/health` 均返回各自 instanceId |

补充：A 暴露面仅 `3081/3091/3095`（+ B 的 `3082/3092/3096`）；`3093` 无监听。未做端口扫描，未试 SSH。

### 2.1 带 cookie 的 HTTP 端点矩阵（只读 GET，未带参数）

| 端点 | 状态 | 说明 |
|---|---|---|
| `/api/present.host` | **200** `application/json` 69B | 可读；返回 host 信息（present 能力） |
| `/api/session.export` | 400（44B） | 端点存在，缺参数 |
| `/api/session.markdown` | 400（44B） | 端点存在，缺参数 |
| `/api/changes.summary` | 400（35B） | 端点存在，缺参数 |
| `/api/changes.diff` / `/api/changes.open` | 400（33B） | 端点存在，缺参数 |
| `/api/present.open` | 400（35B） | 端点存在，缺参数 |
| `/api/plugin-manager/detail-file` | 400（7B） | 端点存在，缺参数 |
| `/api/session/uploadFileBinary` | 404（9B） | GET 无此形态（可能仅 POST/表单上传，未验证） |
| `/plugins/@deepseek-ai/<pkg>/client.js` | 404 | 静态插件脚本只能走拼接路径 `plugins/??pkg1/client.js,pkg2/client.js`（实测两个 bundle 200：5,585,080B / 2,083,562B） |
| `/api/plugin-market/detail-file` | 404 | 与客户端 bundle 里的 `dsh-app://app/api/plugin-market/detail-file` 对应，HTTP 侧未开放 |

## 3. 能力测绘：owner cookie 到底能做什么

从 DSH 官方客户端 bundle（带 cookie 拉取，`plugins/??...` 两个拼接包）提取到的事实：

- **传输层**：`REMOTE_STREAM_MUX_PATH = /api/remote.mux`（`$events`、`$events/result` 为事件流端点）——即 DSH Web 的 RPC 多路复用 WebSocket，cookie 鉴权，**已实测 101**。
- **RPC 服务**（Typert RPC，`createTypertRemoteInfo({package, methods})`）：
  - `pluginManager/*`：`listPlugins`、`listBundles`、`listVersions`、`readBundleDetail`、`installBundle`、`removeBundle`、`setPluginEnabled`、`setBundleEnabled`、`cancelInstall`、`inspect`、`registries`、`listVersionExemptions`、`setVersionExemption` —— **等价于设置页「插件管理」全部能力**。
  - session controller（`packages/api/session-controller/src/index.ts`，bundle-2 `/api/` 78 处）与 remote-access（`/api/session.export`、`/api/session.markdown`、`/api/changes.*`、`/api/present.*`）：**会话创建/发消息/导出/文件引用** 同属这套 RPC。
- **结论（严格区分「存在」与「已执行」）**：
  1. 凭 cookie **可以**建立 mux 连接并调用上述 RPC（101 已证；协议来自官方客户端，不是猜测）。
  2. 也就是说 **cookie 能创建会话、发消息、安装/禁用插件**——与在 A 的浏览器里点 UI 等价。
  3. 本轮**没有**调用任何 RPC（会写 A、违背「不改 A」约束）。「能否创建会话」的答案是**结构性可以**，但未实测触发。
  4. 没有发现「纯 HTTP 上传文件/执行 shell」端点；插件安装与会话操作都必须走 WS mux RPC，而不是一个 curl 就能完成的 HTTP API。

### 3.1 作为「部署备选通道」的评估（未执行）

- 技术上：带 cookie 连 mux → 调 `pluginManager/installBundle`（或 `removeBundle`/`setPluginEnabled`）→ 可完成插件更新，等效于远程操作设置页。
- 阻断理由：① 需要逆向/实现 mux 帧协议，协议无公开文档，版本漂移即坏；② 这是**写 A** 的操作，本轮明确禁止；③ 一旦误用可把 A 的插件面搞坏，且没有现成回滚脚本；④ 它绕过了「人工在 A 上确认」的部署纪律。
- 结论：登记为 **fallback-TODO，不采用**。若未来要用，必须先有「只读 dry-run + 人工确认 + 回滚」三件套，且用户明确批准。

## 4. 「3095 免 token」的安全含义（单列）

**事实**：`plugin-lan-trust` 网关对 allowlist 内来源**不要求任何凭据**，直接 302 到 `http://192.168.3.23:3081/` 并下发 30 天 `dsh-auth-*` cookie；该 cookie 就是 DSH Web 的 owner 会话凭据（HttpOnly、SameSite=Strict，但生效期内一直有效）。

**含义（按严重度）**：

1. **等价于把 owner 会话发给整个可信网段**：任何能访问 3095 的设备（含被入侵的 IoT/访客机、误连的笔记本）打开 `http://192.168.3.23:3095/` 即成为 A 的 owner——能看全部会话、发消息驱动 agent 执行工具、装/卸插件、改设置。**不需要知道 token，也不需要密码。**
2. **网关的信任边界只有 `req.socket.remoteAddress` 的 CIDR**：不做二次认证、不读 XFF；allowlist 写宽了（如 `/16` 或 `0.0.0.0/0`）等于全网开放。当前 allowlist 配置需在 A 上复核（本轮未读 A 的 patch）。
3. **cookie 有效期 30 天且无服务端吊销**：拿到一次即长期有效；DSH 重启/换 launch token 不会让已发 cookie 失效（`expiresAt` 由 `issuedAt` 固定）。
4. **与 3093 写口 token 的关系**：完全独立。3095 的 cookie 不是 3093 的 `x-lan-token`；但 cookie 能走 mux RPC，所以「3095 的宽松」比「3093 的静态 token」权限更大。
5. **这是用户已选择的取舍**（AGENTS.md：`allowlist 内 = owner`，不暴露公网、不放反代）。本轮不评判该选择，只把后果写清：
   - 可接受前提：LAN 是家庭/实验网、设备可信、3095 只绑内网；
   - 必须配套：allowlist 收到最小集合（按单 IP/最小 CIDR）、防火墙只放行必要来源、定期检查 A 的登录会话；
   - 若哪天 LAN 不再可信：先关 3095（或清空 allowlist），而不是只改 token。

## 5. 部署套件（`plugin-lan-scheduler/deploy/`）

| 文件 | 作用 | 状态 |
|---|---|---|
| `install-on-a.sh` | A 上部署：前置检查 → tar 备份 → 复制 `lib/*.js`+`package.json`+`cordis.patch.yml` → 写 600 env（token+`LAN_SCHED_HTTP=1`）→ systemd drop-in（`EnvironmentFile=`）→ `daemon-reload`+`restart dsh-lan-a` → 可选防火墙 → `/health` 断言 `role`+无 token 401；支持 `--dry-run`、`--token-file`、`--unit/--host/--port/--install-dir`、`--skip-verify` | `bash -n` 通过；Git Bash 下带 stub systemctl 的 `--dry-run` 全流程打印正确（未落盘） |
| `verify-write.mjs` | 任意机器用 token 跑 11 项自检（health / 无 token 401 / 未知 404 / submit / 字段剥离 / cancel），token 不打印，`--keep/--json/--worker/--timeout-sec` | 本地 harness（真 `createWriteApi` + 假 interconnect + 127.0.0.1:38193）**11/11 passed, exit 0** |
| `e2e-local.mjs` | 本机临时写口 + 真 personal-core `createLanTool` 的 submit→get→cancel 全链路 | **24/24 checks passed**（详见 §6） |
| `README.md` | 一页 runbook：谁在哪跑、三步部署、桌面验证、personal-core 配置、回滚、安全边界 | 已写 |

> 本地 `bash -n`/dry-run 只能证明脚本语法与流程；**真机步骤（systemctl/tar/防火墙/journalctl）未在 A 执行**。

## 6. 本地 E2E 证据（不碰 A）

命令：`node plugin-lan-scheduler/deploy/e2e-local.mjs`（临时目录、临时端口、假 `interconnect.send` 返回 `{delivered:true}`）：

```
health 200 / role=lan-scheduler-write
无 token POST /tasks -> 401
submit -> 201, taskId=pc-... status=running
GET -> 200, hasPrompt=true, 无 prompt 正文 / 无 leaseToken / 无 token
scheduler.ingest(attempt, leaseToken, succeeded, summary='pong ...') -> succeeded
watch -> "任务 <id> · succeeded" + "摘要：pong (...)"
第二次 submit -> cancel -> 200 cancelled；再 GET -> cancelled
未知 id -> 404；审计 9 行，无 token / prompt
RESULT 24/24 checks passed
```

同时 `node --test plugin-lan-scheduler/tests/*.test.mjs` → **38/38 pass**（含新增 `publicTask.summary` 兼容断言）。

**一处源码改动（已说明理由）**：`lib/http-write-api.js` 的 `publicTask` 增加顶层 `summary`（原来只在 `result.summary`），因为 personal-core `renderTask` 读 `task.summary`，否则 watch 只能看到状态看不到 worker 回执。纯增量、不放松鉴权与剥离逻辑；默认仍 fail-closed。若要求「零改动」，删掉该行后 watch 摘要会退化为空，其余不受影响。

## 7. A 侧待办：3 条命令

在 A 上、用跑 `dsh-lan-a` 的用户、于本插件源码目录执行：

```bash
# ① dry-run：确认将改哪些文件、备份到哪（不写盘、不重启）
cd /path/to/plugin-lan-scheduler && ./deploy/install-on-a.sh --dry-run \
  --src . --install-dir /home/orphic/dsh-lan-scheduler

# ② 正式部署（自动备份→复制→写 600 env→drop-in→重启→健康检查；防火墙需 sudo -n 可用才自动开）
./deploy/install-on-a.sh --src . --install-dir /home/orphic/dsh-lan-scheduler --open-firewall

# ③ 在 A 本机用 token 跑 11 项写口自检（token 从 600 env 读，不打印）
node deploy/verify-write.mjs --base http://192.168.3.23:3093 \
  --token-file ~/.config/dsh-lan-scheduler/http-write.env
```

期望：① 只打印计划；② 末尾 `role 正确` + `无 token /tasks -> 401`；③ `RESULT 11/11 checks passed`、exit 0。若 ② 的 `/health` 起不来：`journalctl --user -u dsh-lan-a -n 80 --no-pager | grep -iE 'http-write|E_TOKEN|E_BIND'`。

## 8. 风险清单

| # | 风险 | 等级 | 处置 |
|---|---|---|---|
| 1 | 3093 仍未部署，本报告所有「A 侧验证」为 0；真机步骤可能因 unit 名/安装形态/防火墙不同而失败 | 高 | 先 ① dry-run 核对 `--install-dir/--unit`；失败即 `journalctl`；备份 tar 已自动生成 |
| 2 | 3095 免 token = 网段内任何人都是 owner（见 §4） | 高 | 收窄 allowlist 到单 IP、3095 只绑内网、定期查会话；不可接受时关闭 3095 |
| 3 | 写口 token 共享静态、LAN 明文、无轮换 | 中 | 只放 600 env、不进仓库/聊天；泄漏即换 env + 重启；不接公网 |
| 4 | 本地 E2E 用假 interconnect，未验证真实 B/C/D worker 收 `[LAN-SCHED TASK v1]` 与回执 | 中 | 部署后 `verify-write --keep --worker dsh-c` 观察 `succeeded`；这是 A 侧真链路验证 |
| 5 | `publicTask.summary` 是对 `http-write-api.js` 的源码改动（虽为增量） | 低 | 已单测覆盖；如需「零改动」可回退该行，仅损失 watch 摘要 |
| 6 | `install-on-a.sh` 假定 unit 名 `dsh-lan-a`、安装目录 `/home/$USER/dsh-lan-scheduler`、systemd user 用 drop-in `EnvironmentFile=` | 中 | `--unit/--install-dir` 可覆盖；dry-run 先看；若 A 的 unit 用别的 env 注入方式，脚本的 drop-in 仍生效（EnvironmentFile 是 user unit 合法指令） |
| 7 | cookie 探测过程在 `%TEMP%` 留过 curl cookie jar | 低 | **已删除**；cookie 值未写进任何持久文件/日志/报告 |

## 9. 边界声明（本轮没做什么）

- 未改 A 的文件、未 scp/未 ssh、未重启任何节点、未安装插件、未调用 `pluginManager/*` 或任何写 RPC、未发送 WS 帧。
- 未爆破密码、未扫大范围端口（只探了 brief 点名的 3081/3091/3093/3095 与 B/C/D 的已知端口）。
- 未把 cookie/token 明文写进文件、日志、报告或回报；探测用 cookie jar 已删除。
- 未改 personal-core 代码；`plugin-lan-scheduler` 仅新增 `deploy/` 三件 + 一处 `publicTask.summary` 增量 + 其单测断言。

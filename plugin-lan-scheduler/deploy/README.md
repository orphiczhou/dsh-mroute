# deploy/ · 3093 HTTP 写口部署套件（P7-LAN）

> 谁在哪跑：**A（Linux，协调者 `dsh-a`，192.168.3.23）上跑 `install-on-a.sh`**；任意一台能连 A 的机器（本工作区桌面、B/C/D）跑 `verify-write.mjs`。本目录**不是**插件运行时代码，不会被插件加载。

## 0. 这套东西解决什么

`plugin-lan-scheduler` 的 `sched_*` 九工具只在 A 的 DSH 会话里可用。`lib/http-write-api.js` 把「提交/查询/取消」开成 A 上的 HTTP 面（默认 `192.168.3.23:3093`，`x-lan-token` 鉴权），让桌面 DSH 的 personal-core `assistant_lan`（或任意脚本）能从 LAN 另一头派活给 A 的协调者。

```
桌面 DSH assistant_lan ──HTTP(x-lan-token)──▶ A:3093 ──scheduler.submit/dispatch──▶ B/C/D worker DSH
                                                    └─ 台账仍由 A 单写（~/.dsh-lan-scheduler/）
```

写口默认**关闭**；token 为空或绑定地址不是私网时 `start()` 直接抛错并拒绝监听（fail-closed，不会静默变成无鉴权端口）。

## 1. 前置条件

| 项 | 要求 | 怎么确认 |
|---|---|---|
| A 有插件安装目录 | 默认 `/home/<user>/dsh-lan-scheduler`（含 `lib/`） | `ls /home/orphic/dsh-lan-scheduler/lib/` |
| systemd user unit | 默认 `dsh-lan-a` | `systemctl --user list-units 'dsh-lan*' --no-pager` |
| 3093 空闲 | 未被其它进程占用 | `ss -ltn \| grep :3093` |
| 源码已到 A | 本仓库 `plugin-lan-scheduler/`（拷 U 盘 / scp / git pull 均可） | `ls <src>/lib/http-write-api.js` |
| token | 任意 ≥16 字符随机串；脚本可自动生成 | 不需要预先准备 |

## 2. 三步部署（A 上，用跑 `dsh-lan-a` 的同一用户）

```bash
# ① 先 dry-run：看清楚会改哪些文件、备份到哪，不做任何写操作
cd <本仓库>/plugin-lan-scheduler/deploy
./install-on-a.sh --dry-run \
  --src /path/to/plugin-lan-scheduler/ \
  --install-dir /home/orphic/dsh-lan-scheduler

# ② 真部署（token 由脚本生成并写入 600 文件，不打印明文；也可 --token-file /env）
./install-on-a.sh \
  --src /path/to/plugin-lan-scheduler/ \
  --install-dir /home/orphic/dsh-lan-scheduler \
  --open-firewall            # 只有 sudo -n 可用时才自动改 ufw/firewalld，否则打印命令

# ③ 健康检查（脚本已自动做，手工复核用）
curl -s http://127.0.0.1:3093/health          # {"ok":true,"role":"lan-scheduler-write",...}
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.3.23:3093/tasks   # 401
```

脚本做的事（顺序固定，任一步失败即停）：前置检查 → `tar` 备份 `<install-dir>.bak-<时间>.tgz` → 复制 `lib/*.js`/`package.json`/`cordis.patch.yml` → 写 `~/.config/dsh-lan-scheduler/http-write.env`（600，含 `LAN_SCHED_TOKEN` 与 `LAN_SCHED_HTTP=1`）→ 写 systemd drop-in `~/.config/systemd/user/dsh-lan-a.d/10-lan-sched-http.conf`（`EnvironmentFile=` 指向前面的 600 文件）→ `daemon-reload` + `restart dsh-lan-a` → `is-active` → 可选防火墙 → `/health` 断言 `role=lan-scheduler-write`、无 token `/tasks` 断言 401。

常用参数：`--unit dsh-lan-x`、`--host/--port`、`--env-file`、`--skip-verify`、`--token-file`。`--help` 看全量。

## 3. 从另一台机器验证（本工作区桌面即可）

先取 token（A 上 `cat ~/.config/dsh-lan-scheduler/http-write.env`，只把 `LAN_SCHED_TOKEN=` 行拷到本机 600 文件）：

```powershell
# Windows 桌面；A 的 3093 需已放行
node plugin-lan-scheduler/deploy/verify-write.mjs `
  --base http://192.168.3.23:3093 `
  --token-file C:\secure\lan-sched.env
```

期望输出（11 项全 PASS，exit 0）：

```
PASS GET /health 200 role=lan-scheduler-write
PASS POST /tasks without token -> 401
PASS GET unknown id -> 404
PASS POST /tasks -> 201 — taskId=t-... status=... dispatch=delivered
PASS GET /tasks/<id> 200 — status=...
PASS task.hasPrompt=true
PASS response excludes prompt body / leaseToken / token / prompt text
PASS POST /tasks/<id>/cancel -> 200 — status=cancelled（已终态则 409）
RESULT 11/11 checks passed
```

`--keep` 不取消任务（保留给 worker 执行完看 `succeeded`）；`--worker dsh-c` 指定 worker；`--timeout-sec` 设租约；`--json` 机器可读。exit：0 全过 / 1 有 FAIL / 2 前置失败（网络不通、token 缺失）。

## 4. 本机 E2E（不碰 A，验证「submit→get→cancel」业务链路）

```bash
node plugin-lan-scheduler/deploy/e2e-local.mjs
```

在临时目录起一个 `LanScheduler`（假 interconnect）+ 临时端口写口 + 真 `plugin-personal-core/lib/tools/lan.js` 工厂，跑完输出 **24/24 checks passed**；覆盖 submit 201→running、GET 字段剥离、ingest 回执→succeeded+summary、watch 展示摘要、cancel→cancelled、404、审计不含 token/prompt。测试文件用后即删，不污染台账。

## 5. 给桌面 DSH 的 personal-core 配置

profile `cordis.patch.yml` 的 `lan:` 段：

```yaml
lan:
  enabled: true
  allow_write: true                     # 不打开则 submit/watch/cancel 被门禁拒绝
  write_base_url: http://192.168.3.23:3093
  token_ref: lan-sched-token            # 凭据名，走 ctx.credentials；明文 token 会提示 ⚠
  nodes: [dsh-a, dsh-b, dsh-c, dsh-d]
```

## 6. 回滚

```bash
systemctl --user stop dsh-lan-a
tar xzf /home/orphic/dsh-lan-scheduler.bak-<时间>.tgz -C /home/orphic
systemctl --user daemon-reload && systemctl --user start dsh-lan-a
# 彻底关闭：drop-in 里去掉 EnvironmentFile（或 LAN_SCHED_HTTP=0），daemon-reload + restart
curl -s -o /dev/null -w '%{http_code}\n' http://192.168.3.23:3091/status   # 只读面不受影响
```

写口关掉后 `assistant_lan` 的写 op 报 `E_OFFLINE`（connection refused），只读 op 不受影响。

## 7. 安全边界（必读）

1. **token 是共享静态密钥**：无过期、无轮换；泄漏只能改 env 文件 + 重启 A。不要放进 shell history / 仓库 / 聊天记录。
2. **LAN 明文**：本版不接 TLS，同网段嗅探者可拿到 token 与 prompt 正文。信任边界＝整个 LAN 网段。
3. **`/health` 免鉴权**：只含进程/台账摘要，不含 token/prompt；用于探活。
4. **审计文件**：默认 `<台账目录>/http-write.audit.jsonl`，一行一请求（`at,ip,method,path,status,ms,taskId,reason`），**不含 prompt/token**；无轮转，当前靠人工清理。
5. **限流先于鉴权**：10 次/分/IP，429 + `retry-after`；A 前面若有 NAT，全员共享一个 IP 配额。
6. **绑定地址必须是私网字面量**（`127.0.0.1`/`::1`/`10.x`/`172.16-31`/`192.168`），不做 DNS；绑定失败拒绝启动。

更多设计与风险见 `docs/03-http-write-api.md`；本轮通道探测与 A 当前状态见 `deploy/REPORT.md`。

# 任务书：LAN 调度正式化 —— A 侧部署与端到端验证

## 背景
用户 m14485 要求「两个同步开始」；本任务负责 LAN 部分。目标：让参谋长能通过 LAN 向协调者提交任务并回读结果。你负责把「部署 + 验证」做到极限，并把真正需要人做的事压成一份可执行 runbook。**不要改 personal-core 代码**（另派了子会话做跨会话工具），除非是 `plugin-lan-scheduler` 部署脚本。

## 已确认事实（省你重复查）
- 拓扑：A=192.168.3.23:3081（协调者）、B=192.168.3.23:3082、C=192.168.3.21:3081、D=192.168.3.24:3081；四节点 `dsh-interconnect` 共享 `DSH_INTERCONNECT_TOKEN`。
- A 的 3091 状态面板通：`GET http://192.168.3.23:3091/status?refresh=1` → 200、`summary.online 4`。
- A **3093 写口未部署**：`Test-NetConnection 192.168.3.23 -Port 3093` 失败（连接被拒）。
- 写口源码：`D:\Codes\DSH小插件\plugin-lan-scheduler\lib\http-write-api.js`（submit/get/cancel，限流、64KB、`x-lan-token` 常量时间比较，空 token 拒绝启动）；部署说明 `plugin-lan-scheduler/docs/03-http-write-api.md`。
- 本机（desktop）profile **没有** interconnect 配置，无法用 `dsh-interconnect` 从本机驱动 A；本机没有 A 的 SSH/文件通道（用户明确不用 SSH 隧道）。
- personal-core 侧：`lib/tools/lan.js`（allow_write 门、`lan.token_ref` 凭据、submit/watch/cancel），设置页 LAN 分组已补（0.9.13-p6.10）。

## 目标
1. **摸清可用通道**（只做无害探测，别爆破）：
   - 3095 lan-trust 网关行为：`GET http://192.168.3.23:3095/` 看 302 Location / Set-Cookie；判断能否在不拿 token 的前提下拿到 DSH Web 会话（若能，记录是否可用于「插件部署」或至少「调用宿主 HTTP API」）。
   - A 暴露了哪些端口可匿名访问（3081 DSH、3091 面板、3095 网关、3093 无）；**不要试 SSH 密码、不扫大范围端口**。
   - 检查 A 的 DSH `/status` 或 web 是否有可调用的插件管理 API（可能要求 auth cookie）。
2. **写部署套件**：`plugin-lan-scheduler/deploy/`
   - `install-on-a.sh`：在 A 上执行——停 DSH、更新 plugin（复制产物即可，源码不在 A）、设置 `LAN_SCHED_TOKEN`（从 stdin/env 读，不回显）、`systemctl --user restart dsh-lan-a`、防火墙放行 3093、健康检查。
   - `verify-write.mjs`：从任意机器用 token 调 3093 submit/get/cancel 的自检脚本。
   - `README.md`：一页 runbook（谁在哪跑、期望输出、回滚）。
   - 若发现 3095 免 token 路径可完成「上传文件/执行命令」，写成第二方案并标注安全风险。
3. **本地端到端**：在本机以临时端口启动 `http-write-api`（测试 token），用 `plugin-personal-core/lib/tools/lan.js` 的工厂函数或等价 http 调用验证：submit → get → cancel 全链路；把输出贴进报告。
4. **给用户的最终交付**：
   - A 当前实际状态（哪些通、哪些不通、证据命令与输出）；
   - 「你在 A 上要跑的 3 条命令」；
   - 若免 token 方案可行，单独列出风险与需要用户批准的点。

## 约束
- 只读探测为主；**不要**在没有授权的情况下尝试提权、爆破密码、修改 A 的文件。
- 不把真实 token 写入任何文件/日志/返回。
- 改动只在 `plugin-lan-scheduler/deploy/` 与测试脚本；如必须改 `http-write-api.js`，先说明理由并保持默认 fail-closed。
- 完成后回报：通道结论、部署套件路径、本地 E2E 证据、A 侧待办清单、风险。

## 上报
开工先报计划；每完成一段报一句结论；完成给「一句话结论 + 证据 + 下一步」。

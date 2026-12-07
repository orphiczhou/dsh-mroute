# 任务书：DSH 0.2.2-rc.5 能力地图（为「个人主控」插件选型 / 实现）

## 背景
我们准备在 DSH 里实现一个「个人主控助手」：自有记忆 + 独立人格立场 + 目标取向 + 管理 DSH/算力/任务。你的任务不是设计产品，而是把**宿主能力面**摸清：哪些机制能承载身份/记忆/目标/主动唤醒/子会话/资源读取，给出可直接开工的 API 与文件证据。

## 环境事实与坑
- 工作区 `D:\Codes\DSH小插件`（下称 WS）。产出写到 `WS\docs\research\2026-12-personal-assistant\04-dsh-capability-map.md`。
- 先调用 `skill` 工具加载 `dsh-doc`（若本会话 catalog 有），按它的指引读 asar 内 `skills/dsh-doc/references/*`。**asar 路径**：`D:\DSHarness\resources\app.asar\dsh\`，只有 `read` 工具能读；pwsh/glob/grep 打不开。文档路径可能随 build 变化，若 not found 用 read 逐级探测。
- 本机 DSH 版本以 asar 内 package.json 为准（预期 0.2.2-rc.5）。profile 配置：`C:\Users\sir_c\.dsh\profiles\desktop\`（只读参考，不改）。
- 只读研究：不安装、不改配置、不写凭据。报告中文，证据用「asar 相对路径:行号」或工作区文件路径:行号。
- 工作区已有插件可作实现参考（只读）：`plugin-mroute/`、`plugin-quota-multi/`、`plugin-lan-scheduler/`、`plugin-lan-status/`、`plugin-orch-keeper/`、`D:\Codes\dsh-tree-harness\packages\dsh-tree-engine`、`D:\Codes\meta-adapter-live`。

## 必答问题（逐条编号，给 API 签名与最小示例）
1. **系统提示词注入**：0.2.2-rc.5 有哪几种稳定注入面（systemPrompt service、runtime prompt parts、agent instructions/AGENTS.md、skill、preset）？各自时机/作用域/优先级/是否每轮重算？要注入「身份 + 记忆 + 当前目标」，推荐哪一种组合？
2. **Agent 预设**：如何新增一个 preset（package.json `dsh` 字段 / cordis.patch.yml / preset registry）？读 3 个内置 preset（standard/ptc/minimal/cordis）的实际结构，给最小可复制样例与 `ctx.agentPresets` 一类注册 API。
3. **会话与子会话**：插件如何创建/续聊/停止子会话？`ctx.agents` / `ctx.subagents` / `dsh-subagent` service 的实际方法与事件；tree-engine 与 flow-engine 是怎么做的（读源码）；如何拿到子会话状态与结果。
4. **工具注册与守卫**：`ctx.tools.register` 的完整签名、schema 限制（已知：禁 type 数组）、`tools.guard` 的拦截语义与 opt-in 方式；工具返回必须对象？
5. **存储面**：`ctx.storage` / storage-domain / kv / configEditor / settings / remote.settings 的差异；跨会话持久化（记忆、目标、审计）推荐哪一层？给读写样例。
6. **目标与日程**：内置 `goal` 工具（create_goal/update_goal/get_goal）与 `schedule_*` 的作用域和限制；插件能否为某会话创建/推进目标？能否注册定时唤醒（timer service / schedule / jobs）？冷会话能否被拉起？
7. **资源读取**：如何从插件内读取其他插件的数据——service 注入、工具调用、同进程 loopback HTTP（`webServer.port`/`connection.authenticatedUrl()`）三种方式的实际可用性；分别以 mroute（模型/余额）、quota（额度快照）、lan-status（节点状态）、tree-engine（任务树）为例，列出真实可用的调用面与代码位置。
8. **UI 注册**：settings.section、sidebar 入口、panel、slot 的实际 API 与最小样例（读 orch-keeper / lan-status / orb-quota 的 client 半）。
9. **兼容与风险**：0.2.2-rc.5 相对 0.2.1 alpha 的已知变化（从 asar CHANGELOG/版本差异/我们 AGENTS.md 记录归纳）；哪些 API 是私有的、易漂移的；给出「安全子集」清单。
10. **推荐骨架**：给出一个「个人主控」插件的最小目录结构、入口、注册项、依赖与服务注入清单（含 package.json dsh 字段样例），并标注每块的证据来源。

## 产出
写 `WS\docs\research\2026-12-personal-assistant\04-dsh-capability-map.md`（建议 200-350 行，API 签名 + 代码位置）。完成后回复 ≤15 行摘要：可用的注入面、子会话 API、存储选择、最大风险。

# OpenClaw 深度学习笔记：安全模型 + ACP Sessions + Sandbox

**日期**：2026-03-27 04:02 UTC+8
**轮次**：第十八轮密集学习
**主题**：OpenClaw Security Model · ACP Sessions · Sandbox Architecture

---

## 一、Security Model（安全模型）

### 核心原则

OpenClaw 处理真实消息平台（DMs），默认将所有入站 DM 视为**不可信输入**。这意味着：
- 工具执行权限需要明确授权
- exec/系统命令在非 main session 中默认受限
- 安全策略可按 channel/session 配置

### 安全层级架构

```
┌─────────────────────────────────────────┐
│            OpenClaw Gateway              │
│  ┌─────────────────────────────────┐    │
│  │  Main Session（直接对话）        │    │
│  │  → 工具全开（read/write/exec）  │    │
│  └─────────────────────────────────┘    │
│  ┌─────────────────────────────────┐    │
│  │  Group/Channel Sessions         │    │
│  │  → 沙箱隔离（可选 Docker）       │    │
│  └─────────────────────────────────┘    │
└─────────────────────────────────────────┘
```

### 关键安全配置

**`dmPolicy`（DM 访问策略）**：

| 模式 | 行为 |
|------|------|
| `pairing`（默认） | 陌生发送者收到配对码，需管理员审批 |
| `open` | 完全开放（需配合 `allowFrom` 白名单） |

DM 策略适用：Telegram/WhatsApp/Signal/iMessage/Microsoft Teams/Discord/Google Chat/Slack

**审批命令**：
```bash
openclaw pairing approve <channel> <code>
```

### Security 默认设置

- 工具运行在 **host**（本地）上
- 但可配置 `agents.defaults.sandbox.mode: "non-main"` 将非 main sessions 放入 Docker 沙箱
- 沙箱白名单：`bash`, `process`, `read`, `write`, `edit`, `sessions_list`, `sessions_history`, `sessions_send`, `sessions_spawn`
- 沙箱黑名单：`browser`, `canvas`, `nodes`, `cron`, `discord`, `gateway`

### 2026.3.13 安全修复（最新）

1. **Device Pairing**：Setup codes 改为单次使用，防止重放攻击
2. **Exec Approvals**：识别更多 PowerShell/`pnpm` 运行时形式，防止绕过
3. **Workspace Plugins**：禁止隐式自动加载，需显式信任决策
4. **External Content**：过滤零宽字符和软连字符，防止标记注入

---

## 二、Sandbox（沙箱）架构

### 沙箱类型

| 类型 | 适用场景 | 行为 |
|------|---------|------|
| `inherit` | 默认 | 继承父 session 沙箱设置 |
| `require` | 高风险操作 | 强制沙箱环境 |
| `deny` | 禁用 | 禁止沙箱 |

### Docker 沙箱（非 main sessions）

当 `agents.defaults.sandbox.mode: "non-main"` 时：
- `bash` 命令在 Docker 容器内执行
- 容器与宿主机隔离
- 适合处理不可信输入的 group sessions

### macOS 权限分层

```
┌──────────────────────────────┐
│  macOS TCC (系统权限)         │
│  → 相机、麦克风、通知等        │
└──────────────────────────────┘
┌──────────────────────────────┐
│  Elevated Bash (host 权限)   │
│  → /elevated on/off 控制     │
└──────────────────────────────┘
```

- `/elevated on|off`：切换 per-session 提升权限
- Gateway 通过 `sessions.patch` 持久化权限状态
- 权限包含：`thinkingLevel`, `verboseLevel`, `model`, `sendPolicy`, `groupActivation`

### 权限检查点

| 操作 | 检查项 |
|------|--------|
| `system.run` | 需 `screenRecording` TCC 权限 |
| `system.notify` | 需通知权限 |
| `camera.*` | 需相机权限 |
| `canvas.*` | 需辅助功能权限 |

---

## 三、ACP（Agent Communication Protocol）Sessions

### ACP vs sessions_* 工具

**ACP（Agent Communication Protocol）**：M0/M1/M2/MTest 之间的 WebSocket 消息传递协议
**sessions_***：OpenClaw 原生的会话管理工具

### sessions_* 工具家族

| 工具 | 用途 |
|------|------|
| `sessions_list` | 发现活跃 sessions，获取元数据 |
| `sessions_history` | 获取 session 消息历史 |
| `sessions_send` | 向其他 session 发送消息，支持 reply-back ping-pong |
| `sessions_spawn` | 生成孤立 sub-agent session |
| `sessions_yield` | 结束当前 turn，立即跳转下一 session turn |

### sessions_send 关键参数

```javascript
sessions_send({
  sessionKey: "xxx",      // 目标 session
  message: "消息内容",      // 发送内容
  timeoutSeconds: 60,      // 超时（0=无限制）
  agentId: "agent-xxx",   // 目标 agent（可选）
  label: "标签"            // 可选标签
})
```

### reply-back 机制（sessions_send）

`sessions_send` 支持自动回复回传：
- `REPLY_SKIP`：不等待回复
- `ANNOUNCE_SKIP`：跳过公告步骤
- 常用于并行任务协调

### sessions_spawn 隔离模式

```javascript
sessions_spawn({
  task: "任务描述",
  runtime: "subagent",     // subagent | acp
  mode: "run",             // run=一次性 | session=持久
  cleanup: "delete",       // delete=完成后删除 | keep=保留
  runTimeoutSeconds: 300  // 超时时间
})
```

**runtime 选项**：
- `subagent`：使用 OpenClaw 内置 subagent
- `acp`：使用 ACP harness（如 Codex）

---

## 四、sessions_yield 机制

### 作用

`sessions_yield` 允许编排器：
1. **立即结束当前 turn**
2. **跳过排队的工具工作**
3. **携带隐藏的 follow-up payload 跳转下一 turn**

### 典型使用场景

```
主 Session (Orchestrator)
    │
    ├─→ sessions_spawn(subagent_1, mode="run")
    ├─→ sessions_spawn(subagent_2, mode="run")
    │
    └─→ sessions_yield(message="收集子结果")
         ↓
    主 Session 收到子结果，继续处理
```

### 2026.3.13 新增

`sessions_yield` 是 2026.3.13 新增功能，用于解决嵌套 cron job 死锁问题（cron 触发 isolated session 内的 embedded runner 工作路由到 nested lane）。

---

## 五、集成实践：安全 × ACP × Sandbox

### 典型场景：处理群组消息

```
1. 陌生用户 DM → dmPolicy=pairing → 等待审批
2. 审批通过 → 自动分配到 group session
3. group session → sandbox mode=non-main
4. bash 命令 → Docker 容器内执行
5. 如需 exec → /elevated on（需额外授权）
```

### 典型场景：并行任务执行

```
M0（协调者）
    │
    ├─→ sessions_spawn(M2, task="执行任务A", mode="run")
    ├─→ sessions_spawn(M2, task="执行任务B", mode="run")
    │
    └─→ sessions_yield()
         ↓
    等待子结果
         ↓
    M0 收集结果，整合汇报
```

### 安全配置检查

```bash
# 运行安全检查
openclaw doctor

# 检查 dm 策略风险
openclaw doctor --check-dm-policy
```

---

## 六、关键知识点

### 1. 最小权限原则
- Main session 拥有全量工具权限
- Group sessions 默认受限，通过 sandbox 隔离
- exec 权限需要显式开启（/elevated）

### 2. 隔离级别
- **进程级**：不同 session 不同进程
- **Docker 级**：`sandbox.mode: non-main` 时
- **TCC 级**：macOS 系统权限独立

### 3. ACP vs 内置 sessions
- **ACP**：M0-M4 内部通信协议
- **sessions_***：OpenClaw 原生会话管理，更通用

### 4. Pairing 流程
```
陌生 DM → pairing 码 → 管理员审批 → 添加白名单 → 正常通信
```

---

## 七、待深入

- [ ] Tool Schema 优化实践
- [ ] Canvas/A2UI 机制详解
- [ ] OAuth 认证流程
- [ ] Plugin SDK 架构
- [ ] Cron isolated session 死锁机制

---

**更新**：2026-03-27 04:02 UTC+8
**状态**：✅ 完成

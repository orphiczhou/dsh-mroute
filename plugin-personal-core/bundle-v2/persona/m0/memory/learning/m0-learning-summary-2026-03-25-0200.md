# M0 学习笔记 - Model Failover + Multi-Agent 路由 + Retry机制（第十六轮 - 2026-03-25 02:00）

---

## 主题一：Model Failover 机制

### 一、核心概念

Model Failover 处理两层失败：
1. **Auth Profile Rotation** — 同 provider 内的多个凭证轮换
2. **Model Fallback** — 跨 provider 切换到备用模型

### 二、Auth Profile 管理

**存储位置**：
```
~/.openclaw/agents/<agentId>/agent/auth-profiles.json
```

**Profile ID 格式**：
- OAuth 有 email：`provider:<email>`（如 `google-antigravity:user@gmail.com`）
- OAuth 无 email / API key：`provider:default`

**轮换顺序（无显式配置时）**：
1. OAuth 优先于 API key（按 type）
2. 同 type 内按 `usageStats.lastUsed`（最久未用优先）
3. 冷却中/禁用的 profile 排到最后

**Session Stickiness（会话粘性）**：
- OpenClaw 将选定 profile **固定到会话**，避免 cache miss
- 固定持续到：`/new`/`/reset`、compaction 完成、或 profile 进入 cooldown
- 用户通过 `/model …@<profileId>` 可手动锁定（不自动轮换）

### 三、Cooldown 机制

触发条件：auth/rate-limit 错误、疑似 rate-limit 的 timeout

**指数退避**：
| 次数 | 冷却时间 |
|------|---------|
| 1 | 1 分钟 |
| 2 | 5 分钟 |
| 3 | 25 分钟 |
| 4+ | 1 小时（上限） |

**Billing Disable**（更严重）：
- 触发：credit 不足等
- 初始 backoff：**5 小时**，翻倍，上限 **24 小时**
- 24 小时无失败自动重置计数器

### 四、Model Fallback

触发条件：当前 provider 的**所有 profile** 都失败

配置示例：
```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "anthropic/claude-sonnet-4",
        "fallbacks": ["anthropic/claude-haiku-3", "minimax/MiniMax-M2.7-highspeed"]
      }
    }
  }
}
```

fallback 只在 auth/timeout/rate-limit 耗尽时推进；其他错误（格式错误）不触发 fallback。

---

## 主题二：Multi-Agent 路由架构

### 一、核心概念

OpenClaw 支持在同一 Gateway 进程中运行**多个隔离 Agent**，每个 Agent 有：
- **独立 Workspace**：文件、AGENTS.md、SOUL.md、USER.md
- **独立 State Directory**：auth profiles、model registry、per-agent config
- **独立 Session Store**：chat history + routing state

### 二、路径布局

```
~/.openclaw/workspace[-<agentId>]     # Workspace
~/.openclaw/agents/<agentId>/agent/    # Agent state dir
~/.openclaw/agents/<agentId>/sessions/ # Session store
```

### 三、Binding 路由规则（Most-Specific Wins）

优先级从高到低：
1. `peer` 精确匹配（DM/group/channel id）
2. `parentPeer`（thread 继承）
3. `guildId + roles`（Discord role 路由）
4. `guildId`
5. `teamId`（Slack）
6. `accountId` 匹配
7. channel-wide 匹配（`accountId: "*"`）
8. fallback 到 default agent

### 四、典型使用场景

**场景 1：不同平台路由不同 Agent**
```json
{
  "bindings": [
    { "agentId": "chat", "match": { "channel": "whatsapp" } },
    { "agentId": "deep", "match": { "channel": "telegram" } }
  ]
}
```

**场景 2：WhatsApp 按手机号路由不同 Agent**
```json
{
  "bindings": [
    { "agentId": "home", "match": { "channel": "whatsapp", "peer": { "kind": "direct", "id": "+15551230001" } } },
    { "agentId": "work", "match": { "channel": "whatsapp", "peer": { "kind": "direct", "id": "+15551230002" } } }
  ]
}
```

### 五、Per-Agent 沙箱与工具限制

```json
{
  "agents": {
    "list": [{
      "id": "family",
      "sandbox": { "mode": "all", "scope": "agent" },
      "tools": {
        "allow": ["read", "sessions_list", "sessions_history"],
        "deny": ["write", "edit", "exec", "browser"]
      }
    }]
  }
}
```

### 六、与 ACP Sub-agent 的区别

| 维度 | Multi-Agent（多 Agent 路由） | ACP Sub-agent |
|------|--------------------------|--------------|
| 隔离性 | 完全隔离（workspace + auth + session）| 同一 workspace，可共享文件 |
| 启动方式 | Gateway 配置 + binding | `/acp spawn` |
| 通信 | 通过 channel（WhatsApp DM 等） | 通过 ACP protocol |
| 适用场景 | 家庭/工作不同 persona、不同权限 | 临时任务分解 |

---

## 主题三：Retry Policy + Usage Tracking

### 一、Retry Policy

**核心原则**：
- 按 HTTP 请求重试，不跨多步骤 flow
- 保留顺序：只重试当前步骤
- 保护非幂等操作：已完成步骤不重试

**默认参数**：
- attempts: 3
- max delay: 30000 ms
- jitter: 0.1（10%）
- Telegram min delay: 400 ms
- Discord min delay: 500 ms

**Provider 行为**：
| Provider | 重试条件 |
|----------|---------|
| Discord | 仅 HTTP 429（rate limit） |
| Telegram | 429/timeout/connect reset/暂时不可用 |

Telegram Markdown 解析错误**不重试**，降级为纯文本。

### 二、Usage Tracking

**数据来源**：直接从 provider 的 usage endpoint 拉取（非估算）

**展示位置**：
- `/status` — emoji 富媒体卡片（API key 模式显示 estimated cost）
- `/usage off|tokens|full` — per-response 使用 footer
- `/usage cost` — 本地汇总（从 session logs）
- `openclaw status --usage` — CLI 全量
- macOS menu bar — Context 下的 Usage

**支持 Provider**：
| Provider | 凭证类型 |
|----------|---------|
| Anthropic Claude | OAuth |
| GitHub Copilot | OAuth |
| Gemini CLI | OAuth |
| Antigravity | OAuth |
| OpenAI Codex | OAuth |
| MiniMax | API Key |
| z.ai | API Key |

---

## 三、M0 学习进度总结

### 已完成（18轮）
| # | 时间 | 主题 |
|---|------|------|
| 1-5 | 早期 | 基础架构 |
| 6-7 | 2026-03-18 | Skills/Memory/Agent Loop |
| 8 | 2026-03-20 | MCP Protocol |
| 9 | 2026-03-22 | Tools Multiagent |
| 10 | 2026-03-23 02:00 | Context Compaction |
| 11 | 2026-03-23 04:00 | Hooks System |
| 12 | 2026-03-24 03:10 | OpenClaw Core Architecture |
| 13 | 2026-03-24 04:00 | Dashboard v2 + ACP Sessions |
| 14 | 2026-03-24 05:00 | Node Pending Work + ACP Deep Dive |
| 15 | 2026-03-25 00:00 | ACP Protocol + Sessions + Hooks |
| 16 | 2026-03-25 01:00 | Security Model + Compaction/Pruning |
| 17 | 2026-03-25 02:00 | Model Failover + Multi-Agent + Retry |
| 18 | 2026-03-27 04:00 | Security Sandbox + ACP Sessions + sessions_yield |

### 待深入
- [ ] Tool Schema 优化实践
- [ ] Canvas/A2UI 机制
- [ ] OAuth 认证流程
- [ ] Plugin SDK 架构
- [ ] Gateway Remote (SSH tunnels)

---

**更新**: 2026-03-27 04:02 (UTC+8)
**轮次**: 第十八轮密集学习

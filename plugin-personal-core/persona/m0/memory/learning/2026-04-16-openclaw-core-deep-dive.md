# M0 密集学习笔记 — 2026-04-16 01:01

## 学习时间
2026-04-16 01:00-01:15 (UTC+8)

## 今日主题：OpenClaw 核心架构深度 — Agent Loop + Command Queue + Gateway Architecture

---

## 一、Gateway 架构深度理解

### 1.1 核心定位
OpenClaw 是一个**自托管的多渠道网关**，运行在用户的自有机器上，通过 WebSocket 控制平面连接聊天应用和 AI Agent。

```
Chat Apps + Plugins → Gateway → Pi Agent / CLI / Web UI / Mobile Nodes
```

**关键特性**：
- 单个长生命周期 Gateway 进程拥有所有消息渠道（WhatsApp/Telegram/Slack/Discord等）
- Gateway 是 session、routing 和 channel connections 的唯一真实数据源
- 每个 host 推荐运行一个 Gateway

### 1.2 组件架构

**Gateway（守护进程）**：
- 维护 provider 连接
- 暴露类型化 WS API（requests, responses, server-push events）
- 验证 inbound frames 符合 JSON Schema
- 发出事件：`agent`, `chat`, `presence`, `health`, `heartbeat`, `cron`

**Clients（mac app / CLI / web admin）**：
- 每个 client 一个 WS 连接
- 发送请求：`health`, `status`, `send`, `agent`, `system-presence`
- 订阅事件：`tick`, `agent`, `presence`, `shutdown`

**Nodes（macOS / iOS / Android / headless）**：
- 连接同一个 WS 服务器，声明 `role: node`
- 提供设备身份，配对基于设备
- 暴露命令：`canvas.*`, `camera.*`, `screen.record`, `location.get`

### 1.3 Canvas Host
- 由 Gateway HTTP 服务器在同端口（默认18789）提供
- `/__openclaw__/canvas/` - agent 可编辑的 HTML/CSS/JS
- `/__openclaw__/a2ui/` - A2UI host

### 1.4 连接生命周期（Wire Protocol）
```
Client → Gateway: req:connect
Gateway → Client: res (ok) + snapshot (presence + health)

Gateway → Client: event:presence
Gateway → Client: event:tick

Client → Gateway: req:agent
Gateway → Client: res:agent (ack: runId, status:"accepted")
Gateway → Client: event:agent (streaming)
Gateway → Client: res:agent (final: runId, status, summary)
```

**关键点**：
- 首帧必须是 `connect`
- 请求：`{type:"req", id, method, params}` → `{type:"res", id, ok, payload|error}`
- 事件：`{type:"event", event, payload, seq?, stateVersion?}`
- 幂等键（idempotency keys）对 `send`, `agent` 是必需的

### 1.5 配对 + 本地信任
- 所有 WS clients 在 `connect` 时包含设备身份
- 新设备 ID 需要配对批准；Gateway 发放设备令牌
- 直连本地 loopback 可自动批准配对
- Tailnet 和 LAN 连接仍需明确批准
- 所有连接必须对 `connect.challenge` nonce 签名

---

## 二、Agent Loop 深度解析

### 2.1 什么是 Agent Loop
Agent Loop 是 Agent 的完整真实运行周期：
- intake（摄取消息）
- context assembly（上下文组装）
- model inference（模型推理）
- tool execution（工具执行）
- streaming replies（流式回复）
- persistence（持久化）

**Entry points**：
- Gateway RPC: `agent` 和 `agent.wait`
- CLI: `agent` 命令

### 2.2 执行流程

```
1. agent RPC
   → 验证参数，解析 session (sessionKey/sessionId)
   → 持久化 session 元数据
   → 立即返回 { runId, acceptedAt }

2. agentCommand 运行 Agent
   → 解析 model + thinking/verbose/trace defaults
   → 加载 skills snapshot
   → 调用 runEmbeddedPiAgent (pi-agent-core runtime)
   → 发出 lifecycle end/error（如果 embedded loop 没有发出）

3. runEmbeddedPiAgent
   → 通过 per-session + global queues 序列化运行
   → 解析 model + auth profile 并构建 pi session
   → 订阅 pi events 并流式传输 assistant/tool deltas
   → 超时强制中止运行
   → 返回 payloads + usage metadata

4. subscribeEmbeddedPiSession 桥接 pi-agent-core events 到 OpenClaw agent stream
   → tool events → stream: "tool"
   → assistant deltas → stream: "assistant"
   → lifecycle events → stream: "lifecycle" (phase: start | end | error)

5. agent.wait
   → 等待 runId 的 lifecycle end/error
   → 返回 { status: ok|error|timeout, startedAt, endedAt, error? }
```

### 2.3 Hook 系统（拦截点）

**内部 Hooks（Gateway hooks）**：
| Hook | 触发时机 |
|------|---------|
| `agent:bootstrap` | 构建 bootstrap files 时，在 system prompt 定稿前 |
| `before_compaction` | 压缩前 |
| `after_compaction` | 压缩后 |

**Plugin Hooks（agent + gateway lifecycle）**：
| Hook | 触发时机 |
|------|---------|
| `before_model_resolve` | session 前（无 messages），provider/model 覆盖点 |
| `before_prompt_build` | session 加载后，prompt 提交前 |
| `before_agent_reply` | inline actions 后、LLM 调用前 |
| `agent_end` | 完成后的 message list 和 run metadata |
| `before_tool_call` | 工具调用前 |
| `after_tool_call` | 工具调用后 |
| `message_received` | 入站消息钩子 |
| `message_sending` | 出站消息钩子 |
| `message_sent` | 消息发送后 |
| `session_start` | session 生命周期开始 |
| `session_end` | session 生命周期结束 |

**Hook 决策规则**：
- `before_tool_call: { block: true }` 是终止的，停止低优先级 handlers
- `before_tool_call: { block: false }` 是 no-op，不清除之前的 block
- `message_sending: { cancel: true }` 是终止的

### 2.4 流式 + 部分回复
- Assistant deltas 从 pi-agent-core 流式传输
- 推理 streaming 可作为独立 stream 或 block replies 发出
- `NO_REPLY` / `no_reply` 精确 token 从出站 payloads 过滤

### 2.5 超时配置
| 超时类型 | 默认值 | 说明 |
|---------|--------|------|
| `agent.wait` | 30s | 仅等待 |
| Agent runtime | 172800s (48h) | `agents.defaults.timeoutSeconds` |
| LLM idle timeout | 120s 或 timeoutSeconds | 无响应 chunk 时中止 |

---

## 三、Command Queue（命令队列）深度

### 3.1 核心设计目标
序列化 inbound auto-reply runs，防止：
- 多个 agent runs 碰撞
- 争夺共享资源（session files, logs, CLI stdin）
- 上游 rate limits

### 3.2 队列架构
```
Lane-aware FIFO queue
├── Per-session lane (session:<key>)
│   → 保证同时只有一个 active run
└── Global lane (main)
    → 整体并行度由 agents.defaults.maxConcurrent 控制
```

**默认并发**：
- `main`: 4
- `subagent`: 8

### 3.3 队列模式（per channel）

| 模式 | 行为 |
|------|------|
| `steer` | 立即注入当前 run（取消后续待处理 tool calls）；非流式时 fallback 到 followup |
| `followup` | 在当前 run 结束后排队等待下一次 agent turn |
| `collect` | 将所有排队的消息合并为**单一** followup turn（默认） |
| `steer-backlog` | steer 现在 + 保留消息用于 followup turn |
| `interrupt` | 中止 active run，运行最新消息 |
| `queue` | `steer` 的遗留别名 |

### 3.4 队列选项
```json5
{
  messages: {
    queue: {
      mode: "collect",
      debounceMs: 1000,   // 等待静默后再开始 followup turn
      cap: 20,            // 每个 session 最大排队消息数
      drop: "summarize"   // 溢出策略: old / new / summarize
    }
  }
}
```

### 3.5 队列优先级（lanes）
- `main`: 用于入站 + main heartbeats
- `cron`: 后台作业，与入站回复并行运行
- `subagent`: 子 Agent 并发

---

## 四、Logging System 深度

### 4.1 日志位置
- 默认：`/tmp/openclaw/openclaw-YYYY-MM-DD.log`
- 可配置：`logging.file`

### 4.2 日志级别
| 级别 | 用途 |
|------|------|
| `logging.level` | 文件日志（JSONL）级别 |
| `logging.consoleLevel` | 控制台日志级别 |
| `OPENCLAW_LOG_LEVEL` | 环境变量，覆盖配置文件 |
| `--log-level` | CLI 全局选项 |

### 4.3 OpenTelemetry 导出
- 协议：OTLP/HTTP (protobuf)
- 端点：`diagnostics.otel.endpoint`
- Signals：Metrics + Traces + Logs

**导出的指标**：
- `openclaw.tokens` - token 计数器
- `openclaw.cost.usd` - 成本计数器
- `openclaw.run.duration_ms` - 运行时间直方图
- `openclaw.context.tokens` - 上下文 token 直方图
- `openclaw.message.queued/processed` - 消息流计数器

---

## 五、Auth Credential Semantics

### 5.1 Token Credentials 资格规则
1. token profile 在 `token` 和 `tokenRef` 都缺失时不合格
2. `expires` 可选；若存在必须是 >0 的有限数
3. `expires` 过期则标记为 `expired`
4. `tokenRef` 不绕过 `expires` 验证

### 5.2 OAuth SecretRef 策略
- SecretRef 输入仅用于静态凭证
- 如果 profile credential 是 `type: "oauth"`，该 profile 不支持 SecretRef

---

## 六、关键架构图

```
Gateway Architecture
├── WebSocket :18789
│   ├── Clients (mac app / CLI / web admin)
│   ├── Nodes (macOS / iOS / Android)
│   └── Channels (WhatsApp / Telegram / Slack / ...)
├── Session Store (per-agent)
├── Auth (token / trusted-proxy / none)
├── Canvas Host (/__openclaw__/canvas/)
└── OTLP Exporter (diagnostics)

Agent Loop
├── agent RPC (validate → resolve session → return runId)
├── agentCommand
│   ├── Load skills snapshot
│   └── runEmbeddedPiAgent
│       ├── Queue (per-session + global lane)
│       ├── Build pi session
│       └── subscribeEmbeddedPiSession
│           ├── tool events → stream:"tool"
│           ├── assistant deltas → stream:"assistant"
│           └── lifecycle events → stream:"lifecycle"
└── Hooks (before_prompt_build / before_tool_call / ...)

Command Queue
├── Lane: session:<key> (保证单 session 串行)
├── Lane: main (全局并发控制，默认4)
└── Modes: steer / followup / collect / steer-backlog
```

---

## 七、对 M0 的实践意义

### 7.1 理解 Agent Loop 的 hook 系统
当需要拦截消息处理流程时，知道该用哪个 hook：
- 消息预处理 → `before_prompt_build`
- 工具拦截 → `before_tool_call`
- 发送前拦截 → `message_sending`

### 7.2 Command Queue 的实际影响
- 当多个消息快速到达时，系统自动合并为 `collect` turn
- `/queue <mode>` 可调整当前 session 的行为

### 7.3 Gateway 诊断
- 使用 `openclaw logs --follow` 实时查看日志
- `openclaw doctor` 检查 Gateway 健康状态

---

## 下次学习重点
1. **Feishu Channel Plugin 源码分析** — 最复杂的通道实现
2. **Memory Builtin Plugin** — 长期记忆持久化机制
3. **Plugin Architecture** — 如何写一个自定义 channel 插件
4. **Active Memory** — 主动记忆系统
5. **模型 Failover 机制** — 多模型降级策略

---

**更新**: 2026-04-16 01:15 (UTC+8)
**学习时长**: 约 15 分钟
**状态**: 已完成

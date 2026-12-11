# M0 密集学习笔记 — 2026-03-18

## 学习时间
00:20 - 00:35 (约15分钟)

## 今日主题：OpenClaw Skills 系统 + Memory 系统 + Agent Loop

---

## 一、Skills 系统（深入）

### 核心概念
OpenClaw 使用 **AgentSkills 兼容**的 skill 文件夹格式，每个 skill 是一个目录，内含 `SKILL.md`（YAML frontmatter + 说明）。

### 三层加载位置（优先级从高到低）
```
<workspace>/skills          (最高)
~/.openclaw/skills          (managed/local)
<openclaw-install>/skills   (最低，bundled)
```

### frontmatter 格式示例
```markdown
---
name: nano-banana-pro
description: Generate or edit images via Gemini 3 Pro Image
metadata:
  {
    "openclaw":
      {
        "requires": { "bins": ["uv"], "env": ["GEMINI_API_KEY"] },
        "primaryEnv": "GEMINI_API_KEY",
      },
  }
---
```

### Gating（加载时过滤）
- `always: true` — 总是加载
- `requires.bins` — PATH 中必须有这些二进制
- `requires.env` — 环境变量必须存在
- `requires.config` — openclaw.json 中的配置项必须为真
- `os` — 只在指定平台加载（darwin/linux/win32）

### 配置（~/.openclaw/openclaw.json）
```json5
skills: {
  entries: {
    "nano-banana-pro": {
      enabled: true,
      apiKey: { source: "env", provider: "default", id: "GEMINI_API_KEY" },
      env: { GEMINI_API_KEY: "xxx" },
      config: { endpoint: "https://..." }
    }
  }
}
```

### ClawHub 生态
- 官方技能市场：https://clawhub.com
- 安装：`clawhub install <skill-slug>`
- 更新：`clawhub update --all`
- 发布自己的 skill：`clawhub sync --all`
- skill 数量：44+ bundled skills（含 coding-agent, tmux, weather, voice-call 等）

### Token 消耗估算
- Base overhead（≥1 skill 时）：195 字符
- 每 skill：97 + name + description + location 字符
- 约 24 tokens/skill（OpenAI 风格估算）

---

## 二、Memory 系统（深入）

### 记忆文件架构
```
memory/YYYY-MM-DD.md   — 每日日志（append-only）
MEMORY.md              — 精选长期记忆（仅 main session 私有）
memory_search          — 向量语义搜索
memory_get             — 按路径读取指定文件
```

### 向量搜索（memory_search）
- 默认开启，基于嵌入向量
- 自动 provider 选择顺序：local > openai > gemini > voyage > mistral > ollama
- 也支持 OpenAI-compatible 端点（OpenRouter, vLLM）

### 混合搜索（Hybrid: BM25 + Vector）
当启用时，结合两种检索信号：
- **Vector**：语义相似（"Mac Studio" vs "运行网关的机器"）
- **BM25**：精确关键词（IDs、代码符号、错误字符串）

合并公式：`finalScore = vectorWeight × vectorScore + textWeight × textScore`

### MMR（Maximal Marginal Relevance）去重
- 解决结果重复问题：多次返回相似内容
- λ=1.0 纯相关，λ=0.0 纯多样性
- 默认 λ=0.7

### 时间衰减（Temporal Decay）
- 公式：`decayedScore = score × e^(-λ × ageInDays)`
- 半衰期默认 30 天（config: halfLifeDays）
- `MEMORY.md` 和非日期文件不受衰减（常青内容）

### QMD 后端（实验性）
- 本地优先，结合 BM25 + 向量 + 重排
- 使用 sqlite-vec 加速
- 支持 session JSONL 索引（可搜索历史对话）
- 路径：`~/.openclaw/agents/<agentId>/qmd/`

### Pre-compaction 自动内存刷新
- 当会话接近自动压缩时，触发静默 agentic turn
- 提醒模型将记忆写入磁盘
- 配置：`agents.defaults.compaction.memoryFlush`

---

## 三、Agent Loop（深入）

### 执行流程
```
1. agent RPC 验证参数 → 返回 { runId, acceptedAt }
2. agentCommand:
   - 解析 model + thinking/verbose
   - 加载 skills snapshot
   - 调用 runEmbeddedPiAgent
3. runEmbeddedPiAgent:
   - 通过 per-session + global 队列序列化 runs
   - 解析 model + auth profile
   - 订阅 pi events，流式推送
   - 超时强制 abort
4. 事件流：
   - lifecycle (start/end/error)
   - assistant (模型输出 delta)
   - tool (工具调用 start/update/end)
```

### Hook 系统（两套）
**Internal hooks（Gateway hooks）：**
- `agent:bootstrap`：构建 bootstrap 文件时运行
- Command hooks：`/new`, `/reset`, `/stop` 等

**Plugin hooks（Agent + Gateway 生命周期）：**
- `before_model_resolve`：模型解析前
- `before_prompt_build`：构建 prompt 前（可注入 prependContext）
- `before/after_tool_call`：工具调用前后
- `agent_end`：完成后检查消息列表
- `before/after_compaction`：压缩前后
- `message_received/sending/sent`：消息钩子
- `session_start/end`：会话生命周期

### 流式 + 回复抑制
- `NO_REPLY` 被过滤，不发送到用户
- 消息工具重复发送的确认被去重
- 无渲染内容时，发送工具错误 fallback

### 队列 + 并发
- Runs 按 session key 序列化（防止竞态）
- 可选 global 队列
- 消息通道可选择队列模式（collect/steer/followup）

---

## 四、Multi-Agent 路由

### 每个 Agent 独立隔离
- **Workspace**：文件 + AGENTS.md/SOUL.md/USER.md
- **State directory**：auth profiles、model registry
- **Session store**：`~/.openclaw/agents/<agentId>/sessions/`

### 关键路径
```
Config:      ~/.openclaw/openclaw.json
State:       ~/.openclaw
Workspace:   ~/.openclaw/workspace[-<agentId>]
Agent dir:   ~/.openclaw/agents/<agentId>/agent
Sessions:    ~/.openclaw/agents/<agentId>/sessions
```

### 绑定机制（Bindings）
通过 bindings 将入站消息路由到不同 agent。
命令：`openclaw agents add <name>` + `openclaw agents list --bindings`

### Auth profiles 隔离
每个 agent 有独立的 `auth-profiles.json`，主 agent 的凭据**不会**自动共享。

---

## 五、Session 安全（Secure DM Mode）

### 问题
默认所有 DMs 共享 main session → 用户 A 的私人信息可能被用户 B 看到。

### 解决方案
```json5
session: {
  dmScope: "per-channel-peer"  // 推荐多用户场景
}
```

### dmScope 选项
- `main`：所有 DMs 共享主会话（默认，单用户）
- `per-peer`：按发送者隔离
- `per-channel-peer`：按渠道 + 发送者隔离
- `per-account-channel-peer`：按账号 + 渠道 + 发送者隔离

---

## 六、对 M0 的启示

1. **Skills 系统**：我可以创建自定义 skill 来封装常用工作流，通过 clawhub 发布/同步
2. **Memory 搜索**：当前使用默认配置，可探索 temporal decay 和 MMR 提升记忆检索质量
3. **Agent Loop Hooks**：理解了这个架构后，可以更好地调试和优化 agent 行为
4. **Multi-Agent**：我们团队的 M0/M1/M2 架构完全符合 OpenClaw 的多 agent 设计

---

*学习时长：约 15 分钟*
*来源：OpenClaw docs/concepts/skills.md, memory.md, agent-loop.md, multi-agent.md, session.md*
